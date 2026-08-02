import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type {
  AutomationLocator,
  AutomationPage,
  BrowserSession,
  ConsoleLike,
  RequestLike,
  ResponseLike,
} from '../src/core/automation';
import { executePlan } from '../src/core/automation';
import type { QaPlan, RunRequest } from '../src/shared/contracts';

class FakePage implements AutomationPage {
  readonly calls: string[] = [];
  readonly listeners = new Map<string, ((value: unknown) => void)[]>();
  readonly boundingBoxes = new Map<string, { x: number; y: number; width: number; height: number }>();
  afterScreenshot?: () => void;
  failClick = false;
  visibleSelectors = new Set<string>();
  textBySelector = new Map<string, string>();
  currentUrl = 'about:blank';

  url(): string {
    return this.currentUrl;
  }

  async goto(url: string): Promise<void> {
    this.calls.push(`goto:${url}`);
    this.currentUrl = url;
  }

  async click(selector: string): Promise<void> {
    this.calls.push(`click:${selector}`);
    if (this.failClick) {
      throw new Error('button is disabled');
    }
  }

  async fill(selector: string, value: string): Promise<void> {
    this.calls.push(`fill:${selector}:${value}`);
  }

  async selectOption(selector: string, value: string): Promise<void> {
    this.calls.push(`selectOption:${selector}:${value}`);
  }

  async screenshot(options: { path: string }): Promise<void> {
    this.calls.push(`screenshot:${options.path}`);
    this.afterScreenshot?.();
  }

  async evaluate<R, Arg>(_pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R> {
    this.calls.push(`evaluate:${JSON.stringify(arg)}`);
    return undefined as R;
  }

  locator(selector: string): AutomationLocator {
    return {
      waitFor: async () => {
        this.calls.push(`waitFor:${selector}`);
        if (!this.visibleSelectors.has(selector)) {
          throw new Error(`Missing selector ${selector}`);
        }
      },
      textContent: async () => {
        this.calls.push(`textContent:${selector}`);
        return this.textBySelector.get(selector) ?? null;
      },
      isVisible: async () => {
        this.calls.push(`isVisible:${selector}`);
        return this.visibleSelectors.has(selector);
      },
      fill: async (value: string) => {
        this.calls.push(`locatorFill:${selector}:${value}`);
      },
      click: async () => {
        this.calls.push(`locatorClick:${selector}`);
      },
      boundingBox: async () => {
        this.calls.push(`boundingBox:${selector}`);
        return this.boundingBoxes.get(selector) ?? null;
      },
    };
  }

  on(
    event: 'console' | 'response' | 'requestfailed',
    listener: ((message: ConsoleLike) => void) | ((response: ResponseLike) => void) | ((request: RequestLike) => void),
  ): unknown {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener as (value: unknown) => void);
    this.listeners.set(event, listeners);
    return undefined;
  }

  emit(event: 'console', value: ConsoleLike): void;
  emit(event: 'response', value: ResponseLike): void;
  emit(event: 'requestfailed', value: RequestLike): void;
  emit(event: string, value: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(value);
    }
  }
}

