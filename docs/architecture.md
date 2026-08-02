# 시스템 아키텍처

## 기술 구성

- Desktop shell: Electron
- Language: TypeScript, ESM
- Renderer build: Vite
- Main/Preload build: tsup
- Browser automation: Playwright Chromium
- Office Open XML: AdmZip
- Test: Vitest
- Static analysis: ESLint, TypeScript

## 계층 구조

```text
src/renderer
  index.html / main.ts / styles.css
          │ window.qantra
          ▼
src/preload
  contextBridge + typed IPC adapter
          │ ipcRenderer.invoke / progress event
          ▼
src/main
  BrowserWindow + validation + file dialogs + run lock
          │
          ▼
src/core/qantra
  run orchestration and progress lifecycle
    ├── planner / ai-planner
    ├── automation
    ├── analyzer
    └── report

src/shared/contracts
  renderer, preload, main, core가 공유하는 타입 계약
```

## 모듈 책임

| 경로 | 책임 |
| --- | --- |
| `src/renderer` | 사용자 입력, 실행 진행 표시, 결과 렌더링, 자격증명 UI redaction |
| `src/preload` | 제한된 `QantraApi`만 renderer에 노출 |
| `src/main` | Window 생성, 입력 검증, 파일 선택, 단일 실행 보장, 산출물 경로 결정 |
| `src/core/qantra.ts` | planning → running → analyzing → reporting 수명주기 조정 |
| `src/core/planner.ts` | 자연어 fallback 및 JSON 시나리오를 `QaPlan`으로 정규화 |
| `src/core/ai-planner.ts` | OpenAI 호환 모델 호출과 응답 검증 |
| `src/core/automation.ts` | Playwright 실행과 증거 수집 |
| `src/core/analyzer.ts` | 상태, 심각도, 실제 결과, 재현 절차 생성 |
| `src/core/report.ts` | JSON/Office/EEM PPTX 결과서 생성 |
| `src/shared/contracts.ts` | 액션, 요청, 결과, 진행 이벤트, preload API 타입 |

## 실행 시퀀스

```text
Renderer       Preload       Main         Qantra Core       Playwright       Report
   │ runTest      │            │               │                 │              │
   ├─────────────►│ invoke     │               │                 │              │
   │              ├───────────►│ validate      │                 │              │
   │              │            ├──────────────►│ plan            │              │
   │◄──────── progress events ─┤               │                 │              │
   │              │            │               ├────────────────►│ execute      │
   │              │            │               │◄──── evidence ──┤              │
   │              │            │               │ analyze         │              │
   │              │            │               ├───────────────────────────────►│
   │              │            │               │◄──────── report path ──────────┤
   │◄─────────────┴────────────┴── QaTestResult │                 │              │
```

## 주요 데이터 계약

### RunRequest

```ts
interface RunRequest {
  url: string;
  purpose: string;
  templatePath?: string;
  variables?: Record<string, string>;
  credentials?: { username: string; password: string };
}
```

`variables.outputDirectory`는 현재 산출물 루트를 전달하는 데 사용된다. 자격증명은 계획과 결과에 복사하지 않고 `authenticate` 액션 실행 시점에만 참조한다.

### QaPlan

```ts
interface QaPlan {
  title: string;
  purpose: string;
  expected: string;
  actions: QaAction[];
}
```

### QaTestResult

결과에는 실행 식별자, 제목, 목적, URL, 상태, 심각도, 시간, 단계 결과, 기대/실제 결과, 재현 절차, 스크린샷, Console/Network 오류, 산출물 경로가 포함된다. 정확한 타입은 `src/shared/contracts.ts`를 기준으로 한다.

## Electron 보안 경계

- `contextIsolation: true`
- `nodeIntegration: false`
- renderer는 preload가 노출한 `QantraApi` 외 Node/Electron API에 직접 접근하지 않는다.
- main process에서 URL 프로토콜, 자격증명 길이, 템플릿 존재 여부를 검증한다.
- 새 창 생성은 거부하며 HTTPS 링크만 시스템 브라우저로 연다.

현재 `sandbox: false`이므로 향후 sandbox 활성화 검토가 필요하다. 상세 내용은 [보안과 제한사항](./security-and-limitations.md)을 참고한다.

## 확장 원칙

- 새로운 planner는 `QaPlan`을 반환하고 core orchestration에 UI 의존성을 추가하지 않는다.
- 브라우저 공급자를 교체할 때는 `BrowserSession`과 `AutomationPage` 경계를 유지한다.
- 결과서 형식별 처리는 analyzer가 아니라 report 모듈에 둔다.
- renderer와 main 사이의 기능은 먼저 `QantraApi` 타입에 정의한 뒤 preload와 main handler를 함께 변경한다.

