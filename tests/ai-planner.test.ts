import { describe, expect, it, vi } from 'vitest';

import { createEnvironmentAiPlanner, OpenAiCompatiblePlanner } from '../src/core/ai-planner';

describe('OpenAI-compatible planner', () => {
  it('turns a model JSON response into a validated Qantra plan', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: '로그인 테스트',
                  purpose: '로그인 성공 확인',
                  expected: '대시보드가 표시된다.',
                  actions: [
                    { type: 'fill', selector: '#email', value: 'qa@example.com', description: '이메일 입력' },
                    { type: 'click', selector: 'button[type=submit]', description: '로그인 실행' },
                    { type: 'assertVisible', selector: '[data-testid=dashboard]', description: '대시보드 확인' },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const planner = new OpenAiCompatiblePlanner({
      baseUrl: 'http://localhost:11434/v1/',
      model: 'qa-model',
      fetch: fetchMock,
    });

    const plan = await planner.createPlan({ url: 'https://example.test/login', purpose: '로그인 테스트' });

    expect(plan.actions[0]).toMatchObject({ type: 'goto', url: 'https://example.test/login' });
    expect(plan.actions.at(-1)).toMatchObject({ type: 'assertVisible' });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:11434/v1/chat/completions',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('stays disabled until both endpoint and model are configured', () => {
    expect(createEnvironmentAiPlanner({})).toBeNull();
    expect(createEnvironmentAiPlanner({ QANTRA_AI_BASE_URL: 'http://localhost:11434/v1' })).toBeNull();
  });
});
