import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { AwsClient, AwsV4Signer } from "aws4fetch";
import { type Config, ConfigError, type S3Credentials } from "../config.ts";
import { EncodedObjectError, NotFoundError, UpstreamError } from "../errors.ts";
import { contentDisposition } from "../http/content-disposition.ts";
import { signingWindow } from "../http/presign-window.ts";
import type {
  ByteSpan,
  DirectUrl,
  StorageBackend,
  StoredObject,
} from "./types.ts";

type S3Settings = Config["storage"]["s3"];

/** Grows 300ms → 600ms → 1.2s …; the cap keeps long retry runs sane. */
const RETRY_BASE_MS = 300;
const RETRY_CAP_MS = 5_000;

/**
 * The values of Content-Encoding that leave an object's bytes as they are.
 * `aws-chunked` describes how an upload was framed, and some stores keep it
 * as if it described the object.
 */
const NO_CODING = new Set(["", "identity", "aws-chunked"]);

export class S3Storage implements StorageBackend {
  #settings: S3Settings;
  #credentials: S3Credentials;
  #client: AwsClient;

  constructor(settings: S3Settings, credentials: S3Credentials) {
    this.#settings = settings;
    this.#credentials = credentials;
    this.#client = new AwsClient({
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
      service: "s3",
      region: settings.region,
      // aws4fetch ships its own retry loop (default 10 attempts); #call owns
      // the policy, config-driven, so the layers must not multiply.
      retries: 0,
    });
  }

  /** Startup probe: misconfiguration stops the boot, not the first download. */
  async checkBucket(): Promise<void> {
    let url: URL;
    if (this.#settings.force_path_style) {
      url = new URL(`${this.#settings.endpoint}/${this.#settings.bucket}`);
    } else {
      url = new URL(this.#settings.endpoint);
      url.host = `${this.#settings.bucket}.${url.host}`;
    }
    let res: Response;
    try {
      res = await this.#client.fetch(url.toString(), {
        method: "HEAD",
        signal: AbortSignal.timeout(this.#settings.request_timeout_ms),
      });
    } catch (cause) {
      throw new ConfigError(
        `storage.s3: cannot reach ${this.#settings.endpoint}: ${String(cause)}`,
      );
    }
    if (!res.ok) {
      throw new ConfigError(
        `storage.s3: HEAD bucket "${this.#settings.bucket}" returned HTTP ${res.status}` +
          (res.status === 404
            ? " (bucket missing?)"
            : res.status === 403
              ? " (credentials or permissions?)"
              : ""),
      );
    }
  }

  /**
   * The DB stores prefix-less keys; the prefix is deployment layout, not
   * identity, so re-prefixing must never require a data migration.
   */
  #objectUrl(key: string, base: string): URL {
    const path = `${this.#settings.key_prefix}${key}`;
    if (this.#settings.force_path_style) {
      return new URL(`${base}/${this.#settings.bucket}/${path}`);
    }
    const url = new URL(base);
    url.host = `${this.#settings.bucket}.${url.host}`;
    url.pathname = `/${path}`;
    return url;
  }

  #bucketUrl(): URL {
    if (this.#settings.force_path_style) {
      return new URL(`${this.#settings.endpoint}/${this.#settings.bucket}`);
    }
    const url = new URL(this.#settings.endpoint);
    url.host = `${this.#settings.bucket}.${url.host}`;
    url.pathname = "/";
    return url;
  }

  async #call(
    op: string,
    key: string,
    init: {
      method: string;
      body?: Uint8Array;
      headers?: Record<string, string>;
    },
  ): Promise<Response> {
    return this.#send(
      op,
      key,
      this.#objectUrl(key, this.#settings.endpoint),
      init,
    );
  }

  async #send(
    op: string,
    key: string,
    url: URL,
    init: {
      method: string;
      body?: Uint8Array;
      headers?: Record<string, string>;
    },
  ): Promise<Response> {
    let lastFailure = "";
    for (let attempt = 0; ; attempt++) {
      let res: Response | undefined;
      try {
        res = await this.#client.fetch(url.toString(), {
          ...init,
          signal: AbortSignal.timeout(this.#settings.request_timeout_ms),
        });
      } catch (cause) {
        lastFailure = String(cause);
      }
      if (res) {
        if (res.ok) return res;
        if (res.status === 404) {
          throw new NotFoundError("attachment blob not found");
        }
        lastFailure = `HTTP ${res.status}`;
        // 4xx (other than 429) means the request itself is wrong; retrying
        // resends the same bytes to the same verdict.
        if (res.status < 500 && res.status !== 429) {
          await res.body?.cancel();
          break;
        }
        await res.body?.cancel();
      }
      if (attempt >= this.#settings.retries) break;
      const delay = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_CAP_MS);
      await new Promise((r) => setTimeout(r, delay + Math.random() * 100));
    }
    console.error(`s3 ${op} failed for ${key}: ${lastFailure}`);
    throw new UpstreamError(`storage ${op} failed`, {
      op,
      upstream: lastFailure,
    });
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    await this.#call("put", key, {
      method: "PUT",
      body: data,
      headers: {
        // The store verifies the digest before accepting the write, so a
        // successful PUT doubles as an integrity check.
        "x-amz-checksum-sha256": createHash("sha256")
          .update(data)
          .digest("base64"),
        "content-length": String(data.byteLength),
      },
    });
  }

  /**
   * Server-side CopyObject; the bytes never pass through this process.
   *
   * The bytes alone: a presigned PUT signs the length and the checksum, so
   * every other header the source was stored with is the uploader's own. The
   * URLs `urlFor` signs state the type and the disposition themselves.
   */
  async copy(from: string, to: string): Promise<void> {
    const source = `/${this.#settings.bucket}/${this.#settings.key_prefix}${from}`;
    const res = await this.#call("copy", to, {
      method: "PUT",
      headers: {
        "x-amz-copy-source": encodeURI(source),
        "x-amz-metadata-directive": "REPLACE",
      },
    });
    // CopyObject can fail after the 200 status line has gone out, in which
    // case the error only shows up in the body.
    const body = await res.text();
    if (body.includes("<Error>")) {
      console.error(`s3 copy failed for ${to}: ${body.slice(0, 200)}`);
      throw new UpstreamError("storage copy failed", {
        op: "copy",
        upstream: "error in 200 response",
      });
    }
  }

  async getStream(key: string, range?: ByteSpan) {
    const res = await this.#call("get", key, {
      method: "GET",
      ...(range
        ? { headers: { range: `bytes=${range.start}-${range.end}` } }
        : {}),
    });
    // A store that ignored the Range answers 200 with the whole object, and
    // relaying that as the requested part would hand the client the wrong
    // bytes under a Content-Range that claims otherwise.
    if (range && res.status !== 206) {
      await res.body?.cancel();
      throw new UpstreamError("storage get ignored the range", {
        op: "get",
        upstream: `HTTP ${res.status}`,
      });
    }
    // `fetch` undoes the codings it knows and cannot be told not to, which
    // gives other bytes than the stored ones, and any number of them.
    const encoding = res.headers.get("content-encoding") ?? "";
    if (
      !encoding
        .split(",")
        .every((coding) => NO_CODING.has(coding.trim().toLowerCase()))
    ) {
      await res.body?.cancel();
      throw new EncodedObjectError(encoding);
    }
    if (!res.body) throw new UpstreamError("storage get returned no body");
    return {
      stream: Readable.fromWeb(
        res.body as import("node:stream/web").ReadableStream,
      ),
      size: Number(res.headers.get("content-length") ?? 0),
    };
  }

  async delete(key: string): Promise<void> {
    try {
      await this.#call("delete", key, { method: "DELETE" });
    } catch (err) {
      // Matches FsStorage's rm(force: true): deleting the absent is success.
      if (!(err instanceof NotFoundError)) throw err;
    }
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      const res = await this.#call("head", key, { method: "HEAD" });
      return { size: Number(res.headers.get("content-length") ?? 0) };
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  }

  /** ListObjectsV2 under the deployment's prefix, one page per request. */
  async *list(opts?: { pageSize?: number }): AsyncIterable<StoredObject> {
    const prefix = this.#settings.key_prefix;
    let token: string | null = null;
    do {
      const url = this.#bucketUrl();
      url.searchParams.set("list-type", "2");
      if (prefix) url.searchParams.set("prefix", prefix);
      if (opts?.pageSize) {
        url.searchParams.set("max-keys", String(opts.pageSize));
      }
      if (token) url.searchParams.set("continuation-token", token);
      const res = await this.#send("list", prefix || "/", url, {
        method: "GET",
      });
      const page = parseListPage(await res.text());
      for (const object of page.objects) {
        if (!object.key.startsWith(prefix)) continue;
        yield { ...object, key: object.key.slice(prefix.length) };
      }
      token = page.truncated ? page.nextToken : null;
    } while (token);
  }

  browserSource(): string {
    const base = this.#objectUrl("", this.#settings.public_endpoint);
    if (!this.#settings.force_path_style) return base.origin;
    // Ending in "/" is what makes a CSP source with a path match below it.
    return `${this.#settings.public_endpoint}/${this.#settings.bucket}/`;
  }

  /**
   * With alignment on, a URL dated at the current second would send every
   * page view back to the store (T-932); see `signingWindow`.
   */
  async urlFor(
    key: string,
    opts?: {
      filename?: string;
      contentType?: string;
      disposition?: "attachment" | "inline";
    },
  ): Promise<DirectUrl | null> {
    const url = this.#objectUrl(key, this.#settings.public_endpoint);
    url.searchParams.set(
      "X-Amz-Expires",
      String(this.#settings.presign_expiry_seconds),
    );
    if (opts?.filename) {
      // The store replays this parameter back as the response header
      // verbatim, so it has to be header-legal here too (T-147).
      url.searchParams.set(
        "response-content-disposition",
        contentDisposition(opts.disposition ?? "attachment", opts.filename),
      );
    }
    if (opts?.contentType) {
      url.searchParams.set("response-content-type", opts.contentType);
    }
    const align = this.#settings.presign_align_seconds;
    const window = signingWindow(align);
    if (window === null) {
      const signed = await this.#presign(url, "GET");
      return { url: signed.toString(), cacheableUntil: null };
    }
    // Signed into the URL, so it cannot count down to the window's end
    // without changing the URL every second. A copy fetched late outlives the
    // window, but nothing hands out its URL after that. private: the URL is a
    // bearer credential. immutable: a storage key's bytes never change.
    url.searchParams.set(
      "response-cache-control",
      `private, max-age=${align}, immutable`,
    );
    const signed = await this.#presign(
      url,
      "GET",
      undefined,
      new Date(window.start * 1000),
    );
    return {
      url: signed.toString(),
      cacheableUntil: new Date(window.end * 1000),
    };
  }

  /**
   * Presigned PUT for browser direct upload. content-length goes into
   * SignedHeaders, making the declared size a hard limit — a body of any
   * other length fails signature validation at the store. The client's
   * sha256, when provided, is pinned the same way.
   */
  async presignPut(
    key: string,
    size: number,
    sha256?: string,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const url = this.#objectUrl(key, this.#settings.public_endpoint);
    url.searchParams.set(
      "X-Amz-Expires",
      String(this.#settings.upload_expiry_seconds),
    );
    const headers: Record<string, string> = {
      "content-length": String(size),
    };
    if (sha256) headers["x-amz-checksum-sha256"] = sha256;
    const signed = await this.#presign(url, "PUT", headers);
    // content-length is set by the HTTP stack (browsers forbid setting it
    // manually), so only the checksum header travels back to the client.
    const clientHeaders: Record<string, string> = {};
    if (sha256) clientHeaders["x-amz-checksum-sha256"] = sha256;
    return { url: signed.toString(), headers: clientHeaders };
  }

  async #presign(
    url: URL,
    method: string,
    headers?: Record<string, string>,
    signedAt?: Date,
  ): Promise<URL> {
    const signer = new AwsV4Signer({
      url: url.toString(),
      method,
      headers,
      // aws4fetch's own format, `YYYYMMDDTHHMMSSZ`; absent, it signs at now.
      datetime: signedAt?.toISOString().replace(/[:-]|\.\d{3}/g, ""),
      accessKeyId: this.#credentials.accessKeyId,
      secretAccessKey: this.#credentials.secretAccessKey,
      sessionToken: this.#credentials.sessionToken,
      service: "s3",
      region: this.#settings.region,
      signQuery: true,
      allHeaders: true,
    });
    const { url: signed } = await signer.sign();
    return new URL(signed.toString());
  }
}

