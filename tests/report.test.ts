import AdmZip from 'adm-zip';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { analyzeResult, type ExecutionEvidence } from '../src/core/analyzer';
import { buildReportVariables, generateReport, replaceReportTokens, writeOfficeReport } from '../src/core/report';
import { formatExplorerPresentation } from '../src/shared/explorer-presentation';
import type { QaPlan, QaTestResult } from '../src/shared/contracts';

const REAL_EEM_TEMPLATE_PATH =
  '/Users/minsu/Downloads/(주)_마이링크_EEM_테스트결과서_v0.1_기획팀_톰.pptx';

describe('report engine', () => {
  it('writes a JSON result when no template is provided', async () => {
    const artifactDirectory = await tempDirectory();
    const result = createResult({ artifactDirectory, id: 'login-run' });

    const outputPath = await generateReport(result);

    expect(outputPath).toBe(path.resolve(artifactDirectory, 'login-run.json'));
    await expect(readFile(outputPath, 'utf8')).resolves.toContain('"title": "로그인 테스트"');
  });

  it('redacts URL userinfo and secret query values before JSON and PPTX report output', async () => {
    const artifactDirectory = await tempDirectory();
    const secretUrl =
      'https://qa-user:pa%24%24-word@example.test/login?access_token=secret-token&api_key=secret-key&safe=1';
    const plan: QaPlan = {
      title: 'Secret URL regression',
      purpose: 'URL redaction',
      actions: [],
      expected: 'No URL secrets in output',
    };
    const evidence: ExecutionEvidence = {
      url: secretUrl,
      startedAt: '2026-08-02T00:00:00.000Z',
      finishedAt: '2026-08-02T00:00:01.000Z',
      durationMs: 1000,
      steps: [
        {
          index: 1,
          description: `Navigate to ${secretUrl}`,
          action: 'goto',
          status: 'PASS',
          durationMs: 100,
          pageUrl: secretUrl,
        },
      ],
      screenshots: [],
      consoleErrors: [],
      networkErrors: [
        {
          method: 'GET',
          url: 'https://api-user:api-password@example.test/api?password=query-password&token=query-token&visible=ok',
          status: 500,
          statusText: 'Internal Server Error',
          timestamp: '2026-08-02T00:00:00.500Z',
        },
      ],
      artifactDirectory,
    };

    const result = analyzeResult(plan, evidence);

    expect(result.url).toBe('https://example.test/login?safe=1');
    expect(result.steps[0]?.pageUrl).toBe('https://example.test/login?safe=1');
    expect(result.networkErrors[0]?.url).toBe('https://example.test/api?visible=ok');
    expect(JSON.stringify(result)).not.toMatch(
      /qa-user|pa%24%24-word|api-user|api-password|secret-token|secret-key|query-password|query-token/,
    );
    expect(JSON.stringify(result)).not.toMatch(/access_token|api_key|password=query-password|token=query-token/);

    const jsonPath = await generateReport(result);
    const jsonOutput = await readFile(jsonPath, 'utf8');
    expect(jsonOutput).not.toMatch(
      /qa-user|pa%24%24-word|api-user|api-password|secret-token|secret-key|query-password|query-token/,
    );
    expect(jsonOutput).not.toMatch(/access_token|api_key|password=query-password|token=query-token/);
    expect(JSON.parse(jsonOutput)).toMatchObject({
      url: 'https://example.test/login?safe=1',
      networkErrors: [expect.objectContaining({ url: 'https://example.test/api?visible=ok' })],
    });

    const rawReportResult = createResult({
      artifactDirectory,
      id: 'secret-office',
      url: secretUrl,
      networkErrors: evidence.networkErrors,
    });
    const variables = buildReportVariables(rawReportResult);
    expect(variables.URL).toBe('https://example.test/login?safe=1');
    expect(variables.NETWORK_ERRORS).toContain('https://example.test/api?visible=ok');
    expect(JSON.stringify(variables)).not.toMatch(
      /qa-user|pa%24%24-word|api-user|api-password|secret-token|secret-key|query-password|query-token/,
    );
    expect(JSON.stringify(variables)).not.toMatch(/access_token|api_key|password=query-password|token=query-token/);

    const templatePath = path.join(artifactDirectory, 'secret-template.pptx');
    createTemplate(templatePath, [['ppt/slides/slide1.xml', '<root>{{URL}} {{NETWORK_ERRORS}}</root>']]);
    const pptxPath = await writeOfficeReport(rawReportResult, templatePath);
    const pptxOutput = new AdmZip(pptxPath).readAsText('ppt/slides/slide1.xml');
    expect(pptxOutput).toContain('https://example.test/login?safe=1');
    expect(pptxOutput).toContain('https://example.test/api?visible=ok');
    expect(pptxOutput).not.toMatch(
      /qa-user|pa%24%24-word|api-user|api-password|secret-token|secret-key|query-password|query-token/,
    );
    expect(pptxOutput).not.toMatch(/access_token|api_key|password=query-password|token=query-token/);
  });

  it('preserves explorer coverage, skip codes, loops, unreachable, and budgets in JSON output', async () => {
    const artifactDirectory = await tempDirectory();
    const result = createResult({ artifactDirectory, id: 'explorer-json', explorer: createExplorerResult() });

    const outputPath = await generateReport(result);
    const output = JSON.parse(await readFile(outputPath, 'utf8')) as QaTestResult;

    expect(output.explorer?.coverage).toMatchObject({
      safeExecutable: 5,
      executed: 2,
      failed: 0,
      skipped: 2,
      unreachable: 1,
      looped: 3,
      coveragePct: 40,
      skippedByCode: {
        BUDGET_EXHAUSTED: 2,
      },
    });
    expect(output.explorer?.budgets.maxActions).toBe(2);
  });

  it('marks explorer FAIL with unreachable findings as a failed high-severity QA result', () => {
    const plan: QaPlan = {
      title: 'Explorer unreachable regression',
      purpose: 'Explorer status must drive top-level result',
      actions: [],
      expected: 'All safe explorer functions are reachable',
    };
    const evidence: ExecutionEvidence = {
      url: 'https://example.test/login',
      startedAt: '2026-08-02T00:00:00.000Z',
      finishedAt: '2026-08-02T00:00:01.000Z',
      durationMs: 1000,
      steps: [],
      screenshots: [],
      consoleErrors: [],
      networkErrors: [],
      artifactDirectory: '/tmp/qantra-report',
      explorer: {
        ...createExplorerResult(),
        status: 'FAIL',
        coverage: {
          ...createExplorerResult().coverage,
          failed: 0,
          unreachable: 1,
        },
        findings: [
          {
            candidateId: 'admin',
            label: 'Admin',
            status: 'unreachable',
            decisionReason: '체크포인트 복원 후 후보 origin에 도달하지 못했습니다.',
            mutationClass: 'read',
            sameOrigin: true,
            skipCode: 'UNREACHABLE',
            pageUrl: 'https://example.test/admin',
            fingerprint: 'fp-admin',
          },
        ],
      },
    };

    const result = analyzeResult(plan, evidence);

    expect(result.status).toBe('FAIL');
    expect(result.severity).toBe('HIGH');
    expect(result.actual).toContain('Admin 기능 탐색 도달 불가');
  });

  it('deep-redacts raw explorer URL, text, artifact, checkpoint, and evidence fields before JSON and PPTX output', async () => {
    const artifactDirectory = await tempDirectory();
    const explorer = createSecretExplorerResult();
    const result = createResult({
      artifactDirectory,
      id: 'secret-explorer',
      status: 'PASS',
      severity: 'LOW',
      steps: [],
      screenshots: [],
      consoleErrors: [],
      networkErrors: [],
      explorer,
    });

    const jsonPath = await generateReport(result);
    const jsonOutput = await readFile(jsonPath, 'utf8');
    const parsed = JSON.parse(jsonOutput) as QaTestResult;
    const variables = buildReportVariables(result);
    const templatePath = path.join(artifactDirectory, 'secret-explorer-template.pptx');
    createTemplate(templatePath, [
      [
        'ppt/slides/slide1.xml',
        '<root>{{TITLE}} {{URL}} {{ACTUAL}} {{EXPLORER_COVERAGE}} {{EXPLORER_SKIPPED_BY_CODE}} {{NETWORK_ERRORS}}</root>',
      ],
    ]);
    const pptxPath = await writeOfficeReport(result, templatePath);
    const pptxOutput = new AdmZip(pptxPath).readAsText('ppt/slides/slide1.xml');
    const combined = [jsonOutput, JSON.stringify(variables), pptxOutput].join('\n');

    expect(parsed.explorer?.url).toBe('https://example.test/start?safe=1');
    expect(parsed.explorer?.fullCrawl?.currentUrl).toBe('https://example.test/current?safe=1');
    expect(parsed.explorer?.fullCrawl?.frontier[0]?.origin).toBe('https://example.test/frontier?safe=1');
    expect(parsed.explorer?.fullCrawl?.visitOrder).toEqual(['https://example.test/visited?safe=1']);
    expect(parsed.explorer?.fullCrawl?.currentFingerprint).toBe('fingerprint-redacted=[REDACTED]');
    expect(parsed.explorer?.checkpoints[0]?.checkpointId).toBe('checkpoint-redacted=[REDACTED]');
    expect(parsed.explorer?.findings[0]?.evidence).toEqual({ consoleErrors: 1, networkErrors: 2 });
    expect(parsed.explorer?.coverage.unreachable).toBe(1);
    expect(parsed.explorer?.artifactDirectory).toBe('/tmp/qantra/redacted=[REDACTED]');
    expect(combined).not.toMatch(/raw-user|raw-pass|raw-token|raw-bearer-token|Bearer raw/i);
    expect(combined).not.toMatch(/access_token=|password=|api_key=|token=raw|secret=raw/i);
    expect(combined).toContain('Bearer [REDACTED]');
  });

  it.each(['.pptx', '.docx', '.xlsx'])('renders Open XML tokens for %s templates', async (extension) => {
    const artifactDirectory = await tempDirectory();
    const templatePath = path.join(artifactDirectory, `template${extension}`);
    createTemplate(templatePath, [
      ['doc/document.xml', '<root>{{TITLE}} {{STATUS}} {{ACTUAL}}</root>'],
      ['doc/notes.txt', '{{TITLE}} should stay untouched outside XML'],
    ]);

    const outputPath = await writeOfficeReport(createResult({ artifactDirectory, id: 'office-run' }), templatePath);
    const output = new AdmZip(outputPath);

    expect(outputPath).toBe(path.resolve(artifactDirectory, `office-run-report${extension}`));
    expect(output.readAsText('doc/document.xml')).toBe(
      '<root>로그인 테스트 FAIL 500 Internal Server Error &amp; timeout</root>',
    );
    expect(output.readAsText('doc/notes.txt')).toBe('{{TITLE}} should stay untouched outside XML');
  });

  it('replaces placeholders split by XML runs', () => {
    const result = createResult({ artifactDirectory: '/tmp/qantra' });
    const xml = '<w:r><w:t>{{TI</w:t></w:r><w:r><w:t>TLE}}</w:t></w:r>';

    const rendered = replaceReportTokens(xml, {
      TITLE: result.title,
      STATUS: result.status,
      SEVERITY: result.severity,
      URL: result.url,
      PURPOSE: result.purpose,
      EXPECTED: result.expected,
      ACTUAL: result.actual,
      STEPS: 'step',
      REPRODUCTION_STEPS: 'repro',
      CONSOLE_ERRORS: 'console',
      NETWORK_ERRORS: 'network',
      SCREENSHOTS: 'screenshot',
      EXPLORER_COVERAGE: '',
      EXPLORER_SKIPPED_BY_CODE: '',
      EXPLORER_BUDGETS: '',
      STARTED_AT: result.startedAt,
      FINISHED_AT: result.finishedAt,
      DURATION_MS: String(result.durationMs),
    });

    expect(rendered).toBe('<w:r><w:t>로그인 테스트</w:t></w:r>');
  });

  it('renders explorer summary placeholders for general Office templates', () => {
    const result = createResult({ artifactDirectory: '/tmp/qantra', explorer: createExplorerResult() });
    const variables = buildReportVariables(result);

    expect(variables.EXPLORER_COVERAGE).toBe(
      '커버리지 40% · 발견 5개 · 안전 실행 가능 5개 · 실행 2개 · 실패 0개 · 스킵 2개 · 도달 불가 1개 · 루프 3개',
    );
    expect(variables.EXPLORER_SKIPPED_BY_CODE).toBe('BUDGET_EXHAUSTED: 2');
    expect(variables.EXPLORER_BUDGETS).toContain('maxActions=2');
    expect(formatExplorerPresentation(result)).toMatchObject({
      coverage:
        '커버리지 40% · 발견 5개 · 안전 실행 가능 5개 · 실행 2개 · 실패 0개 · 스킵 2개 · 도달 불가 1개 · 루프 3개',
      skippedByCode: 'BUDGET_EXHAUSTED: 2',
      budgets: expect.stringContaining('maxActions=2'),
    });
  });

  it('renders empty explorer placeholders for legacy explorer payloads without coverage', () => {
    const legacyExplorer = {
      schemaVersion: 'explorer-result.v1',
      runId: 'legacy-run-1',
      seedUrl: 'https://example.test/login',
      finalUrl: 'https://example.test/dashboard',
      findings: undefined,
      checkpoints: [],
      budgets: undefined,
    } as unknown as NonNullable<QaTestResult['explorer']>;
    const result = createResult({ artifactDirectory: '/tmp/qantra', explorer: legacyExplorer });

    expect(() => buildReportVariables(result)).not.toThrow();
    expect(buildReportVariables(result)).toMatchObject({
      EXPLORER_COVERAGE: '',
      EXPLORER_SKIPPED_BY_CODE: '',
      EXPLORER_BUDGETS: '',
    });
  });

  it('renders legacy coverage without newer optional explorer fields', () => {
    const explorer = {
      ...createExplorerResult(),
      coverage: {
        schemaVersion: 'coverage-summary.v1',
        discovered: 3,
        safeExecutable: 2,
        executed: 1,
        skipped: 1,
        failed: 0,
        coveragePct: 50,
        discoveredByType: { read: 3 },
      },
      findings: undefined,
    } as unknown as NonNullable<QaTestResult['explorer']>;
    const result = createResult({ artifactDirectory: '/tmp/qantra', explorer });
    const variables = buildReportVariables(result);

    expect(variables.EXPLORER_COVERAGE).toBe(
      '커버리지 50% · 발견 3개 · 안전 실행 가능 2개 · 실행 1개 · 실패 0개 · 스킵 1개',
    );
    expect(variables.EXPLORER_SKIPPED_BY_CODE).toBe('');
    expect(variables.EXPLORER_COVERAGE).not.toContain('undefined');
  });

  it('rejects unsupported template extensions clearly', async () => {
    const artifactDirectory = await tempDirectory();
    const result = createResult({ artifactDirectory });

    await expect(writeOfficeReport(result, path.join(artifactDirectory, 'template.pdf'))).rejects.toThrow(
      'Unsupported report template extension: .pdf',
    );
  });

  it('renders placeholder-less EEM PPTX evidence slides and prunes unused examples', async () => {
    const artifactDirectory = await tempDirectory();
    const screenshotPath = path.join(artifactDirectory, 'login-error.png');
    await writeFile(screenshotPath, tinyPng());
    const templatePath = path.join(artifactDirectory, 'eem-template.pptx');
    createEvidencePptxTemplate(templatePath);

    const outputPath = await writeOfficeReport(
      createResult({ artifactDirectory, id: 'eem-run', screenshots: ['login-error.png'] }),
      templatePath,
    );
    const output = new AdmZip(outputPath);

    expect(output.readAsText('ppt/slides/slide1.xml')).toContain('<a:t>example.test</a:t>');
    expect(output.readAsText('ppt/slides/slide1.xml')).toContain('<a:t>테스트 결과서</a:t>');
    expect(output.readAsText('ppt/slides/slide1.xml')).toContain('<a:t>2026.08.02</a:t>');

    const firstFindingSlide = output.readAsText('ppt/slides/slide2.xml');
    expect(firstFindingSlide).toContain('홈 &gt; login &gt; [QC 권한 계정]');
    expect(firstFindingSlide).toContain('[오류사항]');
    expect(firstFindingSlide).toContain('500 Internal Server Error');
    expect(firstFindingSlide).toContain('[조치사항]');
    expect(firstFindingSlide).toContain('로그인 성공');
    expect(drawingText(firstFindingSlide)).not.toContain('캘린더에서 요일에 맞게 날짜가');
    expect(firstFindingSlide).toContain('<a:srgbClr val="FF0000"/>');
    const renderedEvidenceShape = [...firstFindingSlide.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)]
      .map((match) => match[0])
      .find((shape) => shape.includes('[오류사항]'));
    expect(renderedEvidenceShape?.match(/<a:p>/g)).toHaveLength(4);
    expect(renderedEvidenceShape).toContain('<a:pPr lvl="1"/>');

    expect(output.getEntry('ppt/media/qantra-screenshot-1.png')).toBeTruthy();
    expect(output.readAsText('ppt/slides/_rels/slide2.xml.rels')).toContain(
      'Target="../media/qantra-screenshot-1.png"',
    );

    expect(output.readAsText('ppt/presentation.xml')).toContain('r:id="rId6"');
    expect(output.readAsText('ppt/presentation.xml')).toContain('r:id="rId7"');
    expect(output.readAsText('ppt/presentation.xml')).toContain('r:id="rId8"');
    expect(output.readAsText('ppt/presentation.xml')).not.toContain('r:id="rId9"');
    expect(output.readAsText('ppt/_rels/presentation.xml.rels')).not.toContain('slides/slide5.xml');
    expect(output.getEntry('ppt/slides/slide5.xml')).toBeNull();
  });

  it('rejects EEM PPTX slides when the rendered finding title cannot be verified', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'login-error.png'), tinyPng());
    const templatePath = path.join(artifactDirectory, 'eem-template-bad-title.pptx');
    createEvidencePptxTemplate(templatePath);
    const template = new AdmZip(templatePath);
    const slide2 = template.readAsText('ppt/slides/slide2.xml').replace('<p:ph type="title"/>', '<p:ph type="body"/>');
    template.updateFile('ppt/slides/slide2.xml', Buffer.from(slide2, 'utf8'));
    template.writeZip(templatePath);

    await expect(
      writeOfficeReport(
        createResult({ artifactDirectory, id: 'eem-bad-title', screenshots: ['login-error.png'] }),
        templatePath,
      ),
    ).rejects.toThrow('EEM 결과서 slide2 렌더링 실패: 제목 도형을 찾을 수 없습니다.');
  });

  it('rejects EEM PPTX slides when a target shape cannot replace text', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'login-error.png'), tinyPng());
    const templatePath = path.join(artifactDirectory, 'eem-template-unreplaceable-title.pptx');
    createEvidencePptxTemplate(templatePath);
    const template = new AdmZip(templatePath);
    const slide2 = template
      .readAsText('ppt/slides/slide2.xml')
      .replace('<a:t>홈 &gt; 예시 2 --&gt; [QC 권한 계정]</a:t>', '');
    template.updateFile('ppt/slides/slide2.xml', Buffer.from(slide2, 'utf8'));
    template.writeZip(templatePath);

    await expect(
      writeOfficeReport(
        createResult({ artifactDirectory, id: 'eem-unreplaceable-title', screenshots: ['login-error.png'] }),
        templatePath,
      ),
    ).rejects.toThrow('EEM 결과서 slide2 렌더링 실패: 제목 도형 텍스트를 교체할 수 없습니다.');
  });

  it('rejects EEM PPTX slides with ambiguous evidence target shapes', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'login-error.png'), tinyPng());
    const templatePath = path.join(artifactDirectory, 'eem-template-ambiguous-evidence.pptx');
    createEvidencePptxTemplate(templatePath);
    const template = new AdmZip(templatePath);
    const slide2 = template.readAsText('ppt/slides/slide2.xml');
    const evidenceShape = findEvidenceShape(slide2);
    template.updateFile(
      'ppt/slides/slide2.xml',
      Buffer.from(slide2.replace('</p:spTree>', `${evidenceShape}</p:spTree>`), 'utf8'),
    );
    template.writeZip(templatePath);

    await expect(
      writeOfficeReport(
        createResult({ artifactDirectory, id: 'eem-ambiguous-evidence', screenshots: ['login-error.png'] }),
        templatePath,
      ),
    ).rejects.toThrow('EEM 결과서 slide2 렌더링 실패: 증거 도형이 여러 개입니다.');
  });

  it('keeps the page path, positions the target highlight, and uses PASS-specific copy', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'finding.png'), sizedPng(1440, 637));
    const templatePath = path.join(artifactDirectory, 'eem-template.pptx');
    createEvidencePptxTemplate(templatePath);

    const failureOutputPath = await writeOfficeReport(
      createResult({
        artifactDirectory,
        id: 'highlight-run',
        screenshots: ['finding.png'],
        consoleErrors: [],
        networkErrors: [],
        steps: [
          {
            index: 1,
            description: '반려 결재 클릭',
            action: 'click',
            status: 'FAIL',
            durationMs: 100,
            error: '상세 화면으로 이동하지 않음',
            screenshot: 'finding.png',
            pageUrl: 'https://example.test/approval/inbox',
            breadcrumb: '홈 › 결재함 › 완료/반려',
            targetBox: { x: 144, y: 64, width: 288, height: 127 },
          },
        ],
      }),
      templatePath,
    );
    const failureSlide = new AdmZip(failureOutputPath).readAsText('ppt/slides/slide2.xml');
    expect(failureSlide).toContain('홈 &gt; 결재함 &gt; 완료/반려 &gt; [QC 권한 계정]');
    expect(failureSlide).toContain('<a:off x="137000" y="58000"/>');
    expect(failureSlide).toContain('<a:ext cx="304000" cy="143000"/>');

    const passOutputPath = await writeOfficeReport(
      createResult({
        artifactDirectory,
        id: 'pass-run',
        status: 'PASS',
        severity: 'LOW',
        screenshots: ['finding.png'],
        consoleErrors: [],
        networkErrors: [],
        steps: [
          {
            index: 1,
            description: '결재함 화면 확인',
            action: 'assertVisible',
            status: 'PASS',
            durationMs: 100,
            screenshot: 'finding.png',
            pageUrl: 'https://example.test/approval/inbox',
            breadcrumb: '홈 > 결재함',
          },
        ],
      }),
      templatePath,
    );
    const passSlide = new AdmZip(passOutputPath).readAsText('ppt/slides/slide2.xml');
    expect(passSlide).toContain('[테스트 결과]');
    expect(passSlide).toContain('[확인 내용]');
    expect(passSlide).not.toContain('[UI/UX 문제]');
    expect(passSlide).toContain('<a:srgbClr val="2E7D32"/>');
    expect(passSlide).not.toContain('name="대상 강조"');
  });

  it('clones the template body slide when findings exceed the original slide capacity', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'finding.png'), tinyPng());
    const templatePath = path.join(artifactDirectory, 'eem-template.pptx');
    createEvidencePptxTemplate(templatePath);
    const steps = Array.from({ length: 6 }, (_, index) => ({
      index: index + 1,
      description: `동적 테스트 ${index + 1}`,
      action: 'click' as const,
      status: 'FAIL' as const,
      durationMs: 100,
      error: `실패 ${index + 1}`,
      screenshot: 'finding.png',
    }));

    const outputPath = await writeOfficeReport(
      createResult({
        artifactDirectory,
        id: 'dynamic-slides',
        steps,
        screenshots: ['finding.png'],
        consoleErrors: [],
        networkErrors: [],
      }),
      templatePath,
    );
    const output = new AdmZip(outputPath);

    expect(output.getEntry('ppt/slides/slide6.xml')).toBeTruthy();
    expect(output.getEntry('ppt/slides/slide7.xml')).toBeTruthy();
    expect(output.readAsText('ppt/slides/slide7.xml')).toContain('동적 테스트 6');
    expect(output.readAsText('ppt/presentation.xml')).toContain('id="262"');
    expect(output.readAsText('ppt/_rels/presentation.xml.rels')).toContain('Target="slides/slide7.xml"');
    expect(output.readAsText('[Content_Types].xml')).toContain('PartName="/ppt/slides/slide7.xml"');
    expect(output.readAsText('ppt/slides/_rels/slide7.xml.rels')).not.toContain('/notesSlide');
    expect(output.getEntry('ppt/media/qantra-screenshot-6.png')).toBeTruthy();
  });

  it('renders explorer findings with coverage, skip reasons, unreachable, loops, and budgets in EEM PPTX slides', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'finding.png'), sizedPng(1440, 637));
    const templatePath = path.join(artifactDirectory, 'eem-template.pptx');
    createEvidencePptxTemplate(templatePath);

    const outputPath = await writeOfficeReport(
      createResult({
        artifactDirectory,
        id: 'explorer-pptx',
        status: 'PASS',
        severity: 'LOW',
        steps: [],
        screenshots: ['finding.png'],
        consoleErrors: [],
        networkErrors: [],
        explorer: createExplorerResult(),
      }),
      templatePath,
    );
    const output = new AdmZip(outputPath);

    expect(output.getEntry('ppt/slides/slide6.xml')).toBeTruthy();
    expect(output.readAsText('ppt/presentation.xml')).toContain('id="261"');
    expect(output.readAsText('ppt/_rels/presentation.xml.rels')).toContain('Target="slides/slide6.xml"');
    expect(output.readAsText('[Content_Types].xml')).toContain('PartName="/ppt/slides/slide6.xml"');
    expect(output.readAsText('ppt/slides/_rels/slide6.xml.rels')).not.toContain('/notesSlide');

    const firstSlide = output.readAsText('ppt/slides/slide2.xml');
    expect(firstSlide).toContain('탐색 요약: 커버리지 40%');
    expect(firstSlide).toContain('스킵 코드: BUDGET_EXHAUSTED: 2');
    expect(firstSlide).toContain('도달 불가 1개');
    expect(firstSlide).toContain('루프 3개');
    expect(firstSlide).toContain('예산: maxDepth=4');
    expect(firstSlide).toContain('maxActions=2');
    expect(firstSlide).toContain('<a:off x="1000" y="2000"/>');
    expect(firstSlide).toContain('<a:ext cx="1440000" cy="637000"/>');

    const budgetSlide = output.readAsText('ppt/slides/slide4.xml');
    expect(budgetSlide).toContain('안전 정책으로 실행 제외: Export (BUDGET_EXHAUSTED)');
    expect(budgetSlide).toContain('[UI/UX 문제]');
    expect(output.readAsText('ppt/slides/slide6.xml')).toContain('도달 불가: Admin (UNREACHABLE)');
  });

  it('merges explorer findings with failed step, console, and network evidence in EEM PPTX slides', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'login-error.png'), tinyPng());
    await writeFile(path.join(artifactDirectory, 'finding.png'), sizedPng(1440, 637));
    const templatePath = path.join(artifactDirectory, 'eem-template.pptx');
    createEvidencePptxTemplate(templatePath);
    const consoleError: QaTestResult['consoleErrors'][number] = {
      type: 'error',
      text: 'Unhandled merged evidence failure',
      timestamp: '2026-08-02T00:00:01.000Z',
    };
    const networkError: QaTestResult['networkErrors'][number] = {
      method: 'POST',
      url: 'https://example.test/api/merged-evidence',
      status: 503,
      statusText: 'Service Unavailable',
      timestamp: '2026-08-02T00:00:02.000Z',
    };

    const outputPath = await writeOfficeReport(
      createResult({
        artifactDirectory,
        id: 'merged-evidence',
        screenshots: ['login-error.png', 'finding.png'],
        consoleErrors: [consoleError, consoleError],
        networkErrors: [networkError, networkError],
        explorer: createExplorerResult(),
      }),
      templatePath,
    );
    const output = new AdmZip(outputPath);

    const failedStepSlide = output.readAsText('ppt/slides/slide2.xml');
    expect(failedStepSlide).toContain('단계 2 &quot;로그인 버튼 클릭&quot; 실패: 500 Internal Server Error');
    expect(failedStepSlide).toContain('[오류사항]');

    const consoleSlide = output.readAsText('ppt/slides/slide3.xml');
    expect(consoleSlide).toContain('error: Unhandled merged evidence failure');
    expect(consoleSlide).toContain('[오류사항]');

    const networkSlide = output.readAsText('ppt/slides/slide4.xml');
    expect(networkSlide).toContain('POST https://example.test/api/merged-evidence 503 Service Unavailable');
    expect(networkSlide).toContain('[오류사항]');

    const explorerSlide = output.readAsText('ppt/slides/slide5.xml');
    expect(explorerSlide).toContain('기능 실행 완료: Dashboard');
    expect(explorerSlide).toContain('탐색 요약: 커버리지 40%');
    expect(explorerSlide).toContain('스킵 코드: BUDGET_EXHAUSTED: 2');
    expect(explorerSlide).toContain('예산: maxDepth=4');

    expect(output.readAsText('ppt/slides/slide9.xml')).toContain('도달 불가: Admin (UNREACHABLE)');
    expect(output.getEntry('ppt/slides/slide10.xml')).toBeNull();
    expect(output.readAsText('ppt/_rels/presentation.xml.rels')).toContain('Target="slides/slide9.xml"');
    expect(output.readAsText('[Content_Types].xml')).toContain('PartName="/ppt/slides/slide9.xml"');
  });

  it('smoke-renders the real downloaded PPTX template when it is available', async () => {
    const artifactDirectory = await tempDirectory();
    const screenshotPath = path.join(artifactDirectory, 'login-error.png');
    await writeFile(screenshotPath, tinyPng());
    const result = createResult({ artifactDirectory, id: 'real-template-smoke', screenshots: ['login-error.png'] });

    let outputPath: string;
    try {
      outputPath = await writeOfficeReport(result, REAL_EEM_TEMPLATE_PATH);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw error;
    }

    const source = new AdmZip(REAL_EEM_TEMPLATE_PATH);
    const output = new AdmZip(outputPath);
    const coverSlide = output.readAsText('ppt/slides/slide1.xml');
    expect(coverSlide).toContain('example.test');
    expect(coverSlide).toContain('테스트 결과서');
    expect(coverSlide).not.toContain('2026.07.31');
    const sourceSlide = source.readAsText('ppt/slides/slide2.xml');
    const outputSlide = output.readAsText('ppt/slides/slide2.xml');
    const outputSlideText = drawingText(outputSlide);
    expect(outputSlide).toContain('[오류사항]');
    expect(outputSlideText).toContain('단계 2 "로그인 버튼 클릭" 실패: 500 Internal Server Error');
    expect(outputSlideText).not.toContain('캘린더에서 요일에 맞게 날짜가');
    expect(normalizeEvidenceShape(findEvidenceShape(outputSlide))).toBe(
      normalizeEvidenceShape(findEvidenceShape(sourceSlide)),
    );
    expect(outputSlide.match(/<p:pic>[\s\S]*?<\/p:pic>/)?.[0]).toBe(
      sourceSlide.match(/<p:pic>[\s\S]*?<\/p:pic>/)?.[0],
    );
    expect(output.getEntry('ppt/media/qantra-screenshot-1.png')).toBeTruthy();
    expect(output.readAsText('ppt/slides/_rels/slide2.xml.rels')).toContain(
      'Target="../media/qantra-screenshot-1.png"',
    );
    expect(output.readAsText('ppt/_rels/presentation.xml.rels')).not.toContain('slides/slide12.xml');
    expect(output.readAsText('[Content_Types].xml')).not.toContain('/ppt/slides/slide12.xml');
    expect(output.readAsText('[Content_Types].xml')).not.toContain('/ppt/notesSlides/notesSlide12.xml');
    expect(output.readAsText('docProps/app.xml')).toContain('<Slides>4</Slides>');
  });

  it('extends the real EEM template beyond its original eleven body slides', async () => {
    const artifactDirectory = await tempDirectory();
    await writeFile(path.join(artifactDirectory, 'finding.png'), tinyPng());
    const steps = Array.from({ length: 13 }, (_, index) => ({
      index: index + 1,
      description: `실제 양식 동적 테스트 ${index + 1}`,
      action: 'assertVisible' as const,
      status: 'FAIL' as const,
      durationMs: 100,
      error: `실패 ${index + 1}`,
      screenshot: 'finding.png',
    }));
    const result = createResult({
      artifactDirectory,
      id: 'real-template-dynamic',
      steps,
      screenshots: ['finding.png'],
      consoleErrors: [],
      networkErrors: [],
    });

    let outputPath: string;
    try {
      outputPath = await writeOfficeReport(result, REAL_EEM_TEMPLATE_PATH);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw error;
    }

    const output = new AdmZip(outputPath);
    expect(output.getEntry('ppt/slides/slide14.xml')).toBeTruthy();
    expect(output.readAsText('ppt/slides/slide14.xml')).toContain('실제 양식 동적 테스트 13');
    expect(output.readAsText('ppt/_rels/presentation.xml.rels')).toContain('Target="slides/slide14.xml"');
    expect(output.readAsText('[Content_Types].xml')).toContain('PartName="/ppt/slides/slide14.xml"');
    expect(output.readAsText('ppt/slides/_rels/slide14.xml.rels')).not.toContain('/notesSlide');
    expect(output.getEntry('ppt/media/qantra-screenshot-13.png')).toBeTruthy();
    expect(output.readAsText('docProps/app.xml')).toContain('<Slides>14</Slides>');
  });
});

