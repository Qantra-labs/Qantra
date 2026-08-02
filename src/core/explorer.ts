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
  controlName?: string | undefined;
  placeholder?: string | undefined;
  role?: string | undefined;
  download?: boolean | undefined;
  disabled?: boolean | undefined;
  optionValue?: string | undefined;
}

interface ExplorerRedactor {
  text: (value: string) => string;
  optionalText: (value: string | undefined) => string | undefined;
  url: (value: string) => string;
  fileName: (value: string) => string;
  replayStep: (step: ReplayStepV1) => ReplayStepV1;
  frontierItem: (candidate: FrontierItemV1) => FrontierItemV1;
  finding: (finding: FunctionFindingV1) => FunctionFindingV1;
  checkpoint: (checkpoint: RunCheckpointV1) => RunCheckpointV1;
  progress: (progress: ExplorerProgressV1) => ExplorerProgressV1;
  result: (result: ExplorerResultV1) => ExplorerResultV1;
}

interface RestoreReplayCounts {
  required: number;
  applied: number;
  skipped: number;
}

interface RestoreFailure {
  reason: string;
  counts: RestoreReplayCounts;
}

export async function runExplorer(
  page: AutomationPage,
  request: RunRequest,
  options: RunExplorerOptions,
): Promise<ExplorerResultV1> {
  const budgets = mergeExplorerBudgets(request.explorer?.budgets);
  const startedAt = options.now();
  const started = Date.now();
  const seedUrl = request.url;
  const secretTokens = [request.credentials?.username, request.credentials?.password].filter((value): value is string =>
    Boolean(value),
  );
  const redactor = createExplorerRedactor(secretTokens);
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
    authState: 'anonymous',
    authIntent: request.credentials ? 'credentials' : 'none',
    authMode: request.credentials ? 'credentials' : 'none',
    budgets,
    coverage: createEmptyCoverage(),
  };

  visitedFingerprints.push(currentFingerprint);
  visitOrder.push(page.url());

  if (await discoverCurrentPage(page, seedUrl, state, findings, options, redactor)) {
    saveCheckpoint(page, state, replaySteps, redactor, options, checkpoints);
  }
  const pending = (): FrontierItemV1[] =>
    state.frontier.filter((candidate) => !findings.has(candidate.candidateId) && !candidate.skipCode);

  exploration: while (pending().length > 0) {
    if (!hasExecutionBudget(started, actionCount, budgets.maxActions, budgets.maxElapsedMs)) {
      markRemainingAsBudgetSkipped(state, findings, redactor);
      break;
    }

    const candidate = pending()[0];
    if (!candidate) {
      break;
    }

    frontierCursor += 1;
    state.frontierCursor = frontierCursor;
    emitProgress(options, redactor, buildProgress('executing', `기능 실행: ${redactor.text(candidate.label)}`, state, candidate));
    const branchCheckpoint = saveCheckpoint(page, state, replaySteps, redactor, options, checkpoints);

    const maxAttempts = budgets.maxRetriesPerCandidate + 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (!hasExecutionBudget(started, actionCount, budgets.maxActions, budgets.maxElapsedMs)) {
        markRemainingAsBudgetSkipped(state, findings, redactor);
        break exploration;
      }

      let urlBefore = page.url();
      try {
        if (page.url() !== candidate.origin) {
          emitProgress(options, redactor, buildProgress('restoring', `기능 위치로 복구: ${redactor.text(candidate.label)}`, state, candidate));
          const checkpointToRestore =
            findRestoreCheckpoint(candidate, state, checkpoints, redactor) ??
            (isRestoreCheckpointMatch(branchCheckpoint, candidate, state, redactor) ? branchCheckpoint : undefined);
          if (!checkpointToRestore) {
            findings.set(candidate.candidateId, {
              candidateId: candidate.candidateId,
              label: redactor.text(candidate.label),
              status: 'unreachable',
              decisionReason: 'no auth-compatible checkpoint found for candidate origin',
              mutationClass: candidate.mutationClass,
              sameOrigin: candidate.sameOrigin,
              skipCode: 'UNREACHABLE',
              pageUrl: redactor.url(candidate.origin),
              fingerprint: candidate.fingerprint,
              evidence: {
                consoleErrors: 0,
                networkErrors: 0,
              },
            });
            continue exploration;
          }
          const restoreResult = await restoreCheckpoint(
            page,
            checkpointToRestore,
            candidate.origin,
            redactor,
            budgets.maxActions,
          );
          state.lastCheckpointId = checkpointToRestore.checkpointId;
          emitProgress(
            options,
            redactor,
            buildProgress('restoring', `기능 위치 복구 ${restoreResult.ok ? '완료' : '실패'}: ${redactor.text(candidate.label)}`, state, candidate),
          );
          if (!restoreResult.ok) {
            markAuthLostAfterFailedRestore(state, checkpointToRestore);
            findings.set(candidate.candidateId, {
              candidateId: candidate.candidateId,
              label: redactor.text(candidate.label),
              status: 'unreachable',
              decisionReason: restoreResult.reason,
              mutationClass: candidate.mutationClass,
              sameOrigin: candidate.sameOrigin,
              skipCode: 'UNREACHABLE',
              pageUrl: redactor.url(candidate.origin),
              fingerprint: candidate.fingerprint,
              evidence: {
                consoleErrors: 0,
                networkErrors: 0,
              },
            });
            continue exploration;
          }
          await confirmAuthAfterSuccessfulRestore(page, state, checkpointToRestore);
          urlBefore = page.url();
        }
        await executeCandidate(page, candidate);
        actionCount += 1;
        await waitAfterAction();
        currentFingerprint = await fingerprintPage(page);
        state.currentUrl = page.url();
        state.currentFingerprint = currentFingerprint;

        const screenshot = redactor.optionalText(
          await options.captureScreenshot(`explorer-${actionCount}-${redactor.fileName(candidate.label)}`),
        );
        const replayStep: ReplayStepV1 = {
          candidateId: candidate.candidateId,
          description: redactor.text(candidate.label),
          actionType: candidate.actionType,
          selectorHint: candidate.selectorHint,
          ...(candidate.optionValue ? { optionValue: candidate.optionValue } : {}),
          urlBefore,
          urlAfter: page.url(),
        };
        replaySteps.push(replayStep);
        findings.set(candidate.candidateId, {
          candidateId: candidate.candidateId,
          label: redactor.text(candidate.label),
          status: 'executed',
          decisionReason: redactor.text(candidate.decisionReason ?? '안전 후보 실행 완료'),
          mutationClass: candidate.mutationClass,
          sameOrigin: candidate.sameOrigin,
          pageUrl: redactor.url(page.url()),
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
          saveCheckpoint(page, state, replaySteps, redactor, options, checkpoints);
          emitProgress(options, redactor, buildProgress('checkpointing', '탐색 체크포인트 저장', state, candidate));
        }

        if (visitedFingerprints.length <= budgets.maxDepth && visitOrder.length <= budgets.maxPages) {
          if (await discoverCurrentPage(page, seedUrl, state, findings, options, redactor)) {
            saveCheckpoint(page, state, replaySteps, redactor, options, checkpoints);
          }
        }

        if (page.url() !== seedUrl) {
          emitProgress(options, redactor, buildProgress('backtracking', '기준 URL로 돌아가 다음 기능을 탐색합니다.', state, candidate));
          await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        }
        continue exploration;
      } catch (error) {
        lastError = error;
        actionCount += 1;
        if (attempt < maxAttempts && hasExecutionBudget(started, actionCount, budgets.maxActions, budgets.maxElapsedMs)) {
          try {
            await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
          } catch {
            // The final failure path below records the original action error.
          }
          continue;
        }
      }
    }

    const screenshot = redactor.optionalText(await options.captureScreenshot(`explorer-${actionCount}-failure`));
    findings.set(candidate.candidateId, {
      candidateId: candidate.candidateId,
      label: redactor.text(candidate.label),
      status: 'failed',
      decisionReason: redactor.text(lastError instanceof Error ? lastError.message : String(lastError)),
      mutationClass: candidate.mutationClass,
      sameOrigin: candidate.sameOrigin,
      pageUrl: redactor.url(page.url()),
      fingerprint: candidate.fingerprint,
      ...(screenshot ? { screenshot } : {}),
    });
    try {
      await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    } catch {
      // The failed finding already carries the evidence; continue best-effort.
    }
  }

  if (!hasExecutionBudget(started, actionCount, budgets.maxActions, budgets.maxElapsedMs)) {
    markRemainingAsBudgetSkipped(state, findings, redactor);
  }

  const resultFindings = [...findings.values()];
  const coverage = summarizeCoverage(resultFindings);
  coverage.looped = loopedCount;
  state.coverage = coverage;
  emitProgress(options, redactor, buildProgress('completed', `자동 탐색 완료: 안전 기능 ${coverage.executed}/${coverage.safeExecutable}개 실행`, state));
  const finishedAt = options.now();
  const screenshots = resultFindings.flatMap((finding) => (finding.screenshot ? [finding.screenshot] : []));

  return redactor.result({
    schemaVersion: 'explorer-result.v1',
    runId: options.runId,
    status: resultFindings.some((finding) => finding.status === 'failed' || finding.status === 'unreachable') ? 'FAIL' : 'PASS',
    title: 'Automatic explorer crawl',
    purpose: request.purpose,
    url: redactor.url(seedUrl),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    seedUrl: redactor.url(seedUrl),
    finalUrl: redactor.url(page.url()),
    fullCrawl: redactCrawlState(state, redactor),
    coverage,
    findings: resultFindings,
    checkpoints,
    budgets,
    screenshots,
    consoleErrors: [],
    networkErrors: [],
    artifactDirectory: redactor.text(options.artifactDirectory),
    redactionApplied: secretTokens.length > 0 || redactor.url(seedUrl) !== seedUrl,
    redactionVersion: 'explorer-redaction.v1',
  });
}

