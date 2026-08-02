import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AutomationLocator, AutomationPage } from '../src/core/automation';
import { findRestoreCheckpoint, runExplorer } from '../src/core/explorer';
import type { CrawlStateV1, FrontierItemV1, RunCheckpointV1, RunRequest } from '../src/shared/contracts';

interface FakeDomPageDefinition {
  text: string;
  nodes: FakeElement[];
}

interface FakeElementOptions {
  tag: string;
  text?: string;
  id?: string;
  attrs?: Record<string, string>;
  href?: string;
  type?: string;
  visible?: boolean;
}

class FakeElement {
  readonly tagName: string;
  readonly innerText: string;
  readonly id: string;
  readonly href: string | undefined;
  readonly type: string | undefined;
  readonly disabled = false;
  readonly isContentEditable: boolean;
  readonly style: { visibility: string; display: string };
  readonly rect: { width: number; height: number };
  private readonly attrs: Map<string, string>;

  constructor(options: FakeElementOptions) {
    this.tagName = options.tag.toUpperCase();
    this.innerText = options.text ?? '';
    this.id = options.id ?? '';
    this.href = options.href;
    this.type = options.type;
    this.isContentEditable =
      options.attrs?.contenteditable === '' || options.attrs?.contenteditable?.toLowerCase() === 'true';
    this.attrs = new Map(Object.entries(options.attrs ?? {}));
    this.style = {
      visibility: options.visible === false ? 'hidden' : 'visible',
      display: options.visible === false ? 'none' : 'block',
    };
    this.rect = {
      width: options.visible === false ? 0 : 120,
      height: options.visible === false ? 32 : 32,
    };
  }

  getBoundingClientRect(): { width: number; height: number } {
    return this.rect;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
}

class RecoveryFakePage implements AutomationPage {
  readonly calls: string[] = [];
  readonly clickHandlers = new Map<string, string | (() => void)>();
  readonly gotoHandlers = new Map<string, () => void>();
  readonly pages = new Map<string, FakeDomPageDefinition>();
  readonly failGotoUrls = new Set<string>();
  currentUrl: string;

  constructor(seedUrl: string, definition: FakeDomPageDefinition) {
    this.currentUrl = seedUrl;
    this.pages.set(seedUrl, definition);
  }

  url(): string {
    return this.currentUrl;
  }

  async goto(url: string): Promise<void> {
    this.calls.push(`goto:${url}`);
    if (this.failGotoUrls.has(url)) {
      throw new Error(`restore denied for ${url}`);
    }
    this.currentUrl = url;
    this.gotoHandlers.get(url)?.();
  }

  async click(selector: string): Promise<void> {
    this.calls.push(`click:${selector}`);
    if (!this.hasSelector(selector)) {
      throw new Error(`selector not available: ${selector}`);
    }
    const handler = this.clickHandlers.get(selector);
    if (typeof handler === 'function') {
      handler();
      return;
    }
    this.currentUrl = handler ?? this.currentUrl;
  }

  async fill(selector: string, value: string): Promise<void> {
    this.calls.push(`fill:${selector}:${value}`);
    if (!this.hasSelector(selector)) {
      throw new Error(`selector not available: ${selector}`);
    }
  }

  async selectOption(selector: string, value: string): Promise<void> {
    this.calls.push(`selectOption:${selector}:${value}`);
    if (!this.hasSelector(selector)) {
      throw new Error(`selector not available: ${selector}`);
    }
  }

  async screenshot(): Promise<void> {
    this.calls.push('screenshot');
  }

