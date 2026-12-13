import { withinDeadline } from './network.js';
import { validId, validPageToken, validViews, type SearchPage, type YouTubeAPI, type YouTubeVideo } from './youtube.js';

const hour = 3_600_000;
const kvTimeout = 500;
const retryDelay = 60_000;

// Project records from older deployments onto the public video shape. Never
// let an unvalidated KV array reach the caller or an analysis prompt.
function videosFrom(value: unknown, limit: number): YouTubeVideo[] | null {
  if (!Array.isArray(value) || value.length > limit) return null;
  const videos: YouTubeVideo[] = [];
  for (const item of value) {
    if (!item || !validId(item.videoId) ||
        typeof item.title !== 'string' || typeof item.description !== 'string' ||
        typeof item.channelTitle !== 'string' || typeof item.publishedAt !== 'string' ||
        typeof item.duration !== 'string' ||
        (item.viewCount !== undefined && !validViews(item.viewCount)) ||
        typeof item.thumbnail?.default !== 'string' ||
        typeof item.thumbnail.medium !== 'string' || typeof item.thumbnail.high !== 'string') return null;
    const { videoId, title, description, channelTitle, publishedAt, duration, viewCount, thumbnail } = item;
    videos.push({
      videoId, title, description, channelTitle, publishedAt, duration, viewCount,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      thumbnail: { default: thumbnail.default, medium: thumbnail.medium, high: thumbnail.high },
      captions: [],
    });
  }
  return videos;
}

function pageFrom(value: unknown, limit: number): SearchPage | null {
  // Existing first-page entries were plain arrays.
  if (Array.isArray(value)) {
    const videos = videosFrom(value, limit);
    return videos && { videos };
  }
  if (!value || typeof value !== 'object' || !('videos' in value)) return null;
  const next = 'nextPageToken' in value ? value.nextPageToken : undefined;
  if (next !== undefined && !validPageToken(next)) return null;
  const videos = videosFrom(value.videos, limit);
  return videos && { videos, nextPageToken: next };
}

async function read(cache: KVNamespace, key: string) {
  try {
    return await withinDeadline(kvTimeout, () => cache.get<unknown>(key, 'json'));
  } catch {
    // Distinguish an unavailable cache from a genuine miss (null).
    return undefined;
  }
}

async function write(cache: KVNamespace, key: string, value: unknown, expires: number) {
  const expirationTtl = Math.floor((expires - Date.now()) / 1000);
  if (expirationTtl < 60) return; // KV requires at least one minute.
  try {
    await withinDeadline(kvTimeout, () => cache.put(key, JSON.stringify(value), { expirationTtl }));
  } catch {
    // A KV outage or a racing write should never hide live search results.
  }
}

export async function cachedSearch(api: YouTubeAPI, cache: KVNamespace, query: string, count: number) {
  return (await cachedSearchPage(api, cache, query, count)).videos;
}

export async function cachedSearchPage(
  api: YouTubeAPI, cache: KVNamespace, query: string, count: number, pageToken?: string,
): Promise<SearchPage> {
  const identity = pageToken ? JSON.stringify([query, pageToken]) : query;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const key = `youtube:v2:${pageToken ? 'page:' : ''}${hash}:${count}`;
  const hit = await read(cache, key);
  if (hit === undefined) return api.searchPage(query, count, pageToken);
  const cached = pageFrom(hit, count);
  if (cached) return cached;

  // A slow failed request must not overwrite a concurrent complete result.
  // Keep the search snippets on a separate key and retry only the details.
  const partialKey = key + ':partial';
  const previous = await read(cache, partialKey);
  if (previous === undefined) return api.searchPage(query, count, pageToken);
  let page: SearchPage | null = null;
  let retriedMissing = false;
  let expires = Date.now() + hour;
  if (previous && typeof previous === 'object' && 'expires' in previous && 'retryAt' in previous &&
      typeof previous.expires === 'number' && previous.expires > Date.now() &&
      previous.expires <= expires && typeof previous.retryAt === 'number' && previous.retryAt <= Date.now() + retryDelay) {
    page = pageFrom(previous, count);
    if (page) {
      expires = previous.expires;
      if (previous.retryAt > Date.now() || ('settled' in previous && previous.settled === true)) return page;
      retriedMissing = 'missing' in previous && previous.missing === true;
    }
  }

  page ??= await api.snippetPage(query, count, pageToken);
  let missing = retriedMissing;
  let settled = false;
  try {
    page.videos = await api.withStatistics(page.videos, true);
    missing = page.videos.some(video => video.viewCount === undefined);
    if (!missing) {
      await write(cache, key, page.nextPageToken ? page : page.videos, expires);
      return page;
    }
    // A successful response may omit a record or hide counts permanently.
    // Retry those IDs once, then leave them unknown until the page expires.
    settled = retriedMissing;
  } catch {
    // Keep all confirmed counts during a transient outage.
  }
  await write(cache, partialKey, {
    ...page, expires, retryAt: Date.now() + retryDelay, missing, settled,
  }, expires);
  return page;
}
