import AdmZip from 'adm-zip';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { FunctionFindingV1, QaTestResult } from '../shared/contracts.js';
import { redactResultText, redactResultUrl } from './analyzer.js';

const SUPPORTED_TEMPLATE_EXTENSIONS = new Set(['.pptx', '.docx', '.xlsx']);
const POWERPOINT_EXTENSION = '.pptx';
const PPTX_SLIDE_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const PPTX_IMAGE_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const UI_UX_COLOR = '7030A0';
const ERROR_COLOR = 'FF0000';
const PASS_COLOR = '2E7D32';
const BODY_SLIDE_START = 2;
const SLIDE_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';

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
  'EXPLORER_COVERAGE',
  'EXPLORER_SKIPPED_BY_CODE',
  'EXPLORER_BUDGETS',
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
  await writeFile(outputPath, `${JSON.stringify(redactReportResult(result), null, 2)}\n`, 'utf8');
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
  const safeResult = redactReportResult(result);
  const variables = buildReportVariables(safeResult);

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
    await renderEvidencePptxTemplate(zip, safeResult);
  }

  zip.writeZip(outputPath);
  return outputPath;
}

export function buildReportVariables(result: QaTestResult): ReportVariables {
  const safeResult = redactReportResult(result);
  return {
    TITLE: safeResult.title,
    STATUS: safeResult.status,
    SEVERITY: safeResult.severity,
    URL: safeResult.url,
    PURPOSE: safeResult.purpose,
    EXPECTED: safeResult.expected,
    ACTUAL: safeResult.actual,
    STEPS: safeResult.steps.map((step) => `${step.index}. ${step.description} - ${step.status}`).join('\n'),
    REPRODUCTION_STEPS: safeResult.reproductionSteps.join('\n'),
    CONSOLE_ERRORS: safeResult.consoleErrors.map((error) => `[${error.timestamp}] ${error.type}: ${error.text}`).join('\n'),
    NETWORK_ERRORS: safeResult.networkErrors.map(formatNetworkError).join('\n'),
    SCREENSHOTS: safeResult.screenshots.join('\n'),
    EXPLORER_COVERAGE: formatExplorerCoverage(safeResult),
    EXPLORER_SKIPPED_BY_CODE: formatExplorerSkippedByCode(safeResult),
    EXPLORER_BUDGETS: formatExplorerBudgets(safeResult),
    STARTED_AT: safeResult.startedAt,
    FINISHED_AT: safeResult.finishedAt,
    DURATION_MS: String(safeResult.durationMs),
  };
}