  async evaluate<R, Arg>(pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R> {
    this.calls.push(`evaluate:${JSON.stringify(arg)}`);
    const oldDocument = globalThis.document;
    const oldWindow = globalThis.window;
    const oldCss = globalThis.CSS;
    const currentPage = this.pages.get(this.currentUrl) ?? { text: '', nodes: [] };
    const currentPath = new URL(this.currentUrl).pathname;

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { innerText: currentPage.text },
        querySelectorAll: () => currentPage.nodes,
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { pathname: currentPath },
        getComputedStyle: (node: FakeElement) => node.style,
      },
    });
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { escape: (value: string) => value.replaceAll('"', '\\"') },
    });

    try {
      return await pageFunction(arg);
    } finally {
      restoreGlobal('document', oldDocument);
      restoreGlobal('window', oldWindow);
      restoreGlobal('CSS', oldCss);
    }
  }

  locator(): AutomationLocator {
    return {
      waitFor: async () => undefined,
      textContent: async () => null,
      isVisible: async () => true,
      fill: async () => undefined,
      click: async () => undefined,
      boundingBox: async () => null,
    };
  }

  on(): unknown {
    return undefined;
  }

  private hasSelector(selector: string): boolean {
    return (this.pages.get(this.currentUrl)?.nodes ?? []).some((node) => selectorFor(node) === selector);
  }
}

