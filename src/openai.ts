import { withinDeadline } from './network.js';
import { InvalidInput, requiredText } from './validation.js';

export async function callOpenAI(
  apiKey: string,
  prompt: string,
  model = 'gpt-4o-mini',
  maxTokens = 1000,
): Promise<string> {
  if (!apiKey) throw new Error('Missing configuration');
  if (!Number.isInteger(maxTokens) || maxTokens < 1) {
    throw new InvalidInput('maxTokens must be a positive integer');
  }
  return withinDeadline(60_000, async signal => {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', signal, redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: requiredText(model, 'model'),
        messages: [{ role: 'user', content: requiredText(prompt, 'prompt') }],
        max_tokens: maxTokens,
      }),
    });
    if (!response.ok) throw new Error('Completion service failed');
    const data = await response.json<{ choices?: { message?: { content?: string } }[] }>();
    const result = data.choices?.[0]?.message?.content;
    if (typeof result !== 'string') throw new Error('Missing completion');
    return result;
  });
}