describe('executePlan', () => {
  let artifactDirectory: string | null = null;

  afterEach(async () => {
    if (artifactDirectory) {
      await rm(artifactDirectory, { recursive: true, force: true });
      artifactDirectory = null;
    }
  });

  it('executes actions through an injected page and returns PASS evidence', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-pass-'));
    const page = new FakePage();
    page.visibleSelectors.add('#ready');
    const stepProgress: string[] = [];

    const result = await executePlan(
      baseRequest(),
      planWithActions([
        { type: 'scroll', x: 12, y: 640, description: '페이지 스크롤' },
        { type: 'assertVisible', selector: '#ready', description: '준비 확인' },
      ]),
      {
        artifactDirectory,
        createSession: async () => sessionFor(page),
        onStep: (current, message) => stepProgress.push(`${current}:${message}`),
      },
    );

    expect(result.status).toBe('PASS');
    expect(result.severity).toBe('LOW');
    expect(result.steps.map((step) => step.status)).toEqual(['PASS', 'PASS', 'PASS']);
    expect(result.steps.map((step) => step.index)).toEqual([1, 2, 3]);
    expect(result.steps.every((step) => Boolean(step.screenshot))).toBe(true);
    expect(result.screenshots).toHaveLength(3);
    expect(stepProgress).toEqual(['1:대상 URL 이동', '2:페이지 스크롤', '3:준비 확인']);
    expect(page.calls).toContain('goto:https://example.com');
    expect(page.calls).toContain('evaluate:{"x":12,"y":640}');
    expect(page.calls).toContain('waitFor:#ready');
  });

  it('collects console and network errors and marks the run as FAIL', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-network-'));
    const page = new FakePage();
    let emitted = false;
    page.afterScreenshot = () => {
      if (emitted) {
        return;
      }
      emitted = true;
      page.emit('console', { type: () => 'error', text: () => 'Uncaught TypeError' });
      page.emit('response', responseLike(500, 'Internal Server Error', 'https://example.com/api/signup'));
    };

    const result = await executePlan(baseRequest(), planWithActions([{ type: 'screenshot', name: 'main', description: '화면 저장' }]), {
      artifactDirectory,
      createSession: async () => sessionFor(page),
    });

    expect(result.status).toBe('FAIL');
    expect(result.severity).toBe('HIGH');
    expect(result.consoleErrors).toHaveLength(1);
    expect(result.networkErrors).toEqual([
      expect.objectContaining({
        method: 'POST',
        url: 'https://example.com/api/signup',
        status: 500,
        statusText: 'Internal Server Error',
      }),
    ]);
    expect(result.actual).toContain('500 Internal Server Error');
  });

  it('redacts credentials and token patterns from browser evidence before results are built', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-redaction-'));
    const page = new FakePage();
    const username = 'qa-user@example.com';
    const password = 'secret-password';
    const bearerToken = 'eyJhbGciOiJIUzI1Ni.secret-token';
    const queryToken = 'url-token-value';
    let emitted = false;
    page.afterScreenshot = () => {
      if (emitted) {
        return;
      }
      emitted = true;
      page.emit('console', {
        type: () => 'error',
        text: () =>
          `Login failed for ${username}:${password} with Authorization: Bearer ${bearerToken} at https://${username}:${password}@example.com/api?token=${queryToken}&password=${password}`,
      });
      page.emit(
        'response',
        responseLike(500, 'Bearer backend-response-token rejected', `https://${username}:${password}@example.com/api/signup?token=${queryToken}&password=${password}`),
      );
      page.emit(
        'requestfailed',
        requestLike(
          `https://${username}:${password}@example.com/api/session?token=${queryToken}&password=${password}`,
          `net::ERR_FAILED Bearer failed-request-token for ${username} ${password}`,
        ),
      );
    };

    const result = await executePlan(
      {
        ...baseRequest(),
        url: `https://${username}:${password}@example.com?token=${queryToken}&password=${password}`,
        credentials: { username, password },
      },
      planWithActions([{ type: 'screenshot', name: 'main', description: '화면 저장' }]),
      {
        artifactDirectory,
        createSession: async () => sessionFor(page),
      },
    );
    const serializedResult = JSON.stringify(result);

    expect(result.status).toBe('FAIL');
    for (const secret of [username, password, bearerToken, queryToken, 'backend-response-token', 'failed-request-token']) {
      expect(serializedResult).not.toContain(secret);
    }
    expect(result.consoleErrors[0]?.text).toContain('Bearer [REDACTED]');
    expect(result.networkErrors.map((error) => error.url)).toEqual(['https://example.com/api/signup', 'https://example.com/api/session']);
    expect(result.networkErrors[0]?.statusText).toBe('Bearer [REDACTED] rejected');
    expect(result.networkErrors[1]?.failure).toContain('Bearer [REDACTED]');
    expect(result.actual).not.toContain(username);
    expect(result.actual).not.toContain(password);
    expect(result.actual).not.toContain(queryToken);
  });

  it('captures a failure screenshot and reproduction steps when an action fails', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-fail-'));
    const page = new FakePage();
    page.failClick = true;
    page.boundingBoxes.set('#submit', { x: 120, y: 80, width: 240, height: 48 });
    page.visibleSelectors.add('nav[aria-label*="breadcrumb" i]');
    page.textBySelector.set('nav[aria-label*="breadcrumb" i]', '홈 > 결재함');

    const result = await executePlan(baseRequest(), planWithActions([{ type: 'click', selector: '#submit', description: '제출 클릭' }]), {
      artifactDirectory,
      createSession: async () => sessionFor(page),
    });

    expect(result.status).toBe('FAIL');
    expect(result.severity).toBe('MEDIUM');
    expect(result.steps.at(-1)).toMatchObject({
      action: 'click',
      status: 'FAIL',
      error: 'button is disabled',
      pageUrl: 'https://example.com/',
      breadcrumb: '홈 > 결재함',
      targetBox: { x: 120, y: 80, width: 240, height: 48 },
    });
    expect(result.screenshots.some((screenshot) => screenshot.endsWith('step-2-failure.png'))).toBe(true);
    expect(result.reproductionSteps).toEqual(['1. 대상 URL 이동', '2. 제출 클릭']);
  });

  it('does not authenticate when credentials are not in the plan', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-no-auth-'));
    const page = new FakePage();

    const result = await executePlan(baseRequest(), planWithActions([{ type: 'screenshot', name: 'main', description: '화면 저장' }]), {
      artifactDirectory,
      createSession: async () => sessionFor(page),
    });

    expect(result.status).toBe('PASS');
    expect(page.calls.some((call) => call.startsWith('locatorFill:'))).toBe(false);
    expect(page.calls.some((call) => call.startsWith('locatorClick:'))).toBe(false);
  });

  it('runs authenticate with the first visible credential and submit locators', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-auth-'));
    const page = new FakePage();
    page.visibleSelectors.add('input[name*="email" i]');
    page.visibleSelectors.add('input[type="password"]');
    page.visibleSelectors.add('button[type="submit"]');

    const request = {
      ...baseRequest(),
      credentials: { username: 'qa@example.com', password: 'secret-password' },
    };
    const result = await executePlan(request, planWithActions([{ type: 'authenticate', description: '서비스 계정으로 자동 로그인' }]), {
      artifactDirectory,
      createSession: async () => sessionFor(page),
    });

    expect(result.status).toBe('PASS');
    expect(page.calls).toContain('locatorFill:input[name*="email" i]:qa@example.com');
    expect(page.calls).toContain('locatorFill:input[type="password"]:secret-password');
    expect(page.calls).toContain('locatorClick:button[type="submit"]');
  });

  it('keeps credential values out of result fields and artifact paths', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-sensitive-'));
    const page = new FakePage();
    page.visibleSelectors.add('input[type="email"]');
    page.visibleSelectors.add('input[type="password"]');
    page.visibleSelectors.add('button[type="submit"]');

    const request = {
      ...baseRequest(),
      credentials: { username: 'qa@example.com', password: 'secret-password' },
    };
    const result = await executePlan(request, planWithActions([{ type: 'authenticate', description: '서비스 계정으로 자동 로그인' }]), {
      artifactDirectory,
      createSession: async () => sessionFor(page),
    });
    const serializedResult = JSON.stringify(result);

    expect(serializedResult).not.toContain('qa@example.com');
    expect(serializedResult).not.toContain('secret-password');
    expect(result.screenshots.every((screenshot) => !screenshot.includes('qa@example.com'))).toBe(true);
    expect(result.screenshots.every((screenshot) => !screenshot.includes('secret-password'))).toBe(true);
  });
});

function baseRequest(): RunRequest {
  return { url: 'https://example.com', purpose: '회원가입 테스트' };
}

function planWithActions(actions: QaPlan['actions']): QaPlan {
  return {
    title: '회원가입 테스트',
    purpose: '회원가입 테스트',
    expected: '정상 동작',
    actions: [{ type: 'goto', url: 'https://example.com', description: '대상 URL 이동' }, ...actions],
  };
}

function sessionFor(page: FakePage): BrowserSession {
  return {
    page,
    close: async () => undefined,
  };
}

function responseLike(status: number, statusText: string, url: string): ResponseLike {
  return {
    request: () => ({
      method: () => 'POST',
      url: () => url,
      failure: () => null,
    }),
    url: () => url,
    status: () => status,
    statusText: () => statusText,
  };
}

function requestLike(url: string, failure: string): RequestLike {
  return {
    method: () => 'GET',
    url: () => url,
    failure: () => ({ errorText: failure }),
  };
}