describe('explorer checkpoint recovery', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((handler: TimerHandler) => {
      if (typeof handler === 'function') {
        handler();
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('checkpoints before each branch execution and at the configured action interval', async () => {
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Dashboard',
      nodes: [el({ tag: 'button', id: 'one', text: 'One' }), el({ tag: 'button', id: 'two', text: 'Two' })],
    });

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { checkpointEveryActions: 2 } } }), baseOptions());

    expect(result.findings.filter((finding) => finding.status === 'executed')).toHaveLength(2);
    expect(result.checkpoints).toHaveLength(4);
    expect(result.checkpoints[0]).toMatchObject({
      schemaVersion: 'run-checkpoint.v1',
      url: seedUrl(),
      frontierCursor: 0,
      replaySteps: [],
      restoreStatus: 'pending',
    });
    expect(result.checkpoints[1]?.frontierCursor).toBe(1);
    expect(result.checkpoints[2]?.frontierCursor).toBe(2);
    expect(result.checkpoints[3]?.replaySteps).toHaveLength(2);
  });

  it('serializes the explorer result with approved PRD fields and non-secret redaction metadata', async () => {
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Dashboard',
      nodes: [el({ tag: 'button', id: 'open', text: 'Open panel' })],
    });

    const result = await runExplorer(
      page,
      baseRequest({
        url: 'https://example.com/dashboard?access_token=result-secret',
        credentials: { username: 'contract-user', password: 'contract-password' },
      }),
      baseOptions(),
    );
    const serialized = JSON.stringify(result);

    expect(result).toMatchObject({
      schemaVersion: 'explorer-result.v1',
      runId: 'run-1',
      status: 'PASS',
      title: 'Automatic explorer crawl',
      purpose: 'checkpoint recovery test',
      url: 'https://example.com/dashboard?redacted=[REDACTED]',
      seedUrl: 'https://example.com/dashboard?redacted=[REDACTED]',
      finalUrl: expect.any(String),
      startedAt: '2026-08-02T00:00:00.000Z',
      finishedAt: '2026-08-02T00:00:00.000Z',
      durationMs: 0,
      fullCrawl: expect.objectContaining({
        schemaVersion: 'crawl-state.v1',
        authState: 'anonymous',
        authIntent: 'credentials',
        authMode: 'credentials',
      }),
      screenshots: expect.any(Array),
      consoleErrors: [],
      networkErrors: [],
      artifactDirectory: '/tmp/qantra-test',
      redactionApplied: true,
      redactionVersion: 'explorer-redaction.v1',
    });
    expect(result.fullCrawl?.frontier).toHaveLength(1);
    expect(result.checkpoints).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ authState: 'authenticated' })]),
    );
    expect(serialized).not.toContain('contract-user');
    expect(serialized).not.toContain('contract-password');
    expect(serialized).not.toContain('result-secret');
    expect(serialized).not.toContain('redactionTokens');
  });

  it('restores an authenticated branch by reloading a live-session checkpoint before executing it', async () => {
    const detailUrl = 'https://example.com/protected/detail';
    const closedDetail = {
      text: 'Protected detail',
      nodes: [el({ tag: 'button', id: 'open-panel', text: 'Open panel' })],
    };
    const openDetail = {
      text: 'Protected detail panel',
      nodes: [
        el({ tag: 'button', id: 'open-panel', text: 'Open panel' }),
        el({ tag: 'button', id: 'protected-action', text: 'Protected action' }),
      ],
    };
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Authenticated dashboard',
      nodes: [el({ tag: 'button', id: 'to-detail', text: 'Detail' })],
    });
    page.pages.set(detailUrl, closedDetail);
    page.clickHandlers.set('#to-detail', detailUrl);
    page.clickHandlers.set('#open-panel', () => page.pages.set(detailUrl, openDetail));
    page.gotoHandlers.set(detailUrl, () => page.pages.set(detailUrl, closedDetail));

    const result = await runExplorer(
      page,
      baseRequest({
        credentials: { username: 'qa-user@example.com', password: 'Sup3rSecret!' },
        explorer: { budgets: { checkpointEveryActions: 1 } },
      }),
      baseOptions(),
    );

    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Detail', status: 'executed' }),
        expect.objectContaining({ label: 'Open panel', status: 'executed' }),
        expect.objectContaining({ label: 'Protected action', status: 'executed' }),
      ]),
    );
    expect(page.calls).toContain(`goto:${detailUrl}`);
    expect(page.calls.filter((call) => call === 'click:#open-panel')).toHaveLength(2);
    expect(page.calls).toContain('click:#protected-action');
    expect(result.checkpoints.some((checkpoint) => checkpoint.url === detailUrl && checkpoint.restoreStatus === 'restored')).toBe(
      true,
    );
    expect(result.checkpoints[0]).toMatchObject({
      url: seedUrl(),
      authState: 'anonymous',
      authIntent: 'credentials',
      authMode: 'credentials',
    });
    expect(result.checkpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: detailUrl,
          authState: 'authenticated',
          authMode: 'credentials',
        }),
      ]),
    );
    expect(JSON.stringify(result.checkpoints)).not.toContain('Sup3rSecret!');
    expect(JSON.stringify(result.checkpoints)).not.toContain('qa-user@example.com');
  });

  it('executes reachable child candidates with the default checkpoint cadence', async () => {
    const detailUrl = 'https://example.com/detail';
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Home',
      nodes: [el({ tag: 'button', id: 'to-detail', text: 'Detail' })],
    });
    page.pages.set(detailUrl, {
      text: 'Detail',
      nodes: [el({ tag: 'button', id: 'child-action', text: 'Child action' })],
    });
    page.clickHandlers.set('#to-detail', detailUrl);

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.budgets.checkpointEveryActions).toBe(3);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Detail', status: 'executed' }),
        expect.objectContaining({ label: 'Child action', status: 'executed' }),
      ]),
    );
    expect(result.findings.find((finding) => finding.label === 'Child action')?.skipCode).toBeUndefined();
    expect(result.checkpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: detailUrl,
          replaySteps: [expect.objectContaining({ candidateId: expect.any(String) })],
          restoreStatus: 'restored',
        }),
      ]),
    );
    expect(page.calls).toContain(`goto:${detailUrl}`);
    expect(page.calls).toContain('click:#child-action');
  });

  it('selects restore checkpoints only when URL and auth mode match', () => {
    const candidate: FrontierItemV1 = {
      candidateId: 'cand-child',
      fingerprint: 'fp-auth',
      origin: 'https://example.com/shared',
      label: 'Child action',
      selectorHint: '#child',
      actionType: 'click',
      mutationClass: 'read',
      sameOrigin: true,
    };
    const state = crawlState({ authState: 'authenticated', authMode: 'credentials' });
    const pendingState = crawlState({ authState: 'pending', authMode: 'credentials' });
    const lostState = crawlState({ authState: 'lost', authMode: 'credentials' });
    const anonymous = checkpoint({ checkpointId: 'anon', authState: 'anonymous', authMode: 'none' });
    const pending = checkpoint({ checkpointId: 'pending', authState: 'pending', authMode: 'credentials' });
    const authenticated = checkpoint({ checkpointId: 'auth', authState: 'authenticated', authMode: 'credentials' });

    expect(findRestoreCheckpoint(candidate, state, [anonymous, authenticated], { url: (value) => value })).toBe(authenticated);
    expect(findRestoreCheckpoint(candidate, state, [anonymous], { url: (value) => value })).toBeUndefined();
    expect(findRestoreCheckpoint(candidate, pendingState, [pending, authenticated], { url: (value) => value })).toBe(pending);
    expect(findRestoreCheckpoint(candidate, lostState, [authenticated], { url: (value) => value })).toBeUndefined();
  });

  it('marks a branch unreachable with restore evidence when checkpoint reload fails', async () => {
    const detailUrl = 'https://example.com/protected/detail';
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Authenticated dashboard',
      nodes: [el({ tag: 'button', id: 'to-detail', text: 'Detail' })],
    });
    page.pages.set(detailUrl, {
      text: 'Protected detail',
      nodes: [el({ tag: 'button', id: 'protected-action', text: 'Protected action' })],
    });
    page.clickHandlers.set('#to-detail', detailUrl);
    page.failGotoUrls.add(detailUrl);

    const result = await runExplorer(
      page,
      baseRequest({
        credentials: { username: 'qa-user@example.com', password: 'Sup3rSecret!' },
        explorer: { budgets: { checkpointEveryActions: 1 } },
      }),
      baseOptions(),
    );

    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Detail', status: 'executed' }),
        expect.objectContaining({
          label: 'Protected action',
          status: 'unreachable',
          skipCode: 'UNREACHABLE',
          decisionReason: expect.stringContaining(`restore denied for ${detailUrl}`),
          evidence: { consoleErrors: 0, networkErrors: 0 },
        }),
      ]),
    );
    expect(result.checkpoints.some((checkpoint) => checkpoint.url === detailUrl && checkpoint.restoreStatus === 'failed')).toBe(
      true,
    );
    expect(result.fullCrawl?.authState).toBe('lost');
    expect(result.fullCrawl?.authMode).toBe('credentials');
    expect(result.coverage.unreachable).toBe(1);
  });

  it('serializes checkpoint JSON without browser storage, auth material, or registered secrets', async () => {
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Dashboard',
      nodes: [
        el({ tag: 'button', id: 'open', text: 'Open panel' }),
        el({ tag: 'input', id: 'search', attrs: { name: 'search' } }),
      ],
    });

    const result = await runExplorer(
      page,
      baseRequest({
        credentials: { username: 'json-secret-user', password: 'json-secret-password' },
        explorer: { budgets: { checkpointEveryActions: 1 } },
      }),
      baseOptions(),
    );
    const json = JSON.stringify(result.checkpoints);

    expect(json).not.toContain('json-secret-user');
    expect(json).not.toContain('json-secret-password');
    expect(json).not.toMatch(/storageState|cookies?|localStorage|sessionStorage|indexedDB|authorization|bearer|token|browserProfile/i);
  });

  it('redacts explorer output across result JSON, progress events, and screenshot paths', async () => {
    const secretSeedUrl = 'https://example.com/dashboard?access_token=url-secret-token';
    const progressEvents: unknown[] = [];
    const page = new RecoveryFakePage(secretSeedUrl, {
      text: 'Dashboard',
      nodes: [el({ tag: 'button', id: 'open', text: 'Open qa-user@example.com Sup3rSecret!' })],
    });

    const result = await runExplorer(
      page,
      baseRequest({
        url: secretSeedUrl,
        credentials: { username: 'qa-user@example.com', password: 'Sup3rSecret!' },
        explorer: { budgets: { checkpointEveryActions: 1 } },
      }),
      baseOptions({
        onProgress: (progress) => progressEvents.push(progress),
      }),
    );

    const resultJson = JSON.stringify(result);
    const progressJson = JSON.stringify(progressEvents);
    const screenshotPaths = result.findings.flatMap((finding) => (finding.screenshot ? [finding.screenshot] : []));

    for (const serialized of [resultJson, progressJson, JSON.stringify(screenshotPaths)]) {
      expect(serialized).not.toContain('qa-user@example.com');
      expect(serialized).not.toContain('Sup3rSecret!');
      expect(serialized).not.toContain('url-secret-token');
      expect(serialized).not.toMatch(/access_token|token/i);
    }
  });

  it('marks a branch unreachable when required replay has a mismatched urlBefore', async () => {
    const detailUrl = 'https://example.com/protected/detail';
    const openUrl = 'https://example.com/protected/detail?panel=open';
    const openDetail = {
      text: 'Protected detail panel',
      nodes: [el({ tag: 'button', id: 'protected-action', text: 'Protected action' })],
    };
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Authenticated dashboard',
      nodes: [el({ tag: 'button', id: 'to-detail', text: 'Detail' })],
    });
    page.pages.set(detailUrl, {
      text: 'Protected detail',
      nodes: [el({ tag: 'button', id: 'open-panel', text: 'Open panel' })],
    });
    page.pages.set(openUrl, openDetail);
    page.clickHandlers.set('#to-detail', detailUrl);
    page.clickHandlers.set('#open-panel', () => {
      page.currentUrl = openUrl;
      page.pages.set(openUrl, openDetail);
    });
    page.gotoHandlers.set(openUrl, () =>
      page.pages.set(openUrl, {
        text: 'Protected detail panel closed',
        nodes: [],
      }),
    );

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { checkpointEveryActions: 1 } } }), baseOptions());
    const protectedFinding = result.findings.find((finding) => finding.label === 'Protected action');

    expect(protectedFinding).toMatchObject({
      status: 'unreachable',
      skipCode: 'UNREACHABLE',
      decisionReason: expect.stringContaining('replay URL mismatch'),
    });
    expect(protectedFinding?.decisionReason).toContain('required=0, applied=0, skipped=2');
    expect(result.checkpoints.some((checkpoint) => checkpoint.url === openUrl && checkpoint.restoreStatus === 'failed')).toBe(true);
    expect(result.coverage.unreachable).toBe(1);
  });

  it('marks a branch unreachable when required replay is unsafe and skipped', async () => {
    const detailUrl = 'https://example.com/protected/detail';
    const closedDetail = {
      text: 'Protected detail',
      nodes: [el({ tag: 'button', id: 'cookie-panel', text: 'Open panel' })],
    };
    const openDetail = {
      text: 'Protected detail panel',
      nodes: [
        el({ tag: 'button', id: 'cookie-panel', text: 'Open panel' }),
        el({ tag: 'button', id: 'protected-action', text: 'Protected action' }),
      ],
    };
    const page = new RecoveryFakePage(seedUrl(), {
      text: 'Authenticated dashboard',
      nodes: [el({ tag: 'button', id: 'to-detail', text: 'Detail' })],
    });
    page.pages.set(detailUrl, closedDetail);
    page.clickHandlers.set('#to-detail', detailUrl);
    page.clickHandlers.set('#cookie-panel', () => page.pages.set(detailUrl, openDetail));
    page.gotoHandlers.set(detailUrl, () => page.pages.set(detailUrl, closedDetail));

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { checkpointEveryActions: 1 } } }), baseOptions());
    const protectedFinding = result.findings.find((finding) => finding.label === 'Protected action');

    expect(protectedFinding).toMatchObject({
      status: 'unreachable',
      skipCode: 'UNREACHABLE',
      decisionReason: expect.stringContaining('unsafe replay step skipped'),
    });
    expect(protectedFinding?.decisionReason).toContain('required=1, applied=0, skipped=2');
    expect(result.checkpoints.some((checkpoint) => checkpoint.url === detailUrl && checkpoint.restoreStatus === 'failed')).toBe(true);
    expect(result.coverage.unreachable).toBe(1);
  });
});

