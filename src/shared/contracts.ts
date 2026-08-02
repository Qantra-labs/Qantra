export type TestStatus = 'PASS' | 'FAIL' | 'ERROR';
export type Severity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type QaAction =
  | { type: 'goto'; url?: string; description: string }
  | { type: 'authenticate'; description: string }
  | { type: 'click'; selector: string; description: string }
  | { type: 'fill'; selector: string; value: string; description: string }
  | { type: 'scroll'; x?: number; y: number; description: string }
  | { type: 'assertVisible'; selector: string; description: string }
  | { type: 'assertText'; selector: string; text: string; description: string }
  | { type: 'screenshot'; name?: string; description: string };

export interface QaPlan {
  title: string;
  purpose: string;
  expected: string;
  actions: QaAction[];
}

export interface ConsoleEvidence {
  type: string;
  text: string;
  timestamp: string;
}

export interface NetworkEvidence {
  method: string;
  url: string;
  status?: number;
  statusText?: string;
  failure?: string;
  timestamp: string;
}

export interface StepResult {
  index: number;
  description: string;
  action: QaAction['type'];
  status: TestStatus;
  durationMs: number;
  error?: string;
  screenshot?: string;
  pageUrl?: string;
  breadcrumb?: string;
  targetBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface QaTestResult {
  id: string;
  title: string;
  purpose: string;
  url: string;
  status: TestStatus;
  severity: Severity;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  steps: StepResult[];
  expected: string;
  actual: string;
  reproductionSteps: string[];
  screenshots: string[];
  consoleErrors: ConsoleEvidence[];
  networkErrors: NetworkEvidence[];
  artifactDirectory: string;
  reportPath?: string;
}

export interface RunRequest {
  url: string;
  purpose: string;
  templatePath?: string;
  variables?: Record<string, string>;
  credentials?: {
    username: string;
    password: string;
  };
}

export interface RunProgress {
  phase: 'planning' | 'running' | 'analyzing' | 'reporting' | 'completed' | 'failed';
  message: string;
  current?: number;
  total?: number;
}

export interface QantraApi {
  selectTemplate(): Promise<string | null>;
  selectOutputDirectory(): Promise<string | null>;
  runTest(request: RunRequest): Promise<QaTestResult>;
  onProgress(listener: (progress: RunProgress) => void): () => void;
  revealArtifact(path: string): Promise<void>;
}