async function discoverCurrentPage(
  page: AutomationPage,
  seedUrl: string,
  state: CrawlStateV1,
  findings: Map<string, FunctionFindingV1>,
  options: RunExplorerOptions,
  redactor: ExplorerRedactor,
): Promise<boolean> {
  emitProgress(options, redactor, buildProgress('discovering', '현재 화면의 기능 후보를 수집합니다.', state));
  const fingerprint = await fingerprintPage(page);
  const discoveryLimit = Math.max(0, state.budgets.maxActions + state.budgets.maxPages + state.budgets.maxDepth);
  const rawCandidates = await page.evaluate<DomCandidate[], number>((limit) => {
    const selectors = [
      'a[href]',
      'button',
      '[role="link"]',
      '[role="button"]',
      '[role="menuitem"]',
      '[role="tab"]',
      '[role="checkbox"]',
      '[role="switch"]',
      'summary',
      'input:not([type="hidden"])',
      'select',
      'textarea',
      '[tabindex]:not([tabindex="-1"])',
      '[contenteditable="true"]',
      '[contenteditable=""]',
    ];
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(selectors.join(',')))
      .filter((node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      })
      .slice(0, limit);

    return nodes.map((node) => {
      const element = node as HTMLElement & { disabled?: boolean; href?: string; type?: string };
      const tag = element.tagName.toLowerCase();
      const role = inferRole(element, tag);
      const controlName = element.getAttribute('name') || '';
      const placeholder = element.getAttribute('placeholder') || '';
      const text = (
        element.innerText ||
        element.getAttribute('aria-label') ||
        element.getAttribute('title') ||
        placeholder ||
        controlName ||
        ''
      ).trim();
      const id = element.id ? `#${CSS.escape(element.id)}` : '';
      const testId = element.getAttribute('data-testid');
      const selectorHint =
        testId ? `[data-testid="${escapeAttribute(testId)}"]` : id || roleSelector(role, text) || attributeSelector(tag, element) || cssPath(element);
      const inputType = element.type || undefined;
      const actionType = inferActionType(element, tag, role, inputType);
      const optionValue = tag === 'select' ? firstSafeOptionValue(element as HTMLSelectElement) : undefined;
      return {
        label: text || element.getAttribute('name') || element.getAttribute('placeholder') || selectorHint,
        selectorHint,
        actionType,
        href: element.href || undefined,
        inputType,
        controlName,
        placeholder,
        role,
        download: element.hasAttribute('download'),
        disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true'),
        optionValue,
      };
    });

    function inferRole(element: HTMLElement, tag: string): string {
      const explicitRole = element.getAttribute('role');
      if (explicitRole) {
        return explicitRole.toLowerCase();
      }
      if (tag === 'a') {
        return 'link';
      }
      if (tag === 'button') {
        return 'button';
      }
      if (tag === 'select') {
        return 'combobox';
      }
      if (tag === 'textarea' || element.isContentEditable) {
        return 'textbox';
      }
      if (tag === 'input') {
        const type = (element as HTMLInputElement).type?.toLowerCase() ?? '';
        if (type === 'checkbox' || type === 'radio' || type === 'search') {
          return type === 'search' ? 'searchbox' : type;
        }
        return 'textbox';
      }
      return '';
    }

    function inferActionType(
      element: HTMLElement & { type?: string },
      tag: string,
      role: string,
      inputType: string | undefined,
    ): DomCandidate['actionType'] {
      if (inputType?.toLowerCase() === 'submit') {
        return 'submit';
      }
      if (tag === 'a' || role === 'link') {
        return 'navigate';
      }
      if (tag === 'select') {
        return 'select';
      }
      if (tag === 'input' || tag === 'textarea' || element.isContentEditable) {
        return 'fill';
      }
      if (role === 'checkbox' || role === 'switch') {
        return 'toggle';
      }
      if (element.getAttribute('role') === 'tab') {
        return 'open';
      }
      return 'click';
    }

    function roleSelector(role: string, name: string): string {
      return role && name ? `role=${role}[name="${escapeAttribute(name)}"]` : '';
    }

    function attributeSelector(tag: string, element: HTMLElement): string {
      const name = element.getAttribute('name');
      if (name) {
        return `${tag}[name="${escapeAttribute(name)}"]`;
      }
      const placeholder = element.getAttribute('placeholder');
      if (placeholder) {
        return `${tag}[placeholder="${escapeAttribute(placeholder)}"]`;
      }
      return '';
    }

    function cssPath(element: HTMLElement): string {
      const tag = element.tagName.toLowerCase();
      const parent = element.parentElement;
      if (!parent) {
        return `${tag}:nth-of-type(1)`;
      }
      const sameTagSiblings = Array.from(parent.children).filter((sibling) => sibling.tagName === element.tagName);
      const siblingIndex = Math.max(1, sameTagSiblings.indexOf(element) + 1);
      return `${cssPath(parent)} > ${tag}:nth-of-type(${siblingIndex})`;
    }

    function escapeAttribute(value: string): string {
      return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    }

    function firstSafeOptionValue(element: HTMLSelectElement): string | undefined {
      const options = Array.from(element.options);
      const currentIndex = Math.max(0, element.selectedIndex);
      const preferred = options.find((option, index) => index !== currentIndex && !option.disabled && option.value !== '');
      const fallback = options.find((option) => !option.disabled && option.value !== '');
      return preferred?.value || fallback?.value || undefined;
    }
  }, discoveryLimit);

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

  let addedCandidate = false;
  for (const candidate of classified) {
    if (!state.frontier.some((item) => item.candidateId === candidate.candidateId)) {
      state.frontier.push(candidate);
      addedCandidate = true;
    }
    if (candidate.skipCode && !findings.has(candidate.candidateId)) {
      findings.set(candidate.candidateId, {
        candidateId: candidate.candidateId,
        label: redactor.text(candidate.label),
        status: candidate.skipCode === 'UNREACHABLE' ? 'unreachable' : 'skipped',
        decisionReason: redactor.text(candidate.skipReason ?? candidate.decisionReason ?? '안전 정책에 따라 건너뜀'),
        mutationClass: candidate.mutationClass,
        sameOrigin: candidate.sameOrigin,
        skipCode: candidate.skipCode,
        pageUrl: redactor.url(page.url()),
        fingerprint: candidate.fingerprint,
      });
    }
  }

  state.coverage = summarizeCoverage([...findings.values()]);
  emitProgress(options, redactor, buildProgress('safety_gate', `위험 후보 ${state.coverage.skipped}개를 실행 전 차단했습니다.`, state));
  return addedCandidate;
}

