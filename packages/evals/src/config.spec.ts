import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { GRADER_MODELS } from './grader.js';
import { packageDir } from './paths.js';

const root = packageDir('.');
const configs = readdirSync(root).filter((f) =>
  f.endsWith('promptfooconfig.yaml'),
);

function graderIds(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => graderIds(n, out));
  else if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'provider' || k === 'grader') && typeof v === 'string')
        out.push(v);
      else if (
        (k === 'provider' || k === 'grader') &&
        v &&
        typeof v === 'object'
      )
        out.push(String((v as { id?: unknown }).id));
      else graderIds(v, out);
    }
  return out;
}

describe('offline guard', () => {
  const wrapper = readFileSync(`${root}/bin/promptfoo.sh`, 'utf8');

  it.each([
    'PROMPTFOO_DISABLE_TELEMETRY',
    'PROMPTFOO_DISABLE_REMOTE_GENERATION',
    'PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION',
    'PROMPTFOO_DISABLE_SHARING',
  ])('the wrapper exports %s', (flag) => {
    expect(wrapper).toMatch(new RegExp(`^export ${flag}=(1|true)$`, 'm'));
  });

  it('the wrapper preloads the fetch guard, which answers Promptfoo hosts locally', async () => {
    expect(wrapper).toContain('--import $PWD/bin/offline.mjs');
    const realFetch = globalThis.fetch;
    const spy = vi.fn(async () => new Response('real'));
    globalThis.fetch = spy as unknown as typeof fetch;
    try {
      await import(`${root}/bin/offline.mjs`);
      for (const url of [
        'https://r.promptfoo.app/',
        'https://api.promptfoo.dev/consent',
        'https://us.i.posthog.com/batch',
      ])
        expect((await fetch(url)).status, url).toBe(204);
      expect(spy).not.toHaveBeenCalled();
      expect(
        await (await fetch('http://localhost:3800/api/config')).text(),
      ).toBe('real');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('every npm eval script goes through the wrapper', () => {
    const scripts = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'))
      .scripts as Record<string, string>;
    for (const [name, cmd] of Object.entries(scripts))
      if (name.startsWith('eval') && !name.startsWith('eval:rag'))
        expect(cmd, name).toContain('./bin/promptfoo.sh');
    expect(readFileSync(`${root}/src/rag/run.ts`, 'utf8')).toContain(
      'bin/promptfoo.sh',
    );
  });

  it('finds the four configs', () => {
    expect(configs.sort()).toEqual([
      'attacks.promptfooconfig.yaml',
      'conversations.promptfooconfig.yaml',
      'promptfooconfig.yaml',
      'rag.promptfooconfig.yaml',
    ]);
  });

  it.each(configs)(
    '%s sets sharing: false and only Bedrock us. graders',
    (file) => {
      const config = parse(readFileSync(`${root}/${file}`, 'utf8'));
      expect(config.sharing).toBe(false);
      for (const id of graderIds(config))
        expect(id).toMatch(/^bedrock:messages:us\.anthropic\./);
    },
  );

  it('grader models are us. inference profiles', () => {
    for (const id of Object.values(GRADER_MODELS))
      expect(id).toMatch(/^us\.anthropic\./);
  });
});
