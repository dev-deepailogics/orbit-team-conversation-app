import { app, BrowserWindow, shell, ipcMain, Notification, session, desktopCapturer } from 'electron';
import * as path from 'path';

// Explicitly set the application name so macOS Dock, Menu Bar, and taskbar show "Orbit"
app.name = 'Orbit';

let mainWindow: BrowserWindow | null = null;

const isDev = process.env.NODE_ENV !== 'production' && !app.isPackaged;
// Not orbit.wondercraftz.com: it doesn't route /socket.io, so realtime (online status, live messages) never connects there.
const DEFAULT_PROD_URL = 'https://zerorbits.com';
const WEB_URL = process.env.ORBIT_WEB_URL || (isDev ? 'http://localhost:3000' : DEFAULT_PROD_URL);
const ICON_PATH = path.join(__dirname, '../resources/icon.png');

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    title: 'Orbit',
    icon: ICON_PATH,
    backgroundColor: '#090D16',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  });

  // Set macOS dock icon
  if (process.platform === 'darwin' && app.dock) {
    try {
      app.dock.setIcon(ICON_PATH);
    } catch {
      // Fallback if icon format not supported
    }
  }

  // Load the running Next.js application
  mainWindow.loadURL(WEB_URL);

  // Open external marketing/auth links in system browser, keep Orbit web routes inside the desktop app
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      // Same host as the loaded app (exact match: a substring check would also let in e.g. evil.com/?zerorbits.com)
      const isInternalOrbit = new URL(url).host === new URL(WEB_URL).host;

      if (!isInternalOrbit) {
        shell.openExternal(url);
        return { action: 'deny' };
      }
    }
    return { action: 'allow' };
  });

  // Handle reload failure / wait for dev server
  mainWindow.webContents.on('did-fail-load', () => {
    if (isDev) {
      setTimeout(() => {
        mainWindow?.loadURL(WEB_URL);
      }, 1500);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// IPC Handlers
ipcMain.on('orbit:notify', (_event, { title, options }) => {
  if (Notification.isSupported()) {
    new Notification({
      title,
      body: options?.body,
      silent: options?.silent,
    }).show();
  }
});

ipcMain.on('orbit:badge', (_event, count: number) => {
  if (process.platform === 'darwin') {
    app.dock.setBadge(count > 0 ? String(count) : '');
  } else if (app.setBadgeCount) {
    app.setBadgeCount(count);
  }
});

/**
 * Screen sharing: Chrome shows its own "choose what to share" dialog for
 * navigator.mediaDevices.getDisplayMedia(), but Electron has none, so without
 * this handler every screen-share request from a call is rejected.
 * macOS 15+ shows the native system picker; elsewhere we share the primary screen.
 */
function setupScreenShare() {
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen', 'window'] })
        .then((sources) => {
          const screen = sources.find((s) => s.id.startsWith('screen:')) ?? sources[0];
          if (!screen) {
            callback({});
            return;
          }
          // Windows can also capture system audio along with the screen.
          callback(process.platform === 'win32' ? { video: screen, audio: 'loopback' } : { video: screen });
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );
}

app.whenReady().then(() => {
  setupScreenShare();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
