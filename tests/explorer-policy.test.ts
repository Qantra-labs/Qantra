import { describe, expect, it } from 'vitest';

import {
  classifyCandidate,
  createEmptyCoverage,
  DEFAULT_EXPLORER_BUDGETS,
  summarizeCoverage,
  type RawDiscoveredCandidate,
} from '../src/core/explorer-policy';

describe('explorer policy contracts', () => {
  it('exposes the required default budgets and coverage schema version', () => {
    expect(DEFAULT_EXPLORER_BUDGETS).toEqual({
      maxDepth: 4,
      maxPages: 20,
      maxActions: 50,
      maxRetriesPerCandidate: 1,
      maxElapsedMs: 90_000,
      checkpointEveryActions: 3,
      sameOriginOnly: true,
    });
    expect(createEmptyCoverage().schemaVersion).toBe('coverage-summary.v1');
  });

  it('blocks cross-origin candidates before execution', () => {
    const candidate = classify(raw({ label: 'Open billing', href: 'https://billing.example.org/pay' }));

    expect(candidate.sameOrigin).toBe(false);
    expect(candidate.mutationClass).toBe('external');
    expect(candidate.skipCode).toBe('SAME_ORIGIN_DENIED');
    expect(candidate.safeScore).toBe(0);
  });

  it.each([
    ['삭제', 'DESTRUCTIVE_MUTATION'],
    ['승인', 'DESTRUCTIVE_MUTATION'],
    ['로그아웃', 'LOGOUT'],
    ['비밀번호 변경', 'ACCOUNT_SECURITY_CHANGE'],
    ['결과 다운로드', 'DOWNLOAD'],
    ['파일 업로드', 'FILE_UPLOAD'],
  ])('maps unsafe label "%s" to %s', (label, skipCode) => {
    const candidate = classify(raw({ label }));

    expect(candidate.skipCode).toBe(skipCode);
    expect(candidate.decisionReason).toBeTruthy();
    expect(candidate.safeScore).toBe(0);
  });

  it('treats file inputs as file upload even without Korean copy', () => {
    const candidate = classify(raw({ label: 'Choose file', inputType: 'FILE', actionType: 'fill' }));

    expect(candidate.skipCode).toBe('FILE_UPLOAD');
    expect(candidate.mutationClass).toBe('destructive');
  });

  it('blocks download links even when visible copy is generic', () => {
    const candidate = classify(raw({ label: 'Report', href: 'https://eem.linkbiz.kr/report.csv', download: true }));

    expect(candidate.skipCode).toBe('DOWNLOAD');
    expect(candidate.mutationClass).toBe('external');
  });

  it.each(['csv', 'xlsx', 'xls', 'zip', 'pdf', 'docx', 'pptx'])(
    'blocks neutral same-origin .%s file links as downloads',
    (extension) => {
      const candidate = classify(raw({ label: 'Report', href: `https://eem.linkbiz.kr/reports/file.${extension}` }));

      expect(candidate.skipCode).toBe('DOWNLOAD');
      expect(candidate.mutationClass).toBe('external');
    },
  );

  it('fails closed when a candidate URL cannot be parsed', () => {
    const candidate = classify(raw({ href: 'http://[invalid-url]' }));

    expect(candidate.sameOrigin).toBe(false);
    expect(candidate.skipCode).toBe('SAME_ORIGIN_DENIED');
  });

  it('admits same-origin non-destructive candidates', () => {
    const candidate = classify(raw({ label: '결재함 보기', href: 'https://eem.linkbiz.kr/approval' }));

    expect(candidate.sameOrigin).toBe(true);
    expect(candidate.skipCode).toBeUndefined();
    expect(candidate.mutationClass).toBe('read');
    expect(candidate.safeScore).toBe(1);
  });

  it('computes 100 percent coverage when there are no safe executable candidates', () => {
    const coverage = summarizeCoverage([
      { status: 'skipped', mutationClass: 'external', skipCode: 'SAME_ORIGIN_DENIED' },
      { status: 'skipped', mutationClass: 'destructive', skipCode: 'DESTRUCTIVE_MUTATION' },
    ]);

    expect(coverage.safeExecutable).toBe(0);
    expect(coverage.coveragePct).toBe(100);
    expect(coverage.skipped).toBe(2);
    expect(coverage.skippedByCode.SAME_ORIGIN_DENIED).toBe(1);
    expect(coverage.skippedByCode.DESTRUCTIVE_MUTATION).toBe(1);
  });

  it('computes coverage from executed plus failed safe terminals', () => {
    const coverage = summarizeCoverage([
      { status: 'executed', mutationClass: 'read' },
      { status: 'failed', mutationClass: 'read' },
      { status: 'skipped', mutationClass: 'destructive', skipCode: 'LOGOUT' },
    ]);

    expect(coverage.safeExecutable).toBe(2);
    expect(coverage.executed).toBe(1);
    expect(coverage.failed).toBe(1);
    expect(coverage.coveragePct).toBe(100);
  });

  it('counts budget-exhausted safe candidates against coverage', () => {
    const coverage = summarizeCoverage([
      { status: 'executed', mutationClass: 'read' },
      { status: 'skipped', mutationClass: 'read', skipCode: 'BUDGET_EXHAUSTED' },
    ]);

    expect(coverage.safeExecutable).toBe(2);
    expect(coverage.executed).toBe(1);
    expect(coverage.coveragePct).toBe(50);
  });
});

function classify(candidate: RawDiscoveredCandidate) {
  return classifyCandidate(candidate, 'https://eem.linkbiz.kr/');
}

function raw(overrides: Partial<RawDiscoveredCandidate>): RawDiscoveredCandidate {
  return {
    candidateId: 'cand-1',
    fingerprint: 'fp-1',
    origin: 'https://eem.linkbiz.kr/dashboard',
    label: '열기',
    selectorHint: '#open',
    actionType: 'click',
    ...overrides,
  };
}
