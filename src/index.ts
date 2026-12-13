import { callOpenAI } from './openai.js';
import { InvalidInput, requiredText } from './validation.js';
import { cachedSearchPage } from './search-cache.js';
import { YouTubeAPI, pageArgument, resultCount } from './youtube.js';

export interface Env {
  YOUTUBE_API_KEY: string;
  OPENAI_API_KEY: string;
  CACHE?: KVNamespace;
}

async function bodyOf(request: Request) {
  const data = await request.json<Record<string, any>>().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new InvalidInput('Expected a JSON object');
  }
  return data;
}

async function searchPage(env: Env, rawQuery: string, count = 20, token?: unknown) {
  const query = requiredText(rawQuery, 'query');
  resultCount(count);
  const pageToken = pageArgument(token);
  const api = new YouTubeAPI(env.YOUTUBE_API_KEY);
  return env.CACHE
    ? cachedSearchPage(api, env.CACHE, query, count, pageToken)
    : api.searchPage(query, count, pageToken);
}

async function search(env: Env, query: string, count: number) {
  return (await searchPage(env, query, count)).videos;
}

function viewsLabel(count: string | undefined) {
  return count === undefined ? 'views unavailable' : count + ' views';
}

function noVideos(headers: Record<string, string>) {
  return new Response(JSON.stringify({
    content: [{ type: 'text', text: 'No matching videos found.' }],
    metadata: { videosAnalyzed: 0 },
  }), { headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    const headers = {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    };

    try {
      if (url.pathname === '/youtube/search' && request.method === 'GET') {
        const rawCount = url.searchParams.get('maxResults');
        const count = rawCount === null ? 20 : /^\d+$/.test(rawCount) ? Number(rawCount) : NaN;
        const { videos, nextPageToken } = await searchPage(
          env, url.searchParams.get('query') ?? '', count, url.searchParams.get('pageToken') ?? undefined,
        );
        const pageHeaders = new Headers(headers);
        if (nextPageToken) {
          pageHeaders.set('X-YouTube-Next-Page-Token', nextPageToken);
          pageHeaders.set('Access-Control-Expose-Headers', 'X-YouTube-Next-Page-Token');
        }
        return new Response(JSON.stringify(videos), { headers: pageHeaders });
      }

      if (url.pathname === '/openai/completion' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { prompt, model = 'gpt-4o-mini', maxTokens = 1000 } = body;

        const completion = await callOpenAI(env.OPENAI_API_KEY, prompt, model, maxTokens);
        return new Response(JSON.stringify({ completion }), { headers });
      }

      // Text enhancement endpoints
      if (url.pathname === '/text/rewrite' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { text, style = 'professional' } = body;

        if (typeof text !== 'string' || !text.trim()) {
          return new Response(JSON.stringify({ error: 'Text is required' }), {
            status: 400,
            headers,
          });
        }

        const prompt = `Rewrite the following text in a ${style} style, maintaining the original meaning but improving clarity and flow:\n\n${text}`;
        const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1000);
        return new Response(JSON.stringify({ result }), { headers });
      }

      if (url.pathname === '/text/summarize' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { text, length = 'medium' } = body;

        if (typeof text !== 'string' || !text.trim()) {
          return new Response(JSON.stringify({ error: 'Text is required' }), {
            status: 400,
            headers,
          });
        }

        const lengthGuide = length === 'short' ? '2-3 sentences' : length === 'long' ? '2-3 paragraphs' : '1 paragraph';
        const prompt = `Summarize the following text in ${lengthGuide}, capturing the key points:\n\n${text}`;
        const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 500);
        return new Response(JSON.stringify({ result }), { headers });
      }

      if (url.pathname === '/text/expand' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { text, targetLength = 'double' } = body;

        if (typeof text !== 'string' || !text.trim()) {
          return new Response(JSON.stringify({ error: 'Text is required' }), {
            status: 400,
            headers,
          });
        }

        const prompt = `Expand the following text to approximately ${targetLength} its current length by adding relevant details, examples, and explanations while maintaining the core message:\n\n${text}`;
        const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 2000);
        return new Response(JSON.stringify({ result }), { headers });
      }

      if (url.pathname === '/text/fix-grammar' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { text } = body;

        if (typeof text !== 'string' || !text.trim()) {
          return new Response(JSON.stringify({ error: 'Text is required' }), {
            status: 400,
            headers,
          });
        }

        const prompt = `Fix all grammar, spelling, and punctuation errors in the following text. Return only the corrected text without explanations:\n\n${text}`;
        const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1000);
        return new Response(JSON.stringify({ result }), { headers });
      }

      if (url.pathname === '/text/translate' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { text, targetLanguage = 'Spanish' } = body;

        if (typeof text !== 'string' || !text.trim()) {
          return new Response(JSON.stringify({ error: 'Text is required' }), {
            status: 400,
            headers,
          });
        }

        const prompt = `Translate the following text to ${targetLanguage}. Maintain the tone and style of the original:\n\n${text}`;
        const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1500);
        return new Response(JSON.stringify({ result }), { headers });
      }

      if (url.pathname === '/text/simplify' && request.method === 'POST') {
        const body = await bodyOf(request);
        const { text, readingLevel = 'general' } = body;

        if (typeof text !== 'string' || !text.trim()) {
          return new Response(JSON.stringify({ error: 'Text is required' }), {
            status: 400,
            headers,
          });
        }

        const levelGuide = readingLevel === 'elementary' ? '5th grade' : readingLevel === 'high-school' ? 'high school' : 'general audience';
        const prompt = `Simplify the following text for a ${levelGuide} reading level. Use simpler words and shorter sentences while keeping the main ideas:\n\n${text}`;
        const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1000);
        return new Response(JSON.stringify({ result }), { headers });
      }

      if (url.pathname === '/mcp' && request.method === 'POST') {
        const body = await bodyOf(request);
        
        if (body.method === 'tools/list') {
          return new Response(JSON.stringify({
            tools: [
              {
                name: 'search_youtube_videos',
                description: 'Search YouTube videos and retrieve metadata',
                inputSchema: {
                  type: 'object',
                  properties: {
                    query: { type: 'string', description: 'Search query for YouTube videos' },
                    pageToken: { type: 'string', description: 'Continuation token from the previous page' },
                    maxResults: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum number of results', default: 20 },
                  },
                  required: ['query'],
                },
              },
              {
                name: 'openai_completion',
                description: 'Generate text completion using OpenAI',
                inputSchema: {
                  type: 'object',
                  properties: {
                    prompt: { type: 'string', description: 'Prompt for OpenAI completion' },
                    model: { type: 'string', description: 'OpenAI model to use', default: 'gpt-4o-mini' },
                    maxTokens: { type: 'number', description: 'Maximum tokens', default: 1000 },
                  },
                  required: ['prompt'],
                },
              },
              {
                name: 'rewrite_text',
                description: 'Rewrite text in a specific style',
                inputSchema: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Text to rewrite' },
                    style: { type: 'string', description: 'Style for rewriting', default: 'professional', enum: ['professional', 'casual', 'formal', 'creative'] },
                  },
                  required: ['text'],
                },
              },
              {
                name: 'summarize_text',
                description: 'Summarize text to a specific length',
                inputSchema: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Text to summarize' },
                    length: { type: 'string', description: 'Summary length', default: 'medium', enum: ['short', 'medium', 'long'] },
                  },
                  required: ['text'],
                },
              },
              {
                name: 'expand_text',
                description: 'Expand text with more details',
                inputSchema: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Text to expand' },
                    targetLength: { type: 'string', description: 'Target length', default: 'double' },
                  },
                  required: ['text'],
                },
              },
              {
                name: 'fix_grammar',
                description: 'Fix grammar and spelling errors',
                inputSchema: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Text to fix' },
                  },
                  required: ['text'],
                },
              },
              {
                name: 'translate_text',
                description: 'Translate text to another language',
                inputSchema: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Text to translate' },
                    targetLanguage: { type: 'string', description: 'Target language', default: 'Spanish' },
                  },
                  required: ['text'],
                },
              },
              {
                name: 'simplify_text',
                description: 'Simplify text for easier reading',
                inputSchema: {
                  type: 'object',
                  properties: {
                    text: { type: 'string', description: 'Text to simplify' },
                    readingLevel: { type: 'string', description: 'Target reading level', default: 'general', enum: ['elementary', 'high-school', 'general'] },
                  },
                  required: ['text'],
                },
              },
              {
                name: 'analyze_video_landscape',
                description: 'Analyze existing videos on a topic and suggest unique angles for new content',
                inputSchema: {
                  type: 'object',
                  properties: {
                    query: { type: 'string', description: 'Topic to analyze' },
                    maxVideos: { type: 'number', description: 'Number of videos to analyze', default: 10 },
                  },
                  required: ['query'],
                },
              },
              {
                name: 'analyze_video_comments',
                description: 'Analyze comments sentiment and themes for a video',
                inputSchema: {
                  type: 'object',
                  properties: {
                    videoId: { type: 'string', description: 'YouTube video ID' },
                    pageToken: { type: 'string', description: 'Continuation token from the previous comment page' },
                    maxComments: { type: 'integer', minimum: 1, maximum: 100, description: 'Page size. The first 50 comments are analyzed.', default: 100 },
                  },
                  required: ['videoId'],
                },
              },
              {
                name: 'generate_video_script',
                description: 'Generate a complete YouTube video script with hooks, content, and CTAs',
                inputSchema: {
                  type: 'object',
                  properties: {
                    topic: { type: 'string', description: 'Video topic' },
                    duration: { type: 'string', description: 'Target duration', enum: ['short', 'medium', 'long'], default: 'medium' },
                    style: { type: 'string', description: 'Video style', enum: ['educational', 'entertainment', 'tutorial', 'vlog'], default: 'educational' },
                    targetAudience: { type: 'string', description: 'Target audience' },
                  },
                  required: ['topic'],
                },
              },
              {
                name: 'extract_youtube_seo',
                description: 'Extract SEO keywords and tags from successful videos',
                inputSchema: {
                  type: 'object',
                  properties: {
                    query: { type: 'string', description: 'Topic to analyze for SEO' },
                    competitors: { type: 'number', description: 'Number of competitor videos to analyze', default: 10 },
                  },
                  required: ['query'],
                },
              },
              {
                name: 'compare_videos',
                description: 'Compare performance metrics of multiple videos',
                inputSchema: {
                  type: 'object',
                  properties: {
                    videoIds: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', pattern: '^[a-zA-Z0-9_-]{11}$' }, description: 'Video IDs to compare' },
                  },
                  required: ['videoIds'],
                },
              },
            ],
          }), { headers });
        }

        if (body.method === 'tools/call') {
          const { name, arguments: args } = body.params ?? {};
          if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) {
            throw new InvalidInput('Expected a tool name and arguments');
          }
          if (['rewrite_text', 'summarize_text', 'expand_text', 'fix_grammar',
               'translate_text', 'simplify_text'].includes(name)) {
            requiredText(args.text, 'text');
          }

          if (name === 'search_youtube_videos') {
            const { videos, nextPageToken } = await searchPage(env, args.query, args.maxResults, args.pageToken);
            return new Response(JSON.stringify({
              ...(nextPageToken && { metadata: { nextPageToken } }),
              content: [{ type: 'text', text: JSON.stringify(videos, null, 2) }],
            }), { headers });
          }

          if (name === 'openai_completion') {
            const completion = await callOpenAI(env.OPENAI_API_KEY, args.prompt, args.model, args.maxTokens);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: completion }],
            }), { headers });
          }

          if (name === 'rewrite_text') {
            const prompt = `Rewrite the following text in a ${args.style || 'professional'} style, maintaining the original meaning but improving clarity and flow:\n\n${args.text}`;
            const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1000);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: result }],
            }), { headers });
          }

          if (name === 'summarize_text') {
            const length = args.length || 'medium';
            const lengthGuide = length === 'short' ? '2-3 sentences' : length === 'long' ? '2-3 paragraphs' : '1 paragraph';
            const prompt = `Summarize the following text in ${lengthGuide}, capturing the key points:\n\n${args.text}`;
            const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 500);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: result }],
            }), { headers });
          }

          if (name === 'expand_text') {
            const prompt = `Expand the following text to approximately ${args.targetLength || 'double'} its current length by adding relevant details, examples, and explanations while maintaining the core message:\n\n${args.text}`;
            const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 2000);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: result }],
            }), { headers });
          }

          if (name === 'fix_grammar') {
            const prompt = `Fix all grammar, spelling, and punctuation errors in the following text. Return only the corrected text without explanations:\n\n${args.text}`;
            const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1000);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: result }],
            }), { headers });
          }

          if (name === 'translate_text') {
            const prompt = `Translate the following text to ${args.targetLanguage || 'Spanish'}. Maintain the tone and style of the original:\n\n${args.text}`;
            const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1500);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: result }],
            }), { headers });
          }

          if (name === 'simplify_text') {
            const level = args.readingLevel || 'general';
            const levelGuide = level === 'elementary' ? '5th grade' : level === 'high-school' ? 'high school' : 'general audience';
            const prompt = `Simplify the following text for a ${levelGuide} reading level. Use simpler words and shorter sentences while keeping the main ideas:\n\n${args.text}`;
            const result = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1000);
            return new Response(JSON.stringify({
              content: [{ type: 'text', text: result }],
            }), { headers });
          }

          if (name === 'analyze_video_landscape') {
            const videos = await search(env, args.query, args.maxVideos ?? 10);
            if (!videos.length) return noVideos(headers);
            
            // Create analysis prompt with video data
            const videoSummary = videos.map(v => ({
              title: v.title,
              channelTitle: v.channelTitle,
              viewCount: v.viewCount ?? null,
              publishedAt: v.publishedAt,
              duration: v.duration,
              description: v.description.substring(0, 200) + '...',
              url: v.url,
              thumbnail: v.thumbnail.medium
            }));
            
            const prompt = `Analyze these existing YouTube videos about "${args.query}" and suggest unique angles for new content.

Existing videos:
${JSON.stringify(videoSummary, null, 2)}

Based on this analysis, please provide:
1. Common themes and approaches in existing videos
2. Gaps or underserved aspects of the topic
3. 5 unique video ideas that would stand out
4. Recommended video length and style for each idea
5. Target audience for each suggestion

Format your response with clear sections and include specific details about how each suggestion differs from existing content.`;

            const analysis = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 2000);
            
            return new Response(JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: `# Video Landscape Analysis for: ${args.query}\n\n## Analyzed ${videos.length} existing videos\n\n${analysis}\n\n## Existing Videos Analyzed:\n${videos.map(v => `- [${v.title}](${v.url}) - ${v.channelTitle} (${viewsLabel(v.viewCount)})`).join('\n')}`
                }
              ],
              metadata: {
                videosAnalyzed: videos.length,
                videos: videoSummary
              }
            }), { headers });
          }

          if (name === 'analyze_video_comments') {
            const youtubeAPI = new YouTubeAPI(env.YOUTUBE_API_KEY);
            const { comments, nextPageToken } = await youtubeAPI.commentPage(
              args.videoId, args.maxComments ?? 100, args.pageToken,
            );
            
            if (comments.length === 0) {
              return new Response(JSON.stringify({
                metadata: { totalComments: 0, commentsAnalyzed: 0, topComments: [], nextPageToken },
                content: [{ type: 'text', text: 'No comments found for this video or comments are disabled.' }],
              }), { headers });
            }
            
            const commentSummary = comments.slice(0, 50).map(c => ({
              text: c.text.substring(0, 200),
              likes: c.likeCount,
              replies: c.replyCount,
            }));
            
            const prompt = `Analyze these YouTube comments to identify sentiment, themes, and viewer feedback.

Comments (showing most relevant):
${JSON.stringify(commentSummary, null, 2)}

Please provide:
1. Overall sentiment analysis (positive/negative/neutral breakdown)
2. Top 5 recurring themes or topics mentioned
3. Main complaints or issues raised by viewers
4. Most praised aspects of the video
5. Suggestions for improvement based on viewer feedback
6. Engagement insights (what drives most discussion)

Format your response with clear sections and actionable insights.`;

            const analysis = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1500);
            
            return new Response(JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: `# Comment Analysis for Video: ${args.videoId}\n\n## Analyzed ${commentSummary.length} comments\n\n${analysis}`
                }
              ],
              metadata: {
                totalComments: comments.length,
                commentsAnalyzed: commentSummary.length,
                nextPageToken,
                topComments: comments.slice(0, 5)
              }
            }), { headers });
          }

          if (name === 'generate_video_script') {
            requiredText(args.topic, 'topic');
            const duration = args.duration ?? 'medium';
            if (duration !== 'short' && duration !== 'medium' && duration !== 'long') {
              throw new InvalidInput('Invalid duration');
            }
            const durationMap: Record<string, string> = {
              'short': '60-90 seconds (YouTube Shorts)',
              'medium': '5-10 minutes',
              'long': '15-20 minutes'
            };
            
            const prompt = `Generate a complete YouTube video script for the following:

Topic: ${args.topic}
Duration: ${durationMap[duration]}
Style: ${args.style || 'educational'}
Target Audience: ${args.targetAudience || 'General audience'}

Please include:
1. Hook (first 5-10 seconds to grab attention)
2. Introduction (brief overview of what will be covered)
3. Main content (organized into clear sections)
4. Transitions between sections
5. Call-to-action (subscribe, like, comment prompts)
6. Outro (summary and next video teaser)

Additional requirements:
- Include timestamps for each section
- Add visual/B-roll suggestions in [brackets]
- Include engagement prompts throughout
- Make it conversational and engaging
- Include relevant examples and analogies

Format the script with clear sections and speaking notes.`;

            const script = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 2500);
            
            return new Response(JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: `# YouTube Video Script: ${args.topic}\n\n**Duration:** ${durationMap[duration]}\n**Style:** ${args.style || 'educational'}\n**Target Audience:** ${args.targetAudience || 'General audience'}\n\n${script}`
                }
              ]
            }), { headers });
          }

          if (name === 'extract_youtube_seo') {
            const videos = await search(env, args.query, args.competitors ?? 10);
            if (!videos.length) return noVideos(headers);
            
            const videoData = videos.map(v => ({
              title: v.title,
              description: v.description.substring(0, 500),
              viewCount: v.viewCount ?? null,
              channelTitle: v.channelTitle
            }));
            
            const prompt = `Analyze these successful YouTube videos about "${args.query}" to extract SEO insights.

Videos:
${JSON.stringify(videoData, null, 2)}

Please provide:
1. Top 15-20 keywords that appear frequently in titles
2. Common title formulas and patterns
3. Description optimization techniques used
4. Recommended tags (20-30 tags)
5. Best performing title structures
6. Thumbnail text suggestions
7. SEO score factors that seem to drive views

Format as actionable SEO recommendations with specific examples.`;

            const seoAnalysis = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 2000);
            const counts = videos.flatMap(video => video.viewCount === undefined ? [] : [Number(video.viewCount)]);
            
            return new Response(JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: `# YouTube SEO Analysis: ${args.query}\n\n## Analyzed ${videos.length} top-performing videos\n\n${seoAnalysis}`
                }
              ],
              metadata: {
                videosAnalyzed: videos.length,
                videosWithViewCounts: counts.length,
                avgViewCount: counts.length ? Math.round(counts.reduce((sum, value) => sum + value, 0) / counts.length) : null
              }
            }), { headers });
          }

          if (name === 'compare_videos') {
            const youtubeAPI = new YouTubeAPI(env.YOUTUBE_API_KEY);
            const videoData = await youtubeAPI.getVideosById(args.videoIds);

            if (videoData.length === 0) {
              return new Response(JSON.stringify({
                content: [{ type: 'text', text: 'No valid videos found for comparison.' }],
              }), { headers });
            }
            
            const comparisonData = videoData.map(v => ({
              videoId: v.videoId,
              title: v.title,
              channelTitle: v.channelTitle,
              viewCount: v.viewCount === undefined ? null : Number(v.viewCount),
              publishedAt: v.publishedAt,
              duration: v.duration,
              url: v.url
            }));
            
            const prompt = `Compare these YouTube videos and provide performance insights. Skip metrics with null values. Never infer missing view counts.

Videos:
${JSON.stringify(comparisonData, null, 2)}

Please analyze:
1. View count comparison and performance ranking
2. Title effectiveness comparison
3. Publishing timing analysis
4. Duration optimization insights
5. Channel size impact on views
6. Key success factors for top performer
7. Recommendations for underperforming videos

Provide specific, actionable insights for content creators.`;

            const comparison = await callOpenAI(env.OPENAI_API_KEY, prompt, 'gpt-4o-mini', 1500);
            
            return new Response(JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: `# Video Performance Comparison\n\n## Comparing ${videoData.length} videos\n\n${comparison}\n\n## Videos Analyzed:\n${videoData.map(v => `- [${v.title}](${v.url}) - ${viewsLabel(v.viewCount)}`).join('\n')}`
                }
              ],
              metadata: {
                videosCompared: videoData.length,
                videos: comparisonData
              }
            }), { headers });
          }

          return new Response(JSON.stringify({ error: `Unknown tool: ${name}` }), {
            status: 400,
            headers,
          });
        }
      }

      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers,
      });
    } catch (error) {
      // Upstream errors can include credentials, user prompts or stack traces.
      const badRequest = error instanceof InvalidInput;
      return new Response(JSON.stringify({
        error: badRequest ? error.message : 'Upstream service unavailable',
      }), {
        status: badRequest ? 400 : 502,
        headers,
      });
    }
  },
};
