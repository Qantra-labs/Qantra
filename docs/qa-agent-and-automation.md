# QA Agent와 브라우저 자동화

## 계획 생성 방식

Qantra는 다음 우선순위로 실행 계획을 만든다.

1. `QANTRA_AI_BASE_URL`과 `QANTRA_AI_MODEL`이 있으면 OpenAI 호환 AI planner 사용
2. 설정이 없으면 로컬 deterministic planner 사용

AI planner는 `POST <base-url>/chat/completions`를 호출하며 `temperature: 0`, JSON object 응답을 요청한다. 모델 응답은 그대로 실행하지 않고 로컬 parser를 통과해 허용 액션만 남긴다. URL 이동이 빠졌으면 대상 URL의 `goto`를 앞에 추가한다.

AI 호출 실패 또는 잘못된 응답은 현재 자동 fallback하지 않고 실행 오류로 전달된다. 이것은 향후 개선 대상이다.

## 지원 액션

| 액션 | 필수 값 | 동작 |
| --- | --- | --- |
| `goto` | `description` | 지정 URL 또는 요청 URL로 이동 |
| `authenticate` | `description` | 요청에 포함된 서비스 계정으로 로그인 |
| `click` | `selector`, `description` | 요소 클릭 |
| `fill` | `selector`, `value`, `description` | 요소에 값 입력 |
| `scroll` | `y`, `description` | `window.scrollBy(x, y)` 실행 |
| `assertVisible` | `selector`, `description` | 최대 7초 동안 요소 표시 대기 |
| `assertText` | `selector`, `text`, `description` | 요소 텍스트 포함 여부 확인 |
| `screenshot` | `description` | 결과서 이미지 프레임 비율의 현재 viewport PNG 저장 |

`authenticate`는 ID/PW 값을 계획에 포함하지 않는다. 자격증명이 제공되면 planner가 첫 `goto` 다음에 값 없는 액션을 삽입하고 automation 계층이 실행 시점에만 실제 값을 읽는다.

## 명시적 JSON 시나리오

정확한 셀렉터와 검증 조건이 필요하면 테스트 목적 칸에 JSON 또는 JSON 코드 블록을 입력한다.

```json
{
  "title": "결재 상세 이동 테스트",
  "purpose": "완료/반려 결재가 상세 화면으로 이동하는지 확인",
  "expected": "선택한 결재의 상세 화면이 표시된다.",
  "actions": [
    {
      "type": "click",
      "selector": "[data-testid='completed-approval']:first-child",
      "description": "완료된 결재 선택"
    },
    {
      "type": "assertVisible",
      "selector": "[data-testid='approval-detail']",
      "description": "결재 상세 화면 확인"
    },
    {
      "type": "screenshot",
      "name": "approval-detail",
      "description": "결재 상세 화면 저장"
    }
  ]
}
```

시나리오에 `goto`가 없어도 요청 URL 이동 단계가 자동 추가된다. 자격증명은 JSON의 `fill.value`에 직접 넣지 말고 서비스 계정 입력란을 사용한다.

## Playwright 실행

- Chromium headless 모드
- viewport: `1440 × 637` (EEM 결과서 이미지 프레임과 같은 약 2.26:1 비율)
- 페이지 이동: `domcontentloaded`, timeout 30초
- 일반 assertion timeout: 7초
- 로그인 후보 selector당 표시 확인 timeout: 1초
- 각 액션 이후 현재 viewport screenshot 저장
- 액션 실패 시 해당 단계는 FAIL로 기록하고 실패 screenshot을 추가로 시도한 뒤 나머지 단계 실행을 중단
- 브라우저 세션은 성공과 실패 모두 종료

## 자동 블랙박스 탐색

앱 실행 경로에서는 기본 계획을 완료한 뒤 같은 브라우저 세션에서 자동 탐색을 이어간다. 서비스 계정이 입력된 경우 로그인 후의 화면을 기준으로 한다.

기본 예산:

| 항목 | 값 |
| --- | --- |
| 최대 깊이 | 4 |
| 최대 페이지 수 | 20 |
| 최대 액션 수 | 50 |
| 후보별 재시도 | 1 |
| 최대 실행 시간 | 90초 |
| 체크포인트 주기 | 3 액션 |
| 동일 출처 제한 | 활성화 |

