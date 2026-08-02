import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { chromium } from 'playwright';
import type { Browser, BrowserContext, ConsoleMessage, Page, Request, Response } from 'playwright';

import type {
  ConsoleEvidence,
  ExplorerProgressV1,
  NetworkEvidence,
  QaAction,
  QaPlan,
  QaTestResult,
  RunRequest,
  StepResult,
  TestStatus,
} from '../shared/contracts';
import { analyzeResult, type ExecutionEvidence } from './analyzer';
import { runExplorer } from './explorer';
import { redactSecrets } from './explorer-policy';

export interface AutomationPage {
  url(): string;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<unknown>;
  click(selector: string): Promise<unknown>;
  fill(selector: string, value: string): Promise<unknown>;
  selectOption(selector: string, value: string): Promise<unknown>;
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
  boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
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
  onExplorerProgress?: (progress: ExplorerProgressV1) => void;
  explore?: boolean;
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

const BREADCRUMB_SELECTORS = [
  'nav[aria-label*="breadcrumb" i]',
  '[aria-label*="breadcrumb" i]',
  '[class*="breadcrumb" i]',
  '[data-testid*="breadcrumb" i]',
];

interface AutomationRedactor {
  text(value: string): string;
  url(value: string): string;
}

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
  const redactor = createAutomationRedactor(getCredentialTokens(request));

  await mkdir(artifactDirectory, { recursive: true });

  const consoleErrors: ConsoleEvidence[] = [];
  const networkErrors: NetworkEvidence[] = [];
  const screenshots: string[] = [];
  const steps: StepResult[] = [];
  const runId = randomUUID();
  const sessionId = randomUUID();
  let fatalError: string | undefined;
  let explorer: ExecutionEvidence['explorer'];
  let session: BrowserSession | null = null;

  try {
    session = await (options.createSession ?? createPlaywrightSession)();
    attachEvidenceCollectors(session.page, consoleErrors, networkErrors, now, redactor);

    for (const [zeroBasedIndex, action] of plan.actions.entries()) {
      const stepIndex = zeroBasedIndex + 1;
      const result = await executeAction(session.page, action, request, stepIndex, artifactDirectory, screenshots, redactor);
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

    const shouldExplore = options.explore ?? false;
    if (shouldExplore && !steps.some((step) => step.status !== 'PASS')) {
      explorer = await runExplorer(session.page, request, {
        runId,
        sessionId,
        artifactDirectory,
        now,
        captureScreenshot: (name) => captureScreenshot(session!.page, artifactDirectory, name, screenshots),
        onProgress: options.onExplorerProgress,
      });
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
    url: redactor.url(request.url),
    startedAt,
    finishedAt,
    durationMs: Math.max(0, Math.round(performance.now() - startTime)),
    steps,
    screenshots,
    consoleErrors,
    networkErrors,
    artifactDirectory,
    ...(explorer ? { explorer } : {}),
    ...(fatalError ? { fatalError: redactor.text(fatalError) } : {}),
  };
}

async function createPlaywrightSession(): Promise<BrowserSession> {
  const browser: Browser = await chromium.launch({ headless: true });
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 637 } });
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
  redactor: AutomationRedactor,
): void {
  page.on('console', (message) => {
    const type = message.type();
    if (type === 'error') {
      consoleErrors.push({
        type: redactor.text(type),
        text: redactor.text(message.text()),
        timestamp: now().toISOString(),
      });
    }
  });

  page.on('response', (response) => {
    const status = response.status();
    if (status >= 400) {
      networkErrors.push({
        method: redactor.text(response.request().method()),
        url: redactor.url(response.url()),
        status,
        statusText: redactor.text(response.statusText()),
        timestamp: now().toISOString(),
      });
    }
  });

  page.on('requestfailed', (request) => {
    networkErrors.push({
      method: redactor.text(request.method()),
      url: redactor.url(request.url()),
      failure: redactor.text(request.failure()?.errorText ?? 'request failed'),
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
  redactor: AutomationRedactor,
): Promise<StepResult> {
  const started = performance.now();
  let targetBox = await captureActionTarget(page, action);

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
        const context = await capturePageContext(page, redactor);
        return buildStep(stepIndex, action, 'PASS', started, undefined, screenshot, context, targetBox);
      }
    }

    targetBox ??= await captureActionTarget(page, action);
    const screenshot = await captureScreenshot(page, artifactDirectory, `step-${stepIndex}`, screenshots);
    const context = await capturePageContext(page, redactor);
    return buildStep(stepIndex, action, 'PASS', started, undefined, screenshot, context, targetBox);
  } catch (error) {
    const context = await capturePageContext(page, redactor);
    return buildStep(stepIndex, action, 'FAIL', started, redactor.text(toErrorMessage(error)), undefined, context, targetBox);
  }
}

async function captureActionTarget(
  page: AutomationPage,
  action: QaAction,
): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
  const selector = 'selector' in action ? action.selector : undefined;
  if (!selector) {
    return undefined;
  }

  try {
    return (await page.locator(selector).boundingBox()) ?? undefined;
  } catch {
    return undefined;
  }
}