function baseRequest(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    url: seedUrl(),
    purpose: 'checkpoint recovery test',
    ...overrides,
  };
}

function baseOptions(overrides: Partial<Parameters<typeof runExplorer>[2]> = {}): Parameters<typeof runExplorer>[2] {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    artifactDirectory: '/tmp/qantra-test',
    now: () => new Date('2026-08-02T00:00:00.000Z'),
    captureScreenshot: async (name) => `/tmp/qantra-test/${name}.png`,
    ...overrides,
  };
}

function seedUrl(): string {
  return 'https://example.com/dashboard';
}

function el(options: FakeElementOptions): FakeElement {
  return new FakeElement(options);
}

function crawlState(overrides: Partial<CrawlStateV1> = {}): CrawlStateV1 {
  return {
    schemaVersion: 'crawl-state.v1',
    runId: 'run-1',
    sessionId: 'session-1',
    seedUrl: seedUrl(),
    currentUrl: 'https://example.com/shared',
    currentFingerprint: 'fp-auth',
    frontierCursor: 1,
    frontier: [],
    visitedFingerprints: ['fp-auth'],
    visitOrder: ['https://example.com/shared'],
    authState: 'anonymous',
    authIntent: 'none',
    authMode: 'none',
    budgets: {
      maxDepth: 4,
      maxPages: 20,
      maxActions: 50,
      maxRetriesPerCandidate: 1,
      maxElapsedMs: 90_000,
      checkpointEveryActions: 3,
      sameOriginOnly: true,
    },
    coverage: {
      schemaVersion: 'coverage-summary.v1',
      discovered: 0,
      safeExecutable: 0,
      executed: 0,
      skipped: 0,
      unreachable: 0,
      failed: 0,
      looped: 0,
      coveragePct: 100,
      discoveredByType: {},
      skippedByCode: {},
    },
    ...overrides,
  };
}

