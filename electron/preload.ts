import { contextBridge, ipcRenderer } from 'electron';
import type { VKTrack, SpotifyTrack } from '../src/lib/types';

const api = {
  vk: {
    open: (): Promise<void> => ipcRenderer.invoke('vk:open'),
    close: (): Promise<void> => ipcRenderer.invoke('vk:close'),
    extract: (): Promise<VKTrack[]> => ipcRenderer.invoke('vk:extract'),
  },
  spotify: {
    connect: (): Promise<void> => ipcRenderer.invoke('spotify:connect'),
    isConnected: (): Promise<boolean> => ipcRenderer.invoke('spotify:isConnected'),
    search: (query: string): Promise<SpotifyTrack[]> =>
      ipcRenderer.invoke('spotify:search', query),
    getExisting: (): Promise<string[]> => ipcRenderer.invoke('spotify:getExisting'),
    createPlaylist: (name: string, uris: string[]): Promise<string> =>
      ipcRenderer.invoke('spotify:createPlaylist', name, uris),
  },
  file: {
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
  on: (channel: string, callback: (...args: unknown[]) => void) => {
    const validChannels = ['spotify:connected', 'spotify:error', 'vk:tracks'];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args));
    }
  },
  off: (channel: string, callback: (...args: unknown[]) => void) => {
    ipcRenderer.removeListener(channel, callback);
  },
};

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
