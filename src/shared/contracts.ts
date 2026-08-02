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
  id?: string;
  title: string;
  purpose: string;
  expected: string;
  actions: QaAction[];
  provenance?: 'safe-default' | 'explicit-json' | 'ai';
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

export type CrawlStateSchema = 'crawl-state.v1';
export type RunCheckpointSchema = 'run-checkpoint.v1';
export type CoverageSummarySchema = 'coverage-summary.v1';
export type ExplorerProgressSchema = 'explorer-progress.v1';
export type ExplorerResultSchema = 'explorer-result.v1';

export type SkipCodeV1 =
  | 'SAME_ORIGIN_DENIED'
  | 'DESTRUCTIVE_MUTATION'
  | 'EXTERNAL_NAVIGATION'
  | 'FILE_UPLOAD'
  | 'DOWNLOAD'
  | 'LOGOUT'
  | 'ACCOUNT_SECURITY_CHANGE'
  | 'AUTH_CHALLENGE'
  | 'LOOP_DETECTED'
  | 'BUDGET_EXHAUSTED'
  | 'UNREACHABLE'
  | 'REDACTED_SECRET';

export type ExplorerActionType = 'click' | 'fill' | 'select' | 'submit' | 'navigate' | 'toggle' | 'open';
export type ExplorerMutationClass = 'read' | 'non_destructive_write' | 'destructive' | 'external';

export interface ExplorerBudgetsV1 {
  maxDepth: number;
  maxPages: number;
  maxActions: number;
  maxRetriesPerCandidate: number;
  maxElapsedMs: number;
  checkpointEveryActions: number;
  sameOriginOnly: boolean;
}

export interface FrontierItemV1 {
  candidateId: string;
  fingerprint: string;
  origin: string;
  label: string;
  selectorHint: string;
  actionType: ExplorerActionType;
  mutationClass: ExplorerMutationClass;
  sameOrigin: boolean;
  skipCode?: SkipCodeV1;
  skipReason?: string;
  safeScore?: number;
  decisionReason?: string;
  optionValue?: string;
}

export interface ReplayStepV1 {
  candidateId: string;
  description?: string;
  actionType: FrontierItemV1['actionType'];
  selectorHint: string;
  optionValue?: string;
  urlBefore: string;
  urlAfter?: string;
  note?: string;
}

export interface CoverageSummaryV1 {
  schemaVersion: CoverageSummarySchema;
  discovered: number;
  safeExecutable: number;
  executed: number;
  skipped: number;
  unreachable: number;
  failed: number;
  looped: number;
  coveragePct: number;
  discoveredByType: Record<string, number>;
  skippedByCode: Partial<Record<SkipCodeV1, number>>;
}

export interface CrawlStateV1 {
  schemaVersion: CrawlStateSchema;
  runId: string;
  sessionId: string;
  seedUrl: string;
  currentUrl: string;
  currentFingerprint: string;
  frontierCursor: number;
  frontier: FrontierItemV1[];
  visitedFingerprints: string[];
  visitOrder: string[];
  authState: 'anonymous' | 'pending' | 'authenticated' | 'lost';
  authIntent: 'none' | 'credentials';
  authMode: 'none' | 'credentials' | 'session-replay';
  lastCheckpointId?: string;
  budgets: ExplorerBudgetsV1;
  coverage: CoverageSummaryV1;
}

export interface RunCheckpointV1 {
  schemaVersion: RunCheckpointSchema;
  checkpointId: string;
  createdAt: string;
  runId: string;
  url: string;
  fingerprint: string;
  frontierCursor: number;
  replaySteps: ReplayStepV1[];
  authState: CrawlStateV1['authState'];
  authIntent: CrawlStateV1['authIntent'];
  authMode: CrawlStateV1['authMode'];
  frontierSnapshot: FrontierItemV1[];
  visitedFingerprints: string[];
  restoreStatus?: 'pending' | 'restored' | 'failed';
  restoreFailureReason?: string;
}

export interface FunctionFindingV1 {
  candidateId: string;
  label: string;
  status: 'executed' | 'skipped' | 'unreachable' | 'failed';
  decisionReason: string;
  mutationClass: FrontierItemV1['mutationClass'];
  sameOrigin: boolean;
  skipCode?: SkipCodeV1;
  pageUrl?: string;
  fingerprint: string;
  screenshot?: string;
  evidence?: {
    consoleErrors: number;
    networkErrors: number;
  };
}

export interface ExplorerResultV1 {
  schemaVersion: ExplorerResultSchema;
  runId: string;
  status?: TestStatus;
  title?: string;
  purpose?: string;
  url?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  seedUrl: string;
  finalUrl: string;
  fullCrawl?: CrawlStateV1;
  coverage: CoverageSummaryV1;
  findings: FunctionFindingV1[];
  checkpoints: RunCheckpointV1[];
  budgets: ExplorerBudgetsV1;
  screenshots?: string[];
  consoleErrors?: ConsoleEvidence[];
  networkErrors?: NetworkEvidence[];
  artifactDirectory?: string;
  redactionApplied?: boolean;
  redactionVersion?: 'explorer-redaction.v1';
}

export interface ExplorerProgressV1 {
  schemaVersion: ExplorerProgressSchema;
  phase:
    | 'discovering'
    | 'safety_gate'
    | 'ranking'
    | 'executing'
    | 'checkpointing'
    | 'backtracking'
    | 'restoring'
    | 'completed'
    | 'failed';
  message: string;
  current?: number;
  total?: number;
  coverage: CoverageSummaryV1;
  frontier: {
    queued: number;
    active: number;
    exhausted: number;
    skipped: number;
  };
  checkpointId?: string;
  candidateId?: string;
  decisionReason?: string;
  skipCode?: SkipCodeV1;
  aiRankUsed?: boolean;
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
  explorer?: ExplorerResultV1;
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
  explorer?: {
    enabled?: boolean;
    budgets?: Partial<ExplorerBudgetsV1>;
  };
}

export interface RunProgress {
  phase: 'planning' | 'running' | 'exploring' | 'analyzing' | 'reporting' | 'completed' | 'failed';
  message: string;
  current?: number;
  total?: number;
  explorer?: ExplorerProgressV1;
}

export interface QantraApi {
  selectTemplate(): Promise<string | null>;
  selectOutputDirectory(): Promise<string | null>;
  runTest(request: RunRequest): Promise<QaTestResult>;
  onProgress(listener: (progress: RunProgress) => void): () => void;
  revealArtifact(path: string): Promise<void>;
}
