import crypto from 'crypto';
import { shell } from 'electron';
import SpotifyWebApi from 'spotify-web-api-node';
import keytar from 'keytar';
import type { SpotifyTrack } from '../src/lib/types';

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const REDIRECT_URI = 'vk2spotify://callback';
const SERVICE_NAME = 'vk2spotify';
const SCOPES = [
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-read',
];

let codeVerifier: string | null = null;
let api: SpotifyWebApi | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function startAuth(): void {
  if (!CLIENT_ID) {
    throw new Error('SPOTIFY_CLIENT_ID is not set');
  }

  codeVerifier = crypto.randomBytes(64).toString('base64url');

  const challenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');

  const url = new URL('https://accounts.spotify.com/authorize');
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('scope', SCOPES.join(' '));

  shell.openExternal(url.toString());
}

export async function handleCallback(code: string): Promise<void> {
  if (!codeVerifier) {
    throw new Error('Auth flow not started');
  }

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: codeVerifier,
    }),
  });

  if (!res.ok) {
    const error = await res.text();
    throw new Error(`Token exchange failed: ${error}`);
  }

  const data = await res.json();
  const { access_token, refresh_token } = data;

  await keytar.setPassword(SERVICE_NAME, 'access', access_token);
  if (refresh_token) {
    await keytar.setPassword(SERVICE_NAME, 'refresh', refresh_token);
  }

  api = new SpotifyWebApi({ accessToken: access_token });
  codeVerifier = null;
}

export async function restoreSession(): Promise<boolean> {
  const accessToken = await keytar.getPassword(SERVICE_NAME, 'access');
  if (!accessToken) return false;

  api = new SpotifyWebApi({ accessToken });

  try {
    await api.getMe();
    return true;
  } catch {
    // Token expired, try refresh
    return await refreshToken();
  }
}

async function refreshToken(): Promise<boolean> {
  const refresh = await keytar.getPassword(SERVICE_NAME, 'refresh');
  if (!refresh) return false;

  try {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: CLIENT_ID,
      }),
    });

    if (!res.ok) return false;

    const { access_token, refresh_token: newRefresh } = await res.json();
    await keytar.setPassword(SERVICE_NAME, 'access', access_token);
    if (newRefresh) {
      await keytar.setPassword(SERVICE_NAME, 'refresh', newRefresh);
    }

    api = new SpotifyWebApi({ accessToken: access_token });
    return true;
  } catch {
    return false;
  }
}

export function isConnected(): boolean {
  return api !== null;
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (e: unknown) {
      const error = e as { statusCode?: number; headers?: Record<string, string> };
      if (error.statusCode === 429) {
        const wait = parseInt(error.headers?.['retry-after'] || '1') * 1000;
        await delay(wait);
        continue;
      }
      if (error.statusCode === 401) {
        const refreshed = await refreshToken();
        if (refreshed) continue;
      }
      throw e;
    }
  }
  throw new Error('Max retries exceeded');
}

export async function searchTrack(query: string): Promise<SpotifyTrack[]> {
  if (!api) throw new Error('Not connected to Spotify');

  return withRetry(async () => {
    const res = await api!.searchTracks(query, { limit: 5 });
    return (res.body.tracks?.items || []).map((t) => ({
      uri: t.uri,
      name: t.name,
      artists: t.artists.map((a) => a.name),
      durationMs: t.duration_ms,
    }));
  });
}

export async function getExistingTracks(): Promise<Set<string>> {
  if (!api) throw new Error('Not connected to Spotify');

  const uris = new Set<string>();
  let offset = 0;

  let hasMore = true;
  while (hasMore) {
    const res = await withRetry(() =>
      api!.getMySavedTracks({ limit: 50, offset })
    );
    res.body.items.forEach((i) => uris.add(i.track.uri));

    hasMore = res.body.items.length === 50;
    offset += 50;
    if (hasMore) await delay(100);
  }

  return uris;
}

export async function createPlaylist(
  name: string,
  trackUris: string[]
): Promise<string> {
  if (!api) throw new Error('Not connected to Spotify');

  const me = await withRetry(() => api!.getMe());
  const userId = me.body.id;

  const playlist = await withRetry(() =>
    api!.createPlaylist(userId, name, {
      public: false,
      description: 'Imported from VK',
    })
  );

  for (let i = 0; i < trackUris.length; i += 100) {
    const batch = trackUris.slice(i, i + 100);
    await withRetry(() => api!.addTracksToPlaylist(playlist.body.id, batch));
    await delay(100);
  }

  return playlist.body.external_urls.spotify;
}
