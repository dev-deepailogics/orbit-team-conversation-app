import {
  app,
  BrowserWindow,
  WebContentsView,
  Menu,
  shell,
  ipcMain,
  Notification,
  nativeTheme,
} from 'electron';
import * as path from 'path';

// Explicitly set the application name so macOS Dock, Menu Bar, and taskbar show "Orbit"
app.name = 'Orbit';

let mainWindow: BrowserWindow | null = null;
let contentView: WebContentsView | null = null;

const isMac = process.platform === 'darwin';
const TITLEBAR_HEIGHT = 38;
const isDev = process.env.NODE_ENV !== 'production' && !app.isPackaged;
const DEFAULT_PROD_URL = 'http://zerorbits.com/app';
const WEB_URL = process.env.ORBIT_WEB_URL || (isDev ? 'http://localhost:3000/app' : DEFAULT_PROD_URL);
const ICON_PATH = path.join(__dirname, '../resources/icon.png');
const TITLEBAR_HTML = path.join(__dirname, '../resources/titlebar.html');

function getActiveWebContents() {
  return contentView ? contentView.webContents : mainWindow?.webContents ?? null;
}

function attachWebContentsHandlers(wc: any) {
  // Open external links in system browser; keep Orbit & auth routes inside the desktop app
  wc.setWindowOpenHandler(({ url }: { url: string }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      const isInternalOrbit =
        url.includes('zerorbits.com') ||
        url.includes('localhost:3000');

      if (!isInternalOrbit) {
        shell.openExternal(url);
        return { action: 'deny' };
      }
    }
    return { action: 'allow' };
  });

  // Keep desktop app inside the workspace/login flow — never land on the public marketing home page (/)
  const redirectIfMarketingRoot = (url: string, preventDefault?: () => void) => {
    try {
      const parsed = new URL(url);
      const isOrbitHost =
        parsed.hostname.includes('zerorbits.com') ||
        parsed.host === 'localhost:3000';
      if (isOrbitHost && (parsed.pathname === '/' || parsed.pathname === '')) {
        if (preventDefault) preventDefault();
        wc.loadURL(`${parsed.origin}/app`);
      }
    } catch {
      // Ignore malformed URLs
    }
  };

  wc.on('will-navigate', (event: any, url: string) => {
    redirectIfMarketingRoot(url, () => event.preventDefault());
  });

  wc.on('did-navigate-in-page', (_event: any, url: string) => {
    redirectIfMarketingRoot(url);
  });

  // Handle reload failure / wait for dev server
  wc.on('did-fail-load', (_event: any, errorCode: number) => {
    // Ignore aborted navigations (-3)
    if (errorCode === -3) return;
    if (isDev) {
      setTimeout(() => {
        wc.loadURL(WEB_URL);
      }, 1500);
    }
  });
}

function sendNavState() {
  if (!isMac || !mainWindow || !contentView) return;
  const wc = contentView.webContents;
  const rawTitle: string = wc.getTitle() || 'Orbit';
  const cleanTitle = rawTitle.replace(/\s*[|\-–]\s*Orbit\s*$/i, '').trim() || 'Orbit';
  mainWindow.webContents.send('orbit:nav-state', {
    title: cleanTitle,
    canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
    canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(),
  });
}

function layoutContentView() {
  if (!mainWindow || !contentView) return;
  const { width, height } = mainWindow.getContentBounds();
  contentView.setBounds({
    x: 0,
    y: TITLEBAR_HEIGHT,
    width: Math.max(0, width),
    height: Math.max(0, height - TITLEBAR_HEIGHT),
  });
}