async function capturePageContext(
  page: AutomationPage,
  redactor: AutomationRedactor,
): Promise<{ pageUrl?: string; breadcrumb?: string }> {
  const rawPageUrl = page.url();
  const pageUrl = redactor.url(rawPageUrl);
  for (const selector of BREADCRUMB_SELECTORS) {
    const locator = page.locator(selector);
    try {
      if (!(await locator.isVisible({ timeout: 250 }))) {
        continue;
      }
      const breadcrumb = (await locator.textContent({ timeout: 250 }))?.replace(/\s+/g, ' ').trim();
      if (breadcrumb) {
        return { pageUrl, breadcrumb: redactor.text(breadcrumb) };
      }
    } catch {
      // Try the next breadcrumb candidate.
    }
  }
  return { pageUrl };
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
    await page.screenshot({ path: filePath, fullPage: false });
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
  context: { pageUrl?: string; breadcrumb?: string } = {},
  targetBox?: { x: number; y: number; width: number; height: number },
): StepResult {
  return {
    index: stepIndex,
    description: action.description,
    action: action.type,
    status,
    durationMs: Math.max(0, Math.round(performance.now() - started)),
    ...(error ? { error } : {}),
    ...(screenshot ? { screenshot } : {}),
    ...(context.pageUrl ? { pageUrl: context.pageUrl } : {}),
    ...(context.breadcrumb ? { breadcrumb: context.breadcrumb } : {}),
    ...(targetBox ? { targetBox } : {}),
  };
}

function getCredentialTokens(request: RunRequest): string[] {
  return [request.credentials?.username, request.credentials?.password].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
}

function createAutomationRedactor(secretTokens: string[]): AutomationRedactor {
  const text = (value: string): string => redactSensitiveText(value, secretTokens);
  const url = (value: string): string => redactUrl(value, secretTokens);
  return {
    text,
    url,
  };
}

function redactSensitiveText(value: string, secretTokens: readonly string[]): string {
  return redactSecrets(value, secretTokens)
    .replace(
      /\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)=([^&\s"'<>]+)/gi,
      '$1=[REDACTED]',
    )
    .replace(/\b(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/:\/\/([^:/?#\s]+):([^@/?#\s]+)@/g, '://[REDACTED]:[REDACTED]@');
}

function redactUrl(value: string, secretTokens: readonly string[]): string {
  if (secretTokens.length === 0 && !hasSensitiveUrlParam(value)) {
    return value;
  }
  const redacted = redactSensitiveText(value, secretTokens);
  if (redacted === value && !hasSensitiveUrlParam(value)) {
    return value;
  }
  try {
    const parsed = new URL(redacted);
    if (parsed.username) {
      parsed.username = '[REDACTED]';
    }
    if (parsed.password) {
      parsed.password = '[REDACTED]';
    }
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSensitiveUrlParam(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return parsed.toString();
  } catch {
    return redacted;
  }
}

function hasSensitiveUrlParam(value: string): boolean {
  try {
    const parsed = new URL(value);
    return [...parsed.searchParams.keys()].some(isSensitiveUrlParam);
  } catch {
    return false;
  }
}

function isSensitiveUrlParam(key: string): boolean {
  return /^(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)$/i.test(
    key,
  );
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
