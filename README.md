# YouTube MCP Server

A powerful Model Context Protocol (MCP) server that provides comprehensive YouTube functionality and AI-powered text processing tools, deployed as a Cloudflare Worker.

## 🚀 Live Server

The server is deployed at: https://youtube-mcp-server.anis-ayari-perso.workers.dev

## 📋 Features

- **YouTube Video Search**: Search and analyze YouTube videos with detailed metadata
- **Comment Analysis**: Analyze video comments for sentiment and insights
- **AI-Powered Text Tools**: Rewrite, summarize, expand, translate, and enhance text
- **SEO Optimization**: Extract keywords and tags from successful videos
- **Video Comparison**: Compare performance metrics across multiple videos
- **Script Generation**: Create complete YouTube video scripts
- **Caching**: KV-based caching for improved performance
- **MCP Protocol Support**: Full MCP protocol implementation
- **REST API**: Direct REST endpoints for easy integration
- **CORS Enabled**: Can be called from web browsers

## 🛠️ Available Tools (13 Total)

### YouTube Tools

#### 1. YouTube Video Search (`search_youtube_videos`)
Search YouTube videos with detailed metadata.

**Parameters:**
- `query` (string, required): Search query
- `maxResults` (number, optional): Integer from 1 to 50. Defaults to 20.
- `pageToken` (optional) requests one more page with the same query and page size.

Read the next token from `metadata.nextPageToken` over HTTP MCP, `_meta.nextPageToken` over stdio or the `X-YouTube-Next-Page-Token` REST header. URL-encode the token in REST requests. Stop when no token is returned. The server never fetches extra pages automatically.

**Returns:** Video ID, title, description, URL, thumbnails, view count, duration, channel info

#### 2. Analyze Video Comments (`analyze_video_comments`)
Analyze comments sentiment and themes for a video.

**Parameters:**
- `videoId` (string, required): YouTube video ID
- `maxComments` (number, optional): Page size from 1 to 100 (default 100)
- `pageToken` (optional) continues from `metadata.nextPageToken` on HTTP MCP.

`metadata.totalComments` counts top-level comments on this page. `commentsAnalyzed` counts those sent for analysis (first 50, up to 200 characters each, without author fields). Choose a page size of 50 or less to analyze every returned comment. Missing likes and reply counts are `null`, distinct from zero.

**Returns:** Sentiment analysis, recurring themes, viewer feedback insights

#### 3. Generate Video Script (`generate_video_script`)
Generate complete YouTube video scripts with hooks, content, and CTAs.

**Parameters:**
- `topic` (string, required): Video topic
- `duration` (string, optional): "short", "medium", "long" (default: "medium")
- `style` (string, optional): "educational", "entertainment", "tutorial", "vlog" (default: "educational")
- `targetAudience` (string, optional): Target audience description

**Returns:** Complete script with timestamps, visual suggestions, and engagement prompts

#### 4. Extract YouTube SEO (`extract_youtube_seo`)
Extract SEO keywords and tags from successful videos.

**Parameters:**
- `query` (string, required): Topic to analyze
- `competitors` (number, optional): Number of videos to analyze (default: 10)

**Returns:** Keywords, title formulas, tags, optimization techniques

#### 5. Compare Videos (`compare_videos`)
Compare performance metrics of multiple videos.

**Parameters:**
- `videoIds` (array, required): Supply 1 to 50 exact 11-character video IDs. Duplicates and unavailable videos are skipped. The remaining videos keep their original order.

**Returns:** Performance rankings, success factors, improvement recommendations

#### 6. Analyze Video Landscape (`analyze_video_landscape`)
Analyze existing videos and suggest unique content angles.

**Parameters:**
- `query` (string, required): Topic to analyze
- `maxVideos` (number, optional): Number of videos to analyze (default: 10)

**Returns:** Content gaps, unique video ideas, target audiences

### AI Text Tools

#### 7. OpenAI Completion (`openai_completion`)
Generate text using OpenAI models.

