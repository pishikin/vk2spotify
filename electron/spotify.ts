import crypto from 'crypto';
import https from 'https';
import { shell } from 'electron';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import SpotifyWebApi from 'spotify-web-api-node';
import keytar from 'keytar';
import type { SpotifyTrack } from '../src/lib/types';

const REDIRECT_URI = 'vk2spotify://callback';
const SERVICE_NAME = 'vk2spotify';
const STORED_SCOPE_ACCOUNT = 'scope';
const SEARCH_RATE_LIMIT_UNTIL_ACCOUNT = 'search_rate_limit_until';
const SCOPES = [
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-read',
];
const SEARCH_TIMEOUT_MS = 10000;
const PAGINATION_TIMEOUT_MS = 30000;
const REFRESH_TIMEOUT_MS = 10000;
const SEARCH_MIN_INTERVAL_MS = 5000;
const SEARCH_MAX_INTERVAL_MS = 15000;
const SEARCH_RATE_LIMIT_AUTO_WAIT_CAP_MS = 30000;
const SEARCH_LONG_RATE_LIMIT_THRESHOLD_MS = 60000;
const SPOTIFY_RATE_LIMIT_ERROR_PREFIX = 'SPOTIFY_RATE_LIMIT';

let codeVerifier: string | null = null;
let api: SpotifyWebApi | null = null;
let cachedClientId: string | null = null;
let activeSpotifyRequests = 0;
let searchQueue: Promise<void> = Promise.resolve();
let nextSearchNotBefore = 0;
let searchIntervalMs = SEARCH_MIN_INTERVAL_MS;

function debugSpotify(message: string): void {
  console.log(`[spotify] ${message}`);
}

