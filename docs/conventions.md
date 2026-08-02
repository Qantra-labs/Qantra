# 프로젝트 컨벤션

## 기본 원칙

- 변경은 작고 검토 가능하며 되돌릴 수 있어야 한다.
- 동작 변경에는 테스트를 함께 추가하거나 수정한다.
- renderer, preload, main, core의 책임 경계를 유지한다.
- 기존 유틸리티와 패턴을 먼저 사용하고 새 의존성은 필요한 경우에만 추가한다.
- 사용자 자격증명, API key, 실제 고객 데이터는 저장소와 로그에 남기지 않는다.

## 언어

- 코드 식별자와 파일명: 영어
- 사용자 UI와 제품 문서: 한국어 우선
- 오류 메시지: 사용자가 조치할 수 있도록 구체적으로 작성
- 주석: 코드만으로 의도가 드러나지 않는 이유와 제약을 설명할 때만 작성

## TypeScript

- `strict` 타입 검사를 기준으로 한다.
- `any` 대신 `unknown`을 받고 경계에서 검증한다.
- 타입 전용 import는 `import type`을 사용한다.
- renderer-main 공개 계약은 `src/shared/contracts.ts`에 둔다.
- 플랫폼/외부 입력은 main 또는 adapter 경계에서 검증한다.
- 함수는 한 가지 책임을 가지며 side effect와 pure transformation을 분리한다.
- optional 값은 무조건 존재한다고 가정하지 않는다.

## 이름 규칙

| 대상 | 규칙 | 예시 |
| --- | --- | --- |
| 파일 | kebab-case | `ai-planner.ts` |
| 함수/변수 | camelCase | `createPlan`, `artifactDirectory` |
| 타입/인터페이스 | PascalCase | `QaTestResult`, `RunRequest` |
| 모듈 상수 | UPPER_SNAKE_CASE | `DEFAULT_ACTION_TIMEOUT_MS` |
| CSS class | kebab-case, BEM 허용 | `side-nav__item`, `button--primary` |
| IPC channel | `qantra:<action>` | `qantra:run-test` |

## 모듈 경계

- renderer에 Node.js 모듈을 import하지 않는다.
- preload는 얇은 IPC adapter로 유지하고 업무 로직을 넣지 않는다.
- main은 Electron 수명주기, 권한, 파일 시스템 경계를 담당한다.
- core는 가능한 Electron API에 의존하지 않는다.
- analyzer는 문서 형식에 의존하지 않는다.
- report는 브라우저를 제어하지 않는다.

## 오류 처리

- 외부 입력 오류는 실행 전에 명확한 메시지로 거부한다.
- 테스트 단계 실패와 테스트 인프라 오류를 구분한다.
- catch 후 무시하는 경우에는 왜 안전한지 주석으로 남긴다.
- 오류 메시지와 결과 데이터에 credential을 포함하지 않는다.

## 테스트 규칙

- 테스트 파일은 `tests/<module>.test.ts` 형식을 사용한다.
- 버그 수정은 가능하면 실패하는 회귀 테스트를 먼저 추가한다.
- 외부 서비스는 unit test에서 fake 또는 injected dependency로 격리한다.
- 실제 Chromium과 실제 Office 템플릿 검증은 smoke test로 분리한다.
- 임시 파일은 OS temp directory에 만들고 테스트 종료 후 제거한다.
- 최소 완료 기준은 lint, typecheck, unit test, build 통과다.

## 커밋 컨벤션

형식:

```text
<type> : <한국어 명령형 요약>
```

예시:

```text
feat : 서비스 계정 자동 로그인 추가
fix : 스크롤 액션 인자 전달 오류 수정
docs : Qantra 아키텍처 문서화
```

사용 가능한 type:

| Type | 용도 |
| --- | --- |
| `feat` | 사용자 기능 추가/변경 |
| `fix` | 버그 수정 |
| `style` | 동작 없는 UI/서식 변경 |
| `refactor` | 동작을 유지하는 구조 개선 |
| `test` | 테스트 추가/수정 |
| `docs` | 문서 변경 |
| `perf` | 성능 개선 |
| `security` | 보안 개선 |
| `build` | 빌드 시스템/의존성 변경 |
| `ci` | 자동화 파이프라인 변경 |
| `chore` | 버전, 설정 등 유지보수 |

커밋 규칙:

- 서로 다른 의도는 별도 커밋으로 나눈다.
- 커밋 전 해당 변경의 최소 검증을 실행한다.
- 생성 산출물, 비밀값, 개인 다운로드 파일을 커밋하지 않는다.
- 이미 공유된 main 기록을 임의로 rewrite하지 않는다.

## 브랜치와 PR

- 기본 브랜치: `main`
- 권장 작업 브랜치: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`
- PR은 목적, 핵심 변경, 검증 결과, 남은 위험을 포함한다.
- UI 변경은 가능하면 before/after screenshot 또는 viewport 검증 결과를 첨부한다.

## 버전 규칙

Semantic Versioning 형식 `MAJOR.MINOR.PATCH`를 사용한다.

- MAJOR: 호환되지 않는 제품/계약 변경
- MINOR: 하위 호환 기능 추가
- PATCH: 버그, 문서, UI 개선, 내부 수정

`1.0.0` 이전에는 제품 기능 변화가 크면 MINOR, 호환 가능한 작은 변경은 PATCH로 올린다. 버전은 `package.json`과 lockfile을 함께 변경하고 별도 `chore : 버전 x.y.z 준비` 커밋으로 관리한다. 릴리스 지점에는 annotated tag `vx.y.z`를 생성한다.

## 문서 규칙

- 문서는 `docs/` 아래 kebab-case Markdown으로 작성한다.
- 첫 문단에서 문서의 범위를 분명히 한다.
- 현재 구현과 계획을 구분한다.
- 코드 예제는 실행 가능하거나 계약을 정확히 반영해야 한다.
- 경로와 명령이 바뀌면 관련 링크와 README를 함께 수정한다.

