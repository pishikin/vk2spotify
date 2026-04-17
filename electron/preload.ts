import { contextBridge, ipcRenderer } from 'electron';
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
    getExisting: (): Promise<string[]> => ipcRenderer.invoke('spotify:getExisting'),
    checkSavedTracks: (trackIds: string[]): Promise<string[]> =>
      ipcRenderer.invoke('spotify:checkSavedTracks', trackIds),
    createPlaylist: (name: string, uris: string[]): Promise<string> =>
      ipcRenderer.invoke('spotify:createPlaylist', name, uris),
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
    const validChannels = ['spotify:connected', 'spotify:error', 'spotify:existingProgress', 'vk:tracks'];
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