자동 탐색은 렌더링된 DOM과 접근성 정보를 기준으로 링크, 버튼, 탭, 메뉴, 입력 요소를 수집한다. 후보는 실행 전에 안전 정책을 통과해야 하며, 다음 동작은 기본적으로 실행하지 않고 발견사항에 `skipped`로 기록한다.

- 외부 출처 이동
- 삭제, 제거, 초기화, 탈퇴
- 결제, 구매, 발송, 게시
- 승인/반려, 초대
- 로그아웃
- 계정, 권한, 보안, 비밀번호 변경
- 파일 업로드/첨부
- 다운로드/내보내기

“전체 기능 테스트”는 브라우저에서 보이는 UI를 통해 발견 가능하고, 동일 출처 안에서 비파괴적으로 실행 가능한 기능을 의미한다. 비파괴 여부가 불명확하면 실행하지 않고 skip code와 사유를 결과에 남긴다.

탐색 결과는 `explorer-result.v1` 스키마로 결과 JSON에 포함된다. 주요 하위 스키마는 `crawl-state.v1`, `run-checkpoint.v1`, `coverage-summary.v1`, `explorer-progress.v1`이다. 체크포인트에는 URL, DOM fingerprint, frontier snapshot, replay step만 저장하며 ID/PW, cookie, storageState, localStorage, sessionStorage, IndexedDB, auth header/token, browser profile은 저장하지 않는다.

커버리지는 안전하게 실행 가능한 후보를 기준으로 계산한다.

```text
safeTerminal = executed + failed
coveragePct = safeExecutable === 0 ? 100 : Math.round((safeTerminal / safeExecutable) * 100)
```

## 증거 수집

### Console

브라우저의 `console` 이벤트 중 type이 `error`인 항목만 수집한다. 각 항목에는 type, text, ISO timestamp가 포함된다.

### Network

- 응답 status가 400 이상인 모든 요청
- Playwright `requestfailed` 이벤트가 발생한 요청

각 항목에는 method, URL, 상태 또는 실패 이유, timestamp가 포함된다.

### Screenshot

스크린샷 이름은 파일 시스템에 안전하도록 영문, 숫자, 한글, `.`, `_`, `-` 외 문자를 `-`로 정규화한다. 저장 실패는 액션 자체를 실패시키지 않고 screenshot 경로만 생략한다.

각 단계에는 실행 직후의 URL, 화면에서 찾은 breadcrumb 텍스트, 조작 대상 요소의 viewport 좌표를 함께 기록한다. EEM 결과서는 이 정보를 사용해 상단 경로를 `홈 > ... > [QC 권한 계정]` 형식으로 작성하고 실제 대상 위치에 강조 테두리를 배치한다. breadcrumb 요소가 없으면 URL pathname을 경로로 사용한다.

## 판정 규칙

### Status

| 조건 | 결과 |
| --- | --- |
| 치명적 실행 오류 존재 | ERROR |
| 실패 단계 존재 | FAIL |
| Console 또는 Network 오류 존재 | FAIL |
| 자동 탐색 실패 기능 존재 | FAIL |
| 위 조건 없음 | PASS |

### Severity

| 조건 | Severity |
| --- | --- |
| PASS | LOW |
| ERROR | CRITICAL |
| HTTP 5xx, request failure, ERROR 단계 | HIGH |
| Console 오류, HTTP 4xx, 일반 단계 실패 | MEDIUM |
| 그 외 | LOW |

실제 결과는 치명적 오류, 실패 단계, 5xx, request failure, 4xx, console error 순서로 대표 원인을 선택한다. 재현 절차는 첫 실패 단계까지 실행된 설명을 순서대로 구성한다.

## 셀렉터 작성 원칙

- 우선순위: `data-testid` → 접근성 role/name → 안정적인 name/id → 구조 selector
- 화면 문구는 변경 가능성이 있으므로 텍스트 selector만 단독으로 과도하게 사용하지 않는다.
- `nth-child`와 깊은 CSS 경로는 최후 수단으로 사용한다.
- assertion은 사용자 목표가 실제로 달성됐음을 증명하는 요소를 대상으로 한다.
- 삭제, 결제, 발송 등 파괴적 동작은 시나리오에 자동으로 추가하지 않는다.