async function executeCandidate(page: AutomationPage, candidate: FrontierItemV1): Promise<void> {
  if (candidate.actionType === 'select') {
    if (!candidate.optionValue) {
      throw new Error(`select candidate has no safe option: ${candidate.selectorHint}`);
    }
    await page.selectOption(candidate.selectorHint, candidate.optionValue);
    return;
  }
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
  redactor: ExplorerRedactor,
  options: RunExplorerOptions,
): RunCheckpointV1 {
  return {
    schemaVersion: 'run-checkpoint.v1',
    checkpointId: randomUUID(),
    createdAt: options.now().toISOString(),
    runId: state.runId,
    url: redactor.url(page.url()),
    fingerprint: state.currentFingerprint,
    frontierCursor: state.frontierCursor,
    replaySteps: replaySteps.map(redactor.replayStep),
    authState: state.authState,
    authIntent: state.authIntent,
    authMode: state.authMode,
    frontierSnapshot: state.frontier.map(redactor.frontierItem),
    visitedFingerprints: [...state.visitedFingerprints],
    restoreStatus: 'pending',
  };
}

function saveCheckpoint(
  page: AutomationPage,
  state: CrawlStateV1,
  replaySteps: ReplayStepV1[],
  redactor: ExplorerRedactor,
  options: RunExplorerOptions,
  checkpoints: RunCheckpointV1[],
): RunCheckpointV1 {
  confirmAuthAtCheckpoint(page, state, replaySteps);
  const checkpoint = createCheckpoint(page, state, replaySteps, redactor, options);
  checkpoints.push(checkpoint);
  state.lastCheckpointId = checkpoint.checkpointId;
  return checkpoint;
}

