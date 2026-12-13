import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { callOpenAI } from './openai.js';
import { YouTubeAPI } from './youtube.js';

const SearchVideosArgsSchema = z.object({
  query: z.string().describe('Search query for YouTube videos'),
  pageToken: z.string().optional(),
  maxResults: z.number().int().min(1).max(50).optional().default(20).describe('Maximum number of results to return'),
});

const OpenAIArgsSchema = z.object({
  prompt: z.string().describe('Prompt for OpenAI completion'),
  model: z.string().optional().default('gpt-4o-mini').describe('OpenAI model to use'),
  maxTokens: z.number().optional().default(1000).describe('Maximum tokens in response'),
});

export class YouTubeMCPServer {
  private server: Server;
  private youtubeAPI: YouTubeAPI;
  private openaiApiKey: string;

  constructor(youtubeApiKey: string, openaiApiKey: string) {
    this.server = new Server(
      {
        name: 'youtube-mcp-server',
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );
    
    this.youtubeAPI = new YouTubeAPI(youtubeApiKey);
    this.openaiApiKey = openaiApiKey;

    this.setupHandlers();
  }

  private setupHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'search_youtube_videos',
          description: 'Search YouTube videos and retrieve metadata',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Search query for YouTube videos',
              },
              pageToken: { type: 'string', description: 'Continuation token from the previous page' },
              maxResults: {
                type: 'integer',
                minimum: 1,
                maximum: 50,
                description: 'Maximum number of results to return',
                default: 20,
              },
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
              prompt: {
                type: 'string',
                description: 'Prompt for OpenAI completion',
              },
              model: {
                type: 'string',
                description: 'OpenAI model to use',
                default: 'gpt-4o-mini',
              },
              maxTokens: {
                type: 'number',
                description: 'Maximum tokens in response',
                default: 1000,
              },
            },
            required: ['prompt'],
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      switch (name) {
        case 'search_youtube_videos': {
          const validatedArgs = SearchVideosArgsSchema.parse(args);
          const { videos, nextPageToken } = await this.youtubeAPI.searchPage(
            validatedArgs.query,
            validatedArgs.maxResults,
            validatedArgs.pageToken,
          );

          return {
            ...(nextPageToken && { _meta: { nextPageToken } }),
            content: [
              {
                type: 'text',
                text: JSON.stringify(videos, null, 2),
              },
            ],
          };
        }

        case 'openai_completion': {
          const validatedArgs = OpenAIArgsSchema.parse(args);
          const response = await callOpenAI(
            this.openaiApiKey,
            validatedArgs.prompt,
            validatedArgs.model,
            validatedArgs.maxTokens
          );
          
          return {
            content: [
              {
                type: 'text',
                text: response,
              },
            ],
          };
        }

        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    });
  }

  async start() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }
}