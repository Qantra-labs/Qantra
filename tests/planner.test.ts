import { describe, expect, it } from 'vitest';

import { createPlan } from '../src/core/planner';

describe('createPlan', () => {
  it('builds a safe default plan from natural language purpose', () => {
    const plan = createPlan({ url: 'https://example.com/signup', purpose: '회원가입 테스트' });

    expect(plan.title).toBe('회원가입 테스트');
    expect(plan.actions[0]).toMatchObject({ type: 'goto', url: 'https://example.com/signup' });
    expect(plan.actions.some((action) => action.type === 'assertVisible')).toBe(true);
    expect(plan.actions.some((action) => action.type === 'fill')).toBe(false);
  });

  it('parses explicit JSON plans and prepends goto when missing', () => {
    const plan = createPlan({
      url: 'https://example.com/login',
      purpose: JSON.stringify({
        title: '로그인 실패 케이스',
        expected: '오류 메시지 표시',
        actions: [
          { type: 'fill', selector: '#email', value: 'qa@example.com', description: '이메일 입력' },
          { type: 'click', selector: 'button[type=submit]', description: '로그인 버튼 클릭' },
        ],
      }),
    });

    expect(plan.title).toBe('로그인 실패 케이스');
    expect(plan.expected).toBe('오류 메시지 표시');
    expect(plan.actions).toEqual([
      { type: 'goto', url: 'https://example.com/login', description: '테스트 대상 URL 이동' },
      { type: 'fill', selector: '#email', value: 'qa@example.com', description: '이메일 입력' },
      { type: 'click', selector: 'button[type=submit]', description: '로그인 버튼 클릭' },
    ]);
  });

  it('inserts authentication after goto only when credentials are provided', () => {
    const withoutCredentials = createPlan({ url: 'https://example.com/login', purpose: '로그인 테스트' });
    const withCredentials = createPlan({
      url: 'https://example.com/login',
      purpose: '로그인 테스트',
      credentials: { username: 'qa@example.com', password: 'secret-password' },
    });

    expect(withoutCredentials.actions.some((action) => action.type === 'authenticate')).toBe(false);
    expect(withCredentials.actions[0]).toMatchObject({ type: 'goto', url: 'https://example.com/login' });
    expect(withCredentials.actions[1]).toEqual({ type: 'authenticate', description: '서비스 계정으로 자동 로그인' });
    expect(JSON.stringify(withCredentials.actions)).not.toContain('qa@example.com');
    expect(JSON.stringify(withCredentials.actions)).not.toContain('secret-password');
  });

  it('keeps a JSON authenticate action credential-free and avoids duplicating it', () => {
    const plan = createPlan({
      url: 'https://example.com/login',
      purpose: JSON.stringify({
        title: '로그인',
        actions: [
          { type: 'goto', url: 'https://example.com/login', description: '이동' },
          { type: 'authenticate', description: '로그인' },
          { type: 'screenshot', name: 'after-login', description: '로그인 후 화면' },
        ],
      }),
      credentials: { username: 'qa@example.com', password: 'secret-password' },
    });

    expect(plan.actions.filter((action) => action.type === 'authenticate')).toHaveLength(1);
    expect(JSON.stringify(plan.actions)).not.toContain('qa@example.com');
    expect(JSON.stringify(plan.actions)).not.toContain('secret-password');
  });
});