**Parameters:**
- `prompt` (string, required): Text prompt
- `model` (string, optional): OpenAI model (default: "gpt-4o-mini")
- `maxTokens` (number, optional): Maximum tokens (default: 1000)

#### 8. Rewrite Text (`rewrite_text`)
Rewrite text in different styles.

**Parameters:**
- `text` (string, required): Text to rewrite
- `style` (string, optional): "professional", "casual", "formal", "creative" (default: "professional")

#### 9. Summarize Text (`summarize_text`)
Create concise summaries.

**Parameters:**
- `text` (string, required): Text to summarize
- `length` (string, optional): "short", "medium", "long" (default: "medium")

#### 10. Expand Text (`expand_text`)
Expand text with additional details.

**Parameters:**
- `text` (string, required): Text to expand
- `targetLength` (string, optional): Target expansion (default: "double")

#### 11. Fix Grammar (`fix_grammar`)
Fix grammar, spelling, and punctuation.

**Parameters:**
- `text` (string, required): Text to fix

#### 12. Translate Text (`translate_text`)
Translate text to other languages.

**Parameters:**
- `text` (string, required): Text to translate
- `targetLanguage` (string, optional): Target language (default: "Spanish")

#### 13. Simplify Text (`simplify_text`)
Simplify text for easier reading.

**Parameters:**
- `text` (string, required): Text to simplify
- `readingLevel` (string, optional): "elementary", "high-school", "general" (default: "general")

## 📡 API Endpoints

### REST Endpoints

#### YouTube Search
```bash
GET /youtube/search?query=<search_term>&maxResults=<number>
```

#### OpenAI Completion
```bash
POST /openai/completion
Content-Type: application/json

{
  "prompt": "Your prompt here",
  "model": "gpt-4o-mini",
  "maxTokens": 1000
}
```

#### Text Enhancement Endpoints
```bash
POST /text/rewrite
POST /text/summarize
POST /text/expand
POST /text/fix-grammar
POST /text/translate
POST /text/simplify

Content-Type: application/json
{
  "text": "Your text here",
  // Additional parameters based on endpoint
}
```

### MCP Endpoint

#### List All Tools
```bash
POST /mcp
Content-Type: application/json

{
  "method": "tools/list"
}
```

#### Call a Tool
```bash
POST /mcp
Content-Type: application/json

{
  "method": "tools/call",
  "params": {
    "name": "tool_name",
    "arguments": {
      // tool-specific arguments
    }
  }
}
```

## 💻 Usage Examples

### Example 1: Analyze Video Performance
```javascript
// Search for videos
const searchResponse = await fetch('https://youtube-mcp-server.anis-ayari-perso.workers.dev/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    method: 'tools/call',
    params: {
      name: 'search_youtube_videos',
      arguments: { query: 'javascript tutorial', maxResults: 5 }
    }
  })
});

// Analyze comments from top video
const videoId = 'VIDEO_ID_HERE';
const commentsResponse = await fetch('https://youtube-mcp-server.anis-ayari-perso.workers.dev/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    method: 'tools/call',
    params: {
      name: 'analyze_video_comments',
      arguments: { videoId, maxComments: 100 }
    }
  })
});
```

### Example 2: Generate Optimized Content
```javascript
// Extract SEO insights
const seoResponse = await fetch('https://youtube-mcp-server.anis-ayari-perso.workers.dev/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    method: 'tools/call',
    params: {
      name: 'extract_youtube_seo',
      arguments: { query: 'web development', competitors: 10 }
    }
  })
});

// Generate script based on insights
const scriptResponse = await fetch('https://youtube-mcp-server.anis-ayari-perso.workers.dev/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    method: 'tools/call',
    params: {
      name: 'generate_video_script',
      arguments: {
        topic: 'Web Development for Beginners',
        duration: 'medium',
        style: 'tutorial',
        targetAudience: 'Complete beginners'
      }
    }
  })
});
```

