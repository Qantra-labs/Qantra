import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type {
  CrawlStateV1,
  ExplorerProgressV1,
  ExplorerResultV1,
  FrontierItemV1,
  FunctionFindingV1,
  ReplayStepV1,
  RunCheckpointV1,
  RunRequest,
} from '../shared/contracts';
import type { AutomationPage } from './automation';
import {
  classifyCandidate,
  createEmptyCoverage,
  mergeExplorerBudgets,
  redactSecrets,
  summarizeCoverage,
} from './explorer-policy';

export interface RunExplorerOptions {
  runId: string;
  sessionId: string;
  artifactDirectory: string;
  now: () => Date;
  captureScreenshot: (name: string) => Promise<string | undefined>;
  onProgress?: ((progress: ExplorerProgressV1) => void) | undefined;
}

interface DomCandidate {
  label: string;
  selectorHint: string;
  actionType: FrontierItemV1['actionType'];
  href?: string | undefined;
  inputType?: string | undefined;
  download?: boolean | undefined;
  disabled?: boolean | undefined;
}

const MAX_DISCOVERY_PER_PAGE = 80;

export async function runExplorer(
  page: AutomationPage,
  request: RunRequest,
  options: RunExplorerOptions,
): Promise<ExplorerResultV1> {
  const budgets = mergeExplorerBudgets(request.explorer?.budgets);
  const started = Date.now();
  const seedUrl = request.url;
  const secretTokens = [request.credentials?.username, request.credentials?.password].filter((value): value is string =>
    Boolean(value),
  );
  const findings = new Map<string, FunctionFindingV1>();
  const checkpoints: RunCheckpointV1[] = [];
  const replaySteps: ReplayStepV1[] = [];
  const visitedFingerprints: string[] = [];
  const visitOrder: string[] = [];
  let frontierCursor = 0;
  let actionCount = 0;
  let loopedCount = 0;
  let currentFingerprint = await fingerprintPage(page);

  const state: CrawlStateV1 = {
    schemaVersion: 'crawl-state.v1',
    runId: options.runId,
    sessionId: options.sessionId,
    seedUrl,
    currentUrl: page.url(),
    currentFingerprint,
    frontierCursor,
    frontier: [],
    visitedFingerprints,
    visitOrder,
    authState: request.credentials ? 'authenticated' : 'anonymous',
    authMode: request.credentials ? 'credentials' : 'none',
    budgets,
    coverage: createEmptyCoverage(),
  };

  visitedFingerprints.push(currentFingerprint);
  visitOrder.push(page.url());

  await discoverCurrentPage(page, seedUrl, state, findings, options);
  const pending = (): FrontierItemV1[] =>
    state.frontier.filter((candidate) => !findings.has(candidate.candidateId) && !candidate.skipCode);

  while (pending().length > 0) {
    if (Date.now() - started > budgets.maxElapsedMs || actionCount >= budgets.maxActions) {
      markRemainingAsBudgetSkipped(state, findings);
      break;
    }

    const candidate = pending()[0];
    if (!candidate) {
      break;
    }

    frontierCursor += 1;
    state.frontierCursor = frontierCursor;
    options.onProgress?.(buildProgress('executing', `기능 실행: ${candidate.label}`, state, candidate));

    const urlBefore = page.url();
    try {
      if (page.url() !== candidate.origin) {
        options.onProgress?.(buildProgress('restoring', `기능 위치로 복구: ${candidate.label}`, state, candidate));
        await page.goto(candidate.origin, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      }
      await executeCandidate(page, candidate);
      actionCount += 1;
      await waitAfterAction();
      currentFingerprint = await fingerprintPage(page);
      state.currentUrl = page.url();
      state.currentFingerprint = currentFingerprint;

      const screenshot = await options.captureScreenshot(`explorer-${actionCount}-${safeFileName(candidate.label)}`);
      const replayStep: ReplayStepV1 = {
        candidateId: candidate.candidateId,
        actionType: candidate.actionType,
        selectorHint: candidate.selectorHint,
        urlBefore,
        urlAfter: page.url(),
      };
      replaySteps.push(replayStep);
      findings.set(candidate.candidateId, {
        candidateId: candidate.candidateId,
        label: candidate.label,
        status: 'executed',
        decisionReason: candidate.decisionReason ?? '안전 후보 실행 완료',
        mutationClass: candidate.mutationClass,
        sameOrigin: candidate.sameOrigin,
        pageUrl: page.url(),
        fingerprint: candidate.fingerprint,
        ...(screenshot ? { screenshot } : {}),
      });

      if (visitedFingerprints.includes(currentFingerprint)) {
        loopedCount += 1;
      } else {
        visitedFingerprints.push(currentFingerprint);
        visitOrder.push(page.url());
      }

      if (actionCount % budgets.checkpointEveryActions === 0) {
        checkpoints.push(createCheckpoint(page, state, replaySteps, secretTokens, options));
        const latestCheckpoint = checkpoints.at(-1);
        if (latestCheckpoint) {
          state.lastCheckpointId = latestCheckpoint.checkpointId;
        }
        options.onProgress?.(buildProgress('checkpointing', '탐색 체크포인트 저장', state, candidate));
      }

      if (visitedFingerprints.length <= budgets.maxDepth && visitOrder.length <= budgets.maxPages) {
        await discoverCurrentPage(page, seedUrl, state, findings, options);
      }

      if (page.url() !== seedUrl) {
        options.onProgress?.(buildProgress('backtracking', '기준 URL로 돌아가 다음 기능을 탐색합니다.', state, candidate));
        await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      }
    } catch (error) {
      const screenshot = await options.captureScreenshot(`explorer-${actionCount + 1}-failure`);
      findings.set(candidate.candidateId, {
        candidateId: candidate.candidateId,
        label: candidate.label,
        status: 'failed',
        decisionReason: redactSecrets(error instanceof Error ? error.message : String(error), secretTokens),
        mutationClass: candidate.mutationClass,
        sameOrigin: candidate.sameOrigin,
        pageUrl: page.url(),
        fingerprint: candidate.fingerprint,
        ...(screenshot ? { screenshot } : {}),
      });
      try {
        await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      } catch {
        // The failed finding already carries the evidence; continue best-effort.
      }
    }
  }

  const resultFindings = [...findings.values()];
  const coverage = summarizeCoverage(resultFindings);
  coverage.looped = loopedCount;
  state.coverage = coverage;
  options.onProgress?.(buildProgress('completed', `자동 탐색 완료: 안전 기능 ${coverage.executed}/${coverage.safeExecutable}개 실행`, state));

  return {
    schemaVersion: 'explorer-result.v1',
    runId: options.runId,
    seedUrl,
    finalUrl: page.url(),
    coverage,
    findings: resultFindings,
    checkpoints,
    budgets,
  };
}

async function discoverCurrentPage(
  page: AutomationPage,
  seedUrl: string,
  state: CrawlStateV1,
  findings: Map<string, FunctionFindingV1>,
  options: RunExplorerOptions,
): Promise<void> {
  options.onProgress?.(buildProgress('discovering', '현재 화면의 기능 후보를 수집합니다.', state));
  const fingerprint = await fingerprintPage(page);
  const rawCandidates = await page.evaluate<DomCandidate[], number>((limit) => {
    const selectors = [
      'a[href]',
      'button',
      '[role="button"]',
      '[role="menuitem"]',
      '[role="tab"]',
      'summary',
      'input:not([type="hidden"])',
      'select',
      'textarea',
    ];
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(selectors.join(',')))
      .filter((node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      })
      .slice(0, limit);

    return nodes.map((node, index) => {
      const element = node as HTMLElement & { disabled?: boolean; href?: string; type?: string };
      const text = (element.innerText || element.getAttribute('aria-label') || element.getAttribute('title') || '').trim();
      const id = element.id ? `#${CSS.escape(element.id)}` : '';
      const testId = element.getAttribute('data-testid');
      const selectorHint = testId
        ? `[data-testid="${testId.replaceAll('"', '\\"')}"]`
        : id || `${element.tagName.toLowerCase()}:nth-of-type(${index + 1})`;
      const tag = element.tagName.toLowerCase();
      const actionType =
        tag === 'a'
          ? 'navigate'
          : tag === 'input' || tag === 'textarea' || tag === 'select'
          ? 'fill'
          : element.getAttribute('role') === 'tab'
          ? 'open'
          : 'click';
      return {
        label: text || element.getAttribute('name') || element.getAttribute('placeholder') || selectorHint,
        selectorHint,
        actionType,
        href: element.href || undefined,
        inputType: element.type || undefined,
        download: element.hasAttribute('download'),
        disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true'),
      };
    });
  }, MAX_DISCOVERY_PER_PAGE);

  const classified = rawCandidates.map((candidate, index) =>
    classifyCandidate(
      {
        candidateId: stableCandidateId(page.url(), candidate.selectorHint, candidate.label, index),
        fingerprint,
        origin: page.url(),
        ...candidate,
      },
      seedUrl,
      state.budgets,
    ),
  );

  for (const candidate of classified) {
    if (!state.frontier.some((item) => item.candidateId === candidate.candidateId)) {
      state.frontier.push(candidate);
    }
    if (candidate.skipCode && !findings.has(candidate.candidateId)) {
      findings.set(candidate.candidateId, {
        candidateId: candidate.candidateId,
        label: candidate.label,
        status: candidate.skipCode === 'UNREACHABLE' ? 'unreachable' : 'skipped',
        decisionReason: candidate.skipReason ?? candidate.decisionReason ?? '안전 정책에 따라 건너뜀',
        mutationClass: candidate.mutationClass,
        sameOrigin: candidate.sameOrigin,
        skipCode: candidate.skipCode,
        pageUrl: page.url(),
        fingerprint: candidate.fingerprint,
      });
    }
  }

  state.coverage = summarizeCoverage([...findings.values()]);
  options.onProgress?.(buildProgress('safety_gate', `위험 후보 ${state.coverage.skipped}개를 실행 전 차단했습니다.`, state));
}

