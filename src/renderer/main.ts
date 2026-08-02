import type { CoverageSummaryV1, FunctionFindingV1, QaTestResult, RunProgress, RunRequest, SkipCodeV1, TestStatus } from '../shared/contracts';

type PhaseTone = 'idle' | 'active' | 'success' | 'danger';
type WorkspaceView = 'runner' | 'report';

const form = element<HTMLFormElement>('qa-form');
const workspaceEyebrow = element<HTMLParagraphElement>('workspace-eyebrow');
const workspaceTitle = element<HTMLHeadingElement>('workspace-title');
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view]'));
const viewPanels = Array.from(document.querySelectorAll<HTMLElement>('[data-view-panel]'));
const targetUrlInput = element<HTMLInputElement>('target-url');
const serviceAccountIdInput = element<HTMLInputElement>('service-account-id');
const serviceAccountPasswordInput = element<HTMLInputElement>('service-account-password');
const toggleServicePasswordButton = element<HTMLButtonElement>('toggle-service-password');
const purposeInput = element<HTMLTextAreaElement>('test-purpose');
const templateInput = element<HTMLInputElement>('template-path');
const outputInput = element<HTMLInputElement>('output-directory');
const selectTemplateButton = element<HTMLButtonElement>('select-template');
const selectOutputButton = element<HTMLButtonElement>('select-output');
const runButton = element<HTMLButtonElement>('run-test');
const formMessage = element<HTMLParagraphElement>('form-message');
const agentState = element<HTMLSpanElement>('agent-state');
const runStateLabel = element<HTMLSpanElement>('run-state-label');
const progressCount = element<HTMLSpanElement>('progress-count');
const progressBar = element<HTMLDivElement>('progress-bar');
const progressList = element<HTMLOListElement>('progress-list');
const emptyResult = element<HTMLDivElement>('empty-result');
const resultContent = element<HTMLDivElement>('result-content');
const openArtifactsButton = element<HTMLButtonElement>('open-artifacts');
const statusBadge = element<HTMLDivElement>('status-badge');
const resultTitleText = element<HTMLElement>('result-title-text');
const resultMeta = element<HTMLSpanElement>('result-meta');
const severityValue = element<HTMLElement>('severity-value');
const coverageSummary = element<HTMLElement>('coverage-summary');
const coveragePercent = element<HTMLElement>('coverage-percent');
const coverageDiscovered = element<HTMLElement>('coverage-discovered');
const coverageSafeExecutable = element<HTMLElement>('coverage-safe-executable');
const coverageExecuted = element<HTMLElement>('coverage-executed');
const coverageFailed = element<HTMLElement>('coverage-failed');
const coverageSkipped = element<HTMLElement>('coverage-skipped');
const coverageUnreachable = element<HTMLElement>('coverage-unreachable');
const coverageLooped = element<HTMLElement>('coverage-looped');
const coverageSkipReasons = element<HTMLDivElement>('coverage-skip-reasons');
const explorerFindings = element<HTMLElement>('explorer-findings');
const explorerFindingsCount = element<HTMLElement>('explorer-findings-count');
const explorerFindingsGroups = element<HTMLDivElement>('explorer-findings-groups');
const stepResults = element<HTMLOListElement>('step-results');
const expectedText = element<HTMLElement>('expected-text');
const actualText = element<HTMLElement>('actual-text');
const reproductionList = element<HTMLOListElement>('reproduction-list');
const consoleErrors = element<HTMLUListElement>('console-errors');
const networkErrors = element<HTMLUListElement>('network-errors');
const screenshotsList = element<HTMLUListElement>('screenshots-list');

let currentArtifactDirectory: string | null = null;
let unsubscribeProgress: (() => void) | null = null;
let credentialRedactions: readonly string[] = [];

initialize();

