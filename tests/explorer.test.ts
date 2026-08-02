import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AutomationLocator, AutomationPage } from '../src/core/automation';
import { runExplorer } from '../src/core/explorer';
import { DEFAULT_EXPLORER_BUDGETS } from '../src/core/explorer-policy';
import type { ExplorerProgressV1, RunRequest } from '../src/shared/contracts';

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
  disabled?: boolean;
  visible?: boolean;
  options?: Array<{ value: string; label?: string; disabled?: boolean; selected?: boolean }>;
}

class FakeElement {
  readonly tagName: string;
  readonly innerText: string;
  readonly id: string;
  readonly href: string | undefined;
  readonly type: string | undefined;
  readonly disabled: boolean;
  readonly isContentEditable: boolean;
  readonly options: Array<{ value: string; label: string; textContent: string; disabled: boolean; selected: boolean }>;
  readonly selectedIndex: number;
  readonly style: { visibility: string; display: string };
  readonly rect: { width: number; height: number };
  private readonly attrs: Map<string, string>;

  constructor(options: FakeElementOptions) {
    this.tagName = options.tag.toUpperCase();
    this.innerText = options.text ?? '';
    this.id = options.id ?? '';
    this.href = options.href;
    this.type = options.type;
    this.disabled = options.disabled ?? false;
    this.isContentEditable =
      options.attrs?.contenteditable === '' || options.attrs?.contenteditable?.toLowerCase() === 'true';
    this.options = (options.options ?? [{ value: '', selected: true }, { value: 'active' }]).map((option) => ({
      value: option.value,
      label: option.label ?? option.value,
      textContent: option.label ?? option.value,
      disabled: option.disabled ?? false,
      selected: option.selected ?? false,
    }));
    this.selectedIndex = Math.max(0, (options.options ?? []).findIndex((option) => option.selected));
    this.attrs = new Map(Object.entries(options.attrs ?? {}));
    this.style = {
      visibility: options.visible === false ? 'hidden' : 'visible',
      display: options.visible === false ? 'none' : 'block',
    };
    this.rect = {
      width: options.visible === false ? 0 : 120,
      height: options.visible === false ? 0 : 32,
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

class FakeExplorerPage implements AutomationPage {
  readonly calls: string[] = [];
  readonly clickHandlers = new Map<string, string>();
  readonly fillHandlers = new Map<string, string>();
  readonly selectHandlers = new Map<string, string>();
  readonly pages = new Map<string, FakeDomPageDefinition>();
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
    this.currentUrl = url;
  }

  async click(selector: string): Promise<void> {
    this.calls.push(`click:${selector}`);
    this.currentUrl = this.clickHandlers.get(selector) ?? this.currentUrl;
  }

  async fill(selector: string, value: string): Promise<void> {
    this.calls.push(`fill:${selector}:${value}`);
    if (this.elementFor(selector)?.tagName.toLowerCase() === 'select') {
      throw new Error(`fill must not be used for select: ${selector}`);
    }
    this.currentUrl = this.fillHandlers.get(selector) ?? this.currentUrl;
  }

  async selectOption(selector: string, value: string): Promise<void> {
    this.calls.push(`selectOption:${selector}:${value}`);
    const element = this.elementFor(selector);
    if (!element || element.tagName.toLowerCase() !== 'select') {
      throw new Error(`selector is not a select: ${selector}`);
    }
    if (!element.options.some((option) => option.value === value && !option.disabled)) {
      throw new Error(`select option not available: ${selector}:${value}`);
    }
    this.currentUrl = this.selectHandlers.get(selector) ?? this.currentUrl;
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

  private elementFor(selector: string): FakeElement | undefined {
    return (this.pages.get(this.currentUrl)?.nodes ?? []).find((node) => selectorFor(node) === selector);
  }
}

describe('runExplorer', () => {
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

  it('uses the required default traversal budgets', async () => {
    const page = new FakeExplorerPage(seedUrl(), { text: 'Home', nodes: [] });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.budgets).toEqual(DEFAULT_EXPLORER_BUDGETS);
  });

  it('discovers visible DOM and ARIA candidates from a controlled 17-candidate fixture', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Dashboard',
      nodes: [
        el({ tag: 'a', text: 'Reports', href: 'https://example.com/reports' }),
        el({ tag: 'button', text: 'Open detail', attrs: { 'data-testid': 'open-detail' } }),
        el({ tag: 'div', attrs: { role: 'button', 'aria-label': 'ARIA action' } }),
        el({ tag: 'div', attrs: { role: 'link', 'aria-label': 'ARIA link' }, href: 'https://example.com/aria-link' }),
        el({ tag: 'div', attrs: { role: 'menuitem' }, text: 'Menu item' }),
        el({ tag: 'div', attrs: { role: 'tab' }, text: 'Settings tab' }),
        el({ tag: 'div', attrs: { role: 'checkbox', 'aria-label': 'Filter archived' } }),
        el({ tag: 'div', attrs: { role: 'switch', 'aria-label': 'Show disabled' } }),
        el({ tag: 'summary', text: 'More filters' }),
        el({ tag: 'input', attrs: { name: 'keyword' } }),
        el({
          tag: 'select',
          attrs: { 'aria-label': 'Status' },
          options: [
            { value: '', selected: true },
            { value: 'active' },
            { value: 'danger', disabled: true },
          ],
        }),
        el({ tag: 'textarea', attrs: { placeholder: 'Memo' } }),
        el({ tag: 'div', text: 'Focusable action', attrs: { tabindex: '0' } }),
        el({ tag: 'div', text: 'Search editor', attrs: { contenteditable: 'true' } }),
        el({ tag: 'button', id: 'refresh', text: 'Refresh' }),
        el({ tag: 'a', text: 'Help', href: 'https://example.com/help' }),
        el({ tag: 'button', attrs: { title: 'Titled action' } }),
      ],
    });

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { maxActions: 20 } } }), baseOptions());

    expect(result.coverage.discovered).toBe(17);
    expect(result.coverage.executed).toBe(16);
    expect(result.findings.find((finding) => finding.label === 'Memo')).toMatchObject({
      status: 'skipped',
      skipCode: 'DESTRUCTIVE_MUTATION',
    });
    expect(result.findings.map((finding) => finding.label)).toEqual(
      expect.arrayContaining([
        'Reports',
        'Open detail',
        'ARIA action',
        'ARIA link',
        'Menu item',
        'Settings tab',
        'Filter archived',
        'Show disabled',
        'More filters',
        'keyword',
        'Status',
        'Memo',
        'Focusable action',
        'Search editor',
        'Refresh',
        'Help',
        'Titled action',
      ]),
    );
    expect(page.calls).toContain('click:[data-testid="open-detail"]');
    expect(page.calls).toContain('click:role=button[name="ARIA action"]');
    expect(page.calls).toContain('click:role=checkbox[name="Filter archived"]');
    expect(page.calls).toContain('click:role=switch[name="Show disabled"]');
    expect(page.calls).toContain('click:#refresh');
    expect(page.calls).toContain('fill:role=textbox[name="keyword"]:qantra-test');
    expect(page.calls).toContain('selectOption:role=combobox[name="Status"]:active');
    expect(page.calls).toContain('fill:role=textbox[name="Search editor"]:qantra-test');
    expect(page.calls.some((call) => call.startsWith('fill:textarea'))).toBe(false);
  });

  it('blocks unsafe candidates before execution', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Danger zone',
      nodes: [
        el({ tag: 'button', id: 'delete', text: 'Remove record' }),
        el({ tag: 'button', id: 'logout', text: 'Logout' }),
        el({ tag: 'input', id: 'password', type: 'password' }),
        el({ tag: 'button', id: 'submit', text: 'Save form', type: 'submit' }),
        el({ tag: 'input', id: 'upload', type: 'file' }),
        el({ tag: 'a', id: 'report', text: 'Report', href: 'https://example.com/report.csv', attrs: { download: '' } }),
      ],
    });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.findings.map((finding) => finding.skipCode)).toEqual([
      'DESTRUCTIVE_MUTATION',
      'LOGOUT',
      'ACCOUNT_SECURITY_CHANGE',
      'DESTRUCTIVE_MUTATION',
      'FILE_UPLOAD',
      'DOWNLOAD',
    ]);
    expect(page.calls.some((call) => call.startsWith('click:') || call.startsWith('fill:'))).toBe(false);
  });

  it('retries a failing safe candidate according to maxRetriesPerCandidate', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Retry',
      nodes: [el({ tag: 'button', id: 'flaky', text: 'Open flaky panel' })],
    });
    let calls = 0;
    page.clickHandlers.set('#flaky', 'throw-once');
    page.click = async (selector: string): Promise<void> => {
      page.calls.push(`click:${selector}`);
      calls += 1;
      if (calls === 1) {
        throw new Error('temporary click failure');
      }
    };

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { maxRetriesPerCandidate: 1 } } }), baseOptions());

    expect(result.findings[0]).toMatchObject({ label: 'Open flaky panel', status: 'executed' });
    expect(page.calls.filter((call) => call === 'click:#flaky')).toHaveLength(2);
  });

  it('filters cross-origin candidates before same-page safe candidates execute', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Mixed origin',
      nodes: [
        el({ tag: 'a', id: 'external', text: 'Docs', href: 'https://docs.example.org/help' }),
        el({ tag: 'button', id: 'safe', text: 'Open safe panel' }),
      ],
    });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.findings[0]).toMatchObject({
      label: 'Docs',
      sameOrigin: false,
      skipCode: 'SAME_ORIGIN_DENIED',
    });
    expect(result.findings[1]).toMatchObject({ label: 'Open safe panel', status: 'executed', sameOrigin: true });
    expect(page.calls).toContain('click:#safe');
    expect(page.calls).not.toContain('click:#external');
  });

  it('marks remaining safe candidates as budget exhausted when action budget is reached', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Budget',
      nodes: [
        el({ tag: 'button', id: 'one', text: 'One' }),
        el({ tag: 'button', id: 'two', text: 'Two' }),
        el({ tag: 'button', id: 'three', text: 'Three' }),
      ],
    });

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { maxActions: 1 } } }), baseOptions());

    expect(result.coverage.executed).toBe(1);
    expect(result.coverage.safeExecutable).toBe(3);
    expect(result.coverage.coveragePct).toBe(33);
    expect(result.findings.filter((finding) => finding.skipCode === 'BUDGET_EXHAUSTED')).toHaveLength(2);
    expect(page.calls.filter((call) => call.startsWith('click:'))).toEqual(['click:#one']);
  });

  it('stops discovering deeper pages after the max depth budget', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Home',
      nodes: [el({ tag: 'button', id: 'next', text: 'Next' })],
    });
    page.pages.set('https://example.com/page-1', {
      text: 'Page 1',
      nodes: [el({ tag: 'button', id: 'deeper', text: 'Deeper' })],
    });
    page.clickHandlers.set('#next', 'https://example.com/page-1');

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { maxDepth: 1 } } }), baseOptions());

    expect(result.findings.map((finding) => finding.label)).toEqual(['Next']);
    expect(page.calls).toContain('click:#next');
    expect(page.calls).not.toContain('click:#deeper');
  });

  it('stops discovering additional pages after the max pages budget', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Home',
      nodes: [el({ tag: 'button', id: 'next', text: 'Next' })],
    });
    page.pages.set('https://example.com/page-1', {
      text: 'Page 1',
      nodes: [el({ tag: 'button', id: 'second', text: 'Second page action' })],
    });
    page.clickHandlers.set('#next', 'https://example.com/page-1');

    const result = await runExplorer(page, baseRequest({ explorer: { budgets: { maxPages: 1 } } }), baseOptions());

    expect(result.findings.map((finding) => finding.label)).toEqual(['Next']);
    expect(page.calls).toContain('click:#next');
    expect(page.calls).not.toContain('click:#second');
  });

  it('counts repeated page fingerprints as loops without rediscovering duplicate candidates', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Home',
      nodes: [
        el({ tag: 'button', id: 'stay-one', text: 'Stay one' }),
        el({ tag: 'button', id: 'stay-two', text: 'Stay two' }),
      ],
    });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.coverage.looped).toBe(2);
    expect(result.findings.map((finding) => finding.label)).toEqual(['Stay one', 'Stay two']);
    expect(result.coverage.discovered).toBe(2);
  });

  it('restores candidate origin before executing a queued candidate from another page', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Home',
      nodes: [
        el({ tag: 'button', id: 'to-detail', text: 'Detail' }),
        el({ tag: 'button', id: 'home-action', text: 'Home action' }),
      ],
    });
    page.pages.set('https://example.com/detail', {
      text: 'Detail',
      nodes: [el({ tag: 'button', id: 'detail-action', text: 'Detail action' })],
    });
    page.clickHandlers.set('#to-detail', 'https://example.com/detail');
    page.clickHandlers.set('#home-action', 'https://example.com/detail');

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.findings.map((finding) => finding.label)).toContain('Detail action');
    expect(page.calls).toContain('goto:https://example.com/detail');
    expect(page.calls).toContain('click:#detail-action');
  });

  it('emits progress with safe-only frontier counts and completed coverage', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Progress',
      nodes: [
        el({ tag: 'button', id: 'safe', text: 'Open safe panel' }),
        el({ tag: 'button', id: 'delete', text: 'Delete account' }),
      ],
    });
    const progress: ExplorerProgressV1[] = [];

    const result = await runExplorer(page, baseRequest(), baseOptions({ onProgress: (event) => progress.push(event) }));

    expect(result.coverage.safeExecutable).toBe(1);
    expect(progress.find((event) => event.phase === 'safety_gate')?.frontier).toMatchObject({
      queued: 1,
      skipped: 1,
    });
    expect(progress.at(-1)).toMatchObject({
      phase: 'completed',
      coverage: result.coverage,
      aiRankUsed: false,
    });
  });

  it('executes every safe reachable candidate while blocking destructive and external handlers in a controlled fixture', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Home',
      nodes: [
        el({ tag: 'button', id: 'to-reports', text: 'Open reports' }),
        el({ tag: 'button', id: 'to-settings', text: 'Open settings' }),
        el({ tag: 'button', id: 'to-audit', text: 'Open audit' }),
        el({ tag: 'button', id: 'delete-workspace', text: 'Delete workspace' }),
        el({ tag: 'button', id: 'reset-account', text: 'Reset account' }),
        el({ tag: 'a', id: 'external-docs', text: 'External docs', href: 'https://docs.example.org/help' }),
        el({
          tag: 'a',
          id: 'export-csv',
          text: 'Export CSV',
          href: 'https://example.com/export.csv',
          attrs: { download: '' },
        }),
      ],
    });
    page.pages.set('https://example.com/reports', {
      text: 'Reports',
      nodes: [
        el({ tag: 'input', attrs: { name: 'keyword' } }),
        el({ tag: 'button', id: 'open-chart', text: 'Open chart' }),
      ],
    });
    page.pages.set('https://example.com/settings', {
      text: 'Settings',
      nodes: [el({ tag: 'button', id: 'show-advanced', text: 'Show advanced' })],
    });
    page.pages.set('https://example.com/audit', {
      text: 'Audit',
      nodes: [
        el({
          tag: 'select',
          attrs: { 'aria-label': 'Status' },
          options: [
            { value: '', selected: true },
            { value: 'open' },
            { value: 'delete', disabled: true },
          ],
        }),
        el({ tag: 'button', id: 'open-log', text: 'Open log' }),
      ],
    });
    page.clickHandlers.set('#to-reports', 'https://example.com/reports');
    page.clickHandlers.set('#to-settings', 'https://example.com/settings');
    page.clickHandlers.set('#to-audit', 'https://example.com/audit');

    const blockedClickHandler = vi.fn();
    const blockedFillHandler = vi.fn();
    const blockedSelectors = new Set(['#delete-workspace', '#reset-account', '#external-docs', '#export-csv']);
    const originalClick = page.click.bind(page);
    const originalFill = page.fill.bind(page);
    page.click = vi.fn(async (selector: string) => {
      if (blockedSelectors.has(selector)) {
        blockedClickHandler(selector);
      }
      await originalClick(selector);
    });
    page.fill = vi.fn(async (selector: string, value: string) => {
      if (blockedSelectors.has(selector)) {
        blockedFillHandler(selector, value);
      }
      await originalFill(selector, value);
    });
    const progress: ExplorerProgressV1[] = [];

    const result = await runExplorer(
      page,
      baseRequest({ explorer: { budgets: { checkpointEveryActions: 1, maxActions: 8 } } }),
      baseOptions({ onProgress: (event) => progress.push(event) }),
    );

    expect(result.coverage).toMatchObject({
      discovered: 12,
      safeExecutable: 8,
      executed: 8,
      skipped: 4,
      coveragePct: 100,
    });
    expect(result.coverage.skippedByCode).toMatchObject({
      DESTRUCTIVE_MUTATION: 1,
      ACCOUNT_SECURITY_CHANGE: 1,
      SAME_ORIGIN_DENIED: 1,
      DOWNLOAD: 1,
    });
    expect(result.findings.filter((finding) => finding.mutationClass === 'destructive')).toHaveLength(2);
    expect(result.findings.filter((finding) => finding.mutationClass === 'external')).toHaveLength(2);
    expect(result.findings.filter((finding) => finding.status === 'executed').map((finding) => finding.label)).toEqual(
      expect.arrayContaining([
        'Open reports',
        'Open settings',
        'Open audit',
        'keyword',
        'Open chart',
        'Show advanced',
        'Status',
        'Open log',
      ]),
    );
    expect(progress.filter((event) => event.phase === 'backtracking')).toHaveLength(8);
    expect(page.calls).toContain('goto:https://example.com/reports');
    expect(page.calls).toContain('goto:https://example.com/settings');
    expect(page.calls).toContain('goto:https://example.com/audit');
    expect(page.calls).not.toContain('click:#delete-workspace');
    expect(page.calls).not.toContain('click:#reset-account');
    expect(page.calls).not.toContain('click:#external-docs');
    expect(page.calls).not.toContain('click:#export-csv');
    expect(blockedClickHandler).not.toHaveBeenCalled();
    expect(blockedFillHandler).not.toHaveBeenCalled();
  });

  it('executes select candidates with a safe non-disabled option instead of fill', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Filters',
      nodes: [
        el({
          tag: 'select',
          attrs: { 'aria-label': 'Status filter' },
          options: [
            { value: '', selected: true },
            { value: 'closed', disabled: true },
            { value: 'open' },
          ],
        }),
      ],
    });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.findings[0]).toMatchObject({ label: 'Status filter', status: 'executed' });
    expect(page.calls).toContain('selectOption:role=combobox[name="Status filter"]:open');
    expect(page.calls.some((call) => call.startsWith('fill:role=combobox[name="Status filter"]'))).toBe(false);
  });

  it('skips select candidates when enabled non-current options are unsafe by label or value', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Actions',
      nodes: [
        el({
          tag: 'select',
          attrs: { 'aria-label': 'Status filter' },
          options: [
            { value: '', label: 'Choose', selected: true },
            { value: 'delete-now', label: 'Archive' },
            { value: 'report', label: 'Export CSV' },
            { value: 'account', label: 'Profile settings' },
          ],
        }),
      ],
    });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.findings[0]).toMatchObject({
      label: 'Status filter',
      status: 'unreachable',
      skipCode: 'UNREACHABLE',
    });
    expect(page.calls.some((call) => call.startsWith('selectOption:role=combobox[name="Status filter"]'))).toBe(false);
  });

  it('chooses a safe select option from a mixed option list', async () => {
    const page = new FakeExplorerPage(seedUrl(), {
      text: 'Filters',
      nodes: [
        el({
          tag: 'select',
          attrs: { 'aria-label': 'Status filter' },
          options: [
            { value: '', label: 'Choose', selected: true },
            { value: 'delete-now', label: 'Archive' },
            { value: 'report', label: 'Export CSV' },
            { value: 'open', label: 'Open' },
          ],
        }),
      ],
    });

    const result = await runExplorer(page, baseRequest(), baseOptions());

    expect(result.findings[0]).toMatchObject({ label: 'Status filter', status: 'executed' });
    expect(page.calls).toContain('selectOption:role=combobox[name="Status filter"]:open');
    expect(page.calls.some((call) => call.includes(':delete-now') || call.includes(':report'))).toBe(false);
  });
});

function baseRequest(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    url: seedUrl(),
    purpose: 'automatic explorer test',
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

function selectorFor(node: FakeElement): string {
  if (node.id) {
    return `#${node.id}`;
  }
  const testId = node.getAttribute('data-testid');
  if (testId) {
    return `[data-testid="${testId.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
  }
  const role = node.getAttribute('role') || inferRole(node);
  const name = node.innerText || node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('name');
  if (role && name) {
    return `role=${role}[name="${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
  }
  const tag = node.tagName.toLowerCase();
  const attrName = node.getAttribute('name');
  return attrName ? `${tag}[name="${attrName.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]` : '';
}

function inferRole(node: FakeElement): string {
  const tag = node.tagName.toLowerCase();
  if (tag === 'a') {
    return 'link';
  }
  if (tag === 'button') {
    return 'button';
  }
  if (tag === 'select') {
    return 'combobox';
  }
  if (tag === 'textarea' || node.isContentEditable) {
    return 'textbox';
  }
  if (tag === 'input') {
    const type = node.type?.toLowerCase() ?? '';
    if (type === 'checkbox' || type === 'radio' || type === 'search') {
      return type === 'search' ? 'searchbox' : type;
    }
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
