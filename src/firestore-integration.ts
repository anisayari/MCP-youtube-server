import { callOpenAI } from './openai.js';
import { withinDeadline } from './network.js';
import { requiredText } from './validation.js';
import { YouTubeAPI } from './youtube.js';

export interface Env {
  YOUTUBE_API_KEY: string;
  OPENAI_API_KEY: string;
  CACHE: KVNamespace;
  FIRESTORE_API_KEY: string;
  FIRESTORE_PROJECT_ID: string;
}

// Interface pour les données du script
interface ScriptData {
  title: string;
  prompt: string;
  createdAt: string;
  sessionId: string;
  
  // Processus de réflexion de l'agent
  agentThinking: AgentThinkingStep[];
  
  // Sources YouTube
  youtubeSources: YouTubeSource[];
  
  // SEO et insights
  seoData: { analysis: string };
  
  // Script final
  storylineStructure: Record<string, string>;
  script: ScriptSection[];
  
  // Métriques
  performance?: Record<string, number>;
}

interface AgentThinkingStep {
  step: number;
  timestamp: string;
  phase: string;
  action: string;
  reasoning: string;
  results: any;
}

interface YouTubeSource {
  videoId: string;
  title: string;
  url: string;
  thumbnail: string;
  views: string | null;
  channel: string;
  keyInsights: string[];
}

interface ScriptSection {
  time: string;
  section: string;
  content: string;
  visualSuggestions?: string[];
  engagementHook?: string;
}

class MissingScript extends Error {}

// Classe pour gérer Firestore
class FirestoreClient {
  private baseUrl: string;
  
  constructor(private projectId: string, private apiKey: string) {
    this.baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  }
  
  async saveScript(data: ScriptData): Promise<string> {
    return withinDeadline(15_000, async signal => {
      const response = await fetch(`${this.baseUrl}/scripts?key=${this.apiKey}`, {
        method: 'POST', signal, redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: this.convertToFirestoreFormat(data) }),
      });
      if (!response.ok) throw new Error('Firestore unavailable');
      const result = await response.json<{ name?: string }>();
      const scriptId = result.name?.split('/').pop();
      if (!scriptId) throw new Error('Missing document ID');
      return scriptId;
    });
  }
  
  async getScript(scriptId: string): Promise<ScriptData> {
    return withinDeadline(15_000, async signal => {
      const response = await fetch(
        `${this.baseUrl}/scripts/${scriptId}?key=${this.apiKey}`, { signal, redirect: 'error' },
      );
      if (response.status === 403 || response.status === 404) throw new MissingScript();
      if (!response.ok) throw new Error('Firestore unavailable');
      const doc = await response.json<{ fields: Record<string, unknown> }>();
      return this.convertFromFirestoreFormat(doc.fields);
    });
  }
  
  private convertToFirestoreFormat(data: any): any {
    // Convertir les données JS en format Firestore
    const convert = (value: any): any => {
      if (value === null) return { nullValue: null };
      if (typeof value === 'string') return { stringValue: value };
      if (typeof value === 'number') {
        return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
      }
      if (typeof value === 'boolean') return { booleanValue: value };
      if (Array.isArray(value)) {
        return { arrayValue: { values: value.map(convert) } };
      }
      if (typeof value === 'object') {
        return {
          mapValue: {
            fields: Object.entries(value).reduce((acc, [k, v]) => ({
              ...acc,
              [k]: convert(v)
            }), {})
          }
        };
      }
      return { stringValue: String(value) };
    };
    
    return Object.entries(data).reduce((acc, [key, value]) => ({
      ...acc,
      [key]: convert(value)
    }), {});
  }
  
  private convertFromFirestoreFormat(fields: any): any {
    // Convertir le format Firestore en données JS
    const convert = (field: any): any => {
      if ('stringValue' in field) return field.stringValue;
      if ('integerValue' in field) return Number(field.integerValue);
      if ('doubleValue' in field) return field.doubleValue;
      if ('booleanValue' in field) return field.booleanValue;
      if ('nullValue' in field) return null;
      if ('arrayValue' in field) {
        return field.arrayValue.values?.map(convert) || [];
      }
      if ('mapValue' in field) {
        return Object.entries(field.mapValue.fields || {}).reduce(
          (acc, [k, v]) => ({ ...acc, [k]: convert(v) }),
          {}
        );
      }
      return null;
    };
    
    return Object.entries(fields).reduce((acc, [key, value]) => ({
      ...acc,
      [key]: convert(value)
    }), {});
  }
}

