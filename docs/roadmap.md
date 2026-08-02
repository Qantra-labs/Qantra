# 로드맵

이 문서는 구현된 기능과 계획을 구분하기 위한 제품 방향 문서다. 일정 약속이 아니라 기술 우선순위 초안이다.

## 현재: Desktop MVP

- Electron 기반 로컬 실행
- 자연어/JSON QA 계획
- 선택적 OpenAI 호환 planner
- Playwright Chromium 자동화
- screenshot, Console, Network evidence
- PASS/FAIL, severity, reproduction 분석
- JSON 및 Office 결과서
- EEM PPTX 특화 결과서

## 다음 우선순위

### 1. Agent 신뢰성

- AI plan 실패 시 deterministic fallback
- DOM snapshot 기반 selector 보정
- 액션 재시도 및 대체 selector
- iframe, 새 탭, dialog, 파일 업로드 액션
- 테스트 목적별 assertion 품질 평가

### 2. 결과 정확도

- 목적과 무관한 background network 오류 분리
- screenshot 기반 UI 이상 탐지
- 동일 시나리오 이전 실행과 비교
- severity 사용자 조정과 판정 근거 표시

### 3. 결과서 확장

- 템플릿 영역 mapping UI
- 일반 PPTX screenshot placeholder
- DOCX 표/이미지 반복 영역
- XLSX row template과 summary sheet
- 긴 텍스트 자동 축소/페이지 분할

### 4. 실행 관리

- 실행 기록 저장과 검색
- 시나리오 저장/재실행
- artifact 보존 기간과 삭제 정책
- 비밀값을 위한 OS keychain
- 프로젝트별 환경과 base URL 관리

### 5. 협업 플랫폼

- 팀, 프로젝트, 권한
- 원격 browser worker
- 예약 실행과 CI 연동
- Jira/Slack/GitHub 이슈 연동
- 결과 검토와 승인 workflow

## 릴리스 기준

- 변경된 기능에 대한 회귀 테스트가 있다.
- lint, typecheck, unit test, build가 통과한다.
- 브라우저 변경은 실제 Chromium smoke로 검증한다.
- 결과서 변경은 zip 무결성과 실제 Office 렌더링을 확인한다.
- 사용자 흐름이나 계약이 바뀌면 `docs/`를 함께 갱신한다.

