import type {
  ConsoleEvidence,
  ExplorerResultV1,
  FrontierItemV1,
  FunctionFindingV1,
  NetworkEvidence,
  QaTestResult,
  ReplayStepV1,
  RunCheckpointV1,
  StepResult,
} from '../shared/contracts';
import type { ExecutionEvidence } from './analyzer';

export function sanitizeExecutionEvidence(evidence: ExecutionEvidence): ExecutionEvidence {
  return {
    ...evidence,
    url: redactResultUrl(evidence.url),
    steps: evidence.steps.map(sanitizeStep),
    screenshots: evidence.screenshots.map(redactResultText),
    consoleErrors: evidence.consoleErrors.map(sanitizeConsoleEvidence),
    networkErrors: evidence.networkErrors.map(sanitizeNetworkEvidence),
    artifactDirectory: redactResultText(evidence.artifactDirectory),
    ...(evidence.fatalError ? { fatalError: redactResultText(evidence.fatalError) } : {}),
    ...(evidence.explorer ? { explorer: sanitizeExplorerResult(evidence.explorer) } : {}),
  };
}

export function sanitizeQaTestResult(result: QaTestResult): QaTestResult {
  return {
    ...result,
    title: redactResultText(result.title),
    purpose: redactResultText(result.purpose),
    url: redactResultUrl(result.url),
    expected: redactResultText(result.expected),
    actual: redactResultText(result.actual),
    steps: result.steps.map(sanitizeStep),
    reproductionSteps: result.reproductionSteps.map(redactResultText),
    screenshots: result.screenshots.map(redactResultText),
    consoleErrors: result.consoleErrors.map(sanitizeConsoleEvidence),
    networkErrors: result.networkErrors.map(sanitizeNetworkEvidence),
    artifactDirectory: redactResultText(result.artifactDirectory),
    ...(result.reportPath ? { reportPath: redactResultText(result.reportPath) } : {}),
    ...(result.explorer ? { explorer: sanitizeExplorerResult(result.explorer) } : {}),
  };
}

export function sanitizeExplorerResult(result: ExplorerResultV1): ExplorerResultV1 {
  return {
    ...result,
    runId: redactResultText(result.runId),
    ...(result.title ? { title: redactResultText(result.title) } : {}),
    ...(result.purpose ? { purpose: redactResultText(result.purpose) } : {}),
    ...(result.url ? { url: redactResultUrl(result.url) } : {}),
    seedUrl: redactResultUrl(result.seedUrl),
    finalUrl: redactResultUrl(result.finalUrl),
    ...(result.fullCrawl ? { fullCrawl: sanitizeCrawlState(result.fullCrawl) } : {}),
    ...(result.coverage ? { coverage: sanitizeCoverage(result.coverage) } : {}),
    findings: (result.findings ?? []).map(sanitizeFunctionFinding),
    checkpoints: (result.checkpoints ?? []).map(sanitizeRunCheckpoint),
    ...(result.screenshots ? { screenshots: result.screenshots.map(redactResultText) } : {}),
    ...(result.consoleErrors ? { consoleErrors: result.consoleErrors.map(sanitizeConsoleEvidence) } : {}),
    ...(result.networkErrors ? { networkErrors: result.networkErrors.map(sanitizeNetworkEvidence) } : {}),
    ...(result.artifactDirectory ? { artifactDirectory: redactResultText(result.artifactDirectory) } : {}),
  };
}