function truncateForLog(value: string, maxLength = 120): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}...`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;

  const totalSeconds = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }

  return `${seconds}s`;
}

function getHeaderString(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return typeof value === 'string' ? value : null;
}

function parseRetryAfterMs(value: string | string[] | undefined): number | null {
  const rawValue = getHeaderString(value);
  if (!rawValue) return null;

  const numericSeconds = Number.parseInt(rawValue, 10);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return numericSeconds * 1000;
  }

  const parsedDate = Date.parse(rawValue);
  if (Number.isNaN(parsedDate)) return null;

  return Math.max(0, parsedDate - Date.now());
}

function createSpotifyRateLimitError(retryAfterMs: number | null, path: string): Error {
  const duration = retryAfterMs ? formatDuration(retryAfterMs) : 'an unknown amount of time';
  const availableAt = retryAfterMs ? new Date(Date.now() + retryAfterMs).toLocaleString() : null;
  const details =
    `Spotify rate-limited search requests for about ${duration}. Matching progress is saved. ` +
    `${availableAt ? `Try again after ${availableAt}. ` : ''}` +
    'Wait and resume later. To reduce this, keep search throughput lower or move the app to Spotify Extended Quota mode.';

  return new Error(
    `${SPOTIFY_RATE_LIMIT_ERROR_PREFIX}|${retryAfterMs ?? 0}|${truncateForLog(path, 200)}|${details}`
  );
}

async function waitForSearchSlot(): Promise<void> {
  const waitMs = Math.max(0, nextSearchNotBefore - Date.now());
  if (waitMs > 0) {
    debugSpotify(`search:queue waitingMs=${waitMs} intervalMs=${searchIntervalMs}`);
    await delay(waitMs);
  }

  nextSearchNotBefore = Date.now() + searchIntervalMs;
}

async function runInSearchQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = async () => {
    await waitForSearchSlot();
    return await task();
  };

  const result = searchQueue.then(run, run);
  searchQueue = result.then(
    () => undefined,
    () => undefined
  );

  return result;
}

async function readSearchRateLimitUntil(): Promise<number | null> {
  const value = await keytar.getPassword(SERVICE_NAME, SEARCH_RATE_LIMIT_UNTIL_ACCOUNT);
  if (!value) return null;

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function writeSearchRateLimitUntil(untilMs: number | null): Promise<void> {
  if (!untilMs || untilMs <= Date.now()) {
    await keytar.deletePassword(SERVICE_NAME, SEARCH_RATE_LIMIT_UNTIL_ACCOUNT);
    return;
  }

  await keytar.setPassword(SERVICE_NAME, SEARCH_RATE_LIMIT_UNTIL_ACCOUNT, String(untilMs));
}

async function ensureSearchAllowed(): Promise<void> {
  const limitedUntil = await readSearchRateLimitUntil();
  if (!limitedUntil) return;

  const retryAfterMs = limitedUntil - Date.now();
  if (retryAfterMs <= 0) {
    await writeSearchRateLimitUntil(null);
    return;
  }

  debugSpotify(`search:blocked by stored cooldown remainingMs=${retryAfterMs}`);
  throw createSpotifyRateLimitError(retryAfterMs, '/v1/search');
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function withTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);

    promise
      .then((value) => {
        clearTimeout(timeoutId);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timeoutId);
        reject(error);
      });
  });
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function unquoteEnvValue(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseEnvFile(filePath: string): Record<string, string> {
  const content = readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
  const env: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/g)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separatorIndex = line.indexOf('=');
    if (separatorIndex <= 0) continue;

    const key = line.slice(0, separatorIndex).trim();
    const rawValue = line.slice(separatorIndex + 1);
    env[key] = unquoteEnvValue(rawValue);
  }

  return env;
}

function getClientId(): string {
  if (cachedClientId) return cachedClientId;

  const fromProcess =
    process.env.MAIN_VITE_SPOTIFY_CLIENT_ID ||
    process.env.SPOTIFY_CLIENT_ID ||
    '';

  if (fromProcess) {
    cachedClientId = fromProcess.trim();
    return cachedClientId;
  }

  const envFilePaths = [join(process.cwd(), '.env.local'), join(process.cwd(), '.env')];

  for (const envFilePath of envFilePaths) {
    if (!existsSync(envFilePath)) continue;

    try {
      const env = parseEnvFile(envFilePath);
      const value = env.MAIN_VITE_SPOTIFY_CLIENT_ID || env.SPOTIFY_CLIENT_ID || '';

      if (!value) continue;

      cachedClientId = value.trim();
      process.env.MAIN_VITE_SPOTIFY_CLIENT_ID =
        process.env.MAIN_VITE_SPOTIFY_CLIENT_ID || cachedClientId;
      process.env.SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || cachedClientId;
      return cachedClientId;
    } catch {
      // Ignore invalid env file and continue fallback chain.
    }
  }

  return '';
}

function normalizeScopeSet(scopeString: string | null | undefined): Set<string> {
  if (!scopeString) return new Set();
  return new Set(
    scopeString
      .split(/\s+/)
      .map((scope) => scope.trim())
      .filter(Boolean)
  );
}

function hasRequiredScopes(scopeString: string | null | undefined): boolean {
  const granted = normalizeScopeSet(scopeString);
  return SCOPES.every((scope) => granted.has(scope));
}

function describeSpotifyForbidden(action: string, scopeString?: string | null): Error {
  const granted = normalizeScopeSet(scopeString);
  const missingScopes = SCOPES.filter((scope) => !granted.has(scope));

  if (missingScopes.length > 0) {
    return new Error(
      `Spotify returned 403 Forbidden while ${action}. The current token is missing required scopes: ${missingScopes.join(
        ', '
      )}. Reconnect Spotify to grant playlist and library permissions again.`
    );
  }

  return new Error(
    `Spotify returned 403 Forbidden while ${action}. The most likely causes are: your Spotify account is not allowlisted for this app in Spotify Developer Dashboard while the app is in development mode, or the app owner account does not meet Spotify development-mode requirements. In Dashboard open your app -> Settings -> Users Management / Users and Access and add the Spotify account you're using, then reconnect Spotify in the app. Rare alternative: the account may already be near Spotify's playlist limit.`
  );
}

export function startAuth(): void {
  const clientId = getClientId();

  if (!clientId) {
    throw new Error(
      'Spotify Client ID is not set. Add MAIN_VITE_SPOTIFY_CLIENT_ID (or SPOTIFY_CLIENT_ID) to .env.local and restart npm run dev.'
    );
  }

  codeVerifier = crypto.randomBytes(64).toString('base64url');

  const challenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');

  const url = new URL('https://accounts.spotify.com/authorize');
  url.searchParams.set('client_id', clientId);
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

  const clientId = getClientId();
  if (!clientId) {
    throw new Error(
      'Spotify Client ID is not set. Add MAIN_VITE_SPOTIFY_CLIENT_ID (or SPOTIFY_CLIENT_ID) to .env.local and restart npm run dev.'
    );
  }

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: codeVerifier,
    }),
  });

  if (!res.ok) {
    const error = await res.text();
    throw new Error(`Token exchange failed: ${error}`);
  }

  const data = await res.json();
  const { access_token, refresh_token, scope } = data;
  const grantedScope =
    typeof scope === 'string' && scope.trim() ? scope.trim() : SCOPES.join(' ');

  if (!hasRequiredScopes(grantedScope)) {
    throw new Error(
      `Spotify authorization succeeded but returned insufficient scopes: ${grantedScope}. Required scopes: ${SCOPES.join(
        ', '
      )}. Remove app access in Spotify account settings and reconnect.`
    );
  }

  await keytar.setPassword(SERVICE_NAME, 'access', access_token);
  if (refresh_token) {
    await keytar.setPassword(SERVICE_NAME, 'refresh', refresh_token);
  }
  await keytar.setPassword(
    SERVICE_NAME,
    STORED_SCOPE_ACCOUNT,
    grantedScope
  );

  console.log(`[spotify] granted scopes: ${grantedScope}`);

  api = new SpotifyWebApi({ accessToken: access_token });
  codeVerifier = null;
}

export async function restoreSession(): Promise<boolean> {
  debugSpotify('restoreSession:start');
  const accessToken = await keytar.getPassword(SERVICE_NAME, 'access');
  if (!accessToken) {
    debugSpotify('restoreSession:no access token in keychain');
    return false;
  }

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    debugSpotify('restoreSession:stored scope is missing required permissions');
    return false;
  }

  api = new SpotifyWebApi({ accessToken });

  try {
    await api.getMe();
    debugSpotify('restoreSession:success using saved access token');
    return true;
  } catch {
    // Token expired, try refresh
    debugSpotify('restoreSession:access token invalid, attempting refresh');
    return await refreshToken();
  }
}

async function refreshToken(): Promise<boolean> {
  debugSpotify('refreshToken:start');
  const refresh = await keytar.getPassword(SERVICE_NAME, 'refresh');
  if (!refresh) {
    debugSpotify('refreshToken:no refresh token in keychain');
    return false;
  }
  const clientId = getClientId();
  if (!clientId) {
    debugSpotify('refreshToken:no client id configured');
    return false;
  }

  try {
    const res = await withTimeout(
      fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refresh,
          client_id: clientId,
        }),
      }),
      REFRESH_TIMEOUT_MS,
      'Spotify token refresh timed out'
    );

    if (!res.ok) {
      debugSpotify(`refreshToken:failed status=${res.status}`);
      return false;
    }

    const { access_token, refresh_token: newRefresh } = await res.json();
    await keytar.setPassword(SERVICE_NAME, 'access', access_token);
    if (newRefresh) {
      await keytar.setPassword(SERVICE_NAME, 'refresh', newRefresh);
    }

    api = new SpotifyWebApi({ accessToken: access_token });
    debugSpotify('refreshToken:success');
    return true;
  } catch {
    debugSpotify('refreshToken:request failed');
    return false;
  }
}

export function isConnected(): boolean {
  return api !== null;
}

export async function verifyConnection(): Promise<boolean> {
  debugSpotify('verifyConnection:start');
  if (!api) return false;

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    debugSpotify('verifyConnection:stored scope is invalid');
    return false;
  }

  try {
    await withRetry(() => api!.getMe());
    debugSpotify('verifyConnection:success');
    return true;
  } catch {
    debugSpotify('verifyConnection:failed');
    return false;
  }
}

async function withRetry<T>(
  fn: () => Promise<T>,
  timeoutMs = PAGINATION_TIMEOUT_MS
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const operation = fn();
      if (!isPromiseLike<T>(operation)) {
        throw new Error(
          'Spotify API method did not return a promise. Check the library method signature before wrapping it with withRetry().'
        );
      }

      return await withTimeout(
        operation,
        timeoutMs,
        'Spotify API request timed out'
      );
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

interface SpotifySearchResponse {
  tracks?: {
    items: Array<{
      uri: string;
      name: string;
      artists: Array<{ name: string }>;
      duration_ms: number;
    }>;
  };
}

interface SpotifyPlaylistResponse {
  id: string;
  external_urls: {
    spotify: string;
  };
}

interface SpotifySnapshotResponse {
  snapshot_id: string;
}

type SpotifyHttpResult = {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

type SpotifyHttpError = Error & {
  statusCode?: number;
  body?: string;
  retryAfterMs?: number;
};

function createHardTimeout(timeoutMs: number, onTimeout: () => void): NodeJS.Timeout {
  return setTimeout(onTimeout, timeoutMs);
}

/**
 * Make an HTTPS GET request using Node.js native `https` module
 * (bypasses Chromium's network stack which has SSL issues in Electron).
 */
function httpsGet(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<SpotifyHttpResult> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    activeSpotifyRequests += 1;
    debugSpotify(
      `http:get:start active=${activeSpotifyRequests} timeoutMs=${timeoutMs} url=${truncateForLog(url)}`
    );
    let settled = false;
    let req: ReturnType<typeof https.get> | null = null;

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimeout);
      activeSpotifyRequests = Math.max(0, activeSpotifyRequests - 1);
      callback();
    };

    const fail = (error: Error) => {
      debugSpotify(
        `http:get:error active=${Math.max(0, activeSpotifyRequests - 1)} durationMs=${Date.now() - startedAt} message=${truncateForLog(
          error.message
        )}`
      );
      finish(() => reject(error));
    };

    const hardTimeout = createHardTimeout(timeoutMs, () => {
      if (req) {
        req.destroy(new Error('Spotify search request timed out'));
      }
      fail(new Error('Spotify search request timed out'));
    });

    req = https.get(url, { headers }, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      res.on('error', (error) => fail(error));
      res.on('end', () => {
        finish(() =>
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: (res.headers ?? {}) as Record<string, string | string[] | undefined>,
            body: data,
          })
        );
        debugSpotify(
          `http:get:done active=${activeSpotifyRequests} durationMs=${Date.now() - startedAt} status=${res.statusCode ?? 0}`
        );
      });
    });

    req.on('error', (error) => fail(error));
    req.setTimeout(timeoutMs, () => {
      if (req) {
        req.destroy(new Error('Spotify search request timed out'));
      }
      fail(new Error('Spotify search request timed out'));
    });
  });
}

function httpsJsonRequest(
  method: 'POST' | 'PUT',
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<SpotifyHttpResult> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    activeSpotifyRequests += 1;
    debugSpotify(
      `http:${method.toLowerCase()}:start active=${activeSpotifyRequests} timeoutMs=${timeoutMs} url=${truncateForLog(url)}`
    );
    let settled = false;
    const payload = JSON.stringify(body);
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimeout);
      activeSpotifyRequests = Math.max(0, activeSpotifyRequests - 1);
      callback();
    };

    const fail = (error: Error) => {
      debugSpotify(
        `http:${method.toLowerCase()}:error active=${Math.max(
          0,
          activeSpotifyRequests - 1
        )} durationMs=${Date.now() - startedAt} message=${truncateForLog(error.message)}`
      );
      finish(() => reject(error));
    };

    const request = https.request(
      url,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload).toString(),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on('error', (error) => fail(error));
        res.on('end', () => {
          finish(() =>
            resolve({
            statusCode: res.statusCode ?? 0,
            headers: (res.headers ?? {}) as Record<string, string | string[] | undefined>,
            body: data,
          })
        );
          debugSpotify(
            `http:${method.toLowerCase()}:done active=${activeSpotifyRequests} durationMs=${Date.now() - startedAt} status=${res.statusCode ?? 0}`
          );
        });
      }
    );

    const hardTimeout = createHardTimeout(timeoutMs, () => {
      request.destroy(new Error(`Spotify ${method} request timed out`));
      fail(new Error(`Spotify ${method} request timed out`));
    });

    request.on('error', (error) => fail(error));
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`Spotify ${method} request timed out`));
      fail(new Error(`Spotify ${method} request timed out`));
    });
    request.write(payload);
    request.end();
  });
}

function createSpotifyHttpError(response: SpotifyHttpResult): SpotifyHttpError {
  const error = new Error(`Spotify API request failed: ${response.statusCode}`) as SpotifyHttpError;
  error.statusCode = response.statusCode;
  error.body = response.body;
  return error;
}

async function spotifyGetJson<T>(path: string, timeoutMs: number): Promise<T> {
  if (!api) throw new Error('Not connected to Spotify');

  for (let attempt = 0; attempt < 3; attempt++) {
    debugSpotify(`spotifyGetJson:attempt=${attempt + 1} path=${truncateForLog(path)}`);
    const token = api.getAccessToken();
    const response = await httpsGet(
      `https://api.spotify.com${path}`,
      { Authorization: `Bearer ${token}` },
      timeoutMs
    );

    if (response.statusCode === 429) {
      const retryAfterMs = parseRetryAfterMs(response.headers['retry-after']);
      const waitMs = retryAfterMs ?? 1000 * (attempt + 1);

      debugSpotify(
        `spotifyGetJson:rate-limited waitMs=${waitMs} rawRetryAfter=${getHeaderString(
          response.headers['retry-after']
        ) ?? 'n/a'} path=${truncateForLog(path)}`
      );

      if (path.startsWith('/v1/search')) {
        searchIntervalMs = Math.min(
          SEARCH_MAX_INTERVAL_MS,
          Math.max(searchIntervalMs * 2, SEARCH_MIN_INTERVAL_MS)
        );
        nextSearchNotBefore = Math.max(nextSearchNotBefore, Date.now() + Math.min(waitMs, SEARCH_RATE_LIMIT_AUTO_WAIT_CAP_MS));

        if (waitMs > SEARCH_LONG_RATE_LIMIT_THRESHOLD_MS) {
          await writeSearchRateLimitUntil(Date.now() + waitMs);
          throw createSpotifyRateLimitError(waitMs, path);
        }
      }

      await delay(Math.min(waitMs, SEARCH_RATE_LIMIT_AUTO_WAIT_CAP_MS));
      continue;
    }

    if (response.statusCode === 401) {
      debugSpotify(`spotifyGetJson:401 refreshing token path=${truncateForLog(path)}`);
      const refreshed = await refreshToken();
      if (refreshed) {
        api.setAccessToken((await keytar.getPassword(SERVICE_NAME, 'access')) || '');
        continue;
      }
      throw new Error('Spotify auth expired and refresh failed');
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw createSpotifyHttpError(response);
    }

    if (path.startsWith('/v1/search')) {
      searchIntervalMs = Math.max(SEARCH_MIN_INTERVAL_MS, searchIntervalMs - 50);
      await writeSearchRateLimitUntil(null);
    }

    return JSON.parse(response.body) as T;
  }

  throw new Error('Spotify API request failed after max retries');
}

