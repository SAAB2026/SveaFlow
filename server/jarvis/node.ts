import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ClientInfo } from './handlers.js';

// Bridges Node's http objects to the Web standard Request/Response the handlers use.

const MAX_BODY = 64_000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const FORWARDED = ['x-forwarded-for', 'x-real-ip', 'forwarded'];

export function clientInfo(req: IncomingMessage): ClientInfo {
  const ip = req.socket.remoteAddress ?? 'unknown';
  // A tunnel or reverse proxy on this machine also connects from loopback, and marks what it forwards:
  // those callers are remote and must unlock like any other.
  const proxied = FORWARDED.some(h => req.headers[h] !== undefined);
  return { ip, local: LOOPBACK.has(ip) && !proxied };
}

export async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    for (const value of Array.isArray(v) ? v : [v]) headers.append(k, value);
  }
  const method = req.method ?? 'GET';
  let body: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
      size += buf.length;
      if (size > MAX_BODY) throw Object.assign(new Error('Body too large.'), { status: 413 });
      chunks.push(buf);
    }
    body = Buffer.concat(chunks);
  }
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  return new Request(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
}

/** Writes the Response to the socket chunk by chunk; a client disconnect cancels the body. */
export async function sendWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  if (!response.body) {
    res.end();
    return;
  }
  res.flushHeaders();
  const reader = response.body.getReader();
  let closed = false;
  const onClose = () => {
    closed = true;
    reader.cancel().catch(() => undefined);
  };
  res.on('close', onClose);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || closed) break;
      if (!res.write(value)) await new Promise<void>(resolve => { res.once('drain', resolve); res.once('close', resolve); });
    }
  } catch {
    // Upstream ended early or the client went away; nothing more to send.
  } finally {
    res.off('close', onClose);
    if (!res.writableEnded) res.end();
  }
}
