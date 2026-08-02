import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunProgress, RunRequest } from '../shared/contracts.js';
import { runQaTest } from '../core/qantra.js';

const currentDirectory = dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let runInProgress = false;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 720,
    title: 'Qantra',
    backgroundColor: '#080b12',
    show: false,
    webPreferences: {
      preload: join(currentDirectory, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const devServer = process.env.VITE_DEV_SERVER_URL;
  if (devServer) {
    void mainWindow.loadURL(devServer);
  } else {
    void mainWindow.loadFile(join(currentDirectory, '../renderer/index.html'));
  }
}

function assertRunRequest(value: unknown): asserts value is RunRequest {
  if (!value || typeof value !== 'object') throw new Error('테스트 요청이 비어 있습니다.');
  const request = value as Partial<RunRequest>;
  if (typeof request.url !== 'string' || typeof request.purpose !== 'string') {
    throw new Error('URL과 테스트 목적이 필요합니다.');
  }

  const parsedUrl = new URL(request.url);
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error('HTTP 또는 HTTPS URL만 테스트할 수 있습니다.');
  }
  if (!request.purpose.trim()) throw new Error('테스트 목적을 입력해 주세요.');
  if (request.credentials !== undefined) {
    const credentials = request.credentials;
    if (
      !credentials ||
      typeof credentials.username !== 'string' ||
      typeof credentials.password !== 'string' ||
      !credentials.username.trim() ||
      !credentials.password
    ) {
      throw new Error('서비스 계정은 ID와 PW를 모두 입력해 주세요.');
    }
    if (credentials.username.length > 320 || credentials.password.length > 1_024) {
      throw new Error('서비스 계정 입력값이 허용 길이를 초과했습니다.');
    }
  }
  if (request.templatePath && !existsSync(request.templatePath)) {
    throw new Error('선택한 결과서 템플릿을 찾을 수 없습니다.');
  }
}

function sendProgress(progress: RunProgress): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('qantra:progress', progress);
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('qantra:select-template', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'QA 결과서 템플릿 선택',
      defaultPath: app.getPath('downloads'),
      properties: ['openFile'],
      filters: [{ name: 'Office templates', extensions: ['pptx', 'docx', 'xlsx'] }],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('qantra:select-output-directory', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '결과 저장 폴더 선택',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('qantra:run-test', async (_event, rawRequest: unknown) => {
    assertRunRequest(rawRequest);
    if (runInProgress) throw new Error('다른 테스트가 이미 실행 중입니다.');
    runInProgress = true;
    try {
      const requestedOutput = rawRequest.variables?.outputDirectory?.trim();
      const artifactRoot = requestedOutput || join(app.getPath('documents'), 'Qantra', 'runs');
      return await runQaTest(rawRequest, { artifactRoot, onProgress: sendProgress });
    } finally {
      runInProgress = false;
    }
  });

  ipcMain.handle('qantra:reveal-artifact', async (_event, artifactPath: unknown) => {
    if (typeof artifactPath !== 'string' || !artifactPath.trim()) return;
    const error = await shell.openPath(artifactPath);
    if (error) throw new Error(error);
  });
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
