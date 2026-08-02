import AdmZip from 'adm-zip';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { QaTestResult } from '../shared/contracts.js';

const SUPPORTED_TEMPLATE_EXTENSIONS = new Set(['.pptx', '.docx', '.xlsx']);
const POWERPOINT_EXTENSION = '.pptx';
const PPTX_SLIDE_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const PPTX_IMAGE_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const UI_UX_COLOR = '7030A0';
const ERROR_COLOR = 'FF0000';
const BODY_SLIDE_START = 2;
const BODY_SLIDE_END = 12;

const TOKENS = [
  'TITLE',
  'STATUS',
  'SEVERITY',
  'URL',
  'PURPOSE',
  'EXPECTED',
  'ACTUAL',
  'STEPS',
  'REPRODUCTION_STEPS',
  'CONSOLE_ERRORS',
  'NETWORK_ERRORS',
  'SCREENSHOTS',
  'STARTED_AT',
  'FINISHED_AT',
  'DURATION_MS',
] as const;

type ReportToken = (typeof TOKENS)[number];
type ReportVariables = Record<ReportToken, string>;

export async function generateReport(result: QaTestResult, templatePath?: string): Promise<string> {
  if (!templatePath) {
    return writeJsonResult(result);
  }

  return writeOfficeReport(result, templatePath);
}

export async function writeJsonResult(result: QaTestResult): Promise<string> {
  const outputPath = path.resolve(result.artifactDirectory, `${safeFileName(result.id || result.title)}.json`);
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return outputPath;
}

export async function writeOfficeReport(result: QaTestResult, templatePath: string): Promise<string> {
  const extension = path.extname(templatePath).toLowerCase();

  if (!SUPPORTED_TEMPLATE_EXTENSIONS.has(extension)) {
    throw new Error(`Unsupported report template extension: ${extension || '(none)'}`);
  }

  const outputPath = path.resolve(
    result.artifactDirectory,
    `${safeFileName(result.id || result.title)}-report${extension}`,
  );
  await mkdir(path.dirname(outputPath), { recursive: true });

  const zip = new AdmZip(templatePath);
  const variables = buildReportVariables(result);

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !entry.entryName.endsWith('.xml')) {
      continue;
    }

    const xml = entry.getData().toString('utf8');
    const rendered = replaceReportTokens(xml, variables);
    if (rendered !== xml) {
      zip.updateFile(entry.entryName, Buffer.from(rendered, 'utf8'));
    }
  }

  if (extension === POWERPOINT_EXTENSION && isEvidencePptxTemplate(zip)) {
    await renderEvidencePptxTemplate(zip, result);
  }

  zip.writeZip(outputPath);
  return outputPath;
}

export function buildReportVariables(result: QaTestResult): ReportVariables {
  return {
    TITLE: result.title,
    STATUS: result.status,
    SEVERITY: result.severity,
    URL: result.url,
    PURPOSE: result.purpose,
    EXPECTED: result.expected,
    ACTUAL: result.actual,
    STEPS: result.steps.map((step) => `${step.index}. ${step.description} - ${step.status}`).join('\n'),
    REPRODUCTION_STEPS: result.reproductionSteps.join('\n'),
    CONSOLE_ERRORS: result.consoleErrors.map((error) => `[${error.timestamp}] ${error.type}: ${error.text}`).join('\n'),
    NETWORK_ERRORS: result.networkErrors.map(formatNetworkError).join('\n'),
    SCREENSHOTS: result.screenshots.join('\n'),
    STARTED_AT: result.startedAt,
    FINISHED_AT: result.finishedAt,
    DURATION_MS: String(result.durationMs),
  };
}

export function replaceReportTokens(xml: string, variables: ReportVariables): string {
  return TOKENS.reduce((rendered, token) => {
    const pattern = createSplitTokenPattern(token);
    return rendered.replace(pattern, escapeXml(variables[token]));
  }, xml);
}

function formatNetworkError(error: QaTestResult['networkErrors'][number]): string {
  const status = error.status === undefined ? 'NO_STATUS' : `${error.status} ${error.statusText ?? ''}`.trim();
  const failure = error.failure ? ` - ${error.failure}` : '';
  return `[${error.timestamp}] ${error.method} ${error.url} ${status}${failure}`;
}

