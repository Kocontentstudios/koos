import type { FetchLike } from "./http";

export interface RecordedCall {
  url: string;
  init: RequestInit;
  json: () => Record<string, unknown>;
  header: (name: string) => string | undefined;
}

type Reply = Response | Error | ((call: RecordedCall) => Response);

/** A scripted fetch: each call takes the next reply in order, and every
 *  call is recorded. Gate tests never reach a provider. */
export function scriptedFetch(...replies: Reply[]) {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (url, init = {}) => {
    const call: RecordedCall = {
      url,
      init,
      json: () => JSON.parse(String(init.body)),
      header: (name) =>
        (init.headers as Record<string, string> | undefined)?.[name],
    };
    calls.push(call);
    const reply = replies.shift();
    if (!reply) throw new Error(`Unscripted fetch to ${url}`);
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(call) : reply;
  };
  return { fetch: fetchImpl, calls };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const size = 8 + children.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(new TextEncoder().encode(type), 4);
  let at = 8;
  for (const c of children) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function hdlr(handler: string): Uint8Array {
  const body = new Uint8Array(16);
  body.set(new TextEncoder().encode(handler), 8);
  return box("hdlr", body);
}

/** A minimal but well-formed mp4: ftyp, then a moov with a video track and,
 *  when asked, a sound track, so the adapters' audio sniff has real boxes
 *  to walk. */
export function mp4Bytes({ audio = true } = {}): Uint8Array {
  const tracks = [box("trak", box("mdia", hdlr("vide")))];
  if (audio) tracks.push(box("trak", box("mdia", hdlr("soun"))));
  return Uint8Array.from([
    ...box("ftyp", new TextEncoder().encode("isom\0\0\0\0")),
    ...box("moov", ...tracks),
  ]);
}

export function mp4(
  bytes: Uint8Array = mp4Bytes(),
  contentType = "video/mp4",
): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": contentType },
  });
}

export function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

export function timeoutError(): Error {
  const error = new Error("The operation was aborted due to timeout");
  error.name = "TimeoutError";
  return error;
}
