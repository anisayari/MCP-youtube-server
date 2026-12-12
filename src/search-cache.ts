import { validId, validViews, type YouTubeAPI, type YouTubeVideo } from './youtube.js';

const hour = 3_600_000;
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

async function read(cache: KVNamespace, key: string) {
  try {
    return await cache.get<unknown>(key, 'json');
  } catch {
    return null;
  }
}

async function write(cache: KVNamespace, key: string, value: unknown, expires: number) {
  const expirationTtl = Math.floor((expires - Date.now()) / 1000);
  if (expirationTtl < 60) return; // KV requires at least one minute.
  try {
    await cache.put(key, JSON.stringify(value), { expirationTtl });
  } catch {
    // A KV outage or a racing write should never hide live search results.
  }
}

export async function cachedSearch(api: YouTubeAPI, cache: KVNamespace, query: string, count: number) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(query));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const key = `youtube:v2:${hash}:${count}`;
  const cached = videosFrom(await read(cache, key), count);
  if (cached) return cached;

  // A slow failed request must not overwrite a concurrent complete result.
  // Keep the search snippets on a separate key and retry only the details.
  const partialKey = key + ':partial';
  const previous = await read(cache, partialKey);
  let snippets: YouTubeVideo[] | null = null;
  let expires = Date.now() + hour;
  if (previous && typeof previous === 'object' && 'expires' in previous && 'retryAt' in previous &&
      'videos' in previous && typeof previous.expires === 'number' && previous.expires > Date.now() &&
      previous.expires <= expires && typeof previous.retryAt === 'number' && previous.retryAt <= Date.now() + retryDelay) {
    snippets = videosFrom(previous.videos, count);
    if (snippets) {
      expires = previous.expires;
      if (previous.retryAt > Date.now()) return snippets;
    }
  }
  const videos = snippets ?? await api.searchSnippets(query, count);
  try {
    const complete = await api.withStatistics(videos);
    await write(cache, key, complete, expires);
    return complete;
  } catch {
    await write(cache, partialKey, { videos, expires, retryAt: Date.now() + retryDelay }, expires);
    return videos;
  }
}