export function findRestoreCheckpoint(
  candidate: FrontierItemV1,
  state: CrawlStateV1,
  checkpoints: RunCheckpointV1[],
  redactor: { url: (value: string) => string },
): RunCheckpointV1 | undefined {
  return checkpoints
    .filter((checkpoint) => isRestoreCheckpointMatch(checkpoint, candidate, state, redactor))
    .at(-1);
}

function isRestoreCheckpointMatch(
  checkpoint: RunCheckpointV1,
  candidate: FrontierItemV1,
  state: CrawlStateV1,
  redactor: { url: (value: string) => string },
): boolean {
  return (
    checkpoint.url === redactor.url(candidate.origin) &&
    checkpoint.authState === state.authState &&
    checkpoint.authMode === state.authMode &&
    checkpoint.restoreStatus !== 'failed'
  );
}

function confirmAuthAtCheckpoint(page: AutomationPage, state: CrawlStateV1, replaySteps: ReplayStepV1[]): void {
  if (state.authIntent !== 'credentials' || replaySteps.length === 0) {
    return;
  }
  state.authMode = 'credentials';
  if (hasRuntimeAuthEvidence(page.url())) {
    state.authState = 'authenticated';
  } else if (state.authState === 'anonymous') {
    state.authState = 'pending';
  }
}

