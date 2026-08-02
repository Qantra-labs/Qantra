import type { QantraApi } from '../shared/contracts';

declare global {
  interface Window {
    qantra: QantraApi;
  }
}

export {};
