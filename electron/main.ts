import { app, BrowserWindow, ipcMain, shell, dialog } from 'electron';
import { join } from 'path';
import { readFile, writeFile } from 'fs/promises';
import { getReadableErrorMessage } from '../src/lib/app-error';
import { clearActiveJob, deleteJob, getActiveJob, upsertJob } from './job-store';
import { openVK, closeVK, extractTracks } from './vk-parser';
import {
  startAuth,
  handleCallback,
  searchTrack,
  checkSavedTrackUris,
  createPlaylistDetailed,
  isConnected,
  verifyConnection,
  restoreSession,
} from './spotify';

let mainWindow: BrowserWindow | null = null;

function sendRendererEvent(channel: string, ...args: unknown[]): void {
  if (!mainWindow) return;

  const emit = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send(channel, ...args);
  };

  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', emit);
    return;
  }

  emit();
}

function isDevToolsShortcut(input: Electron.Input): boolean {
  const key = input.key.toLowerCase();
  const isMacShortcut = input.meta && input.alt && key === 'i';
  const isCrossPlatformShortcut = input.control && input.shift && key === 'i';
  return input.key === 'F12' || isMacShortcut || isCrossPlatformShortcut;
}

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
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (!isDevToolsShortcut(input)) return;

      event.preventDefault();
      mainWindow?.webContents.toggleDevTools();
    });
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
      sendRendererEvent('spotify:connected');
    } catch (error) {
      sendRendererEvent('spotify:error', getReadableErrorMessage(error));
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
          sendRendererEvent('spotify:connected');
        } catch (error) {
          sendRendererEvent('spotify:error', getReadableErrorMessage(error));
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
  try {
    const restored = await restoreSession();
    if (restored) {
      sendRendererEvent('spotify:connected');
    }
  } catch (error) {
    sendRendererEvent('spotify:error', getReadableErrorMessage(error));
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
  if (!mainWindow) return;
  openVK(mainWindow, (channel, payload) => sendRendererEvent(channel, payload));
});

ipcMain.handle('vk:close', async () => {
  if (!mainWindow) return;
  await closeVK(mainWindow, (channel, payload) => sendRendererEvent(channel, payload));
});

ipcMain.handle('vk:extract', async (_event, mode?: 'standard' | 'deep') => {
  return await extractTracks(mode || 'standard', (payload) =>
    sendRendererEvent('vk:extractionProgress', payload)
  );
});

// Spotify
ipcMain.handle('spotify:connect', () => {
  startAuth();
});

ipcMain.handle('spotify:isConnected', () => {
  return isConnected();
});

ipcMain.handle('spotify:verifyConnection', async () => {
  return await verifyConnection();
});

ipcMain.handle('spotify:search', async (_event, query: string) => {
  return await searchTrack(query);
});

ipcMain.handle('spotify:checkSavedTrackUris', async (_event, trackUris: string[]) => {
  return await checkSavedTrackUris(trackUris);
});

ipcMain.handle('spotify:createPlaylistDetailed', async (_event, request) => {
  return await createPlaylistDetailed(request, (payload) => {
    sendRendererEvent('spotify:playlistProgress', payload);
  });
});

// Jobs
ipcMain.handle('jobs:getActive', async () => {
  return await getActiveJob();
});

ipcMain.handle('jobs:upsert', async (_event, job) => {
  return await upsertJob(job);
});

ipcMain.handle('jobs:delete', async (_event, jobId: string) => {
  await deleteJob(jobId);
});

ipcMain.handle('jobs:clearActive', async () => {
  await clearActiveJob();
});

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

// File import
ipcMain.handle(
  'file:open',
  async (
    _event,
    filters: { name: string; extensions: string[] }[]
  ): Promise<{ filePath: string; content: string } | null> => {
    if (!mainWindow) return null;

    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters,
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const [filePath] = result.filePaths;

    try {
      const content = await readFile(filePath, 'utf-8');
      return { filePath, content };
    } catch (error) {
      throw new Error(`Failed to open file: ${(error as Error).message}`);
    }
  }
);