export function redactResultUrl(value: string): string {
  const withoutCredentialValues = redactUrlUserinfo(value);
  try {
    const parsed = new URL(withoutCredentialValues);
    parsed.username = '';
    parsed.password = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSensitiveUrlParam(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return redactLooseSecrets(withoutCredentialValues);
  }
}

export function redactResultText(value: string): string {
  return redactLooseSecrets(redactUrlUserinfo(value).replace(/https?:\/\/[^\s"'<>]+/gi, (url) => redactResultUrl(url)));
}

function sanitizeStep(step: StepResult): StepResult {
  return {
    ...step,
    description: redactResultText(step.description),
    ...(step.error ? { error: redactResultText(step.error) } : {}),
    ...(step.screenshot ? { screenshot: redactResultText(step.screenshot) } : {}),
    ...(step.pageUrl ? { pageUrl: redactResultUrl(step.pageUrl) } : {}),
    ...(step.breadcrumb ? { breadcrumb: redactResultText(step.breadcrumb) } : {}),
  };
}

function sanitizeConsoleEvidence(error: ConsoleEvidence): ConsoleEvidence {
  return {
    ...error,
    type: redactResultText(error.type),
    text: redactResultText(error.text),
  };
}

function sanitizeNetworkEvidence(error: NetworkEvidence): NetworkEvidence {
  return {
    ...error,
    method: redactResultText(error.method),
    url: redactResultUrl(error.url),
    ...(error.statusText ? { statusText: redactResultText(error.statusText) } : {}),
    ...(error.failure ? { failure: redactResultText(error.failure) } : {}),
  };
}

function sanitizeCrawlState(state: NonNullable<ExplorerResultV1['fullCrawl']>): NonNullable<ExplorerResultV1['fullCrawl']> {
  return {
    ...state,
    runId: redactResultText(state.runId),
    sessionId: redactResultText(state.sessionId),
    seedUrl: redactResultUrl(state.seedUrl),
    currentUrl: redactResultUrl(state.currentUrl),
    currentFingerprint: redactResultText(state.currentFingerprint),
    frontier: state.frontier.map(sanitizeFrontierItem),
    visitedFingerprints: state.visitedFingerprints.map(redactResultText),
    visitOrder: state.visitOrder.map(redactResultUrl),
    ...(state.lastCheckpointId ? { lastCheckpointId: redactResultText(state.lastCheckpointId) } : {}),
    budgets: { ...state.budgets },
    ...(state.coverage ? { coverage: sanitizeCoverage(state.coverage) } : {}),
  };
}

function sanitizeFrontierItem(candidate: FrontierItemV1): FrontierItemV1 {
  return {
    ...candidate,
    candidateId: redactResultText(candidate.candidateId),
    fingerprint: redactResultText(candidate.fingerprint),
    origin: redactResultUrl(candidate.origin),
    label: redactResultText(candidate.label),
    selectorHint: redactResultText(candidate.selectorHint),
    ...(candidate.skipReason ? { skipReason: redactResultText(candidate.skipReason) } : {}),
    ...(candidate.decisionReason ? { decisionReason: redactResultText(candidate.decisionReason) } : {}),
    ...(candidate.optionValue ? { optionValue: redactResultText(candidate.optionValue) } : {}),
  };
}

function sanitizeFunctionFinding(finding: FunctionFindingV1): FunctionFindingV1 {
  return {
    ...finding,
    candidateId: redactResultText(finding.candidateId),
    label: redactResultText(finding.label),
    decisionReason: redactResultText(finding.decisionReason),
    ...(finding.pageUrl ? { pageUrl: redactResultUrl(finding.pageUrl) } : {}),
    fingerprint: redactResultText(finding.fingerprint),
    ...(finding.screenshot ? { screenshot: redactResultText(finding.screenshot) } : {}),
    ...(finding.evidence ? { evidence: { ...finding.evidence } } : {}),
  };
}

function sanitizeRunCheckpoint(checkpoint: RunCheckpointV1): RunCheckpointV1 {
  return {
    ...checkpoint,
    checkpointId: redactResultText(checkpoint.checkpointId),
    runId: redactResultText(checkpoint.runId),
    url: redactResultUrl(checkpoint.url),
    fingerprint: redactResultText(checkpoint.fingerprint),
    replaySteps: checkpoint.replaySteps.map(sanitizeReplayStep),
    frontierSnapshot: checkpoint.frontierSnapshot.map(sanitizeFrontierItem),
    visitedFingerprints: checkpoint.visitedFingerprints.map(redactResultText),
    ...(checkpoint.restoreFailureReason ? { restoreFailureReason: redactResultText(checkpoint.restoreFailureReason) } : {}),
  };
}

function sanitizeReplayStep(step: ReplayStepV1): ReplayStepV1 {
  return {
    ...step,
    candidateId: redactResultText(step.candidateId),
    ...(step.description ? { description: redactResultText(step.description) } : {}),
    selectorHint: redactResultText(step.selectorHint),
    ...(step.optionValue ? { optionValue: redactResultText(step.optionValue) } : {}),
    urlBefore: redactResultUrl(step.urlBefore),
    ...(step.urlAfter ? { urlAfter: redactResultUrl(step.urlAfter) } : {}),
    ...(step.note ? { note: redactResultText(step.note) } : {}),
  };
}

function sanitizeCoverage(coverage: ExplorerResultV1['coverage']): ExplorerResultV1['coverage'] {
  return {
    ...coverage,
    discoveredByType: Object.fromEntries(
      Object.entries(coverage.discoveredByType).map(([key, value]) => [redactResultText(key), value]),
    ),
    skippedByCode: { ...coverage.skippedByCode },
  };
}

function redactLooseSecrets(value: string): string {
  return value
    .replace(/\b(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(
      /\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)=([^&\s"'<>]+)/gi,
      'redacted=[REDACTED]',
    );
}

function redactUrlUserinfo(value: string): string {
  return value.replace(/:\/\/([^:/?#\s]+):([^@/?#\s]+)@/g, '://');
}

function isSensitiveUrlParam(key: string): boolean {
  return /^(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)$/i.test(
    key,
  );
}
