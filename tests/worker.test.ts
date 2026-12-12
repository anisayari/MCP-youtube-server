import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { handleScriptGeneration, handleGetScript } from '../src/firestore-integration';

const env = { YOUTUBE_API_KEY: 'test-youtube', OPENAI_API_KEY: 'test-openai' };
const remote = vi.fn();
const A = 'abcdefghijk', B = '0123456789_', C = 'abcdefghij-';
const snippet = {
  title: 'Sample video',
  channelTitle: 'Sample channel',
  publishedAt: '2025-01-02T00:00:00Z',
  thumbnails: { medium: { url: 'https://images.example/image.png' } },
};
function tool(name: string, args: object, bindings = env) {
  return worker.fetch(new Request('https://worker.example/mcp', {
    method: 'POST',
    body: JSON.stringify({ method: 'tools/call', params: { name, arguments: args } }),
  }), bindings);
}
const completion = (content: string) => Response.json({ choices: [{ message: { content } }] });
beforeEach(() => {
  remote.mockReset().mockRejectedValue(new Error('unexpected network request'));
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', remote);
});
afterEach(() => vi.unstubAllGlobals());

it.each(['0', '-1', '51', '1.1', '3oops', ''])('rejects invalid counts before querying YouTube (%s)', async count => {
  const request = new Request(`https://worker.example/youtube/search?query=test&maxResults=${count}`);
  expect((await worker.fetch(request, env)).status).toBe(400);
  expect(remote).not.toHaveBeenCalled();
});

it('rejects malformed or incomplete calls before spending quota', async () => {
  const malformed = new Request('https://worker.example/mcp', { method: 'POST', body: '{invalid' });
  expect((await worker.fetch(malformed, env)).status).toBe(400);
  for (const [name, args] of [
    ['search_youtube_videos', { query: '  ' }],
    ['search_youtube_videos', { query: 'q', maxResults: 0 }],
    ['compare_videos', { videoIds: [A, 'bad'] }],
    ['generate_video_script', { topic: 'q', duration: 'invalid' }],
    ['translate_text', {}],
    ['openai_completion', { prompt: 'q', maxTokens: -1 }],
  ] as const) {
    expect((await tool(name, args)).status).toBe(400);
  }
  expect(remote).not.toHaveBeenCalled();
});

it('shares bounded KV keys across REST and MCP and tolerates missing thumbnails', async () => {
  const cache = new Map<string, string>();
  const bindings = { ...env, CACHE: {
    get: async (key: string) => JSON.parse(cache.get(key) ?? 'null'),
    put: async (key: string, value: string) => cache.set(key, value),
  }};
  const query = 'é'.repeat(300);
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, contentDetails: { duration: 'P1DT2M3S' } }] }));
  const request = new Request('https://worker.example/youtube/search?query=' + encodeURIComponent(query));
  const result = await (await worker.fetch(request, bindings)).json();
  expect(result[0].duration).toBe('24:02:03');
  expect(result[0].thumbnail.high).toBe(snippet.thumbnails.medium.url);
  const mcp = await (await tool('search_youtube_videos', { query: ' ' + query }, bindings)).json();
  expect(JSON.parse(mcp.content[0].text)).toEqual(result);
  expect(remote).toHaveBeenCalledTimes(2);
  expect([...cache.keys()][0]).toMatch(/^youtube:v2:[0-9a-f]{64}:20$/);
});

it('continues when cache and optional statistics are down', async () => {
  const offline = async () => { throw new Error('KV unavailable'); };
  const bindings = { ...env, CACHE: { get: offline, put: offline } };
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
  const response = await tool('search_youtube_videos', { query: 'q' }, bindings);
  expect(response.status).toBe(200);
  expect(JSON.parse((await response.json()).content[0].text)[0].title).toBe(snippet.title);
});

it('compares exact IDs in caller order in one request, skipping missing and duplicate IDs', async () => {
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: B, snippet }, { id: A, snippet }] }));
  remote.mockResolvedValueOnce(completion('Report'));
  const result = await (await tool('compare_videos', { videoIds: [A, C, B, A] })).json();
  const url = new URL(remote.mock.calls[0][0]);
  expect(url.pathname).toBe('/youtube/v3/videos');
  expect(url.searchParams.get('id')).toBe([A, C, B].join(','));
  expect(result.metadata.videos.map((video: { videoId: string }) => video.videoId)).toEqual([A, B]);
  expect(remote).toHaveBeenCalledTimes(2);
});

it('skips AI analysis for empty results', async () => {
  remote.mockResolvedValueOnce(Response.json({}));
  const result = await (await tool('extract_youtube_seo', { query: 'empty' })).json();
  expect(result.metadata.videosAnalyzed).toBe(0);
  expect(remote).toHaveBeenCalledTimes(1);
});

it('distinguishes disabled comments from provider failures', async () => {
  const denied = (reason: string) => Response.json({ error: { errors: [{ reason }] } }, { status: 403 });
  remote.mockResolvedValueOnce(denied('commentsDisabled'));
  remote.mockResolvedValueOnce(denied('quotaExceeded'));
  expect((await tool('analyze_video_comments', { videoId: A })).status).toBe(200);
  expect((await tool('analyze_video_comments', { videoId: A })).status).toBe(502);
});

it('never returns provider diagnostics, stack traces or credentials', async () => {
  remote.mockRejectedValueOnce(new Error('sensitive: test-youtube'));
  const response = await tool('search_youtube_videos', { query: 'private' });
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: 'Upstream service unavailable' });
});

it('round trips the generated script and SEO analysis without invented metrics', async () => {
  const bindings = { ...env, FIRESTORE_API_KEY: 'test', FIRESTORE_PROJECT_ID: 'test', CACHE: {} as KVNamespace };
  remote.mockResolvedValueOnce(Response.json({ items: [] }));
  remote.mockResolvedValueOnce(completion('SEO analysis'));
  remote.mockResolvedValueOnce(completion('Generated script'));
  remote.mockResolvedValueOnce(Response.json({ name: 'documents/scripts/test-id' }));
  const request = new Request('https://worker.example/generate', {
    method: 'POST', body: JSON.stringify({ prompt: 'astronomy', sessionId: 'session' }),
  });
  const result = await (await handleScriptGeneration(request, bindings)).json();
  expect(result.scriptId).toBe('test-id');
  remote.mockResolvedValueOnce(Response.json(JSON.parse(remote.mock.calls[3][1].body)));
  const response = await handleGetScript(new Request('https://worker.example/scripts/test-id'), bindings);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  const doc = await response.json();
  expect(doc.script[0].content).toBe('Generated script');
  expect(doc.seoData.analysis).toBe('SEO analysis');
  expect(doc.performance).toBeUndefined();
});
