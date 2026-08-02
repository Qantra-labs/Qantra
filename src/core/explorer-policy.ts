import type {
  CoverageSummaryV1,
  ExplorerBudgetsV1,
  ExplorerMutationClass,
  FrontierItemV1,
  SkipCodeV1,
} from '../shared/contracts';

export const DEFAULT_EXPLORER_BUDGETS: ExplorerBudgetsV1 = {
  maxDepth: 4,
  maxPages: 20,
  maxActions: 50,
  maxRetriesPerCandidate: 1,
  maxElapsedMs: 90_000,
  checkpointEveryActions: 3,
  sameOriginOnly: true,
};

const DESTRUCTIVE_PATTERNS = [
  /삭제|제거|탈퇴|해지|초기화|영구|폐기/,
  /\b(delete|remove|destroy|reset|withdraw|terminate)\b/i,
];

const ACCOUNT_SECURITY_PATTERNS = [
  /비밀번호\s*변경|계정|보안|권한|인증|2fa|mfa/i,
  /\b(password|account|security|permission|auth|token)\b/i,
];

const LOGOUT_PATTERNS = [/로그아웃|로그아웃하기/, /\b(logout|log out|sign out)\b/i];
const FILE_UPLOAD_PATTERNS = [/업로드|첨부/, /\b(upload|attach)\b/i];
const DOWNLOAD_PATTERNS = [/다운로드|내보내기|엑셀|파일\s*받기/, /\b(download|export)\b/i];
const EXTERNAL_ACTION_PATTERNS = [
  /결제|구매|발송|전송|게시|승인|반려|초대/,
  /\b(pay|payment|purchase|send|publish|approve|reject|invite)\b/i,
];
const SELECT_OPTION_APPROVAL_PATTERNS = [/\bapproval\b/i];
const SELECT_OPTION_UNSAFE_PATTERNS = [
  ...DESTRUCTIVE_PATTERNS,
  ...ACCOUNT_SECURITY_PATTERNS,
  ...LOGOUT_PATTERNS,
  ...DOWNLOAD_PATTERNS,
  ...EXTERNAL_ACTION_PATTERNS,
  ...SELECT_OPTION_APPROVAL_PATTERNS,
];

export interface RawDiscoveredSelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
  selected?: boolean | undefined;
}

export interface RawDiscoveredCandidate {
  candidateId: string;
  fingerprint: string;
  origin: string;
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
  optionLabel?: string | undefined;
  options?: RawDiscoveredSelectOption[] | undefined;
}

export function mergeExplorerBudgets(overrides?: Partial<ExplorerBudgetsV1>): ExplorerBudgetsV1 {
  const merged = { ...DEFAULT_EXPLORER_BUDGETS, ...(overrides ?? {}) };
  return {
    maxDepth: clampBudget(merged.maxDepth, 0),
    maxPages: clampBudget(merged.maxPages, 0),
    maxActions: clampBudget(merged.maxActions, 0),
    maxRetriesPerCandidate: clampBudget(merged.maxRetriesPerCandidate, 0),
    maxElapsedMs: clampBudget(merged.maxElapsedMs, 0),
    checkpointEveryActions: Math.max(1, clampBudget(merged.checkpointEveryActions, 1)),
    sameOriginOnly: Boolean(merged.sameOriginOnly),
  };
}