function redactReportResult(result: QaTestResult): QaTestResult {
  return {
    ...result,
    title: redactResultText(result.title),
    purpose: redactResultText(result.purpose),
    url: redactResultUrl(result.url),
    expected: redactResultText(result.expected),
    actual: redactResultText(result.actual),
    steps: result.steps.map((step) => ({
      ...step,
      description: redactResultText(step.description),
      ...(step.error ? { error: redactResultText(step.error) } : {}),
      ...(step.pageUrl ? { pageUrl: redactResultUrl(step.pageUrl) } : {}),
      ...(step.breadcrumb ? { breadcrumb: redactResultText(step.breadcrumb) } : {}),
    })),
    reproductionSteps: result.reproductionSteps.map(redactResultText),
    consoleErrors: result.consoleErrors.map((error) => ({
      ...error,
      text: redactResultText(error.text),
    })),
    networkErrors: result.networkErrors.map((error) => ({
      ...error,
      url: redactResultUrl(error.url),
      ...(error.statusText ? { statusText: redactResultText(error.statusText) } : {}),
      ...(error.failure ? { failure: redactResultText(error.failure) } : {}),
    })),
    ...(result.explorer
      ? {
          explorer: {
            ...result.explorer,
            seedUrl: redactResultUrl(result.explorer.seedUrl),
            finalUrl: redactResultUrl(result.explorer.finalUrl),
            findings:
              result.explorer.findings?.map((finding) => ({
                ...finding,
                label: redactResultText(finding.label),
                decisionReason: redactResultText(finding.decisionReason),
                ...(finding.pageUrl ? { pageUrl: redactResultUrl(finding.pageUrl) } : {}),
              })) ?? result.explorer.findings,
            checkpoints: result.explorer.checkpoints.map((checkpoint) => ({
              ...checkpoint,
              url: redactResultUrl(checkpoint.url),
              ...(checkpoint.restoreFailureReason
                ? { restoreFailureReason: redactResultText(checkpoint.restoreFailureReason) }
                : {}),
              replaySteps: checkpoint.replaySteps.map((step) => ({
                ...step,
                urlBefore: redactResultUrl(step.urlBefore),
                ...(step.urlAfter ? { urlAfter: redactResultUrl(step.urlAfter) } : {}),
                selectorHint: redactResultText(step.selectorHint),
                ...(step.note ? { note: redactResultText(step.note) } : {}),
              })),
              frontierSnapshot: checkpoint.frontierSnapshot.map((candidate) => ({
                ...candidate,
                origin: redactResultUrl(candidate.origin),
                label: redactResultText(candidate.label),
                selectorHint: redactResultText(candidate.selectorHint),
                ...(candidate.skipReason ? { skipReason: redactResultText(candidate.skipReason) } : {}),
                ...(candidate.decisionReason ? { decisionReason: redactResultText(candidate.decisionReason) } : {}),
              })),
            })),
          },
        }
      : {}),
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

function formatExplorerCoverage(result: QaTestResult): string {
  const coverage = result.explorer?.coverage;
  if (!coverage) {
    return '';
  }

  return [
    formatCount('커버리지', coverage.coveragePct, '%'),
    formatCount('발견', coverage.discovered, '개'),
    formatCount('안전 실행 가능', coverage.safeExecutable, '개'),
    formatCount('실행', coverage.executed, '개'),
    formatCount('실패', coverage.failed, '개'),
    formatCount('스킵', coverage.skipped, '개'),
    formatCount('도달 불가', coverage.unreachable, '개'),
    formatCount('루프', coverage.looped, '개'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function formatCount(label: string, value: number | undefined, suffix: string): string {
  return value === undefined ? '' : `${label} ${value}${suffix}`;
}

function formatExplorerSkippedByCode(result: QaTestResult): string {
  const skippedByCode = result.explorer?.coverage?.skippedByCode;
  if (!skippedByCode || Object.keys(skippedByCode).length === 0) {
    return '';
  }

  return Object.entries(skippedByCode)
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, count]) => `${code}: ${count}`)
    .join('\n');
}

function formatExplorerBudgets(result: QaTestResult): string {
  const budgets = result.explorer?.budgets;
  if (!budgets) {
    return '';
  }

  return [
    formatBudget('maxDepth', budgets.maxDepth),
    formatBudget('maxPages', budgets.maxPages),
    formatBudget('maxActions', budgets.maxActions),
    formatBudget('maxRetriesPerCandidate', budgets.maxRetriesPerCandidate),
    formatBudget('maxElapsedMs', budgets.maxElapsedMs),
    formatBudget('checkpointEveryActions', budgets.checkpointEveryActions),
    formatBudget('sameOriginOnly', budgets.sameOriginOnly),
  ]
    .filter(Boolean)
    .join(' · ');
}

function formatBudget(label: string, value: number | boolean | undefined): string {
  return value === undefined ? '' : `${label}=${value}`;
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

type PptxFindingKind = 'uiux' | 'error' | 'pass';

interface PptxFinding {
  kind: PptxFindingKind;
  title: string;
  problem: string;
  action: string;
  screenshot?: string | undefined;
  pageUrl?: string | undefined;
  breadcrumb?: string | undefined;
  targetBox?: QaTestResult['steps'][number]['targetBox'];
}

interface ImageDimensions {
  width: number;
  height: number;
}

async function renderEvidencePptxTemplate(zip: AdmZip, result: QaTestResult): Promise<void> {
  updateCoverSlide(zip, result);

  const findings = buildPptxFindings(result);
  ensureBodySlideCapacity(zip, findings.length);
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

    let imageDimensions: ImageDimensions | undefined;
    if (finding.screenshot) {
      imageDimensions = await replaceSlideImage(
        zip,
        relationshipName,
        finding.screenshot,
        result.artifactDirectory,
        findingIndex + 1,
      );
    }
    renderedSlide = updateFindingHighlight(renderedSlide, finding.targetBox, imageDimensions);
    zip.updateFile(slideName, Buffer.from(renderedSlide, 'utf8'));
  }

  pruneUnusedBodySlides(zip, findings.length);
  updateSlideCountMetadata(zip, findings.length + 1);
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

  const coverValues = new Map<number, string>([
    [0, formatPptxTarget(result.url)],
    [2, formatPptxDate(result.startedAt)],
  ]);
  let textIndex = 0;
  const rendered = slideXml.replace(/<a:t>[\s\S]*?<\/a:t>/g, (match) => {
    const value = coverValues.get(textIndex);
    textIndex += 1;
    return value === undefined ? match : `<a:t>${escapeXml(value)}</a:t>`;
  });
  zip.updateFile(slideName, Buffer.from(rendered, 'utf8'));
}

function buildPptxFindings(result: QaTestResult): PptxFinding[] {
  const screenshotForStep = (screenshot?: string) => screenshot ?? result.screenshots[0];
  const lastStep = result.steps.at(-1);
  const explorerContext = formatPptxExplorerContext(result);
  const explorerFindings =
    result.explorer?.findings?.map<PptxFinding>((finding, index) =>
      buildExplorerPptxFinding(result, finding, index, explorerContext),
    ) ?? [];

  if (explorerFindings.length > 0) {
    return explorerFindings;
  }

  const failedSteps = result.steps
    .filter((step) => step.status !== 'PASS')
    .map<PptxFinding>((step) => ({
      kind: 'error',
      title: buildFindingTitle(result, step),
      problem: `단계 ${step.index} "${step.description}" 실패: ${step.error ?? result.actual}`,
      action: result.expected
        ? `기대 결과: ${result.expected}`
        : '재현 단계와 오류 원인을 확인해 기능이 정상 동작하도록 수정해야 합니다.',
      screenshot: screenshotForStep(step.screenshot),
      pageUrl: step.pageUrl,
      breadcrumb: step.breadcrumb,
      targetBox: step.targetBox,
    }));

  const consoleFindings = result.consoleErrors.map<PptxFinding>((error, index) => ({
    kind: 'error',
    title: buildFindingTitle(result, lastStep),
    problem: `${error.type}: ${error.text}`,
    action: '프론트엔드 런타임 오류 원인을 확인하고 사용자 동작 중 예외가 발생하지 않도록 수정해야 합니다.',
    screenshot: result.screenshots[index] ?? result.screenshots[0],
    pageUrl: lastStep?.pageUrl,
    breadcrumb: lastStep?.breadcrumb,
  }));

  const networkFindings = result.networkErrors.map<PptxFinding>((error, index) => ({
    kind: 'error',
    title: buildFindingTitle(result, lastStep),
    problem: formatNetworkError(error),
    action: 'API 응답 상태와 실패 원인을 확인하고 요청이 정상 처리되도록 수정해야 합니다.',
    screenshot: result.screenshots[index] ?? result.screenshots[0],
    pageUrl: lastStep?.pageUrl,
    breadcrumb: lastStep?.breadcrumb,
  }));

  const findings = [...failedSteps, ...consoleFindings, ...networkFindings];
  if (findings.length > 0) {
    return findings;
  }

  return [
    {
      kind: 'pass',
      title: buildFindingTitle(result, lastStep),
      problem: '계획된 테스트 단계가 모두 통과했습니다.',
      action: `${result.steps.length}개 단계 실행, Console 오류 ${result.consoleErrors.length}건, Network 오류 ${result.networkErrors.length}건을 확인했습니다.`,
      screenshot: result.screenshots[0],
      pageUrl: lastStep?.pageUrl,
      breadcrumb: lastStep?.breadcrumb,
    },
  ];
}

function buildExplorerPptxFinding(
  result: QaTestResult,
  finding: FunctionFindingV1,
  index: number,
  explorerContext: string,
): PptxFinding {
  const kind = explorerFindingKind(finding.status);
  const statusLabel = explorerFindingStatusLabel(finding.status);
  return {
    kind,
    title: `${formatBreadcrumbPath(undefined, finding.pageUrl ?? result.url)} > ${finding.label} > [QC 권한 계정]`,
    problem:
      kind === 'pass'
        ? `${statusLabel}: ${finding.label}`
        : `${statusLabel}: ${finding.label} (${finding.skipCode ?? finding.mutationClass})`,
    action:
      kind === 'pass'
        ? appendExplorerContext(finding.decisionReason, explorerContext)
        : appendExplorerContext(`${finding.decisionReason} 동일 출처: ${finding.sameOrigin ? '예' : '아니오'}`, explorerContext),
    screenshot: finding.screenshot ?? result.screenshots[index] ?? result.screenshots[0],
    pageUrl: finding.pageUrl,
  };
}

function explorerFindingKind(status: FunctionFindingV1['status']): PptxFindingKind {
  if (status === 'failed') {
    return 'error';
  }
  if (status === 'skipped' || status === 'unreachable') {
    return 'uiux';
  }
  return 'pass';
}

function explorerFindingStatusLabel(status: FunctionFindingV1['status']): string {
  if (status === 'executed') {
    return '기능 실행 완료';
  }
  if (status === 'failed') {
    return '기능 실행 실패';
  }
  if (status === 'unreachable') {
    return '도달 불가';
  }
  return '안전 정책으로 실행 제외';
}

function appendExplorerContext(action: string, explorerContext: string): string {
  return explorerContext ? `${action}\n${explorerContext}` : action;
}

function formatPptxExplorerContext(result: QaTestResult): string {
  if (!result.explorer) {
    return '';
  }

  const sections = [
    `탐색 요약: ${formatExplorerCoverage(result)}`,
    formatExplorerSkippedByCode(result) ? `스킵 코드: ${formatExplorerSkippedByCode(result).replaceAll('\n', ', ')}` : '',
    `예산: ${formatExplorerBudgets(result)}`,
  ].filter(Boolean);
  return sections.join('\n');
}

function buildFindingTitle(result: QaTestResult, step?: QaTestResult['steps'][number]): string {
  const path = formatBreadcrumbPath(step?.breadcrumb, step?.pageUrl ?? result.url);
  return `${path} > [QC 권한 계정]`;
}

function formatBreadcrumbPath(breadcrumb: string | undefined, pageUrl: string): string {
  const normalizedBreadcrumb = breadcrumb
    ?.replace(/\s*(?:>|›|→|»)\s*/g, ' > ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalizedBreadcrumb) {
    return normalizedBreadcrumb.startsWith('홈') ? normalizedBreadcrumb : `홈 > ${normalizedBreadcrumb}`;
  }

  try {
    const segments = new URL(pageUrl).pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment).replace(/[-_]+/g, ' '));
    return ['홈', ...segments].join(' > ');
  } catch {
    return '홈';
  }
}

function formatPptxTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname || url;
  } catch {
    return url;
  }
}

function replaceTitleShapeText(slideXml: string, title: string): string {
  return replaceFirstShapeWithText(slideXml, /<p:ph[^>]*type="title"[^>]*\/>/, title);
}

function replaceEvidenceShapeText(slideXml: string, finding: PptxFinding): string {
  const replacement =
    finding.kind === 'pass'
      ? `[테스트 결과]\n- ${finding.problem}\n[확인 내용]\n- ${finding.action}`
      : finding.kind === 'uiux'
      ? `[UI/UX 문제]\n- ${finding.problem}\n[UI/UX 개선]\n- ${finding.action}`
      : `[오류사항]\n- ${finding.problem}\n[조치사항]\n- ${finding.action}`;

  const shapePattern = /<p:sp>[\s\S]*?<\/p:sp>/g;
  return slideXml.replace(shapePattern, (shapeXml) => {
    const shapeText = extractDrawingText(shapeXml);
    if (!shapeText.includes('[UI/UX 문제]') && !shapeText.includes('[오류사항]')) {
      return shapeXml;
    }
    return replaceShapeText(shapeXml, replacement);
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

function replaceShapeText(shapeXml: string, text: string): string {
  const textBodyMatch = shapeXml.match(/<p:txBody>[\s\S]*?<\/p:txBody>/);
  if (!textBodyMatch) {
    return shapeXml;
  }

  const textBody = textBodyMatch[0];
  const templateParagraphs = [...textBody.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].map((match) => match[0]);
  if (templateParagraphs.length === 0) {
    return shapeXml;
  }

  const lines = text.split('\n');
  const renderedParagraphs = lines.map((line, index) => {
    const template = templateParagraphs[Math.min(index, templateParagraphs.length - 1)] ?? templateParagraphs[0]!;
    return replaceParagraphText(template, line);
  });
  let paragraphIndex = 0;
  let renderedBody = textBody.replace(/<a:p>[\s\S]*?<\/a:p>/g, () => renderedParagraphs[paragraphIndex++] ?? '');
  if (renderedParagraphs.length > templateParagraphs.length) {
    const overflow = renderedParagraphs.slice(templateParagraphs.length).join('');
    renderedBody = renderedBody.replace('</p:txBody>', `${overflow}</p:txBody>`);
  }
  return shapeXml.replace(textBody, renderedBody);
}

function replaceParagraphText(paragraphXml: string, text: string): string {
  let replaced = false;
  return paragraphXml.replace(/<a:t>[\s\S]*?<\/a:t>/g, () => {
    if (replaced) {
      return '<a:t></a:t>';
    }
    replaced = true;
    return `<a:t>${escapeXml(text)}</a:t>`;
  });
}

function applyFindingAccent(slideXml: string, kind: PptxFindingKind): string {
  return slideXml.replace(/<a:srgbClr val="(?:7030A0|FF0000|2E7D32)"\/>/g, `<a:srgbClr val="${findingAccentColor(kind)}"/>`);
}

function findingAccentColor(kind: PptxFindingKind): string {
  if (kind === 'pass') {
    return PASS_COLOR;
  }
  if (kind === 'uiux') {
    return UI_UX_COLOR;
  }
  return ERROR_COLOR;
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
): Promise<ImageDimensions | undefined> {
  const resolvedScreenshot = path.resolve(artifactDirectory, screenshotPath);
  const image = await readFile(resolvedScreenshot).catch(() => undefined);
  if (!image) {
    return undefined;
  }
  const imageDimensions = readPngDimensions(image);

  const mediaName = `ppt/media/qantra-screenshot-${mediaIndex}.png`;
  zip.addFile(mediaName, image);

  const relationshipXml = zip.readAsText(relationshipName);
  if (!relationshipXml) {
    return imageDimensions;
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
  return imageDimensions;
}

function readPngDimensions(image: Buffer): ImageDimensions | undefined {
  if (image.length < 24 || image.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return undefined;
  }

  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function updateFindingHighlight(
  slideXml: string,
  targetBox: PptxFinding['targetBox'],
  imageDimensions: ImageDimensions | undefined,
): string {
  const screenshotFrame = readScreenshotFrame(slideXml);
  const canPositionHighlight = Boolean(targetBox && imageDimensions && screenshotFrame);

  return slideXml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (shapeXml) => {
    if (extractDrawingText(shapeXml).trim() || !hasFindingAccent(shapeXml)) {
      return shapeXml;
    }
    if (!canPositionHighlight || !targetBox || !imageDimensions || !screenshotFrame) {
      return '';
    }

    const padding = 8;
    const left = Math.max(0, targetBox.x - padding);
    const top = Math.max(0, targetBox.y - padding);
    const right = Math.min(imageDimensions.width, targetBox.x + targetBox.width + padding);
    const bottom = Math.min(imageDimensions.height, targetBox.y + targetBox.height + padding);
    if (right <= left || bottom <= top) {
      return '';
    }

    const x = screenshotFrame.x + (left / imageDimensions.width) * screenshotFrame.width;
    const y = screenshotFrame.y + (top / imageDimensions.height) * screenshotFrame.height;
    const width = ((right - left) / imageDimensions.width) * screenshotFrame.width;
    const height = ((bottom - top) / imageDimensions.height) * screenshotFrame.height;
    return replaceShapeTransform(shapeXml, x, y, width, height);
  });
}

function readScreenshotFrame(
  slideXml: string,
): { x: number; y: number; width: number; height: number } | undefined {
  const picture = slideXml.match(/<p:pic>[\s\S]*?<\/p:pic>/)?.[0];
  if (!picture) {
    return undefined;
  }

  const offset = picture.match(/<a:off\b[^>]*x="(\d+)"[^>]*y="(\d+)"[^>]*\/>/);
  const extent = picture.match(/<a:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"[^>]*\/>/);
  if (!offset || !extent) {
    return undefined;
  }

  return {
    x: Number(offset[1]),
    y: Number(offset[2]),
    width: Number(extent[1]),
    height: Number(extent[2]),
  };
}

function hasFindingAccent(shapeXml: string): boolean {
  return /<a:srgbClr val="(?:7030A0|FF0000|2E7D32)"\/>/.test(shapeXml);
}

function replaceShapeTransform(
  shapeXml: string,
  x: number,
  y: number,
  width: number,
  height: number,
): string {
  return shapeXml
    .replace(/<a:off\b[^>]*\/>/, `<a:off x="${Math.round(x)}" y="${Math.round(y)}"/>`)
    .replace(/<a:ext\b[^>]*\/>/, `<a:ext cx="${Math.round(width)}" cy="${Math.round(height)}"/>`);
}

function pruneUnusedBodySlides(zip: AdmZip, usedFindingCount: number): void {
  const keepThroughSlide = BODY_SLIDE_START + Math.max(usedFindingCount, 1) - 1;
  const removeSlideNumbers = getSlideNumbers(zip).filter(
    (slideNumber) => slideNumber >= BODY_SLIDE_START && slideNumber > keepThroughSlide,
  );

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

  removeContentTypeOverrides(zip, removeSlideNumbers);
}

function ensureBodySlideCapacity(zip: AdmZip, requiredFindingCount: number): void {
  const requiredLastSlide = BODY_SLIDE_START + Math.max(requiredFindingCount, 1) - 1;
  const slideNumbers = getSlideNumbers(zip);
  const sourceSlideNumber = Math.max(...slideNumbers.filter((slideNumber) => slideNumber >= BODY_SLIDE_START));
  if (!Number.isFinite(sourceSlideNumber) || requiredLastSlide <= sourceSlideNumber) {
    return;
  }

  const sourceSlide = zip.readAsText(`ppt/slides/slide${sourceSlideNumber}.xml`);
  const sourceRelationships = zip.readAsText(`ppt/slides/_rels/slide${sourceSlideNumber}.xml.rels`);
  if (!sourceSlide || !sourceRelationships) {
    throw new Error('EEM 결과서의 본문 슬라이드를 복제할 수 없습니다.');
  }

  let presentation = zip.readAsText('ppt/presentation.xml');
  let presentationRelationships = zip.readAsText('ppt/_rels/presentation.xml.rels');
  let contentTypes = zip.readAsText('[Content_Types].xml');
  if (!presentation || !presentationRelationships || !contentTypes) {
    throw new Error('EEM 결과서의 PowerPoint 관계 정보를 찾을 수 없습니다.');
  }

  let nextSlideId = nextPresentationSlideId(presentation);
  for (let slideNumber = sourceSlideNumber + 1; slideNumber <= requiredLastSlide; slideNumber += 1) {
    const relationshipId = nextRelationshipId(presentationRelationships);
    zip.addFile(`ppt/slides/slide${slideNumber}.xml`, Buffer.from(sourceSlide, 'utf8'));
    zip.addFile(
      `ppt/slides/_rels/slide${slideNumber}.xml.rels`,
      Buffer.from(removeNotesSlideRelationship(sourceRelationships), 'utf8'),
    );

    presentationRelationships = presentationRelationships.replace(
      '</Relationships>',
      `<Relationship Id="${relationshipId}" Type="${PPTX_SLIDE_RELATIONSHIP}" Target="slides/slide${slideNumber}.xml"/></Relationships>`,
    );
    presentation = presentation.replace(
      '</p:sldIdLst>',
      `<p:sldId id="${nextSlideId}" r:id="${relationshipId}"/></p:sldIdLst>`,
    );
    contentTypes = addSlideContentType(contentTypes, slideNumber);
    nextSlideId += 1;
  }

  zip.updateFile('ppt/presentation.xml', Buffer.from(presentation, 'utf8'));
  zip.updateFile('ppt/_rels/presentation.xml.rels', Buffer.from(presentationRelationships, 'utf8'));
  zip.updateFile('[Content_Types].xml', Buffer.from(contentTypes, 'utf8'));
}

function getSlideNumbers(zip: AdmZip): number[] {
  return zip
    .getEntries()
    .map((entry) => entry.entryName.match(/^ppt\/slides\/slide(\d+)\.xml$/)?.[1])
    .filter((slideNumber): slideNumber is string => Boolean(slideNumber))
    .map(Number)
    .sort((left, right) => left - right);
}

function nextPresentationSlideId(presentationXml: string): number {
  const ids = [...presentationXml.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"/g)].map((match) => Number(match[1]));
  return Math.max(255, ...ids) + 1;
}

function removeNotesSlideRelationship(relationshipsXml: string): string {
  return relationshipsXml.replace(
    /<Relationship\b(?=[^>]*Type="[^"]*\/notesSlide")(?=[^>]*Target="[^"]+")[^>]*\/>/g,
    '',
  );
}

function addSlideContentType(contentTypesXml: string, slideNumber: number): string {
  const partName = `/ppt/slides/slide${slideNumber}.xml`;
  if (contentTypesXml.includes(`PartName="${partName}"`)) {
    return contentTypesXml;
  }
  return contentTypesXml.replace(
    '</Types>',
    `<Override PartName="${partName}" ContentType="${SLIDE_CONTENT_TYPE}"/></Types>`,
  );
}

function removeContentTypeOverrides(zip: AdmZip, slideNumbers: number[]): void {
  const contentTypes = zip.readAsText('[Content_Types].xml');
  if (!contentTypes) {
    return;
  }

  const removed = new Set(slideNumbers);
  const updated = contentTypes.replace(/<Override\b[^>]*PartName="([^"]+)"[^>]*\/>/g, (override, partName: string) => {
    const match = partName.match(/^\/ppt\/(?:slides\/slide|notesSlides\/notesSlide)(\d+)\.xml$/);
    return match && removed.has(Number(match[1])) ? '' : override;
  });
  zip.updateFile('[Content_Types].xml', Buffer.from(updated, 'utf8'));
}

function updateSlideCountMetadata(zip: AdmZip, slideCount: number): void {
  const appProperties = zip.readAsText('docProps/app.xml');
  if (!appProperties) {
    return;
  }
  const updated = appProperties.replace(/<Slides>\d+<\/Slides>/, `<Slides>${slideCount}</Slides>`);
  zip.updateFile('docProps/app.xml', Buffer.from(updated, 'utf8'));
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