function checkpoint(overrides: Partial<RunCheckpointV1> = {}): RunCheckpointV1 {
  return {
    schemaVersion: 'run-checkpoint.v1',
    checkpointId: 'checkpoint',
    createdAt: '2026-08-02T00:00:00.000Z',
    runId: 'run-1',
    url: 'https://example.com/shared',
    fingerprint: 'fp-auth',
    frontierCursor: 1,
    replaySteps: [],
    authState: 'anonymous',
    authIntent: 'none',
    authMode: 'none',
    frontierSnapshot: [],
    visitedFingerprints: ['fp-auth'],
    restoreStatus: 'pending',
    ...overrides,
  };
}

function selectorFor(node: FakeElement): string {
  if (node.id) {
    return `#${node.id}`;
  }
  const testId = node.getAttribute('data-testid');
  if (testId) {
    return `[data-testid="${testId.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
  }
  const role = node.getAttribute('role') || inferRole(node);
  return role && node.innerText ? `role=${role}[name="${node.innerText.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]` : '';
}

function inferRole(node: FakeElement): string {
  const tag = node.tagName.toLowerCase();
  if (tag === 'button') {
    return 'button';
  }
  if (tag === 'a') {
    return 'link';
  }
  if (tag === 'input') {
    return 'textbox';
  }
  return '';
}

function restoreGlobal(key: 'document' | 'window' | 'CSS', value: unknown): void {
  if (value === undefined) {
    Reflect.deleteProperty(globalThis, key);
    return;
  }
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
