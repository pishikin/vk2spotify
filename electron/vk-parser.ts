import { BrowserView, BrowserWindow, shell } from 'electron';
import { createSerializedAppError } from '../src/lib/app-error';
import type { VKTrack } from '../src/lib/types';

type VkStateChannel = 'vk:state' | 'vk:extractionProgress';
type VkStatePayload = {
  state: 'opening' | 'loading' | 'ready' | 'cleaning' | 'closed';
  url?: string;
};
type VkExtractionProgressPayload = {
  mode: 'standard' | 'deep';
  phase: 'initial' | 'incremental' | 'to_bottom' | 'final_pass' | 'complete';
  uniqueTracks: number;
  scrollCount: number;
  maxScrolls: number;
  atBottom: boolean;
};
type VkEventSender = (channel: VkStateChannel, payload: VkStatePayload | VkExtractionProgressPayload) => void;

let vkView: BrowserView | null = null;
let vkPartition: string | null = null;
let sendEvent: VkEventSender | null = null;

const ALLOWED_VK_HOSTS = new Set([
  'vk.com',
  'm.vk.com',
  'login.vk.com',
  'id.vk.com',
  'oauth.vk.com',
]);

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
  phase: 'incremental' | 'to_bottom' | 'final_pass';
  mode: 'standard' | 'deep';
  maxScrolls: number;
  idleLimit: number;
  minDelayMs: number;
  maxDelayMs: number;
  stepPx: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emitVkState(payload: VkStatePayload): void {
  sendEvent?.('vk:state', payload);
}

function emitExtractionProgress(
  payload: VkExtractionProgressPayload,
  override?: (payload: VkExtractionProgressPayload) => void
): void {
  if (override) {
    override(payload);
    return;
  }

  sendEvent?.('vk:extractionProgress', payload);
}

function buildTrackKey(track: VKTrack): string {
  const artist = track.artist.trim().toLowerCase().replace(/\s+/g, ' ');
  const title = track.title.trim().toLowerCase().replace(/\s+/g, ' ');
  const duration = typeof track.duration === 'number' ? String(track.duration) : '';
  return `${artist}::${title}::${duration}`;
}

function isAllowedVkTopLevelUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return ALLOWED_VK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function getCurrentVkUrl(): string | undefined {
  if (!vkView || vkView.webContents.isDestroyed()) return undefined;
  return vkView.webContents.getURL() || undefined;
}

function applyVkBounds(mainWindow: BrowserWindow): void {
  if (!vkView) return;

  const bounds = mainWindow.getContentBounds();
  const padding = 20;
  const topSpace = 170;
  const bottomSpace = 220;

  vkView.setBounds({
    x: padding,
    y: topSpace,
    width: Math.max(200, bounds.width - padding * 2),
    height: Math.max(240, bounds.height - topSpace - bottomSpace),
  });

  vkView.setAutoResize({
    width: true,
    height: true,
    horizontal: true,
    vertical: true,
  });
}

function configureVkNavigationGuards(): void {
  if (!vkView) return;

  vkView.webContents.on('did-start-loading', () => {
    emitVkState({ state: 'loading', url: getCurrentVkUrl() });
  });

  vkView.webContents.on('did-finish-load', () => {
    emitVkState({ state: 'ready', url: getCurrentVkUrl() });
  });

  vkView.webContents.on('will-navigate', (event, rawUrl) => {
    if (isAllowedVkTopLevelUrl(rawUrl)) {
      return;
    }

    event.preventDefault();
    void shell.openExternal(rawUrl);
  });

  vkView.webContents.setWindowOpenHandler(({ url }) => {
    if (url) {
      void shell.openExternal(url);
    }

    return { action: 'deny' };
  });
}