async function spotifyJsonRequest<T>(
  method: 'POST' | 'PUT',
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<T> {
  if (!api) throw new Error('Not connected to Spotify');

  for (let attempt = 0; attempt < 3; attempt++) {
    debugSpotify(
      `spotifyJsonRequest:${method}:attempt=${attempt + 1} path=${truncateForLog(path)}`
    );
    const token = api.getAccessToken();
    const response = await httpsJsonRequest(
      method,
      `https://api.spotify.com${path}`,
      { Authorization: `Bearer ${token}` },
      body,
      timeoutMs
    );

    if (response.statusCode === 429) {
      const waitMs = parseInt(response.headers['retry-after'] || '1', 10) * 1000;
      debugSpotify(
        `spotifyJsonRequest:${method}:rate-limited waitMs=${waitMs} path=${truncateForLog(path)}`
      );
      await delay(waitMs);
      continue;
    }

    if (response.statusCode === 401) {
      debugSpotify(`spotifyJsonRequest:${method}:401 refreshing token path=${truncateForLog(path)}`);
      const refreshed = await refreshToken();
      if (refreshed) {
        api.setAccessToken((await keytar.getPassword(SERVICE_NAME, 'access')) || '');
        continue;
      }
      throw new Error('Spotify auth expired and refresh failed');
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw createSpotifyHttpError(response);
    }

    if (!response.body) {
      return {} as T;
    }

    return JSON.parse(response.body) as T;
  }

  throw new Error('Spotify API request failed after max retries');
}

export async function searchTrack(query: string): Promise<SpotifyTrack[]> {
  await ensureSearchAllowed();

  return await runInSearchQueue(async () => {
    const startedAt = Date.now();
    debugSpotify(
      `search:start query="${truncateForLog(query)}" intervalMs=${searchIntervalMs}`
    );

    const params = new URLSearchParams({
      q: query,
      type: 'track',
      limit: '5',
    });
    const data = await spotifyGetJson<SpotifySearchResponse>(
      `/v1/search?${params.toString()}`,
      SEARCH_TIMEOUT_MS
    );
    const tracks = (data.tracks?.items || []).map((t) => ({
      uri: t.uri,
      name: t.name,
      artists: t.artists.map((a) => a.name),
      durationMs: t.duration_ms,
    }));

    debugSpotify(
      `search:done durationMs=${Date.now() - startedAt} results=${tracks.length} intervalMs=${searchIntervalMs} query="${truncateForLog(
        query
      )}"`
    );

    return tracks;
  });
}

export async function getExistingTracks(
  onProgress?: (loaded: number) => void
): Promise<Set<string>> {
  if (!api) throw new Error('Not connected to Spotify');

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    throw describeSpotifyForbidden('loading your Spotify library', storedScope);
  }

  const uris = new Set<string>();
  let offset = 0;

  let hasMore = true;
  while (hasMore) {
    try {
      const res = await withRetry(
        () => api!.getMySavedTracks({ limit: 50, offset }),
        PAGINATION_TIMEOUT_MS
      );
      res.body.items.forEach((i) => uris.add(i.track.uri));
      hasMore = res.body.items.length === 50;
    } catch (error) {
      const spotifyError = error as { statusCode?: number };
      if (spotifyError.statusCode === 403) {
        throw describeSpotifyForbidden('loading your Spotify library', storedScope);
      }

      // Skip failed page and continue — partial duplicate checking is better than none
      hasMore = offset === 0 ? false : true;
      if (offset === 0) break; // If the very first page fails, stop entirely
    }

    offset += 50;
    onProgress?.(uris.size);
    if (hasMore) await delay(100);
  }

  return uris;
}

