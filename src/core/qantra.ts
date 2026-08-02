import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { QaTestResult, RunProgress, RunRequest } from '../shared/contracts.js';
import { createEnvironmentAiPlanner } from './ai-planner.js';
import { executePlan } from './automation.js';
import { createPlan } from './planner.js';
import { generateReport } from './report.js';

export interface RunQaTestOptions {
  artifactRoot: string;
  onProgress?: (progress: RunProgress) => void;
}

export async function runQaTest(
  request: RunRequest,
  options: RunQaTestOptions,
): Promise<QaTestResult> {
  const progress = options.onProgress ?? (() => undefined);

  try {
    progress({ phase: 'planning', message: '테스트 시나리오를 실행 단계로 변환하고 있습니다.' });
    const aiPlanner = createEnvironmentAiPlanner();
    const plan = aiPlanner ? await aiPlanner.createPlan(request) : createPlan(request);

    progress({
      phase: 'running',
      message: '브라우저 테스트를 시작합니다.',
      current: 0,
      total: plan.actions.length,
    });
    const runDirectory = join(
      options.artifactRoot,
      `${new Date().toISOString().replace(/[:.]/g, '-')}_${randomUUID().slice(0, 8)}`,
    );
    const result = await executePlan(request, plan, {
      artifactDirectory: runDirectory,
      explore: request.explorer?.enabled ?? plan.provenance !== 'explicit-json',
      onStep: (current: number, message: string) => {
        progress({ phase: 'running', message, current, total: plan.actions.length });
      },
      onExplorerProgress: (explorerProgress) => {
        progress({
          phase: 'exploring',
          message: explorerProgress.message,
          explorer: explorerProgress,
          ...(explorerProgress.current === undefined ? {} : { current: explorerProgress.current }),
          ...(explorerProgress.total === undefined ? {} : { total: explorerProgress.total }),
        });
      },
    });

    progress({ phase: 'analyzing', message: '오류와 테스트 증거를 분석하고 있습니다.' });
    progress({ phase: 'reporting', message: 'QA 결과서를 생성하고 있습니다.' });
    result.reportPath = await generateReport(result, request.templatePath);

    progress({ phase: 'completed', message: `${result.status} — 테스트와 결과서 생성이 완료되었습니다.` });
    return result;
  } catch (error) {
    progress({ phase: 'failed', message: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
