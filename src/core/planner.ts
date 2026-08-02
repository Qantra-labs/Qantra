import type { QaAction, QaPlan, RunRequest } from '../shared/contracts';

interface JsonPlanInput {
  title?: unknown;
  purpose?: unknown;
  expected?: unknown;
  actions?: unknown;
}

const FALLBACK_EXPECTED = '대상 페이지가 주요 오류 없이 열리고 테스트 목적에 필요한 화면 상태를 확인할 수 있다.';

export function createPlan(request: RunRequest): QaPlan {
  const jsonPlan = parsePlanJson(request.purpose, request, 'explicit-json');
  if (jsonPlan) {
    return jsonPlan;
  }

  const purpose = normalizeText(request.purpose) || '웹 서비스 기본 QA 테스트';
  const title = toTitle(purpose);

  return {
    title,
    purpose,
    expected: inferExpected(purpose),
    actions: insertAuthenticateAction(buildSafeDefaultActions(request.url, purpose), request),
    provenance: 'safe-default',
  };
}

export function parsePlanJson(
  input: string,
  request: RunRequest,
  provenance: QaPlan['provenance'] = 'explicit-json',
): QaPlan | null {
  const raw = extractJsonObject(input);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as JsonPlanInput;
    if (!Array.isArray(parsed.actions)) {
      return null;
    }

    const actions = parsed.actions.map(parseAction).filter((action): action is QaAction => action !== null);
    if (actions.length === 0) {
      return null;
    }

    const withNavigation = ensureGotoAction(actions, request.url);
    return {
      title: normalizeText(parsed.title) || toTitle(normalizeText(parsed.purpose) || request.purpose),
      purpose: normalizeText(parsed.purpose) || request.purpose,
      expected: normalizeText(parsed.expected) || FALLBACK_EXPECTED,
      actions: insertAuthenticateAction(withNavigation, request),
      provenance,
    };
  } catch {
    return null;
  }
}

function extractJsonObject(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const body = fenced[1].trim();
    return body.startsWith('{') && body.endsWith('}') ? body : null;
  }

  return null;
}

function parseAction(value: unknown): QaAction | null {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return null;
  }

  const description = normalizeText(value.description) || describeAction(value.type);
  switch (value.type) {
    case 'goto':
      return { type: 'goto', url: normalizeText(value.url), description };
    case 'authenticate':
      return { type: 'authenticate', description };
    case 'click': {
      const selector = normalizeText(value.selector);
      return selector ? { type: 'click', selector, description } : null;
    }
    case 'fill': {
      const selector = normalizeText(value.selector);
      if (!selector) {
        return null;
      }
      return { type: 'fill', selector, value: normalizeText(value.value), description };
    }
    case 'scroll': {
      const y = Number(value.y ?? 600);
      const x = Number(value.x ?? 0);
      return Number.isFinite(y) && Number.isFinite(x) ? { type: 'scroll', x, y, description } : null;
    }
    case 'assertVisible': {
      const selector = normalizeText(value.selector);
      return selector ? { type: 'assertVisible', selector, description } : null;
    }
    case 'assertText': {
      const selector = normalizeText(value.selector);
      const text = normalizeText(value.text);
      return selector && text ? { type: 'assertText', selector, text, description } : null;
    }
    case 'screenshot':
      return withOptionalName({ type: 'screenshot', description }, normalizeText(value.name));
    default:
      return null;
  }
}

function buildSafeDefaultActions(url: string, purpose: string): QaAction[] {
  const actions: QaAction[] = [
    { type: 'goto', url, description: '테스트 대상 URL 이동' },
    { type: 'screenshot', name: 'initial-page', description: '초기 화면 스크린샷 저장' },
    { type: 'scroll', y: 700, description: '주요 콘텐츠 영역 스크롤' },
    { type: 'screenshot', name: 'after-scroll', description: '스크롤 후 화면 스크린샷 저장' },
  ];

  if (containsAny(purpose, ['로그인', 'login', 'sign in'])) {
    actions.splice(2, 0, {
      type: 'assertVisible',
      selector: 'input[type="password"], input[name*="password" i], input[id*="password" i]',
      description: '로그인 비밀번호 입력 필드 노출 확인',
    });
  }

  if (containsAny(purpose, ['회원가입', '가입', 'signup', 'sign up', 'register'])) {
    actions.splice(2, 0, {
      type: 'assertVisible',
      selector: 'form, input, button',
      description: '회원가입을 진행할 수 있는 기본 폼 요소 노출 확인',
    });
  }

  return actions;
}

function ensureGotoAction(actions: QaAction[], url: string): QaAction[] {
  return actions.some((action) => action.type === 'goto')
    ? actions
    : [{ type: 'goto', url, description: '테스트 대상 URL 이동' }, ...actions];
}

function insertAuthenticateAction(actions: QaAction[], request: RunRequest): QaAction[] {
  if (!hasCredentials(request) || actions.some((action) => action.type === 'authenticate')) {
    return actions;
  }

  const gotoIndex = actions.findIndex((action) => action.type === 'goto');
  if (gotoIndex < 0) {
    return actions;
  }

  return [
    ...actions.slice(0, gotoIndex + 1),
    { type: 'authenticate', description: '서비스 계정으로 자동 로그인' },
    ...actions.slice(gotoIndex + 1),
  ];
}

function hasCredentials(request: RunRequest): boolean {
  return Boolean(normalizeText(request.credentials?.username) && normalizeText(request.credentials?.password));
}

function inferExpected(purpose: string): string {
  if (containsAny(purpose, ['로그인', 'login', 'sign in'])) {
    return '로그인 화면이 정상적으로 표시되고 입력 필드 또는 인증 흐름을 확인할 수 있다.';
  }

  if (containsAny(purpose, ['회원가입', '가입', 'signup', 'sign up', 'register'])) {
    return '회원가입 화면 또는 가입을 시작할 수 있는 폼 요소가 정상적으로 표시된다.';
  }

  return FALLBACK_EXPECTED;
}

function toTitle(purpose: string): string {
  const normalized = normalizeText(purpose);
  if (!normalized) {
    return '웹 서비스 QA 테스트';
  }

  return normalized.length > 40 ? `${normalized.slice(0, 40)}...` : normalized;
}

function containsAny(input: string, keywords: string[]): boolean {
  const lower = input.toLowerCase();
  return keywords.some((keyword) => lower.includes(keyword.toLowerCase()));
}

function describeAction(type: string): string {
  const descriptions: Record<string, string> = {
    goto: '페이지 이동',
    authenticate: '서비스 계정 자동 로그인',
    click: '요소 클릭',
    fill: '값 입력',
    scroll: '페이지 스크롤',
    assertVisible: '요소 노출 확인',
    assertText: '텍스트 확인',
    screenshot: '스크린샷 저장',
  };

  return descriptions[type] ?? '테스트 단계 실행';
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function withOptionalName(action: { type: 'screenshot'; description: string }, name: string): QaAction {
  return name ? { ...action, name } : action;
}