function createSplitTokenPattern(token: ReportToken): RegExp {
  const placeholder = `{{${token}}}`;
  const xmlTagsBetweenCharacters = '(?:<[^>]+>)*';
  const source = [...placeholder].map(escapeRegExp).join(xmlTagsBetweenCharacters);
  return new RegExp(source, 'g');
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeFileName(value: string): string {
  const fileName = value.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return fileName || 'qantra-report';
}

type PptxFindingKind = 'uiux' | 'error';

interface PptxFinding {
  kind: PptxFindingKind;
  title: string;
  problem: string;
  action: string;
  screenshot?: string | undefined;
}

async function renderEvidencePptxTemplate(zip: AdmZip, result: QaTestResult): Promise<void> {
  updateCoverSlide(zip, result);

  const findings = buildPptxFindings(result).slice(0, BODY_SLIDE_END - BODY_SLIDE_START + 1);
  for (const [findingIndex, finding] of findings.entries()) {
    const slideNumber = BODY_SLIDE_START + findingIndex;
    const slideName = `ppt/slides/slide${slideNumber}.xml`;
    const relationshipName = `ppt/slides/_rels/slide${slideNumber}.xml.rels`;
    const slideXml = zip.readAsText(slideName);
    if (!slideXml) {
      continue;
    }

    let renderedSlide = replaceTitleShapeText(slideXml, finding.title);
    renderedSlide = replaceEvidenceShapeText(renderedSlide, finding);
    renderedSlide = applyFindingAccent(renderedSlide, finding.kind);
    zip.updateFile(slideName, Buffer.from(renderedSlide, 'utf8'));

    if (finding.screenshot) {
      await replaceSlideImage(zip, relationshipName, finding.screenshot, result.artifactDirectory, findingIndex + 1);
    }
  }

  pruneUnusedBodySlides(zip, findings.length);
}

function isEvidencePptxTemplate(zip: AdmZip): boolean {
  const presentation = zip.readAsText('ppt/presentation.xml');
  const cover = zip.readAsText('ppt/slides/slide1.xml');
  const body = zip.readAsText('ppt/slides/slide2.xml');
  if (!presentation || !cover || !body) {
    return false;
  }

  return (
    presentation.includes('<p:presentation') &&
    cover.includes('테스트 결과서') &&
    extractDrawingText(body).includes('EEM') &&
    (extractDrawingText(body).includes('[UI/UX 문제]') || extractDrawingText(body).includes('[오류사항]'))
  );
}

function updateCoverSlide(zip: AdmZip, result: QaTestResult): void {
  const slideName = 'ppt/slides/slide1.xml';
  const slideXml = zip.readAsText(slideName);
  if (!slideXml) {
    return;
  }

  const coverValues = [result.url, result.title, formatPptxDate(result.startedAt)];
  let valueIndex = 0;
  const rendered = slideXml.replace(/<a:t>[\s\S]*?<\/a:t>/g, (match) => {
    const value = coverValues[valueIndex];
    valueIndex += 1;
    return value === undefined ? match : `<a:t>${escapeXml(value)}</a:t>`;
  });
  zip.updateFile(slideName, Buffer.from(rendered, 'utf8'));
}

function buildPptxFindings(result: QaTestResult): PptxFinding[] {
  const screenshotForStep = (screenshot?: string) => screenshot ?? result.screenshots[0];
  const failedSteps = result.steps
    .filter((step) => step.status !== 'PASS')
    .map<PptxFinding>((step) => ({
      kind: 'error',
      title: buildFindingTitle(result, step.description),
      problem: `단계 ${step.index} "${step.description}" 실행 중 ${step.error ?? result.actual} 문제가 재현되었습니다.`,
      action: result.expected || '재현 단계와 오류 원인을 확인해 기능이 정상 동작하도록 수정해야 합니다.',
      screenshot: screenshotForStep(step.screenshot),
    }));

  const consoleFindings = result.consoleErrors.map<PptxFinding>((error, index) => ({
    kind: 'error',
    title: buildFindingTitle(result, `콘솔 오류 ${index + 1}`),
    problem: `${error.type}: ${error.text}`,
    action: '프론트엔드 런타임 오류 원인을 확인하고 사용자 동작 중 예외가 발생하지 않도록 수정해야 합니다.',
    screenshot: result.screenshots[index] ?? result.screenshots[0],
  }));

  const networkFindings = result.networkErrors.map<PptxFinding>((error, index) => ({
    kind: 'error',
    title: buildFindingTitle(result, `네트워크 오류 ${index + 1}`),
    problem: formatNetworkError(error),
    action: 'API 응답 상태와 실패 원인을 확인하고 요청이 정상 처리되도록 수정해야 합니다.',
    screenshot: result.screenshots[index] ?? result.screenshots[0],
  }));

  const findings = [...failedSteps, ...consoleFindings, ...networkFindings];
  if (findings.length > 0) {
    return findings;
  }

  return [
    {
      kind: 'uiux',
      title: buildFindingTitle(result, result.title),
      problem: result.actual || result.purpose,
      action: result.expected || '사용자가 기대하는 흐름에 맞게 화면과 동작을 개선해야 합니다.',
      screenshot: result.screenshots[0],
    },
  ];
}

function buildFindingTitle(result: QaTestResult, section: string): string {
  const urlPath = safeDisplayPath(result.url);
  const prefix = urlPath ? `${urlPath} ` : '';
  return `${prefix}> ${section} --> [QC 권한 계정]`;
}

function safeDisplayPath(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname === '/' ? parsed.hostname : `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function replaceTitleShapeText(slideXml: string, title: string): string {
  return replaceFirstShapeWithText(slideXml, /<p:ph[^>]*type="title"[^>]*\/>/, title);
}

function replaceEvidenceShapeText(slideXml: string, finding: PptxFinding): string {
  const marker = finding.kind === 'uiux' ? '[UI/UX 문제]' : '[오류사항]';
  const replacement =
    finding.kind === 'uiux'
      ? `[UI/UX 문제]\n- ${finding.problem}\n\n[UI/UX 개선]\n- ${finding.action}`
      : `[오류사항]\n- ${finding.problem}\n\n[조치사항]\n- ${finding.action}`;

  const shapePattern = /<p:sp>[\s\S]*?<\/p:sp>/g;
  return slideXml.replace(shapePattern, (shapeXml) => {
    const shapeText = extractDrawingText(shapeXml);
    if (!shapeText.includes('[UI/UX 문제]') && !shapeText.includes('[오류사항]')) {
      return shapeXml;
    }
    return replaceShapeText(shapeXml, replacement, marker);
  });
}

function replaceFirstShapeWithText(slideXml: string, shapeMatcher: RegExp, text: string): string {
  let replaced = false;
  return slideXml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (shapeXml) => {
    if (replaced || !shapeMatcher.test(shapeXml)) {
      return shapeXml;
    }
    replaced = true;
    return replaceShapeText(shapeXml, text);
  });
}

function replaceShapeText(shapeXml: string, text: string, preferredStyleText?: string): string {
  const textBodyMatch = shapeXml.match(/<p:txBody>[\s\S]*?<\/p:txBody>/);
  if (!textBodyMatch) {
    return shapeXml;
  }

  const textBody = textBodyMatch[0];
  const firstParagraph = textBody.match(/<a:p>[\s\S]*?<\/a:p>/)?.[0];
  const firstRunProperties = selectRunProperties(textBody, preferredStyleText);
  const paragraphs = text.split('\n').map((line) => buildParagraph(line, firstParagraph, firstRunProperties)).join('');
  const renderedBody = textBody.replace(/<a:p>[\s\S]*?<\/a:p>/g, '').replace('</p:txBody>', `${paragraphs}</p:txBody>`);
  return shapeXml.replace(textBody, renderedBody);
}

function selectRunProperties(textBody: string, preferredStyleText?: string): string {
  if (preferredStyleText) {
    const preferred = textBody.match(
      new RegExp(`<a:rPr\\b[^>]*>[\\s\\S]*?<\\/a:rPr>\\s*<a:t>${escapeRegExp(preferredStyleText)}<\\/a:t>`),
    );
    if (preferred) {
      return preferred[0].replace(/\s*<a:t>[\s\S]*$/u, '');
    }
  }
  return textBody.match(/<a:rPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:rPr>)/)?.[0] ?? '<a:rPr lang="ko-KR"/>';
}

function buildParagraph(text: string, paragraphTemplate: string | undefined, runProperties: string): string {
  const escapedText = escapeXml(text);
  const paragraphProperties = paragraphTemplate?.match(/<a:pPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:pPr>)/)?.[0] ?? '';
  const endProperties = paragraphTemplate?.match(/<a:endParaRPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:endParaRPr>)/)?.[0] ?? '';
  return `<a:p>${paragraphProperties}<a:r>${runProperties}<a:t>${escapedText}</a:t></a:r>${endProperties}</a:p>`;
}

function applyFindingAccent(slideXml: string, kind: PptxFindingKind): string {
  const color = kind === 'uiux' ? UI_UX_COLOR : ERROR_COLOR;
  return slideXml.replace(/<a:srgbClr val="(?:7030A0|FF0000)"\/>/g, `<a:srgbClr val="${color}"/>`);
}

function extractDrawingText(xml: string): string {
  return [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((match) => unescapeXml(match[1] ?? '')).join('');
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

async function replaceSlideImage(
  zip: AdmZip,
  relationshipName: string,
  screenshotPath: string,
  artifactDirectory: string,
  mediaIndex: number,
): Promise<void> {
  const resolvedScreenshot = path.resolve(artifactDirectory, screenshotPath);
  const image = await readFile(resolvedScreenshot).catch(() => undefined);
  if (!image) {
    return;
  }

  const mediaName = `ppt/media/qantra-screenshot-${mediaIndex}.png`;
  zip.addFile(mediaName, image);

  const relationshipXml = zip.readAsText(relationshipName);
  if (!relationshipXml) {
    return;
  }

  let updated = relationshipXml;
  if (updated.includes(PPTX_IMAGE_RELATIONSHIP)) {
    updated = updated.replace(
      new RegExp(`(<Relationship\\b(?=[^>]*Type="${escapeRegExp(PPTX_IMAGE_RELATIONSHIP)}")[^>]*Target=")[^"]+("[^>]*/>)`),
      `$1../media/qantra-screenshot-${mediaIndex}.png$2`,
    );
  } else {
    const nextId = nextRelationshipId(updated);
    updated = updated.replace(
      '</Relationships>',
      `<Relationship Id="${nextId}" Type="${PPTX_IMAGE_RELATIONSHIP}" Target="../media/qantra-screenshot-${mediaIndex}.png"/></Relationships>`,
    );
  }

  zip.updateFile(relationshipName, Buffer.from(updated, 'utf8'));
}

