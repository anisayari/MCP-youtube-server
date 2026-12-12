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
  likeCount: number;
  replyCount?: number;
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

export class YouTubeAPI {
  constructor(private apiKey: string) {}

  private async list<T>(resource: string, params: Record<string, string>, timeout = 15000): Promise<T[]> {
    if (!this.apiKey) throw new Error('Missing configuration');
    const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
    url.search = new URLSearchParams({ ...params, key: this.apiKey }).toString();
    const response = await fetch(url.toString(), { redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      // Disabled comments are expected. Quota errors and unavailable APIs
      // must not be reported as a successful search with no results.
      if (resource === 'commentThreads' && response.status === 403) {
        const error = await response.json<{ error?: { errors?: { reason?: string }[] } }>();
        if (error.error?.errors?.some(item => item.reason === 'commentsDisabled')) return [];
      }
      throw new Error('YouTube request failed');
    }
    const data = await response.json<{ items?: T[]; error?: unknown }>();
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.error ||
        (data.items !== undefined && !Array.isArray(data.items))) throw new Error('Invalid YouTube response');
    return data.items ?? [];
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
    const videos = await this.searchSnippets(query, maxResults);
    return this.withStatistics(videos).catch(() => videos);
  }

  async searchSnippets(query: string, maxResults: number): Promise<YouTubeVideo[]> {
    const items = await this.list<{ id: { videoId: string }, snippet: Snippet }>('search', {
      part: 'snippet',
      q: requiredText(query, 'query'),
      type: 'video',
      order: 'viewCount',
      maxResults: String(resultCount(maxResults)),
    });
    if (items.length > maxResults) throw new Error('Invalid YouTube result count');
    return items.map(({ id, snippet }) => this.video(id.videoId, snippet));
  }

  async withStatistics(videos: YouTubeVideo[]): Promise<YouTubeVideo[]> {
    if (!videos.length) return videos;
    const extra = await this.list<VideoResource>('videos', {
      part: 'statistics,contentDetails',
      id: videos.map(video => video.videoId).join(','),
    }, 4000);
    const stats = new Map(extra.map(item => [item.id, item]));
    return videos.map(video => ({ ...video, ...this.metrics(stats.get(video.videoId)) }));
  }

  async getVideosById(videoIds: string[]): Promise<YouTubeVideo[]> {
    if (!Array.isArray(videoIds) || !videoIds.length || videoIds.length > 50 || !videoIds.every(validId)) {
      throw new InvalidInput('Provide 1 to 50 YouTube video IDs');
    }
    const ids = [...new Set(videoIds)];
    const items = await this.list<VideoResource>('videos', {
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
    if (!validId(videoId)) throw new InvalidInput('A YouTube video ID is required');
    const items = await this.list<CommentThread>('commentThreads', {
      part: 'snippet', videoId, maxResults: String(resultCount(maxResults, 100)),
      order: 'relevance', textFormat: 'plainText',
    });
    return items.map(({ snippet: thread }) => {
      const comment = thread.topLevelComment.snippet;
      return {
        text: comment.textDisplay,
        author: comment.authorDisplayName,
        publishedAt: comment.publishedAt,
        likeCount: comment.likeCount ?? 0,
        replyCount: thread.totalReplyCount ?? 0,
      };
    });
  }
}