async function executeCandidate(page: AutomationPage, candidate: FrontierItemV1): Promise<void> {
  if (candidate.actionType === 'fill') {
    await page.fill(candidate.selectorHint, 'qantra-test');
    return;
  }
  await page.click(candidate.selectorHint);
}

async function fingerprintPage(page: AutomationPage): Promise<string> {
  const text = await page.evaluate<string, null>(() => {
    const visibleText = document.body?.innerText ?? '';
    const path = window.location.pathname;
    return `${path}::${visibleText.replace(/\s+/g, ' ').trim().slice(0, 500)}`;
  }, null);
  return hashText(text);
}

function createCheckpoint(
  page: AutomationPage,
  state: CrawlStateV1,
  replaySteps: ReplayStepV1[],
  secretTokens: string[],
  options: RunExplorerOptions,
): RunCheckpointV1 {
  return {
    schemaVersion: 'run-checkpoint.v1',
    checkpointId: randomUUID(),
    createdAt: options.now().toISOString(),
    runId: state.runId,
    url: page.url(),
    fingerprint: state.currentFingerprint,
    frontierCursor: state.frontierCursor,
    replaySteps: replaySteps.map((step) => ({
      candidateId: step.candidateId,
      actionType: step.actionType,
      selectorHint: redactSecrets(step.selectorHint, secretTokens),
      urlBefore: step.urlBefore,
      ...(step.urlAfter ? { urlAfter: step.urlAfter } : {}),
      ...(step.note ? { note: redactSecrets(step.note, secretTokens) } : {}),
    })),
    authState: state.authState,
    authMode: state.authMode,
    frontierSnapshot: state.frontier.map((candidate) => ({
      ...candidate,
      label: redactSecrets(candidate.label, secretTokens),
      selectorHint: redactSecrets(candidate.selectorHint, secretTokens),
      decisionReason: redactSecrets(candidate.decisionReason ?? '', secretTokens),
      ...(candidate.skipReason ? { skipReason: redactSecrets(candidate.skipReason, secretTokens) } : {}),
    })),
    visitedFingerprints: [...state.visitedFingerprints],
    redactionTokens: secretTokens.map(() => '[REDACTED]'),
    restoreStatus: 'pending',
  };
}