// Ajouter les nouveaux endpoints dans index.ts
export async function handleScriptGeneration(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ prompt?: string; sessionId?: string }>();
  const prompt = requiredText(body.prompt, 'prompt');
  const sessionId = requiredText(body.sessionId, 'sessionId');
  
  const youtubeAPI = new YouTubeAPI(env.YOUTUBE_API_KEY);
  const firestore = new FirestoreClient(env.FIRESTORE_PROJECT_ID, env.FIRESTORE_API_KEY);
  
  // Collecter toutes les données du processus
  const agentThinking: AgentThinkingStep[] = [];
  
  // Étape 1: Recherche YouTube
  const searchResults = await youtubeAPI.searchVideos(prompt, 10);
  agentThinking.push({
    step: 1,
    timestamp: new Date().toISOString(),
    phase: 'Recherche YouTube',
    action: 'search_youtube_videos',
    reasoning: `Je recherche des vidéos existantes sur "${prompt}" pour comprendre le paysage actuel du contenu...`,
    results: {
      videosFound: searchResults.length,
      topVideo: searchResults[0] ? {
        title: searchResults[0].title,
        views: searchResults[0].viewCount ?? null,
        channel: searchResults[0].channelTitle
      } : null
    }
  });
  
  // Étape 2: Extraction SEO
  const seoPrompt = `Extract SEO keywords and tags from these videos: ${JSON.stringify(searchResults.slice(0, 5))}`;
  const seoResponse = await callOpenAI(env.OPENAI_API_KEY, seoPrompt, 'gpt-4o-mini', 500);
  
  agentThinking.push({
    step: 2,
    timestamp: new Date().toISOString(),
    phase: 'Analyse SEO',
    action: 'extract_youtube_seo',
    reasoning: 'J\'extrais les mots-clés et tags performants des vidéos populaires...',
    results: { analysis: seoResponse }
  });

  // Étape 3: Génération du script
  const scriptPrompt = `Generate a YouTube video script about "${prompt}" based on these insights: ${JSON.stringify(agentThinking)}`;
  const scriptResponse = await callOpenAI(env.OPENAI_API_KEY, scriptPrompt, 'gpt-4o-mini', 2000);
  
  // Construire l'objet de données complet
  const scriptData: ScriptData = {
    title: `Comprehensive Guide: ${prompt}`,
    prompt,
    createdAt: new Date().toISOString(),
    sessionId,
    
    agentThinking,
    
    youtubeSources: searchResults.slice(0, 5).map(video => ({
      videoId: video.videoId,
      title: video.title,
      url: video.url,
      thumbnail: video.thumbnail.medium,
      views: video.viewCount ?? null,
      channel: video.channelTitle,
      keyInsights: [] // À extraire avec analyse plus poussée
    })),
    
    seoData: { analysis: seoResponse },
    storylineStructure: {},
    script: [{ time: '', section: 'Script', content: scriptResponse }]
  };

  // Sauvegarder dans Firestore
  const scriptId = await firestore.saveScript(scriptData);
  
  // Retourner seulement l'ID (pas toutes les données!)
  return new Response(JSON.stringify({
    success: true,
    scriptId,
    redirectUrl: `/doc?id=${scriptId}`
  }), {
    headers: { 'Content-Type': 'application/json' }
  });
}

// Endpoint pour récupérer un script
export async function handleGetScript(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const scriptId = url.pathname.split('/').pop();
  
  if (!scriptId) {
    return new Response(JSON.stringify({ error: 'Script ID required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  const firestore = new FirestoreClient(env.FIRESTORE_PROJECT_ID, env.FIRESTORE_API_KEY);
  
  try {
    const scriptData = await firestore.getScript(scriptId);
    
    return new Response(JSON.stringify(scriptData), {
      headers: { 
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store'
      }
    });
  } catch (error) {
    const missing = error instanceof MissingScript;
    return new Response(JSON.stringify({ error: missing ? 'Script not found' : 'Upstream service unavailable' }), {
      status: missing ? 404 : 502,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
    });
  }
}