function initialize(): void {
  unsubscribeProgress = window.qantra.onProgress(handleProgress);

  for (const button of viewButtons) {
    button.addEventListener('click', () => {
      const view = button.dataset.view;
      if (view === 'runner' || view === 'report') {
        switchView(view);
      }
    });
  }

  selectTemplateButton.addEventListener('click', () => {
    void chooseTemplate();
  });

  selectOutputButton.addEventListener('click', () => {
    void chooseOutputDirectory();
  });

  toggleServicePasswordButton.addEventListener('click', toggleServicePasswordVisibility);

  openArtifactsButton.addEventListener('click', () => {
    void openArtifacts();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void runQaTest();
  });

  window.addEventListener('beforeunload', () => {
    unsubscribeProgress?.();
  });

  setRunTone('idle', 'Ready');
  switchView('runner');
  addProgressItem({ phase: 'planning', message: '테스트 요청을 기다리는 중입니다.' });
}

async function chooseTemplate(): Promise<void> {
  setBusy(true, '템플릿 선택 중');
  try {
    const selectedPath = await window.qantra.selectTemplate();
    if (selectedPath) {
      templateInput.value = selectedPath;
      setFormMessage('템플릿이 선택되었습니다.');
    }
  } catch (error) {
    setFormMessage(toErrorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

async function chooseOutputDirectory(): Promise<void> {
  setBusy(true, '산출물 위치 선택 중');
  try {
    const selectedPath = await window.qantra.selectOutputDirectory();
    if (selectedPath) {
      outputInput.value = selectedPath;
      setFormMessage('산출물 폴더가 선택되었습니다.');
    }
  } catch (error) {
    setFormMessage(toErrorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

async function runQaTest(): Promise<void> {
  const url = targetUrlInput.value.trim();
  const purpose = purposeInput.value.trim();
  const username = serviceAccountIdInput.value.trim();
  const password = serviceAccountPasswordInput.value;
  credentialRedactions = username && password ? [username, password] : [];

  if (!url || !purpose) {
    setFormMessage('URL과 테스트 목적을 입력하세요.', true);
    credentialRedactions = [];
    return;
  }
  if (Boolean(username) !== Boolean(password)) {
    setFormMessage('서비스 계정을 사용하려면 ID와 PW를 모두 입력하세요.', true);
    credentialRedactions = [];
    return;
  }

  setBusy(true, '테스트 실행 중');
  switchView('runner');
  resetResult();
  resetProgress();
  setRunTone('active', 'Running');
  setFormMessage('AI QA Agent가 테스트를 시작했습니다.');

  try {
    const request: RunRequest = {
      url,
      purpose,
    };
    const templatePath = optionalValue(templateInput.value);
    const outputDirectory = optionalValue(outputInput.value);

    if (templatePath) {
      request.templatePath = templatePath;
    }
    if (outputDirectory) {
      request.variables = { outputDirectory };
    }
    if (username && password) {
      request.credentials = { username, password };
    }

    const result = await window.qantra.runTest(request);

    renderResult(result);
    switchView('report');
    setRunTone(result.status === 'PASS' ? 'success' : 'danger', result.status);
    setFormMessage(result.status === 'PASS' ? '테스트가 PASS로 완료되었습니다.' : '검토가 필요한 결과가 생성되었습니다.');
  } catch (error) {
    setRunTone('danger', 'ERROR');
    setFormMessage(toErrorMessage(error), true);
    addProgressItem({ phase: 'failed', message: toErrorMessage(error) });
  } finally {
    serviceAccountPasswordInput.value = '';
    credentialRedactions = [];
    setBusy(false);
  }
}

function switchView(view: WorkspaceView): void {
  for (const button of viewButtons) {
    const isActive = button.dataset.view === view;
    button.classList.toggle('side-nav__item--active', isActive);
    if (isActive) {
      button.setAttribute('aria-current', 'page');
    } else {
      button.removeAttribute('aria-current');
    }
  }

  for (const panel of viewPanels) {
    const isActive = panel.dataset.viewPanel === view;
    panel.hidden = !isActive;
    panel.classList.toggle('workspace-view--active', isActive);
  }

  workspaceEyebrow.textContent = view === 'runner' ? 'Desktop QA Agent' : 'QA Evidence & Report';
  workspaceTitle.textContent = view === 'runner' ? '웹 서비스 테스트 실행' : '테스트 결과 보고서';
}

async function openArtifacts(): Promise<void> {
  if (!currentArtifactDirectory) {
    return;
  }

  openArtifactsButton.disabled = true;
  try {
    await window.qantra.revealArtifact(currentArtifactDirectory);
  } catch (error) {
    setFormMessage(toErrorMessage(error), true);
  } finally {
    openArtifactsButton.disabled = false;
  }
}

function handleProgress(progress: RunProgress): void {
  const label = progress.phase === 'completed' ? 'Completed' : progress.phase;
  setRunTone(progressTone(progress.phase), label);
  agentState.textContent = redactCredentials(progress.message);
  addProgressItem(progress);
  updateProgressMeter(progress);
}

function renderResult(result: QaTestResult): void {
  currentArtifactDirectory = result.artifactDirectory;
  openArtifactsButton.disabled = !result.artifactDirectory;
  emptyResult.hidden = true;
  resultContent.hidden = false;

  statusBadge.textContent = result.status;
  statusBadge.className = `status-badge status-badge--${result.status.toLowerCase()}`;
  resultTitleText.textContent = redactCredentials(result.title);
  resultMeta.textContent = redactCredentials(`${result.url} · ${formatDuration(result.durationMs)} · ${formatDateTime(result.finishedAt)}`);
  severityValue.textContent = result.severity;
  expectedText.textContent = redactCredentials(result.expected);
  const coverage = normalizeCoverage(result);
  actualText.textContent = redactCredentials(formatActualWithExplorer(result, coverage));
  renderCoverageSummary(coverage);
  renderExplorerFindings(result.explorer?.findings ?? []);

  replaceList(stepResults, result.steps, (step) => {
    const item = document.createElement('li');
    item.className = `step-card step-card--${step.status.toLowerCase()}`;

    const header = document.createElement('div');
    header.className = 'step-card__header';
    header.append(textElement('strong', redactCredentials(`${step.index}. ${step.description}`)));
    header.append(statusPill(step.status));

    const meta = textElement('span', redactCredentials(`${step.action} · ${formatDuration(step.durationMs)}`));
    meta.className = 'muted-line';

    item.append(header, meta);
    if (step.error) {
      const errorText = textElement('p', redactCredentials(step.error));
      errorText.className = 'error-text';
      item.append(errorText);
    }
    if (step.screenshot) {
      const screenshotText = textElement('p', redactCredentials(`Screenshot: ${step.screenshot}`));
      screenshotText.className = 'muted-line';
      item.append(screenshotText);
    }
    return item;
  });

  replaceList(reproductionList, result.reproductionSteps, (step) => textElement('li', redactCredentials(step)));
  replaceList(consoleErrors, result.consoleErrors, (error) => {
    const item = document.createElement('li');
    item.append(
      textElement('strong', redactCredentials(error.type)),
      textElement('span', redactCredentials(error.text)),
      textElement('time', redactCredentials(formatDateTime(error.timestamp))),
    );
    return item;
  });
  replaceList(networkErrors, result.networkErrors, (error) => {
    const item = document.createElement('li');
    const status = error.status ? `${error.status} ${error.statusText ?? ''}`.trim() : error.failure ?? 'Request failed';
    item.append(
      textElement('strong', redactCredentials(`${error.method} ${status}`)),
      textElement('span', redactCredentials(error.url)),
      textElement('time', redactCredentials(formatDateTime(error.timestamp))),
    );
    return item;
  });
  replaceList(screenshotsList, result.screenshots, (path) => {
    const item = document.createElement('li');
    item.append(textElement('span', redactCredentials(path)));
    return item;
  });
}

function resetResult(): void {
  currentArtifactDirectory = null;
  openArtifactsButton.disabled = true;
  emptyResult.hidden = false;
  resultContent.hidden = true;
  coverageSummary.hidden = true;
  explorerFindings.hidden = true;
  explorerFindingsGroups.replaceChildren();
}

function resetProgress(): void {
  progressList.replaceChildren();
  progressBar.style.width = '0%';
  progressCount.textContent = '0 / 0';
}

function addProgressItem(progress: Pick<RunProgress, 'phase' | 'message' | 'current' | 'total'>): void {
  const item = document.createElement('li');
  item.className = `progress-item progress-item--${progress.phase}`;

  const marker = document.createElement('span');
  marker.className = 'progress-item__marker';
  marker.setAttribute('aria-hidden', 'true');

  const body = document.createElement('div');
  body.append(textElement('strong', phaseLabel(progress.phase)));
  body.append(textElement('span', redactCredentials(progress.message)));

  item.append(marker, body);
  progressList.append(item);
  item.scrollIntoView({ block: 'nearest' });
}

function updateProgressMeter(progress: RunProgress): void {
  if (progress.current !== undefined && progress.total !== undefined && progress.total > 0) {
    const percent = Math.min(100, Math.round((progress.current / progress.total) * 100));
    progressBar.style.width = `${percent}%`;
    progressCount.textContent = `${progress.current} / ${progress.total}`;
    return;
  }

  if (progress.phase === 'completed') {
    progressBar.style.width = '100%';
  }
}

function setBusy(isBusy: boolean, message?: string): void {
  form.setAttribute('aria-busy', String(isBusy));
  runButton.disabled = isBusy;
  selectTemplateButton.disabled = isBusy;
  selectOutputButton.disabled = isBusy;
  toggleServicePasswordButton.disabled = isBusy;
  targetUrlInput.disabled = isBusy;
  serviceAccountIdInput.disabled = isBusy;
  serviceAccountPasswordInput.disabled = isBusy;
  purposeInput.disabled = isBusy;

  if (message) {
    agentState.textContent = message;
  } else if (!isBusy) {
    agentState.textContent = '대기 중';
  }
}

function toggleServicePasswordVisibility(): void {
  const shouldShow = serviceAccountPasswordInput.type === 'password';
  serviceAccountPasswordInput.type = shouldShow ? 'text' : 'password';
  toggleServicePasswordButton.textContent = shouldShow ? '숨김' : '보기';
  toggleServicePasswordButton.setAttribute('aria-label', shouldShow ? 'PW 숨김' : 'PW 표시');
  toggleServicePasswordButton.setAttribute('aria-pressed', String(shouldShow));
}

function setRunTone(tone: PhaseTone, label: string): void {
  runStateLabel.textContent = label;
  runStateLabel.parentElement?.setAttribute('data-tone', tone);
}

function progressTone(phase: RunProgress['phase']): PhaseTone {
  if (phase === 'failed') {
    return 'danger';
  }
  if (phase === 'completed') {
    return 'success';
  }
  return 'active';
}

function setFormMessage(message: string, isError = false): void {
  formMessage.textContent = redactCredentials(message);
  formMessage.dataset.tone = isError ? 'danger' : 'normal';
}

function statusPill(status: TestStatus): HTMLElement {
  const pill = textElement('span', status);
  pill.className = `status-pill status-pill--${status.toLowerCase()}`;
  return pill;
}

function replaceList<T>(list: HTMLElement, values: readonly T[], render: (value: T) => HTMLElement): void {
  if (values.length === 0) {
    const item = textElement('li', '수집된 항목이 없습니다.');
    item.className = 'empty-list-item';
    list.replaceChildren(item);
    return;
  }

  list.replaceChildren(...values.map(render));
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing element: ${id}`);
  }
  return found as T;
}

function textElement<K extends keyof HTMLElementTagNameMap>(tagName: K, text: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tagName);
  node.textContent = text;
  return node;
}

function optionalValue(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function phaseLabel(phase: RunProgress['phase']): string {
  const labels: Record<RunProgress['phase'], string> = {
    planning: 'Planning',
    running: 'Running',
    exploring: 'Exploring',
    analyzing: 'Analyzing',
    reporting: 'Reporting',
    completed: 'Completed',
    failed: 'Failed',
  };
  return labels[phase];
}

function normalizeCoverage(result: QaTestResult): CoverageSummaryV1 | undefined {
  const coverage = result.explorer?.coverage as Partial<CoverageSummaryV1> | undefined;
  if (!coverage) {
    return undefined;
  }

  return {
    schemaVersion: coverage.schemaVersion ?? 'coverage-summary.v1',
    discovered: numericDefault(coverage.discovered),
    safeExecutable: numericDefault(coverage.safeExecutable),
    executed: numericDefault(coverage.executed),
    skipped: numericDefault(coverage.skipped),
    unreachable: numericDefault(coverage.unreachable),
    failed: numericDefault(coverage.failed),
    looped: numericDefault(coverage.looped),
    coveragePct: numericDefault(coverage.coveragePct),
    discoveredByType: coverage.discoveredByType ?? {},
    skippedByCode: coverage.skippedByCode ?? {},
  };
}

function numericDefault(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function formatActualWithExplorer(result: QaTestResult, coverage: CoverageSummaryV1 | undefined): string {
  if (!coverage) {
    return result.actual;
  }

  return [
    result.actual,
    `자동 탐색 커버리지: ${coverage.coveragePct}%`,
    `발견 ${coverage.discovered}개 · 안전 실행 가능 ${coverage.safeExecutable}개 · 실행 ${coverage.executed}개 · 실패 ${coverage.failed}개 · 스킵 ${coverage.skipped}개 · 접근 불가 ${coverage.unreachable}개 · 루프 ${coverage.looped}개`,
  ].join('\n');
}

function renderCoverageSummary(coverage: CoverageSummaryV1 | undefined): void {
  if (!coverage) {
    coverageSummary.hidden = true;
    return;
  }

  coverageSummary.hidden = false;
  coveragePercent.textContent = `${coverage.coveragePct}%`;
  coverageDiscovered.textContent = formatCount(coverage.discovered);
  coverageSafeExecutable.textContent = formatCount(coverage.safeExecutable);
  coverageExecuted.textContent = formatCount(coverage.executed);
  coverageFailed.textContent = formatCount(coverage.failed);
  coverageSkipped.textContent = formatCount(coverage.skipped);
  coverageUnreachable.textContent = formatCount(coverage.unreachable);
  coverageLooped.textContent = formatCount(coverage.looped);
  coverageSkipReasons.replaceChildren(...renderSkipReasons(coverage));
}

function renderExplorerFindings(findings: readonly FunctionFindingV1[]): void {
  if (findings.length === 0) {
    explorerFindings.hidden = true;
    explorerFindingsGroups.replaceChildren();
    return;
  }

  explorerFindings.hidden = false;
  explorerFindingsCount.textContent = `${formatCount(findings.length)} discovered`;
  explorerFindingsGroups.replaceChildren(
    ...(['executed', 'failed', 'skipped', 'unreachable'] as const).map((status) => renderExplorerFindingGroup(status, findings)),
  );
}

function renderExplorerFindingGroup(status: FunctionFindingV1['status'], findings: readonly FunctionFindingV1[]): HTMLElement {
  const groupFindings = findings.filter((finding) => finding.status === status);
  const group = document.createElement('section');
  group.className = 'explorer-finding-group';
  group.setAttribute('aria-label', `${explorerFindingStatusLabel(status)} explorer findings`);

  const heading = document.createElement('div');
  heading.className = 'explorer-finding-group__heading';
  heading.append(textElement('strong', explorerFindingStatusLabel(status)), textElement('span', formatCount(groupFindings.length)));

  const list = document.createElement('ol');
  list.className = 'explorer-finding-list';

  if (groupFindings.length === 0) {
    const empty = textElement('li', 'No findings');
    empty.className = 'empty-list-item';
    list.append(empty);
  } else {
    list.append(...groupFindings.map(renderExplorerFinding));
  }

  group.append(heading, list);
  return group;
}

function renderExplorerFinding(finding: FunctionFindingV1): HTMLElement {
  const item = document.createElement('li');
  item.className = `explorer-finding explorer-finding--${finding.status}`;

  const title = document.createElement('div');
  title.className = 'explorer-finding__title';
  title.append(textElement('strong', redactCredentials(finding.label || 'Unnamed finding')), explorerStatusPill(finding.status));

  const context = textElement(
    'p',
    redactCredentials(
      [
        finding.pageUrl ? `Page ${finding.pageUrl}` : '',
        mutationClassLabel(finding.mutationClass),
        finding.sameOrigin ? 'same-origin' : 'cross-origin',
        `fingerprint ${finding.fingerprint}`,
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  );
  context.className = 'explorer-finding__context';

  const decision = textElement('p', redactCredentials(finding.decisionReason));
  decision.className = 'explorer-finding__decision';

  item.append(title, context, decision);

  if (finding.skipCode) {
    const code = textElement('span', skipCodeLabel(finding.skipCode));
    code.className = 'explorer-finding__skip-code';
    item.append(code);
  }

  return item;
}

function explorerStatusPill(status: FunctionFindingV1['status']): HTMLElement {
  const pill = textElement('span', explorerFindingStatusLabel(status));
  pill.className = `explorer-status-pill explorer-status-pill--${status}`;
  return pill;
}

function explorerFindingStatusLabel(status: FunctionFindingV1['status']): string {
  const labels: Record<FunctionFindingV1['status'], string> = {
    executed: 'Executed',
    failed: 'Failed',
    skipped: 'Skipped',
    unreachable: 'Unreachable',
  };
  return labels[status];
}

function mutationClassLabel(value: FunctionFindingV1['mutationClass']): string {
  const labels: Record<FunctionFindingV1['mutationClass'], string> = {
    read: 'read',
    non_destructive_write: 'safe write',
    destructive: 'destructive',
    external: 'external',
  };
  return labels[value];
}

function renderSkipReasons(coverage: CoverageSummaryV1): HTMLElement[] {
  const entries = Object.entries(coverage.skippedByCode).filter((entry): entry is [SkipCodeV1, number] => {
    const count = entry[1];
    return typeof count === 'number' && count > 0;
  });

  if (entries.length === 0) {
    const item = textElement('p', 'Skipped reasons: none');
    item.className = 'coverage-skip-reasons__empty';
    return [item];
  }

  return entries.map(([code, count]) => {
    const item = document.createElement('span');
    item.className = 'coverage-skip-reason';
    item.textContent = `${skipCodeLabel(code)} ${count}`;
    return item;
  });
}

function skipCodeLabel(code: SkipCodeV1): string {
  const labels: Record<SkipCodeV1, string> = {
    SAME_ORIGIN_DENIED: 'Same-origin blocked',
    DESTRUCTIVE_MUTATION: 'Destructive action',
    EXTERNAL_NAVIGATION: 'External navigation',
    FILE_UPLOAD: 'File upload',
    DOWNLOAD: 'Download',
    LOGOUT: 'Logout',
    ACCOUNT_SECURITY_CHANGE: 'Account security change',
    AUTH_CHALLENGE: 'Auth challenge',
    LOOP_DETECTED: 'Loop detected',
    BUDGET_EXHAUSTED: 'Budget exhausted',
    UNREACHABLE: 'Unreachable',
    REDACTED_SECRET: 'Credential redacted',
  };
  return labels[code];
}

function formatCount(value: number): string {
  return new Intl.NumberFormat('ko-KR').format(value);
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(date);
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return redactCredentials(error.message);
  }
  return '알 수 없는 오류가 발생했습니다.';
}

function redactCredentials(value: string): string {
  const credentialSafe = credentialRedactions.reduce((redacted, credential) => {
    if (!credential) {
      return redacted;
    }
    return redacted.split(credential).join('[credential]');
  }, value);
  return redactSensitiveDisplayText(credentialSafe);
}

function redactSensitiveDisplayText(value: string): string {
  return redactEmbeddedUrls(value)
    .replace(
      /\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)=([^&\s"'<>]+)/gi,
      '$1=[REDACTED]',
    )
    .replace(/\b(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/:\/\/([^:/?#\s]+):([^@/?#\s]+)@/g, '://[REDACTED]:[REDACTED]@');
}

function redactEmbeddedUrls(value: string): string {
  return value.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (match) => redactUrlForDisplay(match));
}

function redactUrlForDisplay(value: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.username) {
      parsed.username = '[REDACTED]';
    }
    if (parsed.password) {
      parsed.password = '[REDACTED]';
    }
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSensitiveUrlParam(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return parsed.toString();
  } catch {
    return value;
  }
}

function isSensitiveUrlParam(key: string): boolean {
  return /^(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|code)$/i.test(
    key,
  );
}