### Example 3: Compare Competitor Videos
```javascript
const compareResponse = await fetch('https://youtube-mcp-server.anis-ayari-perso.workers.dev/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    method: 'tools/call',
    params: {
      name: 'compare_videos',
      arguments: {
        videoIds: ['VIDEO_ID_01', 'VIDEO_ID_02', 'VIDEO_ID_03']
      }
    }
  })
});
```

## 📝 Response Formats

### YouTube Search Response
```json
{
  "videoId": "dQw4w9WgXcQ",
  "title": "Video Title",
  "description": "Video description...",
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "thumbnail": {
    "default": "https://i.ytimg.com/vi/dQw4w9WgXcQ/default.jpg",
    "medium": "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
    "high": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"
  },
  "publishedAt": "2024-01-01T00:00:00Z",
  "channelTitle": "Channel Name",
  "viewCount": "1000000",
  "duration": "10:30",
  "captions": []
}
```

### MCP Tool Response
```json
{
  "content": [
    {
      "type": "text",
      "text": "Tool execution result..."
    }
  ],
  "metadata": {
    // Optional metadata specific to each tool
  }
}
```

## 🚀 Performance Features

- Cloudflare KV stores each search page for up to one hour. After 60 seconds, a new read can retry missing view counts without repeating the search or extending expiry. Counts still absent after a successful retry stay unknown until expiry.
- Each KV operation waits up to 500 ms. A timed-out KV write may still finish. Requests including body reads allow 15 seconds for YouTube and Firestore, 4 seconds for supplementary video statistics and 60 seconds for OpenAI. A timeout does not retry a completion or script creation. A script may already have been saved.
- **Concurrent Processing**: Multiple tools can be called in parallel
- **Optimized Responses**: Large responses are efficiently structured

## 🔧 Development

### Local Development
```bash
npm ci
npm run build
npm test
npm run dev
```

`npm run build` type-checks the Worker, stdio server and optional Firestore
example. The Vitest suite mocks every external request and uses synthetic data.
It needs no API keys. The Firestore example exports handlers only. Enabling
persistence requires authentication and per-document access checks.

Search and analysis endpoints share an optional one-hour KV cache. When
the statistics request fails or exceeds four seconds, the Worker returns the
search results immediately. A separate cache entry retains those snippets.
After a one-minute cooldown, the next request can retry only the details
without repeating the search or extending the original one-hour lifetime.
A cache miss may require a second KV read. Invalid records and unavailable
KV fall back to live data. The main YouTube request times out after 15 seconds.

SEO metadata includes `videosWithViewCounts`. Its `avgViewCount` uses only
valid counts, including genuine zeros. When no counts are available the
average is `null`. Comparisons and the example Firestore integration also
use `null` for unavailable counts. Invalid arguments produce HTTP 400.
Provider failures produce HTTP 502 without provider details or stack traces.

### Deploy to Cloudflare
```bash
npm run deploy
```

### Environment Variables
- `YOUTUBE_API_KEY`: YouTube Data API v3 key
- `OPENAI_API_KEY`: OpenAI API key
- `CACHE`: KV namespace binding (configured in wrangler.toml)

## 🔒 Security

- API keys stored as Cloudflare Worker secrets
- CORS enabled for browser access
- Configure authentication and rate limits on Cloudflare before exposing paid endpoints to the public.

## 📊 Use Cases

1. **Content Creators**: Research trends, analyze competition, generate scripts
2. **SEO Specialists**: Extract keywords, optimize titles and descriptions
3. **Market Researchers**: Analyze viewer sentiment and engagement
4. **Educators**: Create educational content with proper structure
5. **Marketers**: Compare campaign performance, identify content gaps

## 🤝 Contributing

Contributions welcome! Please open an issue or submit a pull request.

## 📄 License

MIT License

## 📧 Support

For issues and questions, please open an issue on [GitHub](https://github.com/anisayari/MCP-youtube-server).