export function classifyCandidate(
  raw: RawDiscoveredCandidate,
  seedUrl: string,
  budgets: ExplorerBudgetsV1 = DEFAULT_EXPLORER_BUDGETS,
): FrontierItemV1 {
  const optionValue = raw.actionType === 'select' ? firstSafeSelectOptionValue(raw) : raw.optionValue;
  const optionLabel = raw.actionType === 'select' && optionValue ? findOptionLabel(raw, optionValue) : raw.optionLabel;
  const sameOrigin = isSameOrigin(raw.href ?? raw.origin, seedUrl);
  const normalized = [
    raw.label,
    raw.selectorHint,
    raw.href,
    raw.inputType,
    raw.controlName,
    raw.placeholder,
    raw.role,
    optionLabel,
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const writesState =
    raw.actionType === 'fill' || raw.actionType === 'select' || raw.actionType === 'submit' || raw.actionType === 'toggle';
  let mutationClass: ExplorerMutationClass = writesState ? 'non_destructive_write' : 'read';
  let skipCode: SkipCodeV1 | undefined;
  let skipReason: string | undefined;
  const inputType = raw.inputType?.toLowerCase();

  if (raw.disabled) {
    skipCode = 'UNREACHABLE';
    skipReason = '비활성화된 컨트롤이라 자동 실행하지 않습니다.';
  } else if (raw.actionType === 'select' && !optionValue) {
    skipCode = 'UNREACHABLE';
    skipReason = '선택 가능한 안전 옵션이 없어 자동 실행하지 않습니다.';
  } else if (budgets.sameOriginOnly && !sameOrigin) {
    mutationClass = 'external';
    skipCode = 'SAME_ORIGIN_DENIED';
    skipReason = '동일 출처 밖으로 이동하는 후보라 자동 실행하지 않습니다.';
  } else if (matchesAny(normalized, LOGOUT_PATTERNS)) {
    mutationClass = 'destructive';
    skipCode = 'LOGOUT';
    skipReason = '세션을 종료하는 로그아웃 동작은 탐색 중 실행하지 않습니다.';
  } else if (inputType === 'password' || matchesAny(normalized, ACCOUNT_SECURITY_PATTERNS)) {
    mutationClass = 'destructive';
    skipCode = 'ACCOUNT_SECURITY_CHANGE';
    skipReason = '계정/보안 설정 변경 가능성이 있어 자동 실행하지 않습니다.';
  } else if (inputType === 'file' || matchesAny(normalized, FILE_UPLOAD_PATTERNS)) {
    mutationClass = 'destructive';
    skipCode = 'FILE_UPLOAD';
    skipReason = '파일 업로드 또는 첨부 동작은 외부 상태를 바꿀 수 있어 건너뜁니다.';
  } else if (raw.download || isNeutralSameOriginFileDownload(raw.href, seedUrl) || matchesAny(normalized, DOWNLOAD_PATTERNS)) {
    mutationClass = 'external';
    skipCode = 'DOWNLOAD';
    skipReason = '다운로드/내보내기 동작은 산출물 외부 부작용 가능성이 있어 건너뜁니다.';
  } else if (matchesAny(normalized, DESTRUCTIVE_PATTERNS) || matchesAny(normalized, EXTERNAL_ACTION_PATTERNS)) {
    mutationClass = 'destructive';
    skipCode = 'DESTRUCTIVE_MUTATION';
    skipReason = '삭제, 승인, 결제, 발송 등 상태 변경 가능성이 있는 후보라 자동 실행하지 않습니다.';
  } else if (writesState && !isSafeLocalWrite(raw, normalized)) {
    mutationClass = 'destructive';
    skipCode = 'DESTRUCTIVE_MUTATION';
    skipReason = '검색/필터처럼 안전한 로컬 제어로 확인되지 않은 입력 또는 제출 후보라 자동 실행하지 않습니다.';
  } else if (!sameOrigin) {
    mutationClass = 'external';
    skipCode = 'EXTERNAL_NAVIGATION';
    skipReason = '외부 출처로 이동하는 후보라 자동 실행하지 않습니다.';
  }

  return {
    candidateId: raw.candidateId,
    fingerprint: raw.fingerprint,
    origin: raw.origin,
    label: raw.label || raw.selectorHint,
    selectorHint: raw.selectorHint,
    actionType: raw.actionType,
    mutationClass,
    sameOrigin,
    ...(skipCode ? { skipCode } : {}),
    ...(skipReason ? { skipReason } : {}),
    safeScore: skipCode ? 0 : 1,
    decisionReason: skipReason ?? '동일 출처의 비파괴 후보로 분류되어 자동 실행 대상입니다.',
    ...(optionValue !== undefined ? { optionValue } : {}),
  };
}

export function createEmptyCoverage(): CoverageSummaryV1 {
  return {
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
  };
}

export function summarizeCoverage(findings: Array<{ status: string; mutationClass: string; skipCode?: SkipCodeV1 }>): CoverageSummaryV1 {
  const coverage = createEmptyCoverage();
  coverage.discovered = findings.length;

  for (const finding of findings) {
    coverage.discoveredByType[finding.mutationClass] = (coverage.discoveredByType[finding.mutationClass] ?? 0) + 1;
    if (finding.status === 'skipped') {
      coverage.skipped += 1;
      if (finding.skipCode) {
        coverage.skippedByCode[finding.skipCode] = (coverage.skippedByCode[finding.skipCode] ?? 0) + 1;
      }
      if (finding.skipCode === 'BUDGET_EXHAUSTED') {
        coverage.safeExecutable += 1;
      }
    } else if (finding.status === 'unreachable') {
      coverage.unreachable += 1;
    } else if (finding.status === 'failed') {
      coverage.failed += 1;
      coverage.safeExecutable += 1;
    } else if (finding.status === 'executed') {
      coverage.executed += 1;
      coverage.safeExecutable += 1;
    }
  }

  const safeTerminal = coverage.executed + coverage.failed;
  coverage.coveragePct = coverage.safeExecutable === 0 ? 100 : Math.round((safeTerminal / coverage.safeExecutable) * 100);
  return coverage;
}

export function redactSecrets(value: string, tokens: readonly string[]): string {
  return tokens.reduce((redacted, token) => {
    if (!token) {
      return redacted;
    }
    return redacted.split(token).join('[REDACTED]');
  }, value);
}

function isSameOrigin(candidateUrl: string, seedUrl: string): boolean {
  try {
    return new URL(candidateUrl, seedUrl).origin === new URL(seedUrl).origin;
  } catch {
    return false;
  }
}

function isNeutralSameOriginFileDownload(candidateUrl: string | undefined, seedUrl: string): boolean {
  if (!candidateUrl || !isSameOrigin(candidateUrl, seedUrl)) {
    return false;
  }
  try {
    const pathname = new URL(candidateUrl, seedUrl).pathname.toLowerCase();
    return /\.(?:csv|xlsx|xls|zip|pdf|docx|pptx)$/.test(pathname);
  } catch {
    return false;
  }
}

function matchesAny(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

function clampBudget(value: number, minimum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.floor(value)) : minimum;
}

function isSafeLocalWrite(raw: RawDiscoveredCandidate, normalized: string): boolean {
  const inputType = raw.inputType?.toLowerCase() ?? '';
  const safeInputType = ['', 'search', 'text', 'url', 'number', 'checkbox', 'radio', 'select-one', 'select-multiple'];
  if (inputType && !safeInputType.includes(inputType)) {
    return false;
  }

  return matchesAny(normalized, [
    /검색|필터|정렬|상태|보기|표시|키워드|조회|조건/,
    /\b(search|filter|sort|status|view|show|hide|keyword|query|find)\b/i,
  ]);
}

function firstSafeSelectOptionValue(raw: RawDiscoveredCandidate): string | undefined {
  if (raw.options?.length) {
    return raw.options.find((option) => isExplicitlySafeSelectOption(option))?.value;
  }

  if (!raw.optionValue) {
    return undefined;
  }

  const optionText = [raw.optionLabel, raw.optionValue].filter(Boolean).join(' ');
  return optionText && !matchesAny(optionText, SELECT_OPTION_UNSAFE_PATTERNS) ? raw.optionValue : undefined;
}

function findOptionLabel(raw: RawDiscoveredCandidate, value: string): string | undefined {
  return raw.options?.find((option) => option.value === value)?.label ?? raw.optionLabel;
}

function isExplicitlySafeSelectOption(option: RawDiscoveredSelectOption): boolean {
  const optionText = [option.label, option.value].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return Boolean(option.value && !option.disabled && !option.selected && optionText && !matchesAny(optionText, SELECT_OPTION_UNSAFE_PATTERNS));
}
