# 개발 가이드

## 요구 환경

- Node.js 22 이상
- npm
- Playwright Chromium
- macOS, Windows 또는 Electron이 지원하는 데스크톱 환경

## 설치

```bash
npm install
npx playwright install chromium
```

## 개발 실행

```bash
npm run dev
```

개발 명령은 다음 프로세스를 함께 실행한다.

- Vite renderer dev server
- tsup main/preload watch build
- main bundle과 Vite server 준비 후 Electron 실행

## AI planner 설정

AI 설정은 선택 사항이다. 설정하지 않으면 deterministic planner를 사용한다.

```bash
export QANTRA_AI_BASE_URL=http://localhost:11434/v1
export QANTRA_AI_MODEL=your-qa-model
export QANTRA_AI_API_KEY=optional-api-key
npm run dev
```

요구되는 API 형태는 OpenAI 호환 `POST /chat/completions`이다. API key는 코드나 저장소에 기록하지 않는다.

## 주요 명령

| 명령 | 설명 |
| --- | --- |
| `npm run dev` | 개발 서버와 Electron 실행 |
| `npm run lint` | ESLint 검사 |
| `npm run typecheck` | TypeScript 검사 |
| `npm test` | 기본 Vitest 테스트 |
| `npm run test:watch` | 테스트 watch 모드 |
| `npm run build` | renderer, main, preload 프로덕션 빌드 |
| `npm run check` | typecheck, test, build 순차 실행 |
| `npm start` | 빌드된 Electron 실행 |

## 브라우저 스모크 테스트

기본 테스트에서는 실제 Chromium 테스트를 건너뛴다. Playwright 설치까지 검증하려면 다음을 실행한다.

```bash
RUN_BROWSER_SMOKE=1 npm test -- tests/browser.smoke.test.ts
```

## 테스트 구성

| 파일 | 검증 범위 |
| --- | --- |
| `tests/planner.test.ts` | 기본 계획, JSON 계획, authenticate 삽입과 credential 비노출 |
| `tests/ai-planner.test.ts` | OpenAI 호환 요청과 응답 plan 검증 |
| `tests/automation.test.ts` | 액션 실행, evidence 수집, 판정, screenshot, credential 비노출 |
| `tests/report.test.ts` | JSON, Office token, EEM PPTX, 실제 템플릿 smoke |
| `tests/browser.smoke.test.ts` | 실제 Chromium 이동, scroll, assertion, screenshot |

## 디버깅 순서

### 실행 계획 문제

1. 입력이 자연어인지 JSON인지 확인한다.
2. JSON이면 허용 액션과 필수 필드를 확인한다.
3. AI 환경 변수를 제거해 deterministic planner에서 재현한다.
4. `planner.test.ts` 또는 `ai-planner.test.ts`에 최소 재현 테스트를 추가한다.

### 브라우저 조작 문제

1. 실패한 step의 selector와 error를 확인한다.
2. failure screenshot으로 실제 화면 상태를 확인한다.
3. 로그인이라면 visible selector 후보와 iframe 여부를 확인한다.
4. FakePage 단위 테스트로 액션 계약을 고정한다.
5. 필요하면 browser smoke를 실행한다.

### 결과서 문제

1. 생성 파일이 유효한 zip인지 확인한다.
2. 템플릿이 placeholder 방식인지 EEM 인식 방식인지 확인한다.
3. PowerPoint relationship와 media entry를 확인한다.
4. 실제 Office 앱에서 렌더링을 확인한다.

## 완료 전 검증

```bash
npm run lint
npm run typecheck
npm test
npm run build
git diff --check
```

브라우저 자동화 또는 Playwright 연동을 변경했다면 실제 Chromium smoke도 실행한다.

