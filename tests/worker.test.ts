import { YouTubeAPI } from '../src/youtube';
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
  expect([...cache.keys()][0]).toMatch(/^youtube:v2:[0-9a-f]{64}:20:partial$/);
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

it('calculates SEO averages from known counts, distinguishing zero and unavailable views', async () => {
  remote.mockResolvedValueOnce(Response.json({ items: [A, B, C].map(videoId => ({ id: { videoId }, snippet })) }));
  remote.mockResolvedValueOnce(Response.json({ items: [
    { id: A, statistics: { viewCount: '100' } },
    { id: B, statistics: { viewCount: '0' } },
    { id: C, statistics: { viewCount: '30 invalid' } },
  ] }));
  remote.mockResolvedValueOnce(completion('Report'));
  const response = await tool('extract_youtube_seo', { query: 'example' });
  expect((await response.json()).metadata).toEqual({ videosAnalyzed: 3, videosWithViewCounts: 2, avgViewCount: 50 });
});

it('does not present a missing comparison statistic as zero or undefined', async () => {
  remote.mockResolvedValueOnce(Response.json({ items: [
    { id: A, snippet }, { id: B, snippet, statistics: { viewCount: '0' } },
  ] }));
  remote.mockResolvedValueOnce(completion('Report'));
  const result = await (await tool('compare_videos', { videoIds: [A, B] })).json();
  expect(result.metadata.videos.map((video: { viewCount: number | null }) => video.viewCount)).toEqual([null, 0]);
  expect(result.content[0].text).toContain('views unavailable');
  expect(result.content[0].text).not.toContain('undefined');
});

function fixtureCache() {
  const values = new Map<string, string>();
  const cache = {
    get: vi.fn(async (key: string) => JSON.parse(values.get(key) ?? 'null')),
    put: vi.fn(async (key: string, value: string, _options: { expirationTtl: number }) => { values.set(key, value); }),
  };
  return { bindings: { ...env, CACHE: cache }, values, cache };
}

it('recovers missing statistics after a cooldown without repeating the search or extending its lifetime', async () => {
  const { bindings, cache } = fixtureCache();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000);
  try {
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
    remote.mockRejectedValueOnce(new Error('statistics unavailable'));
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, statistics: { viewCount: '375' } }] }));
    const request = () => worker.fetch(new Request('https://worker.example/youtube/search?query=test'), bindings);
    expect((await (await request()).json())[0].viewCount).toBeUndefined();
    expect((await (await request()).json())[0].viewCount).toBeUndefined();
    expect(remote).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(1061000);
    const mcp = await (await tool('search_youtube_videos', { query: 'test' }, bindings)).json();
    expect(JSON.parse(mcp.content[0].text)[0].viewCount).toBe('375');
    expect((await (await request()).json())[0].viewCount).toBe('375');
    expect(remote).toHaveBeenCalledTimes(3);
    expect(new URL(remote.mock.calls[2][0]).pathname).toBe('/youtube/v3/videos');
    expect(cache.put.mock.calls.at(-1)?.[2]).toEqual({ expirationTtl: 3539 });
  } finally {
    clock.mockRestore();
  }
});

it('discards broken cache records and never returns unrelated KV properties', async () => {
  const { bindings, cache } = fixtureCache();
  cache.get.mockResolvedValueOnce([{ videoId: A, unrelated: 'private' }]);
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: B }, snippet }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [] }));
  const result = await (await tool('search_youtube_videos', { query: 'test' }, bindings)).json();
  expect(JSON.parse(result.content[0].text)[0].videoId).toBe(B);
  expect(result.content[0].text).not.toContain('private');
});

it('refuses malformed provider rows before requesting statistics or AI analysis', async () => {
  const { bindings, cache } = fixtureCache();
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: 'invalid' }, snippet }] }));
  const response = await tool('extract_youtube_seo', { query: 'example' }, bindings);
  expect(response.status).toBe(502);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(cache.put).not.toHaveBeenCalled();
});