async function confirmAuthAfterSuccessfulRestore(
  page: AutomationPage,
  state: CrawlStateV1,
  checkpoint: RunCheckpointV1,
): Promise<void> {
  if (state.authIntent !== 'credentials' || checkpoint.replaySteps.length === 0) {
    return;
  }
  state.authMode = 'credentials';
  if (hasRuntimeAuthEvidence(page.url()) || (await pageHasRuntimeAuthEvidence(page))) {
    state.authState = 'authenticated';
  } else if (state.authState === 'anonymous') {
    state.authState = 'pending';
  }
}

function markAuthLostAfterFailedRestore(state: CrawlStateV1, checkpoint: RunCheckpointV1): void {
  if (state.authIntent === 'credentials' && checkpoint.authState === 'authenticated') {
    state.authState = 'lost';
  }
}

async function pageHasRuntimeAuthEvidence(page: AutomationPage): Promise<boolean> {
  try {
    return await page.evaluate<boolean, null>(() => {
      const visibleText = document.body?.innerText ?? '';
      return /\b(authenticated|protected|dashboard|signed\s+in|logged\s+in)\b/i.test(visibleText);
    }, null);
  } catch {
    return false;
  }
}

function hasRuntimeAuthEvidence(value: string): boolean {
  return /\/(account|protected|secure|settings|admin|profile)(?:[/?#]|$)/i.test(value);
}

function redactCrawlState(state: CrawlStateV1, redactor: ExplorerRedactor): CrawlStateV1 {
  return {
    ...state,
    seedUrl: redactor.url(state.seedUrl),
    currentUrl: redactor.url(state.currentUrl),
    frontier: state.frontier.map(redactor.frontierItem),
    visitedFingerprints: [...state.visitedFingerprints],
    visitOrder: state.visitOrder.map(redactor.url),
  };
}

async function restoreCheckpoint(
  page: AutomationPage,
  checkpoint: RunCheckpointV1,
  targetUrl: string,
  redactor: ExplorerRedactor,
  maxReplaySteps: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const counts: RestoreReplayCounts = { required: 0, applied: 0, skipped: 0 };
  try {
    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    const replayableSteps = checkpoint.replaySteps.slice(0, Math.max(0, maxReplaySteps));
    let requiredReplayStarted = false;
    let lastUrlMismatch: string | undefined;
    if (checkpoint.replaySteps.length > replayableSteps.length) {
      throw restoreFailure('required replay steps exceeded replay budget', {
        required: checkpoint.replaySteps.length,
        applied: 0,
        skipped: checkpoint.replaySteps.length - replayableSteps.length,
      });
    }
    for (const step of replayableSteps) {
      if (!requiredReplayStarted && step.urlBefore !== redactor.url(page.url())) {
        counts.skipped += 1;
        lastUrlMismatch = `replay URL mismatch for ${step.candidateId}: expected ${step.urlBefore}, got ${page.url()}`;
        continue;
      }

      requiredReplayStarted = true;
      counts.required += 1;
      const skipReason = validateRequiredReplayStep(page, step, redactor);
      if (skipReason) {
        counts.skipped += 1;
        throw restoreFailure(skipReason, counts);
      }
      await executeReplayStep(page, step);
      await waitAfterAction();
      counts.applied += 1;
    }
    const restoredFingerprint = await fingerprintPage(page);
    if (checkpoint.fingerprint !== restoredFingerprint) {
      throw restoreFailure(lastUrlMismatch ?? `restore fingerprint mismatch for ${redactor.url(page.url())}`, counts);
    }
    checkpoint.restoreStatus = 'restored';
    delete checkpoint.restoreFailureReason;
    return { ok: true };
  } catch (error) {
    const failure = normalizeRestoreFailure(error, counts, redactor);
    const reason = formatRestoreFailure(failure);
    checkpoint.restoreStatus = 'failed';
    checkpoint.restoreFailureReason = reason;
    return { ok: false, reason };
  }
}

async function executeReplayStep(page: AutomationPage, step: ReplayStepV1): Promise<void> {
  if (step.actionType === 'select') {
    if (!step.optionValue) {
      throw new Error(`select replay step has no safe option: ${step.selectorHint}`);
    }
    await page.selectOption(step.selectorHint, step.optionValue);
    return;
  }
  if (step.actionType === 'fill') {
    await page.fill(step.selectorHint, 'qantra-test');
    return;
  }
  await page.click(step.selectorHint);
}

function validateRequiredReplayStep(page: AutomationPage, step: ReplayStepV1, redactor: ExplorerRedactor): string | undefined {
  if (!isSafeReplayStep(step)) {
    return `unsafe replay step skipped for ${step.candidateId}`;
  }
  if (step.urlBefore !== redactor.url(page.url())) {
    return `replay URL mismatch for ${step.candidateId}: expected ${step.urlBefore}, got ${page.url()}`;
  }
  return undefined;
}

function isSafeReplayStep(step: ReplayStepV1): boolean {
  const serialized = JSON.stringify(step).toLowerCase();
  const blockedTerms = [
    'storageState',
    'cookie',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'authorization',
    'bearer ',
    'token',
    'browserProfile',
  ].map((term) => term.toLowerCase());
  return !blockedTerms.some((term) => serialized.includes(term));
}

function restoreFailure(reason: string, counts: RestoreReplayCounts): RestoreFailure {
  return { reason, counts: { ...counts } };
}

function normalizeRestoreFailure(error: unknown, counts: RestoreReplayCounts, redactor: ExplorerRedactor): RestoreFailure {
  if (isRestoreFailure(error)) {
    return {
      reason: redactor.text(error.reason),
      counts: error.counts,
    };
  }
  return {
    reason: redactor.text(error instanceof Error ? error.message : String(error)),
    counts,
  };
}

function isRestoreFailure(error: unknown): error is RestoreFailure {
  return (
    typeof error === 'object' &&
    error !== null &&
    'reason' in error &&
    'counts' in error &&
    typeof (error as { reason?: unknown }).reason === 'string'
  );
}

function formatRestoreFailure(failure: RestoreFailure): string {
  const { required, applied, skipped } = failure.counts;
  return `${failure.reason} (replay required=${required}, applied=${applied}, skipped=${skipped})`;
}

function markRemainingAsBudgetSkipped(
  state: CrawlStateV1,
  findings: Map<string, FunctionFindingV1>,
  redactor: ExplorerRedactor,
): void {
  for (const candidate of state.frontier) {
    if (findings.has(candidate.candidateId)) {
      continue;
    }
    findings.set(candidate.candidateId, {
      candidateId: candidate.candidateId,
      label: redactor.text(candidate.label),
      status: 'skipped',
      decisionReason: '탐색 예산을 초과해 자동 실행하지 않았습니다.',
      mutationClass: candidate.mutationClass,
      sameOrigin: candidate.sameOrigin,
      skipCode: 'BUDGET_EXHAUSTED',
      pageUrl: redactor.url(candidate.origin),
      fingerprint: candidate.fingerprint,
    });
  }
}

function emitProgress(options: RunExplorerOptions, redactor: ExplorerRedactor, progress: ExplorerProgressV1): void {
  options.onProgress?.(redactor.progress(progress));
}

function createExplorerRedactor(secretTokens: string[]): ExplorerRedactor {
  const text = (value: string): string => redactSensitiveText(value, secretTokens);
  const optionalText = (value: string | undefined): string | undefined => (value ? text(value) : value);
  const url = (value: string): string => redactUrl(value, secretTokens);
  const replayStep = (step: ReplayStepV1): ReplayStepV1 => ({
    candidateId: step.candidateId,
    ...(step.description ? { description: text(step.description) } : {}),
    actionType: step.actionType,
    selectorHint: text(step.selectorHint),
    ...(step.optionValue ? { optionValue: text(step.optionValue) } : {}),
    urlBefore: url(step.urlBefore),
    ...(step.urlAfter ? { urlAfter: url(step.urlAfter) } : {}),
    ...(step.note ? { note: text(step.note) } : {}),
  });
  const frontierItem = (candidate: FrontierItemV1): FrontierItemV1 => ({
    ...candidate,
    origin: url(candidate.origin),
    label: text(candidate.label),
    selectorHint: text(candidate.selectorHint),
    ...(candidate.skipReason ? { skipReason: text(candidate.skipReason) } : {}),
    ...(candidate.decisionReason ? { decisionReason: text(candidate.decisionReason) } : {}),
    ...(candidate.optionValue ? { optionValue: text(candidate.optionValue) } : {}),
  });
  const finding = (item: FunctionFindingV1): FunctionFindingV1 => ({
    ...item,
    label: text(item.label),
    decisionReason: text(item.decisionReason),
    ...(item.pageUrl ? { pageUrl: url(item.pageUrl) } : {}),
    ...(item.screenshot ? { screenshot: text(item.screenshot) } : {}),
  });
  const checkpoint = (item: RunCheckpointV1): RunCheckpointV1 => ({
    ...item,
    url: url(item.url),
    replaySteps: item.replaySteps.map(replayStep),
    frontierSnapshot: item.frontierSnapshot.map(frontierItem),
    ...(item.restoreFailureReason ? { restoreFailureReason: text(item.restoreFailureReason) } : {}),
  });
  const progress = (item: ExplorerProgressV1): ExplorerProgressV1 => ({
    ...item,
    message: text(item.message),
    ...(item.decisionReason ? { decisionReason: text(item.decisionReason) } : {}),
  });
  const result = (item: ExplorerResultV1): ExplorerResultV1 => ({
    ...item,
    seedUrl: url(item.seedUrl),
    finalUrl: url(item.finalUrl),
    findings: item.findings.map(finding),
    checkpoints: item.checkpoints.map(checkpoint),
  });

  return {
    text,
    optionalText,
    url,
    fileName: (value) => safeFileName(text(value)),
    replayStep,
    frontierItem,
    finding,
    checkpoint,
    progress,
    result,
  };
}

function redactSensitiveText(value: string, secretTokens: readonly string[]): string {
  return redactSecrets(value, secretTokens)
    .replace(
      /\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)=([^&\s"'<>]+)/gi,
      'redacted=[REDACTED]',
    )
    .replace(/\b(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/:\/\/([^:/?#\s]+):([^@/?#\s]+)@/g, '://[REDACTED]:[REDACTED]@');
}

function redactUrl(value: string, secretTokens: readonly string[]): string {
  const redacted = redactSensitiveText(value, secretTokens);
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

function isSensitiveUrlParam(key: string): boolean {
  return /^(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)$/i.test(
    key,
  );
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

function hasExecutionBudget(started: number, actionCount: number, maxActions: number, maxElapsedMs: number): boolean {
  return actionCount < maxActions && Date.now() - started <= maxElapsedMs;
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
