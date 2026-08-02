# 보안과 제한사항

## 자격증명 처리

현재 흐름:

1. renderer의 password input에서 사용자 입력
2. typed IPC 요청으로 main process에 전달
3. 실행 계획에는 값 없는 `authenticate` 액션만 포함
4. automation 계층이 로그인 입력 시점에만 값 참조
5. 결과 렌더링 시 입력값과 일치하는 문자열을 redaction
6. 실행 완료 또는 실패 후 password input 초기화

보장하는 사항:

- credential 값을 plan에 직렬화하지 않는다.
- `QaTestResult`와 screenshot 파일명에 credential을 넣지 않는다.
- API key는 환경 변수로만 읽는다.

현재 제한:

- credential은 실행 중 renderer/main process 메모리에 존재한다.
- 별도의 OS keychain 또는 secret vault 연동이 없다.
- 테스트 페이지가 계정을 화면에 노출하면 screenshot에 개인정보가 포함될 수 있다.
- Console/Network URL 또는 서버 오류 본문에 민감 정보가 포함될 가능성은 사용 환경에서 검토해야 한다.

## 안전한 운영 수칙

- 운영 계정 대신 권한이 제한된 전용 QA 계정을 사용한다.
- 운영 데이터 삭제, 결제, 이메일/메시지 발송 시나리오는 실행하지 않는다.
- 산출물 폴더를 외부 공유하기 전에 screenshot과 로그의 개인정보를 검토한다.
- `QANTRA_AI_API_KEY`를 `.env`, 코드, 문서 예제의 실제 값으로 커밋하지 않는다.
- AI planner를 외부 제공자에 연결하면 URL과 테스트 목적이 해당 제공자에게 전송됨을 고려한다. credential은 AI 요청에 포함하지 않는다.
- 테스트 권한이 없는 도메인에는 실행하지 않는다.

## Electron 보안 상태

적용됨:

- context isolation
- renderer Node integration 비활성화
- 제한된 preload bridge
- 새 window 요청 거부
- HTTPS 외부 링크만 시스템 브라우저로 전달
- main process에서 run request 검증
- 동시에 하나의 테스트만 실행

개선 필요:

- 현재 BrowserWindow의 Electron sandbox가 비활성화되어 있다.
- CSP의 개발 WebSocket 허용 범위를 production과 더 엄격히 분리할 수 있다.
- template path와 artifact reveal path에 대한 허용 경로 정책을 강화할 수 있다.
- 실행 산출물 암호화와 자동 보존 기간 기능이 없다.

## 자동화 제한사항

- headless Chromium만 사용한다.
- iframe, shadow DOM, popup, 새 탭 전환 전용 액션이 없다.
- CAPTCHA, MFA, SSO의 추가 인증을 자동 해결하지 않는다.
- login selector는 휴리스틱이므로 커스텀 로그인 UI에서 실패할 수 있다.
- AI가 생성한 selector는 실제 DOM과 다를 수 있다.
- 네트워크 오류 존재만으로 테스트 목적과 무관해도 FAIL이 될 수 있다.
- Console은 `error`만 수집하며 warning과 info는 제외한다.
- screenshot 기반 시각 결함 탐지 또는 이미지 비교는 아직 없다.

## 결과서 제한사항

- 일반 PPTX/DOCX/XLSX는 문자열 플레이스홀더 치환만 지원한다.
- screenshot 이미지 자동 삽입은 현재 인식된 EEM PPTX에 한정된다.
- EEM 본문은 발견사항 수만큼 동적으로 늘어나므로 대량 결과에서는 파일 크기와 생성 시간이 증가한다.
- 매우 긴 문장은 템플릿의 텍스트 박스 크기에 따라 넘칠 수 있다.
- Office 애플리케이션별 렌더링 차이가 있을 수 있다.

## 취약점 또는 사고 대응

1. 실제 credential이나 고객 데이터가 커밋되었다면 즉시 해당 secret을 폐기한다.
2. Git 기록에서 제거하는 것만으로 유출이 해결됐다고 판단하지 않는다.
3. 재현 조건, 영향 범위, 노출 경로를 기록한다.
4. 최소 수정과 회귀 테스트를 추가한다.
5. 필요하면 `security` type 커밋과 별도 보안 릴리스를 만든다.