export async function checkSavedTrackIds(trackIds: string[]): Promise<string[]> {
  if (!api) throw new Error('Not connected to Spotify');

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    throw describeSpotifyForbidden('checking your Spotify library for duplicates', storedScope);
  }

  const uniqueIds = Array.from(new Set(trackIds.filter(Boolean)));
  const savedIds: string[] = [];

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const batch = uniqueIds.slice(i, i + 50);
    const params = new URLSearchParams({ ids: batch.join(',') });

    try {
      const result = await spotifyGetJson<boolean[]>(
        `/v1/me/tracks/contains?${params.toString()}`,
        PAGINATION_TIMEOUT_MS
      );

      result.forEach((isSaved, index) => {
        if (isSaved) {
          savedIds.push(batch[index]);
        }
      });

      await delay(50);
    } catch (error) {
      const spotifyError = error as SpotifyHttpError;
      if (spotifyError.statusCode === 403) {
        throw describeSpotifyForbidden('checking your Spotify library for duplicates', storedScope);
      }
      throw error;
    }
  }

  return savedIds;
}

export async function createPlaylist(
  name: string,
  trackUris: string[]
): Promise<string> {
  if (!api) throw new Error('Not connected to Spotify');

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    throw describeSpotifyForbidden('creating a Spotify playlist', storedScope);
  }

  let playlist: SpotifyPlaylistResponse;
  try {
    playlist = await spotifyJsonRequest<SpotifyPlaylistResponse>(
      'POST',
      '/v1/me/playlists',
      {
        name,
        public: false,
        description: 'Imported from VK',
      },
      PAGINATION_TIMEOUT_MS
    );
  } catch (error) {
    const spotifyError = error as { statusCode?: number };
    if (spotifyError.statusCode === 403) {
      throw describeSpotifyForbidden('creating a Spotify playlist', storedScope);
    }
    throw error;
  }

  for (let i = 0; i < trackUris.length; i += 100) {
    const batch = trackUris.slice(i, i + 100);
    try {
      await spotifyJsonRequest<SpotifySnapshotResponse>(
        'POST',
        `/v1/playlists/${playlist.id}/items`,
        { uris: batch },
        PAGINATION_TIMEOUT_MS
      );
      await delay(100);
    } catch (error) {
      const spotifyError = error as { statusCode?: number };
      if (spotifyError.statusCode === 403) {
        throw describeSpotifyForbidden('adding tracks to the created Spotify playlist', storedScope);
      }
      throw error;
    }
  }

  return playlist.external_urls.spotify;
}
