import { contextBridge, ipcRenderer } from 'electron';
import type { QantraApi, RunProgress, RunRequest } from '../shared/contracts.js';

const api: QantraApi = {
  selectTemplate: () => ipcRenderer.invoke('qantra:select-template'),
  selectOutputDirectory: () => ipcRenderer.invoke('qantra:select-output-directory'),
  runTest: (request: RunRequest) => ipcRenderer.invoke('qantra:run-test', request),
  revealArtifact: (path: string) => ipcRenderer.invoke('qantra:reveal-artifact', path),
  onProgress: (listener: (progress: RunProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: RunProgress) => listener(progress);
    ipcRenderer.on('qantra:progress', handler);
    return () => ipcRenderer.removeListener('qantra:progress', handler);
  },
};

contextBridge.exposeInMainWorld('qantra', api);
