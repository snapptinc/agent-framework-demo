import { readFileSync } from 'node:fs';
import { packageDir } from '../paths.js';
import { readJsonSse } from '../streams/sse.js';

export function fixture(name: string): string {
  return readFileSync(`${packageDir('test/fixtures')}/${name}`, 'utf8');
}

export async function* chunked(...parts: string[]): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  for (const p of parts) yield encoder.encode(p);
}

export async function fixtureChunks(name: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const { json } of readJsonSse(chunked(fixture(name))))
    out.push(json);
  return out;
}

export function sseResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
