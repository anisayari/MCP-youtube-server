import { withinDeadline } from './network.js';
import { InvalidInput, requiredText } from './validation.js';

export interface YouTubeVideo {
  videoId: string;
  title: string;
  description: string;
  url: string;
  thumbnail: {
    default: string;
    medium: string;
    high: string;
  };
  publishedAt: string;
  channelTitle: string;
  viewCount?: string;
  duration?: string;
  captions: Caption[];
}

export interface Caption {
  language: string;
  text: string;
}

export interface YouTubeComment {
  text: string;
  author: string;
  publishedAt: string;
  likeCount: number | null;
  replyCount: number | null;
}

type Snippet = {
  title: string;
  description?: string;
  thumbnails?: Record<string, { url: string }>;
  publishedAt: string;
  channelTitle: string;
};

type VideoResource = {
  id: string;
  snippet?: Snippet;
  statistics?: { viewCount?: string };
  contentDetails?: { duration?: string };
};

type CommentThread = {
  snippet: {
    totalReplyCount?: number;
    topLevelComment: {
      snippet: {
        textDisplay: string;
        authorDisplayName: string;
        publishedAt: string;
        likeCount?: number;
      };
    };
  };
};

export function resultCount(count: number, limit = 50): number {
  if (!Number.isInteger(count) || count < 1 || count > limit) {
    throw new InvalidInput(`Result count must be an integer between 1 and ${limit}`);
  }
  return count;
}

export function validId(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

export function validViews(value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
}

export interface SearchPage {
  videos: YouTubeVideo[];
  nextPageToken?: string;
}

export function validPageToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._~+/=-]{1,2048}$/.test(value);
}

export function pageArgument(value: unknown): string | undefined {
  if (value === undefined || validPageToken(value)) return value;
  throw new InvalidInput('Invalid page token');
}