function findEvidenceShape(slideXml: string): string {
  return (
    [...slideXml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)]
      .map((match) => match[0])
      .find((shape) => drawingText(shape).includes('[UI/UX 문제]') || drawingText(shape).includes('[오류사항]')) ?? ''
  );
}

function drawingText(xml: string): string {
  return [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
    .map((match) => match[1] ?? '')
    .join('')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function normalizeEvidenceShape(shapeXml: string): string {
  return shapeXml
    .replace(/<a:t>[\s\S]*?<\/a:t>/g, '<a:t/>')
    .replace(/<a:srgbClr val="(?:7030A0|FF0000|2E7D32)"\/>/g, '<a:srgbClr val="ACCENT"/>');
}

function createTemplate(filePath: string, entries: Array<[string, string]>): void {
  const zip = new AdmZip();
  for (const [entryName, content] of entries) {
    zip.addFile(entryName, Buffer.from(content, 'utf8'));
  }
  zip.writeZip(filePath);
}

function createEvidencePptxTemplate(filePath: string): void {
  const entries: Array<[string, string]> = [
    [
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    ],
    [
      'ppt/presentation.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldMasterIdLst><p:sldMasterId id="1" r:id="rId4"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId5"/><p:sldId id="257" r:id="rId6"/><p:sldId id="258" r:id="rId7"/><p:sldId id="259" r:id="rId8"/><p:sldId id="260" r:id="rId9"/></p:sldIdLst></p:presentation>',
    ],
    [
      'ppt/_rels/presentation.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/><Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide4.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide5.xml"/></Relationships>',
    ],
    ['ppt/slides/slide1.xml', createCoverSlideXml()],
  ];

  for (const slideNumber of [2, 3, 4, 5]) {
    entries.push([`ppt/slides/slide${slideNumber}.xml`, createEvidenceSlideXml(slideNumber)]);
    entries.push([
      `ppt/slides/_rels/slide${slideNumber}.xml.rels`,
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout2.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/example-${slideNumber}.png"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNumber}.xml"/></Relationships>`,
    ]);
    entries.push([`ppt/media/example-${slideNumber}.png`, 'example']);
  }

  createTemplate(filePath, entries);
}

function createCoverSlideXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>eem.linkbiz.kr</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>테스트 결과서</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>2026.07.31</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>톰</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
}

function createEvidenceSlideXml(slideNumber: number): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>홈 &gt; 예시 ${slideNumber} --&gt; [QC 권한 계정]</a:t></a:r><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>EEM</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="1000" y="2000"/><a:ext cx="1440000" cy="637000"/></a:xfrm></p:spPr></p:pic><p:sp><p:nvSpPr><p:cNvPr id="8" name="대상 강조"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="200000" cy="100000"/></a:xfrm><a:ln><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:spPr><a:ln><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:rPr><a:t>[UI/UX 문제]</a:t></a:r><a:endParaRPr lang="ko-KR"/></a:p><a:p><a:r><a:rPr lang="ko-KR"/><a:t>- 캘린더에서 요일에 맞게 날짜가 표시되지 않음 ${slideNumber}</a:t></a:r></a:p><a:p><a:r><a:rPr lang="ko-KR"/><a:t>[UI/UX 개선]</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:rPr lang="ko-KR"/><a:t>- 예시 개선 ${slideNumber}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
}

function tinyPng(): Buffer {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGOSHzRgAAAAABJRU5ErkJggg==',
    'base64',
  );
}

function sizedPng(width: number, height: number): Buffer {
  const image = Buffer.from(tinyPng());
  image.writeUInt32BE(width, 16);
  image.writeUInt32BE(height, 20);
  return image;
}

async function tempDirectory(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'qantra-report-'));
}

function createResult(overrides: Partial<QaTestResult>): QaTestResult {
  return {
    id: 'result-1',
    title: '로그인 테스트',
    purpose: '회원 로그인 검증',
    url: 'https://example.test/login',
    status: 'FAIL',
    severity: 'HIGH',
    startedAt: '2026-08-02T00:00:00.000Z',
    finishedAt: '2026-08-02T00:00:02.500Z',
    durationMs: 2500,
    steps: [
      {
        index: 1,
        description: '로그인 페이지 이동',
        action: 'goto',
        status: 'PASS',
        durationMs: 100,
      },
      {
        index: 2,
        description: '로그인 버튼 클릭',
        action: 'click',
        status: 'FAIL',
        durationMs: 2400,
        error: '500 Internal Server Error',
        screenshot: 'login-error.png',
      },
    ],
    expected: '로그인 성공',
    actual: '500 Internal Server Error & timeout',
    reproductionSteps: ['로그인 페이지 이동', '아이디 입력', '로그인 버튼 클릭'],
    screenshots: ['login-error.png'],
    consoleErrors: [{ type: 'error', text: 'Unhandled <failure>', timestamp: '2026-08-02T00:00:01.000Z' }],
    networkErrors: [
      {
        method: 'POST',
        url: 'https://example.test/api/login',
        status: 500,
        statusText: 'Internal Server Error',
        timestamp: '2026-08-02T00:00:02.000Z',
      },
    ],
    artifactDirectory: '/tmp/qantra-report',
    ...overrides,
  };
}

function createExplorerResult(): NonNullable<QaTestResult['explorer']> {
  return {
    schemaVersion: 'explorer-result.v1',
    runId: 'explorer-run-1',
    seedUrl: 'https://example.test/login',
    finalUrl: 'https://example.test/dashboard',
    coverage: {
      schemaVersion: 'coverage-summary.v1',
      discovered: 5,
      safeExecutable: 5,
      executed: 2,
      skipped: 2,
      unreachable: 1,
      failed: 0,
      looped: 3,
      coveragePct: 40,
      discoveredByType: { read: 5 },
      skippedByCode: { BUDGET_EXHAUSTED: 2 },
    },
    findings: [
      {
        candidateId: 'cand-1',
        label: 'Dashboard',
        status: 'executed',
        decisionReason: '동일 출처 읽기 기능을 실행했습니다.',
        mutationClass: 'read',
        sameOrigin: true,
        pageUrl: 'https://example.test/dashboard',
        fingerprint: 'fp-1',
        screenshot: 'finding.png',
      },
      {
        candidateId: 'cand-2',
        label: 'Reports',
        status: 'executed',
        decisionReason: '리포트 화면 진입을 확인했습니다.',
        mutationClass: 'read',
        sameOrigin: true,
        pageUrl: 'https://example.test/reports',
        fingerprint: 'fp-2',
        screenshot: 'finding.png',
      },
      {
        candidateId: 'cand-3',
        label: 'Export',
        status: 'skipped',
        decisionReason: '액션 예산 소진으로 실행하지 않았습니다.',
        mutationClass: 'read',
        sameOrigin: true,
        skipCode: 'BUDGET_EXHAUSTED',
        pageUrl: 'https://example.test/reports',
        fingerprint: 'fp-3',
        screenshot: 'finding.png',
      },
      {
        candidateId: 'cand-4',
        label: 'Archive',
        status: 'skipped',
        decisionReason: '액션 예산 소진으로 실행하지 않았습니다.',
        mutationClass: 'read',
        sameOrigin: true,
        skipCode: 'BUDGET_EXHAUSTED',
        pageUrl: 'https://example.test/archive',
        fingerprint: 'fp-4',
        screenshot: 'finding.png',
      },
      {
        candidateId: 'cand-5',
        label: 'Admin',
        status: 'unreachable',
        decisionReason: '체크포인트 복원 후 후보 origin에 도달하지 못했습니다.',
        mutationClass: 'read',
        sameOrigin: true,
        skipCode: 'UNREACHABLE',
        pageUrl: 'https://example.test/admin',
        fingerprint: 'fp-5',
        screenshot: 'finding.png',
      },
    ],
    checkpoints: [],
    budgets: {
      maxDepth: 4,
      maxPages: 20,
      maxActions: 2,
      maxRetriesPerCandidate: 1,
      maxElapsedMs: 90_000,
      checkpointEveryActions: 3,
      sameOriginOnly: true,
    },
  } as unknown as NonNullable<QaTestResult['explorer']>;
}

function createSecretExplorerResult(): NonNullable<QaTestResult['explorer']> {
  const secretUrl = 'https://raw-user:raw-pass@example.test/start?access_token=raw-token&safe=1';
  return {
    ...createExplorerResult(),
    status: 'FAIL',
    title: 'Explorer Bearer raw-bearer-token title',
    purpose: 'Purpose contains password=raw-pass',
    url: secretUrl,
    seedUrl: secretUrl,
    finalUrl: 'https://raw-user:raw-pass@example.test/final?token=raw-token&safe=1',
    fullCrawl: {
      schemaVersion: 'crawl-state.v1',
      runId: 'run-password=raw-pass',
      sessionId: 'session-token=raw-token',
      seedUrl: secretUrl,
      currentUrl: 'https://raw-user:raw-pass@example.test/current?api_key=raw-token&safe=1',
      currentFingerprint: 'fingerprint-password=raw-pass',
      frontierCursor: 1,
      frontier: [
        {
          candidateId: 'candidate-token=raw-token',
          fingerprint: 'frontier-secret=raw-token',
          origin: 'https://raw-user:raw-pass@example.test/frontier?secret=raw-token&safe=1',
          label: 'Open Bearer raw-bearer-token panel',
          selectorHint: 'button[aria-label="password=raw-pass"]',
          actionType: 'click',
          mutationClass: 'read',
          sameOrigin: true,
          optionValue: 'access_token=raw-token',
          skipReason: 'Authorization Bearer raw-bearer-token required',
          decisionReason: 'URL https://raw-user:raw-pass@example.test/reason?token=raw-token blocked',
        },
      ],
      visitedFingerprints: ['visited-password=raw-pass'],
      visitOrder: ['https://raw-user:raw-pass@example.test/visited?password=raw-pass&safe=1'],
      authState: 'authenticated',
      authMode: 'credentials',
      budgets: createExplorerResult().budgets,
      coverage: createExplorerResult().coverage,
    },
    screenshots: ['screens/access_token=raw-token/Bearer raw-bearer-token.png'],
    consoleErrors: [
      {
        type: 'error Bearer raw-bearer-token',
        text: 'Console at https://raw-user:raw-pass@example.test/console?access_token=raw-token',
        timestamp: '2026-08-02T00:00:00.000Z',
      },
    ],
    networkErrors: [
      {
        method: 'POST Bearer raw-bearer-token',
        url: 'https://raw-user:raw-pass@example.test/api?token=raw-token&safe=1',
        status: 500,
        statusText: 'Bearer raw-bearer-token rejected',
        failure: 'failed with password=raw-pass',
        timestamp: '2026-08-02T00:00:00.000Z',
      },
    ],
    artifactDirectory: '/tmp/qantra/password=raw-pass',
    findings: [
      {
        candidateId: 'finding-token=raw-token',
        label: 'Finding Bearer raw-bearer-token',
        status: 'unreachable',
        decisionReason: 'Could not reach https://raw-user:raw-pass@example.test/admin?access_token=raw-token',
        mutationClass: 'read',
        sameOrigin: true,
        skipCode: 'UNREACHABLE',
        pageUrl: 'https://raw-user:raw-pass@example.test/admin?token=raw-token&safe=1',
        fingerprint: 'finding-fingerprint-secret=raw-token',
        screenshot: 'finding/access_token=raw-token.png',
        evidence: {
          consoleErrors: 1,
          networkErrors: 2,
        },
      },
    ],
    checkpoints: [
      {
        schemaVersion: 'run-checkpoint.v1',
        checkpointId: 'checkpoint-password=raw-pass',
        createdAt: '2026-08-02T00:00:00.000Z',
        runId: 'run-password=raw-pass',
        url: 'https://raw-user:raw-pass@example.test/checkpoint?access_token=raw-token&safe=1',
        fingerprint: 'checkpoint-fingerprint-secret=raw-token',
        frontierCursor: 1,
        replaySteps: [
          {
            candidateId: 'candidate-token=raw-token',
            description: 'Replay Bearer raw-bearer-token',
            actionType: 'click',
            selectorHint: 'a[href*="access_token=raw-token"]',
            optionValue: 'access_token=raw-token',
            urlBefore: 'https://raw-user:raw-pass@example.test/before?token=raw-token&safe=1',
            urlAfter: 'https://raw-user:raw-pass@example.test/after?password=raw-pass&safe=1',
            note: 'Authorization Bearer raw-bearer-token',
          },
        ],
        authState: 'authenticated',
        authMode: 'credentials',
        frontierSnapshot: [
          {
            candidateId: 'snapshot-token=raw-token',
            fingerprint: 'snapshot-fingerprint-secret=raw-token',
            origin: 'https://raw-user:raw-pass@example.test/snapshot?api_key=raw-token&safe=1',
            label: 'Snapshot password=raw-pass',
            selectorHint: '#snapshot-password=raw-pass',
            actionType: 'open',
            mutationClass: 'read',
            sameOrigin: true,
            optionValue: 'access_token=raw-token',
            skipReason: 'skip Bearer raw-bearer-token',
            decisionReason: 'reason access_token=raw-token',
          },
        ],
        visitedFingerprints: ['visited-token=raw-token'],
        restoreStatus: 'failed',
        restoreFailureReason: 'Restore Bearer raw-bearer-token failed',
      },
    ],
  } as unknown as NonNullable<QaTestResult['explorer']>;
}
