import type { QaPlan, RunRequest } from '../shared/contracts.js';
import { parsePlanJson } from './planner.js';

export interface AiPlanner {
  createPlan(request: RunRequest): Promise<QaPlan>;
}

export interface OpenAiCompatiblePlannerOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
}

export class OpenAiCompatiblePlanner implements AiPlanner {
  private readonly fetch: typeof globalThis.fetch;

  constructor(private readonly options: OpenAiCompatiblePlannerOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  async createPlan(request: RunRequest): Promise<QaPlan> {
    const response = await this.fetch(`${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.options.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: plannerSystemPrompt },
          {
            role: 'user',
            content: JSON.stringify({ targetUrl: request.url, testPurpose: request.purpose }),
          },
        ],
      }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
    });

    const payload = (await response.json()) as ChatCompletionResponse;
    if (!response.ok) {
      throw new Error(payload.error?.message ?? `AI planner request failed with HTTP ${response.status}`);
    }

    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new Error('AI planner returned an empty response.');

    const plan = parsePlanJson(content, request, 'ai');
    if (!plan) throw new Error('AI planner returned an invalid Qantra action plan.');
    return plan;
  }
}

export function createEnvironmentAiPlanner(
  environment: NodeJS.ProcessEnv = process.env,
): AiPlanner | null {
  const baseUrl = environment.QANTRA_AI_BASE_URL?.trim();
  const model = environment.QANTRA_AI_MODEL?.trim();
  if (!baseUrl || !model) return null;

  return new OpenAiCompatiblePlanner({
    baseUrl,
    model,
    ...(environment.QANTRA_AI_API_KEY ? { apiKey: environment.QANTRA_AI_API_KEY } : {}),
  });
}

const plannerSystemPrompt = `You are Qantra's senior web QA planner. Return only one JSON object.
Schema: {"title":string,"purpose":string,"expected":string,"actions":Action[]}.
Allowed actions:
- {"type":"goto","url"?:string,"description":string}
- {"type":"click","selector":string,"description":string}
- {"type":"fill","selector":string,"value":string,"description":string}
- {"type":"scroll","x"?:number,"y":number,"description":string}
- {"type":"assertVisible","selector":string,"description":string}
- {"type":"assertText","selector":string,"text":string,"description":string}
- {"type":"screenshot","name"?:string,"description":string}
Use resilient selectors that can reasonably be inferred from the user's goal. Never invent credentials or destructive actions. Include assertions that prove the expected result.`;