function markRemainingAsBudgetSkipped(state: CrawlStateV1, findings: Map<string, FunctionFindingV1>): void {
  for (const candidate of state.frontier) {
    if (findings.has(candidate.candidateId)) {
      continue;
    }
    findings.set(candidate.candidateId, {
      candidateId: candidate.candidateId,
      label: candidate.label,
      status: 'skipped',
      decisionReason: '탐색 예산을 초과해 자동 실행하지 않았습니다.',
      mutationClass: candidate.mutationClass,
      sameOrigin: candidate.sameOrigin,
      skipCode: 'BUDGET_EXHAUSTED',
      pageUrl: candidate.origin,
      fingerprint: candidate.fingerprint,
    });
  }
}

function buildProgress(
  phase: ExplorerProgressV1['phase'],
  message: string,
  state: CrawlStateV1,
  candidate?: FrontierItemV1,
): ExplorerProgressV1 {
  const queued = state.frontier.filter((item) => !item.skipCode).length;
  return {
    schemaVersion: 'explorer-progress.v1',
    phase,
    message,
    current: state.coverage.executed + state.coverage.failed,
    total: Math.max(state.coverage.safeExecutable, queued),
    coverage: state.coverage,
    frontier: {
      queued,
      active: candidate ? 1 : 0,
      exhausted: state.frontierCursor,
      skipped: state.coverage.skipped,
    },
    ...(state.lastCheckpointId ? { checkpointId: state.lastCheckpointId } : {}),
    ...(candidate ? { candidateId: candidate.candidateId } : {}),
    ...(candidate?.decisionReason ? { decisionReason: candidate.decisionReason } : {}),
    ...(candidate?.skipCode ? { skipCode: candidate.skipCode } : {}),
    aiRankUsed: false,
  };
}

async function waitAfterAction(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 250));
}

function stableCandidateId(url: string, selector: string, label: string, index: number): string {
  return `cand-${hashText(`${url}|${selector}|${label}|${index}`).slice(0, 12)}`;
}

function hashText(value: string): string {
  let hash = 5381;
  for (const char of value) {
    hash = (hash * 33) ^ char.charCodeAt(0);
  }
  return (hash >>> 0).toString(16);
}

function safeFileName(value: string): string {
  const sanitized = path
    .basename(value)
    .trim()
    .replace(/[^a-zA-Z0-9가-힣._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return sanitized || 'function';
}
