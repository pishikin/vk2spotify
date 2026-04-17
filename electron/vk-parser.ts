import { BrowserView, BrowserWindow } from 'electron';
import type { VKTrack } from '../src/lib/types';

let vkView: BrowserView | null = null;

const SNAPSHOT_SCRIPT = `
(() => {
  const SELECTORS = {
    rows: ['.audio_row', '.audio_item'],
    artist: ['.audio_row__performers', '.audio_author'],
    title: ['.audio_row__title_inner', '.audio_title'],
    duration: ['.audio_row__duration', '.audio_duration']
  };

  const pickText = (root, selectors) => {
    for (const selector of selectors) {
      const value = root.querySelector(selector)?.textContent?.trim();
      if (value) return value;
    }
    return '';
  };

  const parseDuration = (raw) => {
    if (!raw) return null;
    const parts = raw
      .split(':')
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value));

    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }

    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }

    return null;
  };

  const rows = new Set();
  for (const selector of SELECTORS.rows) {
    document.querySelectorAll(selector).forEach((row) => rows.add(row));
  }

  const tracks = [];
  rows.forEach((row) => {
    const artist = pickText(row, SELECTORS.artist);
    const title = pickText(row, SELECTORS.title);
    const durationText = pickText(row, SELECTORS.duration);

    if (!artist || !title) return;

    const duration = parseDuration(durationText);
    if (duration === null) {
      tracks.push({ artist, title });
    } else {
      tracks.push({ artist, title, duration });
    }
  });

  return tracks;
})()
`;

const METRICS_SCRIPT = `
(() => {
  const scrollTop =
    window.scrollY ||
    document.documentElement.scrollTop ||
    document.body.scrollTop ||
    0;

  const scrollHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight
  );

  const clientHeight =
    window.innerHeight || document.documentElement.clientHeight || 0;

  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    atBottom: scrollTop + clientHeight >= scrollHeight - 10
  };
})()
`;

interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  atBottom: boolean;
}

interface ScanPassOptions {
  mode: 'incremental' | 'toBottom';
  maxScrolls: number;
  idleLimit: number;
  minDelayMs: number;
  maxDelayMs: number;
  stepPx: number;
}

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

function buildTrackKey(track: VKTrack): string {
  const artist = track.artist.trim().toLowerCase().replace(/\s+/g, ' ');
  const title = track.title.trim().toLowerCase().replace(/\s+/g, ' ');
  const duration = typeof track.duration === 'number' ? String(track.duration) : '';
  return `${artist}::${title}::${duration}`;
}

async function collectVisibleTracks(trackMap: Map<string, VKTrack>): Promise<void> {
  if (!vkView) return;

  const rawTracks = await vkView.webContents.executeJavaScript(SNAPSHOT_SCRIPT);
  for (const rawTrack of rawTracks as VKTrack[]) {
    const artist = rawTrack.artist?.trim();
    const title = rawTrack.title?.trim();
    if (!artist || !title) continue;

    const normalizedTrack: VKTrack =
      typeof rawTrack.duration === 'number'
        ? { artist, title, duration: rawTrack.duration }
        : { artist, title };

    trackMap.set(buildTrackKey(normalizedTrack), normalizedTrack);
  }
}

async function getScrollMetrics(): Promise<ScrollMetrics> {
  if (!vkView) {
    return {
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      atBottom: true,
    };
  }
  return (await vkView.webContents.executeJavaScript(
    METRICS_SCRIPT
  )) as ScrollMetrics;
}

async function runScanPass(
  trackMap: Map<string, VKTrack>,
  options: ScanPassOptions
): Promise<ScrollMetrics> {
  if (!vkView) {
    return {
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      atBottom: true,
    };
  }

  let idleCycles = 0;
  let previousUnique = trackMap.size;
  let previousScrollHeight = 0;
  let metrics = await getScrollMetrics();

  for (let scrollCount = 0; scrollCount < options.maxScrolls; scrollCount++) {
    if (options.mode === 'toBottom') {
      await vkView.webContents.executeJavaScript(
        'window.scrollTo(0, document.body.scrollHeight)'
      );
    } else {
      await vkView.webContents.executeJavaScript(
        `window.scrollBy(0, ${Math.max(options.stepPx, 200)})`
      );
    }

    const randomDelay =
      options.minDelayMs +
      Math.random() * Math.max(options.maxDelayMs - options.minDelayMs, 0);
    await delay(randomDelay);

    await collectVisibleTracks(trackMap);
    metrics = await getScrollMetrics();

    const hasGrowth =
      trackMap.size > previousUnique || metrics.scrollHeight > previousScrollHeight;

    if (hasGrowth) {
      idleCycles = 0;
    } else {
      idleCycles++;
    }

    previousUnique = trackMap.size;
    previousScrollHeight = metrics.scrollHeight;

    if (metrics.atBottom && idleCycles >= options.idleLimit) {
      break;
    }
  }

  return metrics;
}

async function loadAllTracks(deepScan: boolean): Promise<VKTrack[]> {
  if (!vkView) return [];

  const trackMap = new Map<string, VKTrack>();

  await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
  await delay(400);
  await collectVisibleTracks(trackMap);

  const incrementalMetrics = await runScanPass(trackMap, {
    mode: 'incremental',
    maxScrolls: deepScan ? 500 : 260,
    idleLimit: deepScan ? 14 : 8,
    minDelayMs: deepScan ? 900 : 650,
    maxDelayMs: deepScan ? 1500 : 1100,
    stepPx: deepScan ? 550 : 850,
  });

  if (!incrementalMetrics.atBottom || deepScan) {
    await runScanPass(trackMap, {
      mode: 'toBottom',
      maxScrolls: deepScan ? 180 : 90,
      idleLimit: deepScan ? 12 : 8,
      minDelayMs: deepScan ? 1000 : 700,
      maxDelayMs: deepScan ? 1600 : 1200,
      stepPx: deepScan ? 550 : 850,
    });
  }

  if (deepScan) {
    await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
    await delay(500);
    await runScanPass(trackMap, {
      mode: 'incremental',
      maxScrolls: 260,
      idleLimit: 10,
      minDelayMs: 850,
      maxDelayMs: 1300,
      stepPx: 420,
    });
  }

  await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
  return Array.from(trackMap.values());
}

export async function extractTracks(mode: 'standard' | 'deep' = 'standard'): Promise<VKTrack[]> {
  if (!vkView) {
    throw new Error('VK WebView is not open');
  }

  const tracks = await loadAllTracks(mode === 'deep');
  return tracks;
}