/**
 * The few fields of a ListObjectsV2 response `list` needs, read by tag.
 * Not an XML parser: the response is a flat document of simple elements,
 * so CDATA, comments and attributes — none of which it carries — are not
 * handled. Text is decoded for the five predefined entities and numeric
 * character references, which is how a key with `&` or `<` comes back.
 */
function parseListPage(xml: string): {
  objects: StoredObject[];
  truncated: boolean;
  nextToken: string | null;
} {
  const objects: StoredObject[] = [];
  for (const [, body = ""] of xml.matchAll(
    /<Contents>([\s\S]*?)<\/Contents>/g,
  )) {
    const key = tagText(body, "Key");
    if (key === null) continue;
    objects.push({
      key,
      size: Number(tagText(body, "Size") ?? 0),
      modifiedAt: new Date(tagText(body, "LastModified") ?? 0),
    });
  }
  // The page's own fields sit outside every <Contents>.
  const outside = xml.replace(/<Contents>[\s\S]*?<\/Contents>/g, "");
  return {
    objects,
    truncated: tagText(outside, "IsTruncated") === "true",
    nextToken: tagText(outside, "NextContinuationToken"),
  };
}

function tagText(xml: string, tag: string): string | null {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return match?.[1] === undefined ? null : decodeXmlText(match[1]);
}

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, ref) => {
    if (ref.startsWith("#x")) {
      return String.fromCodePoint(Number.parseInt(ref.slice(2), 16));
    }
    if (ref.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(ref.slice(1), 10));
    }
    return XML_ENTITIES[ref] ?? whole;
  });
}
