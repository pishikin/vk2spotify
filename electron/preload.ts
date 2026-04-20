import { contextBridge, ipcRenderer } from 'electron';
import type { TransferJob } from '../src/lib/job-types';
import type { VKTrack, SpotifyTrack } from '../src/lib/types';

type IpcCallback = (...args: unknown[]) => void;
type IpcWrapper = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void;

const listenerMap = new Map<IpcCallback, IpcWrapper>();

const api = {
  vk: {
    open: (): Promise<void> => ipcRenderer.invoke('vk:open'),
    close: (): Promise<void> => ipcRenderer.invoke('vk:close'),
    extract: (mode: 'standard' | 'deep' = 'standard'): Promise<VKTrack[]> =>
      ipcRenderer.invoke('vk:extract', mode),
  },
  spotify: {
    connect: (): Promise<void> => ipcRenderer.invoke('spotify:connect'),
    isConnected: (): Promise<boolean> => ipcRenderer.invoke('spotify:isConnected'),
    verifyConnection: (): Promise<boolean> =>
      ipcRenderer.invoke('spotify:verifyConnection'),
    search: (query: string): Promise<SpotifyTrack[]> =>
      ipcRenderer.invoke('spotify:search', query),
    checkSavedTrackUris: (trackUris: string[]): Promise<string[]> =>
      ipcRenderer.invoke('spotify:checkSavedTrackUris', trackUris),
    createPlaylistDetailed: (request: {
      name: string;
      uris: string[];
      existingPlaylistId?: string | null;
      existingPlaylistUrl?: string | null;
      completedBatchIndexes?: number[];
    }): Promise<{
      playlistId: string;
      playlistUrl: string;
      totalBatches: number;
      completedBatchIndexes: number[];
    }> => ipcRenderer.invoke('spotify:createPlaylistDetailed', request),
  },
  jobs: {
    getActive: (): Promise<TransferJob | null> => ipcRenderer.invoke('jobs:getActive'),
    upsert: (job: TransferJob): Promise<TransferJob> => ipcRenderer.invoke('jobs:upsert', job),
    delete: (jobId: string): Promise<void> => ipcRenderer.invoke('jobs:delete', jobId),
    clearActive: (): Promise<void> => ipcRenderer.invoke('jobs:clearActive'),
  },
  file: {
    open: (
      filters: { name: string; extensions: string[] }[]
    ): Promise<{ filePath: string; content: string } | null> =>
      ipcRenderer.invoke('file:open', filters),
    save: (
      content: string,
      defaultFilename: string,
      filters: { name: string; extensions: string[] }[]
    ): Promise<string | null> =>
      ipcRenderer.invoke('file:save', content, defaultFilename, filters),
  },
  shell: {
    openExternal: (url: string): Promise<void> =>
      ipcRenderer.invoke('shell:openExternal', url),
  },
  on: (channel: string, callback: IpcCallback) => {
    const validChannels = [
      'spotify:connected',
      'spotify:error',
      'spotify:playlistProgress',
      'vk:state',
      'vk:extractionProgress',
    ];
    if (validChannels.includes(channel)) {
      const wrapper: IpcWrapper = (_event, ...args) => callback(...args);
      listenerMap.set(callback, wrapper);
      ipcRenderer.on(channel, wrapper);
    }
  },
  off: (channel: string, callback: IpcCallback) => {
    const wrapper = listenerMap.get(callback);
    if (wrapper) {
      ipcRenderer.removeListener(channel, wrapper);
      listenerMap.delete(callback);
    }
  },
};

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