it('a slower failed statistics request never replaces a complete concurrent result', async () => {
  const { bindings } = fixtureCache();
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const blocked = new Promise<void>(resolve => { entered = resolve; });
  const results = () => Response.json({ items: [{ id: { videoId: A }, snippet }] });
  remote.mockResolvedValueOnce(results());
  remote.mockImplementationOnce(async () => {
    entered();
    await waiting;
    throw new Error('partial result');
  });
  remote.mockResolvedValueOnce(results());
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, statistics: { viewCount: '42' } }] }));
  const request = () => worker.fetch(new Request('https://worker.example/youtube/search?query=test'), bindings);
  const slow = request();
  await blocked;
  const fast = await request();
  release();
  expect((await fast.json())[0].viewCount).toBe('42');
  expect((await (await slow).json())[0].viewCount).toBeUndefined();
  expect((await (await request()).json())[0].viewCount).toBe('42');
  expect(remote).toHaveBeenCalledTimes(4);
});

it('limits slow optional details and reports a null average when all counts are missing', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    if (ms === 4000) queueMicrotask(() => controller.abort());
    return controller.signal;
  });
  try {
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
    remote.mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('timeout')));
    }));
    remote.mockResolvedValueOnce(completion('Analysis'));
    const response = await tool('extract_youtube_seo', { query: 'example' });
    expect((await response.json()).metadata).toEqual({ videosAnalyzed: 1, videosWithViewCounts: 0, avgViewCount: null });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([15000, 4000, 60000]);
  } finally {
    timeout.mockRestore();
  }
});

it('does not store a fictitious zero for an unavailable source statistic', async () => {
  const bindings = { ...env, FIRESTORE_API_KEY: 'test', FIRESTORE_PROJECT_ID: 'test', CACHE: {} as KVNamespace };
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [] }));
  remote.mockResolvedValueOnce(completion('SEO analysis'));
  remote.mockResolvedValueOnce(completion('Script'));
  remote.mockResolvedValueOnce(Response.json({ name: 'documents/scripts/example' }));
  const request = new Request('https://worker.example/generate', {
    method: 'POST', body: JSON.stringify({ prompt: 'example', sessionId: 'session' }),
  });
  await handleScriptGeneration(request, bindings);
  remote.mockResolvedValueOnce(Response.json(JSON.parse(remote.mock.calls[4][1].body)));
  const response = await handleGetScript(new Request('https://worker.example/scripts/example'), bindings);
  expect((await response.json()).youtubeSources[0].views).toBeNull();
});

it('keeps continuation pages separate in KV and exposes tokens without fetching extra pages', async () => {
  const { bindings, values } = fixtureCache();
  const token = 'CAUB-test_1=';
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }], nextPageToken: token }));
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, statistics: { viewCount: '8' } }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: B }, snippet }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: B, statistics: { viewCount: '0' } }] }));
  const first = () => worker.fetch(new Request('https://worker.example/youtube/search?query=test'), bindings);
  const a = await first();
  expect(remote).toHaveBeenCalledTimes(2);
  expect([...values.keys()][0]).toMatch(/^youtube:v2:[0-9a-f]{64}:20$/);
  expect(a.headers.get('x-youtube-next-page-token')).toBe(token);
  const page = await (await tool('search_youtube_videos', { query: 'test', pageToken: token }, bindings)).json();
  expect(JSON.parse(page.content[0].text)[0].videoId).toBe(B);
  expect(new URL(remote.mock.calls[2][0]).searchParams.get('pageToken')).toBe(token);
  const again = await (await tool('search_youtube_videos', { query: 'test' }, bindings)).json();
  expect(again.metadata.nextPageToken).toBe(token);
  expect(JSON.parse(again.content[0].text)[0].videoId).toBe(A);
  expect((await first()).headers.get('x-youtube-next-page-token')).toBe(token);
  expect(remote).toHaveBeenCalledTimes(4);
  expect([...values.keys()].some(key => key.includes(token))).toBe(false);
});

