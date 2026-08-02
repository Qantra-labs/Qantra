import type { QaTestResult } from './contracts';

export interface ExplorerPresentationSummary {
  coverage: string;
  skippedByCode: string;
  budgets: string;
}

export function formatExplorerPresentation(result: Pick<QaTestResult, 'explorer'>): ExplorerPresentationSummary {
  return {
    coverage: formatExplorerCoverage(result),
    skippedByCode: formatExplorerSkippedByCode(result),
    budgets: formatExplorerBudgets(result),
  };
}

function formatExplorerCoverage(result: Pick<QaTestResult, 'explorer'>): string {
  const coverage = result.explorer?.coverage;
  if (!coverage) {
    return '';
  }

  return [
    formatCount('커버리지', coverage.coveragePct, '%'),
    formatCount('발견', coverage.discovered, '개'),
    formatCount('안전 실행 가능', coverage.safeExecutable, '개'),
    formatCount('실행', coverage.executed, '개'),
    formatCount('실패', coverage.failed, '개'),
    formatCount('스킵', coverage.skipped, '개'),
    formatCount('도달 불가', coverage.unreachable, '개'),
    formatCount('루프', coverage.looped, '개'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function formatExplorerSkippedByCode(result: Pick<QaTestResult, 'explorer'>): string {
  const skippedByCode = result.explorer?.coverage?.skippedByCode;
  if (!skippedByCode || Object.keys(skippedByCode).length === 0) {
    return '';
  }

  return Object.entries(skippedByCode)
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, count]) => `${code}: ${count}`)
    .join('\n');
}

function formatExplorerBudgets(result: Pick<QaTestResult, 'explorer'>): string {
  const budgets = result.explorer?.budgets;
  if (!budgets) {
    return '';
  }

  return [
    formatBudget('maxDepth', budgets.maxDepth),
    formatBudget('maxPages', budgets.maxPages),
    formatBudget('maxActions', budgets.maxActions),
    formatBudget('maxRetriesPerCandidate', budgets.maxRetriesPerCandidate),
    formatBudget('maxElapsedMs', budgets.maxElapsedMs),
    formatBudget('checkpointEveryActions', budgets.checkpointEveryActions),
    formatBudget('sameOriginOnly', budgets.sameOriginOnly),
  ]
    .filter(Boolean)
    .join(' · ');
}

function formatCount(label: string, value: number | undefined, suffix: string): string {
  return value === undefined ? '' : `${label} ${value}${suffix}`;
}

function formatBudget(label: string, value: number | boolean | undefined): string {
  return value === undefined ? '' : `${label}=${value}`;
}
