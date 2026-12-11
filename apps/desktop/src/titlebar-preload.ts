import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('orbitTitlebar', {
  goBack: () => ipcRenderer.send('orbit:nav-back'),
  goForward: () => ipcRenderer.send('orbit:nav-forward'),
  reload: () => ipcRenderer.send('orbit:nav-reload'),
  toggleMaximize: () => ipcRenderer.send('orbit:toggle-maximize'),
  onNavState: (cb: (state: { title?: string; canGoBack?: boolean; canGoForward?: boolean }) => void) => {
    ipcRenderer.on('orbit:nav-state', (_e: any, state: any) => cb(state));
  },
  onFullscreen: (cb: (isFullscreen: boolean) => void) => {
    ipcRenderer.on('orbit:fullscreen', (_e: any, isFullscreen: boolean) => cb(isFullscreen));
  },
  onTheme: (cb: (theme: { isDark: boolean; bg?: string; border?: string }) => void) => {
    ipcRenderer.on('orbit:theme', (_e: any, theme: any) => cb(theme));
  },
});
