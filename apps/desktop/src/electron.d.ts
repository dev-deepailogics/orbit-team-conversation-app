declare module 'electron' {
  export const app: any;
  export class BrowserWindow {
    constructor(options?: any);
    loadURL(url: string): Promise<void>;
    loadFile(filePath: string): Promise<void>;
    getContentBounds(): { x: number; y: number; width: number; height: number };
    isMaximized(): boolean;
    maximize(): void;
    unmaximize(): void;
    isFullScreen(): boolean;
    setFullScreen(flag: boolean): void;
    contentView: {
      addChildView(view: any): void;
      removeChildView(view: any): void;
    };
    webContents: any;
    on(event: string, callback: (...args: any[]) => void): this;
    static getAllWindows(): any[];
  }
  export class WebContentsView {
    constructor(options?: any);
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
    setBackgroundColor(color: string): void;
    webContents: any;
  }
  export const Menu: any;
  export const shell: any;
  export const ipcMain: any;
  export const ipcRenderer: any;
  export const contextBridge: any;
  export const Notification: any;
  export const nativeTheme: any;
}
