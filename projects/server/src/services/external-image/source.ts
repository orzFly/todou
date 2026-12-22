import { text as readText } from "node:stream/consumers";
import {
  EXTERNAL_IMAGE_URL_MAX_LENGTH,
  type ExternalImageSource,
  type ExternalImageUrls,
  type ExternalImageUrlsInput,
} from "@todou/shared";
import type { UserRow } from "../../auth/pat.ts";
import type { AppContext } from "../../bootstrap.ts";
import {
  AttachmentMovedError,
  CommentMovedError,
  IssueMovedError,
  NotFoundError,
} from "../../errors.ts";
import { openAttachment } from "../attachments.ts";
import { getComment } from "../comments.ts";
import { getIssue } from "../issues.ts";
import { listIssueQuestions } from "../questions.ts";
import { getSpecFiles } from "../spec.ts";
import { mentionsIn } from "./mentions.ts";
import { componentTexts } from "./read.ts";
import { imageSigner } from "./sign.ts";
import { proxiedAddress } from "./text.ts";

/**
 * The longest file an address is looked up in: what the web client draws
 * without being asked twice. It is read whole, on every request's time.
 */
const MAX_FILE_BYTES = 1024 * 1024;

/** The files the web client draws images of: markdown and mermaid. */
const DRAWN_TYPES = /^text\/(x-)?markdown\s*(;|$)/i;
const DRAWN_NAMES = /\.(md|markdown|mmd|mermaid)$/i;

/**
 * The texts a source stands for. Each is read through the service its own
 * route uses, which decides whether this reader may; what they may not read
 * throws from there.
 */
async function textsOf(
  ctx: AppContext,
  user: UserRow,
  slug: string,
  source: ExternalImageSource,
): Promise<string[]> {
  switch (source.kind) {
    case "issue":
      return [(await getIssue(ctx, user, slug, source.issue)).body];
    case "comment": {
      const { body, component } = await getComment(
        ctx,
        user,
        slug,
        source.issue,
        source.comment,
      );
      if (component?.type !== "questions") return [body];
      // An answer is written later, by somebody else, and drawn on the same
      // card as the questions.
      const { items } = await listIssueQuestions(ctx, user, slug, source.issue);
      const answers =
        items.find((item) => item.comment_id === source.comment)?.answer
          ?.answers ?? [];
      return [
        body,
        ...componentTexts(component),
        ...answers.flatMap(({ other }) => (other === null ? [] : [other])),
      ];
    }
    case "spec": {
      const { files } = await getSpecFiles(
        ctx,
        user,
        slug,
        source.issue,
        source.version,
      );
      const file = files.find(({ path }) => path === source.path);
      if (file === undefined) throw new NotFoundError("spec file not found");
      return [file.body];
    }
    case "attachment": {
      const { row } = await openAttachment(ctx, user, slug, source.attachment, {
        variant: "raw",
        filename: null,
      });
      if (
        !(
          DRAWN_TYPES.test(row.contentType) || DRAWN_NAMES.test(row.filename)
        ) ||
        row.size > MAX_FILE_BYTES
      ) {
        throw new NotFoundError("not a text images are drawn from");
      }
      const { stream } = await ctx.storage.getStream(row.storageKey);
      return [await readText(stream)];
    }
  }
}

/** Signs those of `urls` that the texts named by `in` hold. */
export async function signExternalImages(
  ctx: AppContext,
  user: UserRow,
  slug: string,
  input: ExternalImageUrlsInput,
): Promise<ExternalImageUrls> {
  const signer = await imageSigner(ctx);
  if (signer === null) throw new NotFoundError("the image proxy is off");
  let texts: string[];
  try {
    texts = (
      await Promise.all(
        input.in.map((source) => textsOf(ctx, user, slug, source)),
      )
    ).flat();
  } catch (error) {
    // Elsewhere these become a redirect, which a POST would follow as a GET.
    if (
      error instanceof IssueMovedError ||
      error instanceof CommentMovedError ||
      error instanceof AttachmentMovedError
    ) {
      throw new NotFoundError("not found");
    }
    throw error;
  }
  const mentions = texts.map(mentionsIn);
  return {
    expires_at: signer.expiresAt.toISOString(),
    urls: Object.fromEntries(
      input.urls.map((asked) => {
        const href = proxiedAddress(asked, EXTERNAL_IMAGE_URL_MAX_LENGTH);
        return [
          asked,
          href !== null && mentions.some((mentioned) => mentioned(href))
            ? signer.sign(href)
            : null,
        ];
      }),
    ),
  };
}