export function openVK(mainWindow: BrowserWindow, emit?: VkEventSender): void {
  sendEvent = emit ?? sendEvent;

  if (vkView) {
    emitVkState({ state: 'ready', url: getCurrentVkUrl() });
    applyVkBounds(mainWindow);
    return;
  }

  vkPartition = `vk2spotify-vk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  vkView = new BrowserView({
    webPreferences: {
      partition: vkPartition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  vkView.webContents.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  );

  configureVkNavigationGuards();
  mainWindow.setBrowserView(vkView);
  applyVkBounds(mainWindow);
  emitVkState({ state: 'opening', url: 'https://vk.com/audio' });
  void vkView.webContents.loadURL('https://vk.com/audio');
}

export async function closeVK(mainWindow: BrowserWindow, emit?: VkEventSender): Promise<void> {
  const localSendEvent = emit ?? sendEvent;
  const viewToClose = vkView;
  const partitionToClose = vkPartition;

  if (!viewToClose && !partitionToClose) {
    localSendEvent?.('vk:state', { state: 'closed' });
    return;
  }

  localSendEvent?.('vk:state', { state: 'cleaning', url: getCurrentVkUrl() });

  try {
    if (!mainWindow.isDestroyed()) {
      mainWindow.removeBrowserView(viewToClose);
    }
  } catch {
    // Ignore BrowserView detachment failures during cleanup.
  }

  try {
    const session = viewToClose.webContents.session;
    await Promise.allSettled([session.clearStorageData(), session.clearCache()]);
  } catch {
    // Ignore storage cleanup failures and continue destroying the view.
  }

  try {
    if (!viewToClose.webContents.isDestroyed()) {
      viewToClose.webContents.destroy();
    }
  } catch {
    // Ignore destroy failures and always clear local references.
  }

  vkView = null;
  vkPartition = null;
  sendEvent = emit ?? null;
  localSendEvent?.('vk:state', { state: 'closed' });
}

async function collectVisibleTracks(trackMap: Map<string, VKTrack>): Promise<void> {
  if (!vkView) return;

  const rawTracks = (await vkView.webContents.executeJavaScript(SNAPSHOT_SCRIPT)) as VKTrack[];
  for (const rawTrack of rawTracks) {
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

  return (await vkView.webContents.executeJavaScript(METRICS_SCRIPT)) as ScrollMetrics;
}

async function runScanPass(
  trackMap: Map<string, VKTrack>,
  options: ScanPassOptions,
  onProgress?: (payload: VkExtractionProgressPayload) => void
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

  for (let scrollCount = 0; scrollCount < options.maxScrolls; scrollCount += 1) {
    if (options.phase === 'to_bottom') {
      await vkView.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight)');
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
    const shouldEmit = hasGrowth || (scrollCount + 1) % 5 === 0;

    if (shouldEmit) {
      emitExtractionProgress(
        {
          mode: options.mode,
          phase: options.phase,
          uniqueTracks: trackMap.size,
          scrollCount: scrollCount + 1,
          maxScrolls: options.maxScrolls,
          atBottom: metrics.atBottom,
        },
        onProgress
      );
    }

    if (hasGrowth) {
      idleCycles = 0;
    } else {
      idleCycles += 1;
    }

    previousUnique = trackMap.size;
    previousScrollHeight = metrics.scrollHeight;

    if (metrics.atBottom && idleCycles >= options.idleLimit) {
      break;
    }
  }

  emitExtractionProgress(
    {
      mode: options.mode,
      phase: options.phase,
      uniqueTracks: trackMap.size,
      scrollCount: options.maxScrolls,
      maxScrolls: options.maxScrolls,
      atBottom: metrics.atBottom,
    },
    onProgress
  );

  return metrics;
}

async function loadAllTracks(
  deepScan: boolean,
  mode: 'standard' | 'deep',
  onProgress?: (payload: VkExtractionProgressPayload) => void
): Promise<VKTrack[]> {
  if (!vkView) return [];

  const trackMap = new Map<string, VKTrack>();

  await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
  await delay(400);
  await collectVisibleTracks(trackMap);
  emitExtractionProgress(
    {
      mode,
      phase: 'initial',
      uniqueTracks: trackMap.size,
      scrollCount: 0,
      maxScrolls: deepScan ? 500 : 260,
      atBottom: false,
    },
    onProgress
  );

  const incrementalMetrics = await runScanPass(
    trackMap,
    {
      phase: 'incremental',
      mode,
      maxScrolls: deepScan ? 500 : 260,
      idleLimit: deepScan ? 14 : 8,
      minDelayMs: deepScan ? 900 : 650,
      maxDelayMs: deepScan ? 1500 : 1100,
      stepPx: deepScan ? 550 : 850,
    },
    onProgress
  );

  if (!incrementalMetrics.atBottom || deepScan) {
    await runScanPass(
      trackMap,
      {
        phase: 'to_bottom',
        mode,
        maxScrolls: deepScan ? 180 : 90,
        idleLimit: deepScan ? 12 : 8,
        minDelayMs: deepScan ? 1000 : 700,
        maxDelayMs: deepScan ? 1600 : 1200,
        stepPx: deepScan ? 550 : 850,
      },
      onProgress
    );
  }

  if (deepScan) {
    await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
    await delay(500);
    await runScanPass(
      trackMap,
      {
        phase: 'final_pass',
        mode,
        maxScrolls: 260,
        idleLimit: 10,
        minDelayMs: 850,
        maxDelayMs: 1300,
        stepPx: 420,
      },
      onProgress
    );
  }

  await vkView.webContents.executeJavaScript('window.scrollTo(0, 0)');
  emitExtractionProgress(
    {
      mode,
      phase: 'complete',
      uniqueTracks: trackMap.size,
      scrollCount: 0,
      maxScrolls: 0,
      atBottom: true,
    },
    onProgress
  );

  return Array.from(trackMap.values());
}

export async function extractTracks(
  mode: 'standard' | 'deep' = 'standard',
  onProgress?: (payload: VkExtractionProgressPayload) => void
): Promise<VKTrack[]> {
  if (!vkView) {
    throw createSerializedAppError({
      code: 'VK_SESSION',
      message: 'VK browser is not open. Open VK first, then start extraction.',
      recoverable: true,
      stage: 'vk',
      stepHint: 'vk_auth',
    });
  }

  try {
    return await loadAllTracks(mode === 'deep', mode, onProgress);
  } catch (error) {
    throw createSerializedAppError({
      code: 'VK_EXTRACTION',
      message: `VK extraction failed: ${(error as Error).message}`,
      recoverable: true,
      stage: 'vk',
      stepHint: 'vk_auth',
    });
  }
}
