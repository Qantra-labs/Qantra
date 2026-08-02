import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { chromium } from 'playwright';
import type { Browser, BrowserContext, ConsoleMessage, Page, Request, Response } from 'playwright';

import type {
  ConsoleEvidence,
  NetworkEvidence,
  QaAction,
  QaPlan,
  QaTestResult,
  RunRequest,
  StepResult,
  TestStatus,
} from '../shared/contracts';
import { analyzeResult, type ExecutionEvidence } from './analyzer';

export interface AutomationPage {
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<unknown>;
  click(selector: string): Promise<unknown>;
  fill(selector: string, value: string): Promise<unknown>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  evaluate<R, Arg>(pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R>;
  locator(selector: string): AutomationLocator;
  on(event: 'console', listener: (message: ConsoleLike) => void): unknown;
  on(event: 'response', listener: (response: ResponseLike) => void): unknown;
  on(event: 'requestfailed', listener: (request: RequestLike) => void): unknown;
}

export interface AutomationLocator {
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<unknown>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
  isVisible(options?: { timeout?: number }): Promise<boolean>;
  fill(value: string): Promise<unknown>;
  click(): Promise<unknown>;
}

export interface ConsoleLike {
  type(): string;
  text(): string;
}

export interface ResponseLike {
  request(): RequestLike;
  url(): string;
  status(): number;
  statusText(): string;
}

export interface RequestLike {
  method(): string;
  url(): string;
  failure(): { errorText: string } | null;
}

export interface BrowserSession {
  page: AutomationPage;
  close(): Promise<void>;
}

export interface ExecutePlanOptions {
  artifactDirectory?: string;
  createSession?: () => Promise<BrowserSession>;
  now?: () => Date;
  onStep?: (current: number, message: string) => void;
}

const DEFAULT_ACTION_TIMEOUT_MS = 7_000;
const AUTH_SELECTOR_TIMEOUT_MS = 1_000;

const USERNAME_SELECTORS = [
  'input[autocomplete="username"]',
  'input[type="email"]',
  'input[name*="email" i]',
  'input[id*="email" i]',
  'input[name*="user" i]',
  'input[id*="user" i]',
  'input[name*="login" i]',
  'input[id*="login" i]',
  'input[type="text"]',
];

const PASSWORD_SELECTORS = [
  'input[autocomplete="current-password"]',
  'input[autocomplete="password"]',
  'input[type="password"]',
  'input[name*="password" i]',
  'input[id*="password" i]',
  'input[name*="passwd" i]',
  'input[id*="passwd" i]',
];

const SUBMIT_SELECTORS = [
  'button[type="submit"]',
  'input[type="submit"]',
  'button:has-text("로그인")',
  'button:has-text("Login")',
  'button:has-text("Sign in")',
  '[role="button"]:has-text("로그인")',
  '[role="button"]:has-text("Login")',
  '[role="button"]:has-text("Sign in")',
];

export async function executePlan(
  request: RunRequest,
  plan: QaPlan,
  options: ExecutePlanOptions = {},
): Promise<QaTestResult> {
  const evidence = await collectExecutionEvidence(request, plan, options);
  return analyzeResult(plan, evidence);
}

export async function collectExecutionEvidence(
  request: RunRequest,
  plan: QaPlan,
  options: ExecutePlanOptions = {},
): Promise<ExecutionEvidence> {
  const now = options.now ?? (() => new Date());
  const startedAtDate = now();
  const startedAt = startedAtDate.toISOString();
  const startTime = performance.now();
  const artifactDirectory = options.artifactDirectory ?? path.join(process.cwd(), 'artifacts', sanitizeFileName(plan.title));

  await mkdir(artifactDirectory, { recursive: true });

  const consoleErrors: ConsoleEvidence[] = [];
  const networkErrors: NetworkEvidence[] = [];
  const screenshots: string[] = [];
  const steps: StepResult[] = [];
  let fatalError: string | undefined;
  let session: BrowserSession | null = null;

  try {
    session = await (options.createSession ?? createPlaywrightSession)();
    attachEvidenceCollectors(session.page, consoleErrors, networkErrors, now);

    for (const [zeroBasedIndex, action] of plan.actions.entries()) {
      const stepIndex = zeroBasedIndex + 1;
      const result = await executeAction(session.page, action, request, stepIndex, artifactDirectory, screenshots);
      steps.push(result);
      options.onStep?.(stepIndex, action.description);

      if (result.status !== 'PASS') {
        const failureScreenshot = await captureScreenshot(
          session.page,
          artifactDirectory,
          `step-${stepIndex}-failure`,
          screenshots,
        );
        if (failureScreenshot) {
          result.screenshot = failureScreenshot;
        }
        break;
      }
    }
  } catch (error) {
    fatalError = toErrorMessage(error);
  } finally {
    if (session) {
      try {
        await session.close();
      } catch (error) {
        fatalError ??= `브라우저 종료 실패: ${toErrorMessage(error)}`;
      }
    }
  }

  const finishedAt = now().toISOString();

  return {
    url: request.url,
    startedAt,
    finishedAt,
    durationMs: Math.max(0, Math.round(performance.now() - startTime)),
    steps,
    screenshots,
    consoleErrors,
    networkErrors,
    artifactDirectory,
    ...(fatalError ? { fatalError } : {}),
  };
}

async function createPlaywrightSession(): Promise<BrowserSession> {
  const browser: Browser = await chromium.launch({ headless: true });
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page: Page = await context.newPage();

  return {
    page,
    close: async () => {
      await browser.close();
    },
  };
}

function attachEvidenceCollectors(
  page: AutomationPage,
  consoleErrors: ConsoleEvidence[],
  networkErrors: NetworkEvidence[],
  now: () => Date,
): void {
  page.on('console', (message) => {
    const type = message.type();
    if (type === 'error') {
      consoleErrors.push({
        type,
        text: message.text(),
        timestamp: now().toISOString(),
      });
    }
  });

  page.on('response', (response) => {
    const status = response.status();
    if (status >= 400) {
      networkErrors.push({
        method: response.request().method(),
        url: response.url(),
        status,
        statusText: response.statusText(),
        timestamp: now().toISOString(),
      });
    }
  });

  page.on('requestfailed', (request) => {
    networkErrors.push({
      method: request.method(),
      url: request.url(),
      failure: request.failure()?.errorText ?? 'request failed',
      timestamp: now().toISOString(),
    });
  });
}

async function executeAction(
  page: AutomationPage,
  action: QaAction,
  request: RunRequest,
  stepIndex: number,
  artifactDirectory: string,
  screenshots: string[],
): Promise<StepResult> {
  const started = performance.now();

  try {
    switch (action.type) {
      case 'goto':
        await page.goto(action.url || request.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        break;
      case 'authenticate':
        await authenticate(page, request);
        break;
      case 'click':
        await page.click(action.selector);
        break;
      case 'fill':
        await page.fill(action.selector, action.value);
        break;
      case 'scroll':
        await page.evaluate(({ x, y }) => {
          window.scrollBy(x, y);
        }, { x: action.x ?? 0, y: action.y });
        break;
      case 'assertVisible':
        await page.locator(action.selector).waitFor({ state: 'visible', timeout: DEFAULT_ACTION_TIMEOUT_MS });
        break;
      case 'assertText': {
        const text = await page.locator(action.selector).textContent({ timeout: DEFAULT_ACTION_TIMEOUT_MS });
        if (!text?.includes(action.text)) {
          throw new Error(`Expected text "${action.text}" was not found in ${action.selector}`);
        }
        break;
      }
      case 'screenshot': {
        const screenshot = await captureScreenshot(
          page,
          artifactDirectory,
          action.name || `step-${stepIndex}`,
          screenshots,
        );
        return buildStep(stepIndex, action, 'PASS', started, undefined, screenshot);
      }
    }

    const screenshot = await captureScreenshot(page, artifactDirectory, `step-${stepIndex}`, screenshots);
    return buildStep(stepIndex, action, 'PASS', started, undefined, screenshot);
  } catch (error) {
    return buildStep(stepIndex, action, 'FAIL', started, toErrorMessage(error));
  }
}

async function authenticate(page: AutomationPage, request: RunRequest): Promise<void> {
  const username = request.credentials?.username;
  const password = request.credentials?.password;
  if (!username || !password) {
    throw new Error('Credentials were not provided for authenticate action.');
  }

  const usernameInput = await firstVisibleLocator(page, USERNAME_SELECTORS, 'username field');
  const passwordInput = await firstVisibleLocator(page, PASSWORD_SELECTORS, 'password field');
  await usernameInput.fill(username);
  await passwordInput.fill(password);

  const submit = await firstVisibleLocator(page, SUBMIT_SELECTORS, 'login submit');
  await submit.click();
}

async function firstVisibleLocator(
  page: AutomationPage,
  selectors: string[],
  label: string,
): Promise<AutomationLocator> {
  for (const selector of selectors) {
    const locator = page.locator(selector);
    try {
      if (await locator.isVisible({ timeout: AUTH_SELECTOR_TIMEOUT_MS })) {
        return locator;
      }
    } catch {
      // Try the next resilient selector candidate.
    }
  }

  throw new Error(`Could not find a visible ${label}.`);
}

async function captureScreenshot(
  page: AutomationPage,
  artifactDirectory: string,
  name: string,
  screenshots: string[],
): Promise<string | undefined> {
  const filePath = path.join(artifactDirectory, `${sanitizeFileName(name)}.png`);
  try {
    await page.screenshot({ path: filePath, fullPage: true });
    screenshots.push(filePath);
    return filePath;
  } catch {
    return undefined;
  }
}

function buildStep(
  stepIndex: number,
  action: QaAction,
  status: TestStatus,
  started: number,
  error?: string,
  screenshot?: string,
): StepResult {
  return {
    index: stepIndex,
    description: action.description,
    action: action.type,
    status,
    durationMs: Math.max(0, Math.round(performance.now() - started)),
    ...(error ? { error } : {}),
    ...(screenshot ? { screenshot } : {}),
  };
}

function sanitizeFileName(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^a-zA-Z0-9가-힣._-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return sanitized || 'qantra-test';
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type PlaywrightEvidenceTypes = {
  ConsoleMessage: ConsoleMessage;
  Request: Request;
  Response: Response;
};
