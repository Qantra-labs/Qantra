import { randomUUID } from 'node:crypto';

import type {
  ConsoleEvidence,
  NetworkEvidence,
  QaPlan,
  QaTestResult,
  Severity,
  StepResult,
  TestStatus,
  ExplorerResultV1,
} from '../shared/contracts';

export interface ExecutionEvidence {
  url: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  steps: StepResult[];
  screenshots: string[];
  consoleErrors: ConsoleEvidence[];
  networkErrors: NetworkEvidence[];
  artifactDirectory: string;
  fatalError?: string;
  explorer?: ExplorerResultV1;
}

export function analyzeResult(plan: QaPlan, evidence: ExecutionEvidence): QaTestResult {
  const safeEvidence = sanitizeExecutionEvidence(evidence);
  const status = determineStatus(safeEvidence);
  const severity = determineSeverity(status, safeEvidence);

  return {
    id: randomUUID(),
    title: plan.title,
    purpose: plan.purpose,
    url: safeEvidence.url,
    status,
    severity,
    startedAt: safeEvidence.startedAt,
    finishedAt: safeEvidence.finishedAt,
    durationMs: safeEvidence.durationMs,
    steps: safeEvidence.steps,
    expected: plan.expected,
    actual: redactResultText(buildActual(status, safeEvidence)),
    reproductionSteps: buildReproductionSteps(safeEvidence.steps).map(redactResultText),
    screenshots: safeEvidence.screenshots,
    consoleErrors: safeEvidence.consoleErrors,
    networkErrors: safeEvidence.networkErrors,
    artifactDirectory: safeEvidence.artifactDirectory,
    ...(safeEvidence.explorer ? { explorer: safeEvidence.explorer } : {}),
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

function redactLooseSecrets(value: string): string {
  return value
    .replace(
      /\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)=([^&\s"'<>]+)/gi,
      '$1=[REDACTED]',
    )
    .replace(/\b(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1[REDACTED]');
}

function sanitizeExecutionEvidence(evidence: ExecutionEvidence): ExecutionEvidence {
  return {
    ...evidence,
    url: redactResultUrl(evidence.url),
    steps: evidence.steps.map((step) => ({
      ...step,
      description: redactResultText(step.description),
      ...(step.error ? { error: redactResultText(step.error) } : {}),
      ...(step.pageUrl ? { pageUrl: redactResultUrl(step.pageUrl) } : {}),
      ...(step.breadcrumb ? { breadcrumb: redactResultText(step.breadcrumb) } : {}),
    })),
    consoleErrors: evidence.consoleErrors.map((error) => ({
      ...error,
      text: redactResultText(error.text),
    })),
    networkErrors: evidence.networkErrors.map((error) => ({
      ...error,
      url: redactResultUrl(error.url),
      ...(error.statusText ? { statusText: redactResultText(error.statusText) } : {}),
      ...(error.failure ? { failure: redactResultText(error.failure) } : {}),
    })),
    ...(evidence.fatalError ? { fatalError: redactResultText(evidence.fatalError) } : {}),
  };
}

function determineStatus(evidence: ExecutionEvidence): TestStatus {
  if (evidence.fatalError) {
    return 'ERROR';
  }

  if (evidence.explorer && evidence.explorer.coverage.failed > 0) {
    return 'FAIL';
  }

  if (evidence.steps.some((step) => step.status !== 'PASS')) {
    return 'FAIL';
  }

  if (evidence.networkErrors.length > 0 || evidence.consoleErrors.length > 0) {
    return 'FAIL';
  }

  return 'PASS';
}

function determineSeverity(status: TestStatus, evidence: ExecutionEvidence): Severity {
  if (status === 'PASS') {
    return 'LOW';
  }

  if (status === 'ERROR') {
    return 'CRITICAL';
  }

  if (evidence.explorer && evidence.explorer.coverage.failed > 0) {
    return 'HIGH';
  }

  if (
    evidence.networkErrors.some((error) => (error.status ?? 0) >= 500 || Boolean(error.failure)) ||
    evidence.steps.some((step) => step.status === 'ERROR')
  ) {
    return 'HIGH';
  }

  if (evidence.consoleErrors.length > 0 || evidence.networkErrors.some((error) => (error.status ?? 0) >= 400)) {
    return 'MEDIUM';
  }

  if (evidence.steps.some((step) => step.status !== 'PASS')) {
    return 'MEDIUM';
  }

  return 'LOW';
}

function buildActual(status: TestStatus, evidence: ExecutionEvidence): string {
  if (evidence.fatalError) {
    return `테스트 실행 중 오류 발생: ${evidence.fatalError}`;
  }

  const failedStep = evidence.steps.find((step) => step.status !== 'PASS');
  if (failedStep) {
    return `${failedStep.description} 단계 실패: ${failedStep.error ?? '알 수 없는 오류'}`;
  }

  const failedFunction = evidence.explorer?.findings.find((finding) => finding.status === 'failed');
  if (failedFunction) {
    return `${failedFunction.label} 기능 탐색 실패: ${failedFunction.decisionReason}`;
  }

  const serverError = evidence.networkErrors.find((error) => (error.status ?? 0) >= 500);
  if (serverError) {
    return `${serverError.status} ${serverError.statusText ?? 'Server Error'}: ${serverError.url}`;
  }

  const requestFailure = evidence.networkErrors.find((error) => error.failure);
  if (requestFailure) {
    return `Network request failed: ${requestFailure.failure} (${requestFailure.url})`;
  }

  const clientError = evidence.networkErrors.find((error) => (error.status ?? 0) >= 400);
  if (clientError) {
    return `${clientError.status} ${clientError.statusText ?? 'HTTP Error'}: ${clientError.url}`;
  }

  const consoleError = evidence.consoleErrors[0];
  if (consoleError) {
    return `Console ${consoleError.type}: ${consoleError.text}`;
  }

  if (status === 'PASS' && evidence.explorer) {
    return `로그인 후 자동 탐색 기준 안전 기능 ${evidence.explorer.coverage.executed}/${evidence.explorer.coverage.safeExecutable}개를 실행했다.`;
  }

  return status === 'PASS' ? '계획된 테스트 단계가 모두 통과했다.' : '테스트 실패 원인이 수집되지 않았다.';
}

function buildReproductionSteps(steps: StepResult[]): string[] {
  const firstFailedIndex = steps.findIndex((step) => step.status !== 'PASS');
  const relevantSteps = firstFailedIndex >= 0 ? steps.slice(0, firstFailedIndex + 1) : steps;

  return relevantSteps.map((step) => `${step.index}. ${step.description}`);
}

function redactUrlUserinfo(value: string): string {
  return value.replace(/:\/\/([^:/?#\s]+):([^@/?#\s]+)@/g, '://');
}

function isSensitiveUrlParam(key: string): boolean {
  return /^(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)$/i.test(
    key,
  );
}