function counter(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export class YouTubeAPI {
  constructor(private apiKey: string) {}

  private async list<T>(resource: string, params: Record<string, string>, timeout = 15000) {
    if (!this.apiKey) throw new Error('Missing configuration');
    const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
    url.search = new URLSearchParams({ ...params, key: this.apiKey }).toString();
    return withinDeadline(timeout, async signal => {
      const response = await fetch(url.toString(), { redirect: 'error', signal });
      if (!response.ok) {
        // Disabled comments are expected. Quota errors and unavailable APIs
        // must not be reported as a successful search with no results.
        if (resource === 'commentThreads' && response.status === 403) {
          const error = await response.json<{ error?: { errors?: { reason?: string }[] } }>();
          if (error.error?.errors?.some(item => item.reason === 'commentsDisabled')) return { items: [] as T[], nextPageToken: undefined };
        }
        throw new Error('YouTube request failed');
      }
      const data = await response.json<{ items?: T[]; nextPageToken?: unknown; error?: unknown }>();
      if (!data || typeof data !== 'object' || Array.isArray(data) || data.error ||
          (data.items !== undefined && !Array.isArray(data.items))) throw new Error('Invalid YouTube response');
      const nextPageToken = validPageToken(data.nextPageToken) && data.nextPageToken !== params.pageToken
        ? data.nextPageToken : undefined;
      return { items: data.items ?? [], nextPageToken };
    });
  }

  private video(id: string, snippet: Snippet, stats?: VideoResource): YouTubeVideo {
    if (!validId(id) || typeof snippet?.title !== 'string' || typeof snippet.channelTitle !== 'string' ||
        typeof snippet.publishedAt !== 'string' || (snippet.description !== undefined && typeof snippet.description !== 'string')) {
      throw new Error('Invalid YouTube video');
    }
    const images = snippet.thumbnails;
    const fallback = images?.default?.url ?? images?.medium?.url ?? images?.high?.url ?? '';
    return {
      videoId: id,
      title: snippet.title,
      description: snippet.description ?? '',
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: {
        default: images?.default?.url ?? fallback,
        medium: images?.medium?.url ?? fallback,
        high: images?.high?.url ?? fallback,
      },
      publishedAt: snippet.publishedAt,
      channelTitle: snippet.channelTitle,
      ...this.metrics(stats),
      captions: [],
    };
  }

  private metrics(stats?: VideoResource) {
    const views = stats?.statistics?.viewCount;
    const duration = stats?.contentDetails?.duration;
    return {
      viewCount: validViews(views) ? views : undefined,
      duration: typeof duration === 'string' ? this.parseDuration(duration) : '',
    };
  }

  async searchVideos(query: string, maxResults = 20): Promise<YouTubeVideo[]> {
    return (await this.searchPage(query, maxResults)).videos;
  }

  async searchPage(query: string, count: number, pageToken?: string): Promise<SearchPage> {
    const page = await this.snippetPage(query, count, pageToken);
    const videos = await this.withStatistics(page.videos).catch(() => page.videos);
    return { ...page, videos };
  }

  async searchSnippets(query: string, maxResults: number): Promise<YouTubeVideo[]> {
    return (await this.snippetPage(query, maxResults)).videos;
  }

  async snippetPage(query: string, maxResults: number, token?: string): Promise<SearchPage> {
    const pageToken = pageArgument(token);
    const { items, nextPageToken } = await this.list<{ id: { videoId: string }, snippet: Snippet }>('search', {
      part: 'snippet',
      q: requiredText(query, 'query'),
      type: 'video',
      order: 'viewCount',
      maxResults: String(resultCount(maxResults)),
      ...(pageToken && { pageToken }),
    });
    if (items.length > maxResults) throw new Error('Invalid YouTube result count');
    return { videos: items.map(({ id, snippet }) => this.video(id.videoId, snippet)), nextPageToken };
  }

  async withStatistics(videos: YouTubeVideo[], missingOnly = false): Promise<YouTubeVideo[]> {
    const requested = missingOnly ? videos.filter(video => video.viewCount === undefined) : videos;
    if (!requested.length) return videos;
    const { items: extra } = await this.list<VideoResource>('videos', {
      part: 'statistics,contentDetails',
      id: requested.map(video => video.videoId).join(','),
    }, 4000);
    const stats = new Map(extra.map(item => [item.id, item]));
    return videos.map(video => {
      if (missingOnly && video.viewCount !== undefined) return video;
      const metrics = this.metrics(stats.get(video.videoId));
      return { ...video, viewCount: metrics.viewCount, duration: metrics.duration || video.duration };
    });
  }

  async getVideosById(videoIds: string[]): Promise<YouTubeVideo[]> {
    if (!Array.isArray(videoIds) || !videoIds.length || videoIds.length > 50 || !videoIds.every(validId)) {
      throw new InvalidInput('Provide 1 to 50 YouTube video IDs');
    }
    const ids = [...new Set(videoIds)];
    const { items } = await this.list<VideoResource>('videos', {
      part: 'snippet,statistics,contentDetails',
      id: ids.join(','),
    });
    const details = new Map(items.map(item => [item.id, item]));
    return ids.flatMap(id => {
      const row = details.get(id);
      return row?.snippet ? [this.video(id, row.snippet, row)] : [];
    });
  }

  private parseDuration(duration: string): string {
    const match = duration.match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
    if (!match) return '';
    const hours = Number(match[1] || 0) * 24 + Number(match[2] || 0);
    const minutes = Number(match[3] || 0);
    const seconds = (match[4] || '0').padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
  }

  async fetchVideoComments(videoId: string, maxResults = 100): Promise<YouTubeComment[]> {
    return (await this.commentPage(videoId, maxResults)).comments;
  }

  async commentPage(videoId: string, maxResults: number, token?: string) {
    const pageToken = pageArgument(token);
    if (!validId(videoId)) throw new InvalidInput('A YouTube video ID is required');
    const { items, nextPageToken } = await this.list<CommentThread>('commentThreads', {
      part: 'snippet', videoId, maxResults: String(resultCount(maxResults, 100)),
      order: 'relevance', textFormat: 'plainText', ...(pageToken && { pageToken }),
    });
    if (items.length > maxResults) throw new Error('Invalid YouTube result count');
    const comments = items.map(({ snippet: thread }) => {
      const comment = thread.topLevelComment.snippet;
      if (typeof comment.textDisplay !== 'string' || typeof comment.authorDisplayName !== 'string' ||
          typeof comment.publishedAt !== 'string') throw new Error('Invalid YouTube comment');
      return {
        text: comment.textDisplay,
        author: comment.authorDisplayName,
        publishedAt: comment.publishedAt,
        likeCount: counter(comment.likeCount),
        replyCount: counter(thread.totalReplyCount),
      };
    });
    return { comments, nextPageToken };
  }
}