it('retains a continuation token on an empty page without requesting analysis', async () => {
  remote.mockResolvedValueOnce(Response.json({ items: [], nextPageToken: 'CAUB' }));
  const result = await (await tool('analyze_video_comments', { videoId: A })).json();
  expect(result.metadata).toEqual({ nextPageToken: 'CAUB', commentsAnalyzed: 0, totalComments: 0, topComments: [] });
  expect(remote).toHaveBeenCalledTimes(1);
});

it('does not request permanently unavailable counters on every page read', async () => {
  const { bindings } = fixtureCache();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  try {
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
    remote.mockResolvedValueOnce(Response.json({ items: [] }));
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: A }] }));
    for (let i = 0; i < 6; i++) {
      clock.mockReturnValue(1_000_000 + i * 65_000);
      const response = await tool('search_youtube_videos', { query: 'example' }, bindings);
      expect(JSON.parse((await response.json()).content[0].text)[0].viewCount).toBeUndefined();
    }
    expect(remote).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
  }
});

it.each(['', ' bad', 42, 'x'.repeat(2049)])('rejects invalid continuation tokens before any call (%#)', async token => {
  expect((await tool('search_youtube_videos', { query: 'q', pageToken: token })).status).toBe(400);
  expect((await tool('analyze_video_comments', { videoId: A, pageToken: token })).status).toBe(400);
  expect(remote).not.toHaveBeenCalled();
});

it('reports the comment sample actually sent, with unknown counters separate from zero', async () => {
  const items = Array.from({ length: 75 }, (_, i) => ({
    snippet: {
      totalReplyCount: i === 1 ? 0 : undefined,
      topLevelComment: { snippet: {
        textDisplay: 'Review ' + i, authorDisplayName: 'Example ' + i,
        publishedAt: snippet.publishedAt, likeCount: i === 1 ? 0 : i === 2 ? -2 : undefined,
      } },
    },
  }));
  remote.mockResolvedValueOnce(Response.json({ items, nextPageToken: 'CAUB' }));
  remote.mockResolvedValueOnce(completion('Analysis'));
  const result = await (await tool('analyze_video_comments', { videoId: A, pageToken: 'CAUA' })).json();
  expect(new URL(remote.mock.calls[0][0]).searchParams.get('pageToken')).toBe('CAUA');
  expect(result.content[0].text).toContain('Analyzed 50');
  expect(result.metadata).toMatchObject({ totalComments: 75, commentsAnalyzed: 50, nextPageToken: 'CAUB' });
  expect(result.metadata.topComments[0]).toMatchObject({ likeCount: null, replyCount: null });
  expect(result.metadata.topComments[1]).toMatchObject({ likeCount: 0, replyCount: 0 });
  expect(result.metadata.topComments[2].likeCount).toBeNull();
  const prompt = JSON.parse(remote.mock.calls[1][1].body).messages[0].content;
  expect(prompt).toContain('Review 49');
  expect(prompt).not.toContain('Review 50');
  expect(prompt).toContain('"likes": null');
  expect(prompt).not.toContain('Example 0');
});

it('retries only omitted counters once and keeps good values and the original expiry', async () => {
  const { bindings, cache } = fixtureCache();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  try {
    remote.mockResolvedValueOnce(Response.json({ items: [A, B].map(videoId => ({ id: { videoId }, snippet })) }));
    remote.mockResolvedValueOnce(Response.json({ items: [
      { id: A, statistics: { viewCount: '0' } },
      { id: B, contentDetails: { duration: 'PT1M2S' } },
    ] }));
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: B, statistics: { viewCount: '43' } }] }));
    const search = async () => (await worker.fetch(new Request('https://worker.example/youtube/search?query=counts'), bindings)).json();
    expect((await search())[1].viewCount).toBeUndefined();
    expect((await search())[1].duration).toBe('1:02');
    expect(remote).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(1_061_000);
    const videos = await search();
    expect(videos[0].viewCount).toBe('0');
    expect(videos[1]).toMatchObject({ viewCount: '43', duration: '1:02' });
    expect(new URL(remote.mock.calls[2][0]).searchParams.get('id')).toBe(B);
    expect(cache.put.mock.calls.at(-1)?.[2]).toEqual({ expirationTtl: 3539 });
    expect(remote).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
  }
});