function buildAppMenu() {
  if (!isMac) return;

  const template: any[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => getActiveWebContents()?.reload(),
        },
        {
          label: 'Force Reload',
          accelerator: 'Shift+CmdOrCtrl+R',
          click: () => getActiveWebContents()?.reloadIgnoringCache(),
        },
        { type: 'separator' },
        {
          label: 'Actual Size',
          accelerator: 'CmdOrCtrl+0',
          click: () => getActiveWebContents()?.setZoomLevel(0),
        },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+Plus',
          click: () => {
            const wc = getActiveWebContents();
            if (wc) wc.setZoomLevel(wc.getZoomLevel() + 0.5);
          },
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => {
            const wc = getActiveWebContents();
            if (wc) wc.setZoomLevel(wc.getZoomLevel() - 0.5);
          },
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const initialBg = nativeTheme.shouldUseDarkColors ? '#111622' : '#eef4f3';

  if (isMac) {
    // macOS: Dedicated native-feeling 38px top titlebar shell + isolated WebContentsView below it.
    // This guarantees the traffic light controls NEVER overlap Orbit's sidebar, header, or modals.
    mainWindow = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 900,
      minHeight: 600,
      title: 'Orbit',
      icon: ICON_PATH,
      backgroundColor: initialBg,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 12 },
      webPreferences: {
        preload: path.join(__dirname, 'titlebar-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    });

    if (app.dock) {
      try {
        app.dock.setIcon(ICON_PATH);
      } catch {
        // Fallback if icon format not supported
      }
    }

    mainWindow.loadFile(TITLEBAR_HTML);

    contentView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    });
    contentView.setBackgroundColor(initialBg);
    mainWindow.contentView.addChildView(contentView);
    layoutContentView();

    attachWebContentsHandlers(contentView.webContents);

    contentView.webContents.on('page-title-updated', sendNavState);
    contentView.webContents.on('did-navigate', sendNavState);
    contentView.webContents.on('did-navigate-in-page', sendNavState);
    contentView.webContents.on('dom-ready', () => {
      sendNavState();
      contentView?.webContents.focus();
    });

    mainWindow.webContents.on('did-finish-load', () => {
      mainWindow?.webContents.send('orbit:theme', {
        isDark: nativeTheme.shouldUseDarkColors,
      });
      sendNavState();
    });

    mainWindow.on('resize', layoutContentView);
    mainWindow.on('maximize', layoutContentView);
    mainWindow.on('unmaximize', layoutContentView);
    mainWindow.on('focus', () => {
      contentView?.webContents.focus();
    });
    mainWindow.on('enter-full-screen', () => {
      mainWindow?.webContents.send('orbit:fullscreen', true);
      layoutContentView();
    });
    mainWindow.on('leave-full-screen', () => {
      mainWindow?.webContents.send('orbit:fullscreen', false);
      layoutContentView();
    });

    contentView.webContents.loadURL(WEB_URL);

    mainWindow.on('closed', () => {
      contentView = null;
      mainWindow = null;
    });
  } else {
    // Windows / Linux: standard native window frame
    mainWindow = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 900,
      minHeight: 600,
      title: 'Orbit',
      icon: ICON_PATH,
      backgroundColor: '#090D16',
      titleBarStyle: 'default',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    });

    attachWebContentsHandlers(mainWindow.webContents);
    mainWindow.loadURL(WEB_URL);

    mainWindow.on('closed', () => {
      mainWindow = null;
    });
  }
}

// Navigation & Titlebar IPC Handlers
ipcMain.on('orbit:nav-back', () => {
  const wc = getActiveWebContents();
  if (!wc) return;
  if (wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack()) {
    wc.navigationHistory ? wc.navigationHistory.goBack() : wc.goBack();
  }
});

ipcMain.on('orbit:nav-forward', () => {
  const wc = getActiveWebContents();
  if (!wc) return;
  if (wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward()) {
    wc.navigationHistory ? wc.navigationHistory.goForward() : wc.goForward();
  }
});

ipcMain.on('orbit:nav-reload', () => {
  getActiveWebContents()?.reload();
});

ipcMain.on('orbit:toggle-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('orbit:theme-update', (_event: any, theme: any) => {
  if (isMac && mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('orbit:theme', theme);
  }
});

// App Notifications & Badge IPC Handlers
ipcMain.on('orbit:notify', (_event: any, { title, options }: any) => {
  if (Notification.isSupported()) {
    new Notification({
      title,
      body: options?.body,
      silent: options?.silent,
    }).show();
  }
});

ipcMain.on('orbit:badge', (_event: any, count: number) => {
  if (isMac) {
    app.dock.setBadge(count > 0 ? String(count) : '');
  } else if (app.setBadgeCount) {
    app.setBadgeCount(count);
  }
});

app.whenReady().then(() => {
  buildAppMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit();
  }
});
