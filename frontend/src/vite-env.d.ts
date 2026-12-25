/// <reference types="vite/client" />

export interface DesktopSaveFileResult {
  ok: boolean;
  saved: boolean;
  canceled: boolean;
  path?: string;
  filePath?: string;
  error?: string;
}

export interface DesktopBackendStatus {
  status: 'idle' | 'starting' | 'ready' | 'failed';
  url: string;
  error: string | null;
  stderrTail: string;
}

export interface FlowChipDesktopBridge {
  isDesktop: true;
  local?: (frame: Record<string, unknown>) => Promise<{
    id: number; status: number; headers: Record<string,string>; chunk?: Uint8Array; done?: boolean; error?: string;
  }>;
  platform: string;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  windowIsMaximized: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  onWindowMaximizedChange: (cb: (maximized: boolean) => void) => () => void;
  notify: (title: string, body: string) => Promise<void>;
  saveFile: (defaultName: string, bytes: Uint8Array) => Promise<DesktopSaveFileResult>;
  openExternal: (url: string) => Promise<void>;
  getBackendUrl: () => Promise<string>;
  getBackendStatus?: () => Promise<DesktopBackendStatus>;
  retryBackend?: () => Promise<boolean>;
  getDataDir?: () => Promise<string>;
  openDataDir?: () => Promise<{ ok: boolean; path: string; error?: string }>;
  chooseDataDir?: () => Promise<{
    ok: boolean;
    canceled: boolean;
    path?: string;
    unchanged?: boolean;
    restarted?: boolean;
    error?: string;
  }>;
  onBackendStatusChange?: (cb: (status: DesktopBackendStatus) => void) => () => void;
}

declare global {
  const __APP_VERSION__: string;
  interface Window {
    flowchipDesktop?: FlowChipDesktopBridge;
  }
}