it.each(['get', 'put'])('still serves live data if KV %s never resolves', async operation => {
  const { bindings, cache } = fixtureCache();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    if (ms <= 1000) setTimeout(() => controller.abort(), 0);
    return controller.signal;
  });
  try {
    const stalled = () => new Promise<never>(() => {});
    if (operation === 'get') cache.get.mockImplementation(stalled);
    else cache.put.mockImplementation(stalled);
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
    remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, statistics: { viewCount: '42' } }] }));
    const response = await tool('search_youtube_videos', { query: 'example' }, bindings);
    expect(JSON.parse((await response.json()).content[0].text)[0].viewCount).toBe('42');
    expect(remote).toHaveBeenCalledTimes(2);
    if (operation === 'get') {
      expect(cache.get).toHaveBeenCalledTimes(1);
      expect(cache.put).not.toHaveBeenCalled();
    }
  } finally {
    timeout.mockRestore();
  }
}, 1500);

it.each(['search', 'details', 'completion'])('bounds the full %s response, including a stalled JSON body', async step => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 0);
    return controller.signal;
  });
  try {
    if (step === 'details') remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
    remote.mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) });
    const result = step === 'completion' ? await tool('openai_completion', { prompt: 'example' })
      : await tool('search_youtube_videos', { query: 'example' });
    if (step === 'details') {
      expect(JSON.parse((await result.json()).content[0].text)[0].videoId).toBe(A);
    } else {
      expect(result.status).toBe(502);
      expect(await result.json()).toEqual({ error: 'Upstream service unavailable' });
    }
  } finally {
    timeout.mockRestore();
  }
}, 1500);

it('distinguishes a missing script from an upstream failure or a stalled read', async () => {
  const bindings = { ...env, FIRESTORE_API_KEY: 'test', FIRESTORE_PROJECT_ID: 'test', CACHE: {} as KVNamespace };
  const read = () => handleGetScript(new Request('https://worker.example/scripts/example'), bindings);
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 0);
    return controller.signal;
  });
  try {
    remote.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    expect((await read()).status).toBe(404);
    remote.mockResolvedValueOnce(Response.json({ message: 'private-provider-details' }, { status: 503 }));
    remote.mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) });
    for (let i = 0; i < 2; i++) {
      const result = await read();
      expect(result.status).toBe(502);
      expect(await result.json()).toEqual({ error: 'Upstream service unavailable' });
    }
  } finally {
    timeout.mockRestore();
  }
}, 1500);

it('allows explicit statistics refresh even when the previous view count was known', async () => {
  const api = new YouTubeAPI('test');
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: { videoId: A }, snippet }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, statistics: { viewCount: '0' } }] }));
  remote.mockResolvedValueOnce(Response.json({ items: [{ id: A, statistics: { viewCount: '1' } }] }));
  const initial = await api.searchVideos('test');
  expect(initial[0].viewCount).toBe('0');
  expect((await api.withStatistics(initial))[0].viewCount).toBe('1');
});

it('stops waiting for an unacknowledged script write without retrying it', async () => {
  const bindings = { ...env, FIRESTORE_API_KEY: 'test', FIRESTORE_PROJECT_ID: 'test', CACHE: {} as KVNamespace };
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 0);
    return controller.signal;
  });
  try {
    remote.mockResolvedValueOnce(Response.json({ items: [] }));
    remote.mockResolvedValueOnce(completion('SEO'));
    remote.mockResolvedValueOnce(completion('Script'));
    remote.mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) });
    const request = new Request('https://worker.example/generate', {
      method: 'POST', body: JSON.stringify({ prompt: 'example', sessionId: 'session' }),
    });
    await expect(handleScriptGeneration(request, bindings)).rejects.toThrow('Upstream timeout');
    expect(remote).toHaveBeenCalledTimes(4);
  } finally {
    timeout.mockRestore();
  }
}, 1500);
