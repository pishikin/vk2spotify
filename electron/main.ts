import { app, BrowserWindow, ipcMain, shell, dialog } from 'electron';
import { join } from 'path';
import { writeFile } from 'fs/promises';
import { openVK, closeVK, extractTracks } from './vk-parser';
import {
  startAuth,
  handleCallback,
  searchTrack,
  getExistingTracks,
  createPlaylist,
  isConnected,
  restoreSession,
} from './spotify';

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 800,
    minHeight: 600,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
    titleBarStyle: 'hiddenInset',
    show: false,
  });

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show();
  });

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    // mainWindow.webContents.openDevTools(); // Временно отключено
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

// macOS: handle URL from protocol
app.on('open-url', async (event, url) => {
  event.preventDefault();
  const code = new URL(url).searchParams.get('code');
  if (code) {
    try {
      await handleCallback(code);
      mainWindow?.webContents.send('spotify:connected');
    } catch (error) {
      mainWindow?.webContents.send('spotify:error', (error as Error).message);
    }
  }
});

// Windows/Linux: handle URL from second instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', async (_event, argv) => {
    const url = argv.find((a) => a.startsWith('vk2spotify://'));
    if (url) {
      const code = new URL(url).searchParams.get('code');
      if (code) {
        try {
          await handleCallback(code);
          mainWindow?.webContents.send('spotify:connected');
        } catch (error) {
          mainWindow?.webContents.send('spotify:error', (error as Error).message);
        }
      }
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  // Register protocol handler
  app.setAsDefaultProtocolClient('vk2spotify');

  createWindow();

  // Try to restore Spotify session
  const restored = await restoreSession();
  if (restored) {
    mainWindow?.webContents.once('did-finish-load', () => {
      mainWindow?.webContents.send('spotify:connected');
    });
  }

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

// IPC Handlers

// VK
ipcMain.handle('vk:open', () => {
  if (mainWindow) openVK(mainWindow);
});

ipcMain.handle('vk:close', () => {
  if (mainWindow) closeVK(mainWindow);
});

ipcMain.handle('vk:extract', async () => {
  return await extractTracks();
});

// Spotify
ipcMain.handle('spotify:connect', () => {
  startAuth();
});

ipcMain.handle('spotify:isConnected', () => {
  return isConnected();
});

ipcMain.handle('spotify:search', async (_event, query: string) => {
  return await searchTrack(query);
});

ipcMain.handle('spotify:getExisting', async () => {
  const set = await getExistingTracks();
  return Array.from(set);
});

ipcMain.handle(
  'spotify:createPlaylist',
  async (_event, name: string, uris: string[]) => {
    return await createPlaylist(name, uris);
  }
);

// Utility
ipcMain.handle('shell:openExternal', (_event, url: string) => {
  shell.openExternal(url);
});

// File export
ipcMain.handle(
  'file:save',
  async (
    _event,
    content: string,
    defaultFilename: string,
    filters: { name: string; extensions: string[] }[]
  ) => {
    if (!mainWindow) return null;

    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: defaultFilename,
      filters,
    });

    if (result.canceled || !result.filePath) {
      return null;
    }

    try {
      await writeFile(result.filePath, content, 'utf-8');
      return result.filePath;
    } catch (error) {
      throw new Error(`Failed to save file: ${(error as Error).message}`);
    }
  }
);
