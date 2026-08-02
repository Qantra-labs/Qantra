import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { executePlan } from '../src/core/automation';
import type { QaPlan, RunRequest } from '../src/shared/contracts';

const runBrowserSmoke = process.env.RUN_BROWSER_SMOKE === '1' ? describe : describe.skip;

runBrowserSmoke('real Chromium smoke test', () => {
  let artifactDirectory = '';

  afterAll(async () => {
    if (artifactDirectory) await rm(artifactDirectory, { recursive: true, force: true });
  });

  it('runs a real page assertion and captures screenshots', async () => {
    artifactDirectory = await mkdtemp(path.join(tmpdir(), 'qantra-browser-smoke-'));
    const request: RunRequest = {
      url: 'data:text/html,<main><h1>Qantra smoke</h1></main>',
      purpose: '브라우저 스모크 테스트',
    };
    const plan: QaPlan = {
      title: 'Chromium smoke',
      purpose: request.purpose,
      expected: 'Qantra smoke 문구가 표시된다.',
      actions: [
        { type: 'goto', description: '스모크 페이지 이동' },
        { type: 'scroll', x: 0, y: 100, description: '실제 페이지 스크롤' },
        { type: 'assertText', selector: 'h1', text: 'Qantra smoke', description: '제목 확인' },
      ],
    };

    const result = await executePlan(request, plan, { artifactDirectory });

    expect(result.status).toBe('PASS');
    expect(result.screenshots).toHaveLength(3);
    await Promise.all(result.screenshots.map((screenshot) => access(screenshot)));
  }, 30_000);
});
