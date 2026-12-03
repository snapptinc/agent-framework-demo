import { chunked } from '../testing/fixtures.js';
import { readJsonSse, readSse } from './sse.js';

async function collect<T>(gen: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of gen) out.push(x);
  return out;
}

describe('readSse', () => {
  it('joins a payload split across chunks', async () => {
    const events = await collect(
      readSse(chunked('data: {"type":"te', 'xt-delta"}\n\ndata: {"a":1}\n\n')),
    );
    expect(events.map((e) => e.data)).toEqual([
      '{"type":"text-delta"}',
      '{"a":1}',
    ]);
  });

  it('skips [DONE], comments and blank lines', async () => {
    const events = await collect(
      readSse(chunked(': ping\n\n\n\ndata: 1\n\ndata: [DONE]\n\n')),
    );
    expect(events).toEqual([{ event: undefined, data: '1' }]);
  });

  it('keeps event names, joins multi-line data and handles CRLF', async () => {
    const events = await collect(
      readSse(chunked('event: values\r\ndata: a\r\ndata: b\r\n\r\n')),
    );
    expect(events).toEqual([{ event: 'values', data: 'a\nb' }]);
  });

  it('flushes a last event with no trailing blank line', async () => {
    const events = await collect(readSse(chunked('data: tail')));
    expect(events.map((e) => e.data)).toEqual(['tail']);
  });

  it('accepts string chunks', async () => {
    async function* strings() {
      yield 'data: x\n\n';
    }
    expect((await collect(readSse(strings()))).map((e) => e.data)).toEqual([
      'x',
    ]);
  });
});

describe('readJsonSse', () => {
  it('parses JSON payloads and skips the rest', async () => {
    const events = await collect(
      readJsonSse(chunked('data: {"a":1}\n\ndata: nope\n\n')),
    );
    expect(events).toEqual([{ event: undefined, json: { a: 1 } }]);
  });
});
