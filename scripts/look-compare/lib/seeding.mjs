/** What a unit's `seed` writes with: the server's API, and files to upload. */
import { crc32, deflateSync } from "node:zlib";

/**
 * `call` answers as Alice, who owns everything and whose pages are compared;
 * `asAgent` as her agent, whose comments she has not read.
 */
export async function seedingKit(url) {
  let cookie = null;
  const request = async (method, path, body, { token, form } = {}) => {
    const response = await fetch(`${url}/api${path}`, {
      method,
      headers: {
        ...(form ? {} : { "content-type": "application/json" }),
        ...(token
          ? { authorization: `Bearer ${token}` }
          : cookie
            ? { cookie }
            : {}),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: ${response.status} ${text.slice(0, 300)}`,
      );
    }
    return { response, json: text ? JSON.parse(text) : null };
  };

  const { response } = await request("POST", "/auth/login");
  cookie = response.headers.get("set-cookie").split(";", 1)[0];
  const [name, ...rest] = cookie.split("=");
  const call = async (method, path, body) =>
    (await request(method, path, body)).json;

  /** An agent of Alice's: `{ id, login, call }`, the last one answering as it. */
  const agent = async (login, display_name) => {
    const { id } = await call("POST", "/agents", { login, display_name });
    const { token } = await call("POST", `/agents/${id}/tokens`, {
      name: "seed",
    });
    return {
      id,
      login,
      call: async (method, path, body) =>
        (await request(method, path, body, { token })).json,
    };
  };

  return {
    cookie: { name, value: rest.join("=") },
    call,
    agent,
    /** Uploads a file to a card: its id, its address, and Markdown for it. */
    async upload(slug, number, file, type, body) {
      const form = new FormData();
      form.append("file", new File([body], file, { type }));
      form.append("issue_number", String(number));
      const { json } = await request(
        "POST",
        `/projects/${slug}/attachments`,
        undefined,
        { form },
      );
      const href = `/api/projects/${slug}/attachments/${json.id}/download/${file}`;
      return { id: json.id, href, markdown: `![](${href})` };
    },
  };
}

/** A flat picture with a light band `band` of the way across. */
export function png(width, height, [r, g, b], band) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  const from = width * band;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const lit = x > from && x < from + 60;
      raw.set(lit ? [250, 250, 250] : [r, g, b], y * row + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A second of a sine. */
export function wav(hertz) {
  const samples = 8_000;
  const data = Buffer.alloc(samples);
  for (let i = 0; i < samples; i++) {
    data[i] =
      128 + Math.round(60 * Math.sin((i * hertz * 2 * Math.PI) / 8_000));
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + samples, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8_000, 24);
  head.writeUInt32LE(8_000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(samples, 40);
  return Buffer.concat([head, data]);
}

/** One page with one word on it. */
export function pdf(word) {
  const drawing = `BT /F1 24 Tf 20 50 Td (${word}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((object, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const table = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at
    .map((start) => `${String(start).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
