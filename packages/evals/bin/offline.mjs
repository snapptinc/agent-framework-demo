// Promptfoo still posts a "telemetry disabled" event to r.promptfoo.app when
// PROMPTFOO_DISABLE_TELEMETRY is set, so the wrapper preloads this to answer
// any request to Promptfoo's or PostHog's hosts locally.
const BLOCKED = /(^|\.)(promptfoo\.app|promptfoo\.dev|posthog\.com)$/i;

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (BLOCKED.test(url.hostname))
    return Promise.resolve(new Response(null, { status: 204 }));
  return realFetch(input, init);
};
