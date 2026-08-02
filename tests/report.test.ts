import AdmZip from 'adm-zip';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { generateReport, replaceReportTokens, writeOfficeReport } from '../src/core/report';
import type { QaTestResult } from '../src/shared/contracts';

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
      STARTED_AT: result.startedAt,
      FINISHED_AT: result.finishedAt,
      DURATION_MS: String(result.durationMs),
    });

    expect(rendered).toBe('<w:r><w:t>로그인 테스트</w:t></w:r>');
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
    expect(output.readAsText('ppt/slides/slide1.xml')).toContain('example.test');
    expect(output.readAsText('ppt/slides/slide1.xml')).toContain('테스트 결과서');
    const sourceSlide = source.readAsText('ppt/slides/slide2.xml');
    const outputSlide = output.readAsText('ppt/slides/slide2.xml');
    expect(outputSlide).toContain('[오류사항]');
    expect(normalizeEvidenceShape(findEvidenceShape(outputSlide))).toBe(
      normalizeEvidenceShape(findEvidenceShape(sourceSlide)),
    );
    expect(outputSlide.match(/<p:pic>[\s\S]*?<\/p:pic>/)?.[0]).toBe(
      sourceSlide.match(/<p:pic>[\s\S]*?<\/p:pic>/)?.[0],
    );
    expect(output.getEntry('ppt/media/qantra-screenshot-1.png')).toBeTruthy();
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
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>홈 &gt; 예시 ${slideNumber} --&gt; [QC 권한 계정]</a:t></a:r><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>EEM</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="1000" y="2000"/><a:ext cx="1440000" cy="637000"/></a:xfrm></p:spPr></p:pic><p:sp><p:nvSpPr><p:cNvPr id="8" name="대상 강조"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="200000" cy="100000"/></a:xfrm><a:ln><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp><p:sp><p:spPr><a:ln><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:rPr><a:t>[UI/UX 문제]</a:t></a:r><a:endParaRPr lang="ko-KR"/></a:p><a:p><a:r><a:rPr lang="ko-KR"/><a:t>- 예시 문제 ${slideNumber}</a:t></a:r></a:p><a:p><a:r><a:rPr lang="ko-KR"/><a:t>[UI/UX 개선]</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:rPr lang="ko-KR"/><a:t>- 예시 개선 ${slideNumber}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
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
