# 결과서 엔진

## 출력 선택

| 템플릿 | 출력 |
| --- | --- |
| 미선택 | 전체 `QaTestResult` JSON |
| 일반 PPTX/DOCX/XLSX | 기존 Open XML 구조를 보존하며 플레이스홀더 치환 |
| 인식된 EEM PPTX | 표지와 발견사항 슬라이드, 스크린샷, 강조색, 슬라이드 목록 자동 편집 |

지원하지 않는 확장자는 명시적 오류로 중단한다. 원본 템플릿을 덮어쓰지 않고 실행 산출물 디렉터리에 새 파일을 만든다.

## 플레이스홀더 계약

Office 문서의 텍스트 셀, 문단, 텍스트 박스에 다음 토큰을 넣을 수 있다.

| Token | 값 |
| --- | --- |
| `{{TITLE}}` | 테스트 제목 |
| `{{STATUS}}` | PASS, FAIL, ERROR |
| `{{SEVERITY}}` | LOW, MEDIUM, HIGH, CRITICAL |
| `{{URL}}` | 대상 URL |
| `{{PURPOSE}}` | 테스트 목적 |
| `{{EXPECTED}}` | 기대 결과 |
| `{{ACTUAL}}` | 실제 결과 |
| `{{STEPS}}` | 단계와 상태 |
| `{{REPRODUCTION_STEPS}}` | 재현 절차 |
| `{{CONSOLE_ERRORS}}` | Console 오류 목록 |
| `{{NETWORK_ERRORS}}` | Network 오류 목록 |
| `{{SCREENSHOTS}}` | 스크린샷 경로 목록 |
| `{{STARTED_AT}}` | 시작 시각 |
| `{{FINISHED_AT}}` | 종료 시각 |
| `{{DURATION_MS}}` | 실행 시간(ms) |

Office가 하나의 토큰을 여러 XML run으로 나누는 경우도 정규식으로 인식한다. 치환 값은 XML escape 후 삽입한다. `.xml`이 아닌 zip entry는 수정하지 않는다.

## EEM PPTX 전용 처리

템플릿이 다음 조건을 만족하면 EEM evidence deck으로 인식한다.

- 유효한 PowerPoint presentation 구조
- 표지에 `테스트 결과서` 문구 존재
- 2번 슬라이드에 `EEM`과 `[UI/UX 문제]` 또는 `[오류사항]` 문구 존재

처리 내용:

1. 표지의 서비스 도메인과 실행 날짜만 갱신하고 `테스트 결과서`, 작성자 등 고정 문구 유지
2. 실패 단계, Console 오류, Network 오류를 발견사항으로 변환
3. 발견사항마다 본문 슬라이드 한 장을 사용
4. 오류는 빨간색, UI/UX 항목은 보라색 강조 적용
5. 해당 screenshot을 `ppt/media/qantra-screenshot-N.png`로 삽입하고 relationship 갱신
6. 기존 예시 슬라이드가 부족하면 마지막 본문 레이아웃을 복제하고 presentation 관계와 Content Types 갱신
7. 사용하지 않는 예시 슬라이드와 relationship, Content Types 항목 제거

발견된 오류가 없으면 실행 결과를 하나의 UI/UX 발견사항으로 작성한다. 발견사항 수에는 고정 상한을 두지 않으며, 결과가 11개를 넘으면 원본 EEM 양식의 마지막 본문 슬라이드를 같은 서식으로 계속 복제한다.

본문을 채울 때는 텍스트 박스를 새로 만들지 않는다. 원본 슬라이드의 도형 좌표, 크기, 문단 수, 들여쓰기, run별 글꼴 서식, 이미지 프레임과 crop 정보를 그대로 유지하고 `<a:t>`의 내용과 필요한 강조색, 이미지 relationship만 교체한다. 따라서 생성 결과의 시각적 기준은 업로드한 EEM 템플릿 자체다.

## EEM 발견사항 문구

오류 항목:

```text
[오류사항]
- <실패 또는 오류 설명>

[조치사항]
- <기대 결과 또는 권장 조치>
```

UI/UX 항목:

```text
[UI/UX 문제]
- <관찰 내용>

[UI/UX 개선]
- <기대 결과 또는 개선안>
```

## 새 템플릿을 만들 때

- 가장 범용적인 방법은 플레이스홀더 계약을 사용하는 것이다.
- 텍스트를 넣을 영역은 충분한 높이와 자동 줄바꿈을 확보한다.
- screenshot 자체 삽입은 현재 EEM 전용 renderer만 지원한다. 일반 템플릿의 `{{SCREENSHOTS}}`는 경로 문자열이다.
- 새로운 특화 템플릿을 지원할 때는 감지 함수와 renderer를 분리하고 원본 템플릿 보존 테스트를 추가한다.
- 실제 생성 파일을 Office 앱으로 열어 레이아웃과 zip 무결성을 확인한다.
