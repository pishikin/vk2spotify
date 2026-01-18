import { BrowserView, BrowserWindow } from 'electron';
import type { VKTrack } from '../src/lib/types';

let vkView: BrowserView | null = null;

const PARSE_SCRIPT = `
(function() {
  const SEL = {
    row: '.audio_row',
    artist: '.audio_row__performers',
    title: '.audio_row__title_inner',
    duration: '.audio_row__duration'
  };

  const tracks = [];
  const rows = document.querySelectorAll(SEL.row);

  rows.forEach(row => {
    const artist = row.querySelector(SEL.artist)?.textContent?.trim();
    const title = row.querySelector(SEL.title)?.textContent?.trim();
    const durStr = row.querySelector(SEL.duration)?.textContent?.trim();

    if (artist && title) {
      tracks.push({
        artist,
        title,
        duration: parseDuration(durStr)
      });
    }
  });

  function parseDuration(s) {
    if (!s) return null;
    const parts = s.split(':').map(Number);
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    return null;
  }

  return tracks;
})()
`;

export function openVK(mainWindow: BrowserWindow): void {
  if (vkView) {
    closeVK(mainWindow);
  }

  vkView = new BrowserView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  vkView.webContents.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  );

  mainWindow.setBrowserView(vkView);

  const bounds = mainWindow.getContentBounds();
  // Create a "framed" WebView with padding and clear boundaries
  const padding = 20; // Side padding
  const topSpace = 170; // Space for app header + steps + webview header (130 + 40)
  const bottomSpace = 200; // Space for controls
  
  vkView.setBounds({
    x: padding,
    y: topSpace,
    width: bounds.width - (padding * 2),
    height: bounds.height - topSpace - bottomSpace,
  });

  vkView.setAutoResize({ 
    width: true, 
    height: true,
    horizontal: true,
    vertical: true
  });
  
  vkView.webContents.loadURL('https://vk.com/audio');
}

export function closeVK(mainWindow: BrowserWindow): void {
  if (vkView) {
    mainWindow.removeBrowserView(vkView);
    vkView = null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function loadAllTracks(): Promise<void> {
  if (!vkView) return;

  let previousCount = 0;
  let stableCount = 0;
  const maxScrolls = 100;
  let scrollCount = 0;

  while (stableCount < 3 && scrollCount < maxScrolls) {
    await vkView.webContents.executeJavaScript(
      'window.scrollTo(0, document.body.scrollHeight)'
    );

    await delay(1000 + Math.random() * 500);

    const count = await vkView.webContents.executeJavaScript(
      'document.querySelectorAll(".audio_row").length'
    );

    if (count === previousCount) {
      stableCount++;
    } else {
      stableCount = 0;
      previousCount = count;
    }

    scrollCount++;
  }

  // Scroll back to top
  await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
}

export async function extractTracks(): Promise<VKTrack[]> {
  if (!vkView) {
    throw new Error('VK WebView is not open');
  }

  await loadAllTracks();
  const tracks = await vkView.webContents.executeJavaScript(PARSE_SCRIPT);
  return tracks as VKTrack[];
}
