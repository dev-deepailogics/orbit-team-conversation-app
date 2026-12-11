import { contextBridge, ipcRenderer } from 'electron';

// Sync the web app's active theme (light/dark + sidebar background) to the native macOS titlebar
if (process.platform === 'darwin') {
  const parseBrightness = (color: string): number | null => {
    if (!color) return null;
    const c = color.trim();
    const rgbMatch = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
    if (rgbMatch) {
      if (rgbMatch[4] !== undefined && Number(rgbMatch[4]) === 0) return null;
      return (Number(rgbMatch[1]) * 299 + Number(rgbMatch[2]) * 587 + Number(rgbMatch[3]) * 114) / 1000;
    }
    const hexMatch = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
      let hex = hexMatch[1];
      if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      }
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return (r * 299 + g * 587 + b * 114) / 1000;
    }
    return null;
  };

  const syncTheme = () => {
    try {
      const root = document.documentElement;
      const styles = getComputedStyle(root);
      const sidebarBg = styles.getPropertyValue('--theme-bg-sidebar').trim();
      const borderCol = styles.getPropertyValue('--theme-border').trim();
      const bodyBg = document.body ? getComputedStyle(document.body).backgroundColor : '';

      const bgColor = sidebarBg || bodyBg;
      const brightness = parseBrightness(sidebarBg) ?? parseBrightness(bodyBg);
      const isLightClass = root.classList.contains('light');
      const isDarkClass = root.classList.contains('dark');
      const isDark =
        brightness !== null
          ? brightness < 140
          : isDarkClass && !isLightClass;

      ipcRenderer.send('orbit:theme-update', {
        isDark,
        bg: bgColor && bgColor !== 'rgba(0, 0, 0, 0)' ? bgColor : undefined,
        border: borderCol || undefined,
      });
    } catch {
      // Ignore theme read errors during early document load
    }
  };

  window.addEventListener('DOMContentLoaded', () => {
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'style'],
      });
    }
  });

  window.addEventListener('load', syncTheme);
}

contextBridge.exposeInMainWorld('orbitElectron', {
  isElectron: true,
  platform: process.platform,
  version: process.versions.electron,
  sendNotification: (title: string, options?: NotificationOptions) => {
    ipcRenderer.send('orbit:notify', { title, options });
  },
  setBadgeCount: (count: number) => {
    ipcRenderer.send('orbit:badge', count);
  },
});