function pruneUnusedBodySlides(zip: AdmZip, usedFindingCount: number): void {
  const keepThroughSlide = BODY_SLIDE_START + Math.max(usedFindingCount, 1) - 1;
  const removeSlideNumbers = Array.from(
    { length: BODY_SLIDE_END - BODY_SLIDE_START + 1 },
    (_, index) => BODY_SLIDE_START + index,
  ).filter((slideNumber) => slideNumber > keepThroughSlide);

  if (removeSlideNumbers.length === 0) {
    return;
  }

  const presentationRelationshipXml = zip.readAsText('ppt/_rels/presentation.xml.rels');
  if (!presentationRelationshipXml) {
    return;
  }

  const removedRelationshipIds = new Set<string>();
  let updatedRelationships = presentationRelationshipXml;
  for (const slideNumber of removeSlideNumbers) {
    const relationshipPattern = new RegExp(
      `<Relationship\\b(?=[^>]*Type="${escapeRegExp(PPTX_SLIDE_RELATIONSHIP)}")(?=[^>]*Target="slides/slide${slideNumber}\\.xml")[^>]*/>`,
      'g',
    );
    updatedRelationships = updatedRelationships.replace(relationshipPattern, (relationship) => {
      const id = relationship.match(/\bId="([^"]+)"/)?.[1];
      if (id) {
        removedRelationshipIds.add(id);
      }
      return '';
    });
  }
  zip.updateFile('ppt/_rels/presentation.xml.rels', Buffer.from(updatedRelationships, 'utf8'));

  const presentationXml = zip.readAsText('ppt/presentation.xml');
  if (presentationXml) {
    let updatedPresentation = presentationXml;
    for (const relationshipId of removedRelationshipIds) {
      updatedPresentation = updatedPresentation.replace(
        new RegExp(`<p:sldId\\b(?=[^>]*r:id="${escapeRegExp(relationshipId)}")[^>]*/>`, 'g'),
        '',
      );
    }
    zip.updateFile('ppt/presentation.xml', Buffer.from(updatedPresentation, 'utf8'));
  }

  for (const slideNumber of removeSlideNumbers) {
    deleteZipEntry(zip, `ppt/slides/slide${slideNumber}.xml`);
    deleteZipEntry(zip, `ppt/slides/_rels/slide${slideNumber}.xml.rels`);
    deleteZipEntry(zip, `ppt/notesSlides/notesSlide${slideNumber}.xml`);
    deleteZipEntry(zip, `ppt/notesSlides/_rels/notesSlide${slideNumber}.xml.rels`);
  }
}

function deleteZipEntry(zip: AdmZip, entryName: string): void {
  if (zip.getEntry(entryName)) {
    zip.deleteFile(entryName);
  }
}

function nextRelationshipId(xml: string): string {
  const ids = [...xml.matchAll(/\bId="rId(\d+)"/g)].map((match) => Number(match[1]));
  return `rId${Math.max(0, ...ids) + 1}`;
}

function formatPptxDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}.${month}.${day}`;
}
