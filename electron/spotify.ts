import crypto from 'crypto';
import https from 'https';
import { shell } from 'electron';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import SpotifyWebApi from 'spotify-web-api-node';
import keytar from 'keytar';
import {
  createSerializedAppError,
  parseSerializedAppError,
} from '../src/lib/app-error';
import type { SpotifyTrack } from '../src/lib/types';

const REDIRECT_URI = 'vk2spotify://callback';
const SERVICE_NAME = 'vk2spotify';
const STORED_SCOPE_ACCOUNT = 'scope';
const SEARCH_RATE_LIMIT_UNTIL_ACCOUNT = 'search_rate_limit_until';
const SCOPES = ['playlist-modify-public', 'playlist-modify-private', 'user-library-read'];
const SEARCH_TIMEOUT_MS = 10000;
const PAGINATION_TIMEOUT_MS = 30000;
const REFRESH_TIMEOUT_MS = 10000;
const SEARCH_MIN_INTERVAL_MS = 5000;
const SEARCH_MAX_INTERVAL_MS = 15000;
const SEARCH_RATE_LIMIT_AUTO_WAIT_CAP_MS = 30000;
const SEARCH_LONG_RATE_LIMIT_THRESHOLD_MS = 60000;
const SPOTIFY_DEBUG_ENABLED =
  process.env.NODE_ENV === 'development' || process.env.VK2SPOTIFY_DEBUG === '1';

let codeVerifier: string | null = null;
let api: SpotifyWebApi | null = null;
let cachedClientId: string | null = null;
let activeSpotifyRequests = 0;
let searchQueue: Promise<void> = Promise.resolve();
let nextSearchNotBefore = 0;
let searchIntervalMs = SEARCH_MIN_INTERVAL_MS;

type PlaylistProgressPayload = {
  stage: 'creating_playlist' | 'adding_items' | 'done';
  playlistId: string | null;
  playlistUrl: string | null;
  totalBatches: number;
  completedBatchIndexes: number[];
  currentBatchIndex: number | null;
};

type CreatePlaylistDetailedRequest = {
  name: string;
  uris: string[];
  existingPlaylistId?: string | null;
  existingPlaylistUrl?: string | null;
  completedBatchIndexes?: number[];
};

type CreatePlaylistDetailedResult = {
  playlistId: string;
  playlistUrl: string;
  totalBatches: number;
  completedBatchIndexes: number[];
};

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

interface SpotifySearchResponse {
  tracks?: {
    items: Array<{
      id: string;
      uri: string;
      name: string;
      artists: Array<{ name: string }>;
      duration_ms: number;
      explicit?: boolean;
      album?: {
        name?: string;
      };
    }>;
  };
}

interface SpotifyPlaylistResponse {
  id: string;
  external_urls: {
    spotify: string;
  };
}

function debugSpotify(message: string): void {
  if (!SPOTIFY_DEBUG_ENABLED) {
    return;
  }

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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function createSpotifyAuthError(message: string, recoverable = true): Error {
  return createSerializedAppError({
    code: 'SPOTIFY_AUTH',
    message,
    recoverable,
    stage: 'spotify',
    stepHint: 'spotify_auth',
  });
}

function createSpotifyTimeoutError(
  message: string,
  stage: 'spotify' | 'matching' | 'duplicates' | 'transfer',
  stepHint: 'spotify_auth' | 'matching' | 'transfer',
  path?: string
): Error {
  return createSerializedAppError({
    code: 'SPOTIFY_TIMEOUT',
    message,
    recoverable: true,
    stage,
    stepHint,
    path,
  });
}

function createSpotifyRequestError(
  message: string,
  stage: 'spotify' | 'matching' | 'duplicates' | 'transfer',
  stepHint: 'spotify_auth' | 'matching' | 'transfer',
  path?: string,
  details?: string
): Error {
  return createSerializedAppError({
    code: 'SPOTIFY_REQUEST',
    message,
    recoverable: true,
    stage,
    stepHint,
    path,
    details,
  });
}

function createSpotifyRateLimitError(retryAfterMs: number | null, path: string): Error {
  const duration = retryAfterMs ? formatDuration(retryAfterMs) : 'an unknown amount of time';
  const untilTs = retryAfterMs ? Date.now() + retryAfterMs : undefined;
  const availableAt = untilTs ? new Date(untilTs).toLocaleString() : null;
  const message =
    `Spotify rate-limited search requests for about ${duration}. Matching progress is saved. Resume later.` +
    (availableAt ? ` Try again after ${availableAt}.` : '');

  return createSerializedAppError({
    code: 'SPOTIFY_RATE_LIMIT',
    message,
    recoverable: true,
    retryAfterMs: retryAfterMs ?? undefined,
    untilTs,
    path,
    stage: 'matching',
    stepHint: 'matching',
  });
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

function describeSpotifyForbidden(params: {
  action: string;
  stage: 'spotify' | 'duplicates' | 'transfer' | 'matching';
  stepHint: 'spotify_auth' | 'matching' | 'transfer';
  scopeString?: string | null;
}): Error {
  const granted = normalizeScopeSet(params.scopeString);
  const missingScopes = SCOPES.filter((scope) => !granted.has(scope));

  if (missingScopes.length > 0) {
    return createSerializedAppError({
      code: 'SPOTIFY_FORBIDDEN',
      message:
        `Spotify returned 403 Forbidden while ${params.action}. ` +
        `The current token is missing required scopes: ${missingScopes.join(', ')}. ` +
        'Reconnect Spotify to grant playlist and library permissions again.',
      recoverable: true,
      stage: params.stage,
      stepHint: params.stepHint,
    });
  }

  return createSerializedAppError({
    code: 'SPOTIFY_FORBIDDEN',
    message:
      `Spotify returned 403 Forbidden while ${params.action}. ` +
      'If the Spotify app is still in development mode, make sure the current account is allowlisted in Spotify Dashboard and reconnect Spotify.',
    recoverable: true,
    stage: params.stage,
    stepHint: params.stepHint,
  });
}

function throwIfSerialized(error: unknown): void {
  if (parseSerializedAppError(error)) {
    throw (error instanceof Error ? error : new Error(String(error)));
  }
}

function isTimeoutLikeError(error: unknown): boolean {
  return error instanceof Error && /timed out/i.test(error.message);
}

function createHardTimeout(timeoutMs: number, onTimeout: () => void): NodeJS.Timeout {
  return setTimeout(onTimeout, timeoutMs);
}

function getClientId(): string {
  if (cachedClientId) return cachedClientId;

  const fromProcess = process.env.MAIN_VITE_SPOTIFY_CLIENT_ID || process.env.SPOTIFY_CLIENT_ID || '';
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

function getRequiredClientId(): string {
  const clientId = getClientId();
  if (!clientId) {
    throw createSpotifyAuthError(
      'Spotify Client ID is not set. Add MAIN_VITE_SPOTIFY_CLIENT_ID (or SPOTIFY_CLIENT_ID) to .env.local and restart the app.',
      false
    );
  }

  return clientId;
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
    return task();
  };

  const result = searchQueue.then(run, run);
  searchQueue = result.then(
    () => undefined,
    () => undefined
  );

  return result;
}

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
    let request: ReturnType<typeof https.get> | null = null;

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimeout);
      activeSpotifyRequests = Math.max(0, activeSpotifyRequests - 1);
      callback();
    };

    const fail = (error: Error) => {
      debugSpotify(
        `http:get:error active=${Math.max(0, activeSpotifyRequests - 1)} durationMs=${Date.now() - startedAt} message=${truncateForLog(error.message)}`
      );
      finish(() => reject(error));
    };

    const hardTimeout = createHardTimeout(timeoutMs, () => {
      if (request) {
        request.destroy(new Error('Spotify search request timed out'));
      }
      fail(new Error('Spotify search request timed out'));
    });

    request = https.get(url, { headers }, (response) => {
      let data = '';

      response.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      response.on('error', (error) => fail(error));
      response.on('end', () => {
        finish(() =>
          resolve({
            statusCode: response.statusCode ?? 0,
            headers: (response.headers ?? {}) as Record<string, string | string[] | undefined>,
            body: data,
          })
        );
        debugSpotify(
          `http:get:done active=${activeSpotifyRequests} durationMs=${Date.now() - startedAt} status=${response.statusCode ?? 0}`
        );
      });
    });

    request.on('error', (error) => fail(error));
    request.setTimeout(timeoutMs, () => {
      if (request) {
        request.destroy(new Error('Spotify search request timed out'));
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

    const payload = JSON.stringify(body);
    let settled = false;

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimeout);
      activeSpotifyRequests = Math.max(0, activeSpotifyRequests - 1);
      callback();
    };

    const fail = (error: Error) => {
      debugSpotify(
        `http:${method.toLowerCase()}:error active=${Math.max(0, activeSpotifyRequests - 1)} durationMs=${Date.now() - startedAt} message=${truncateForLog(error.message)}`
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
      (response) => {
        let data = '';

        response.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });
        response.on('error', (error) => fail(error));
        response.on('end', () => {
          finish(() =>
            resolve({
              statusCode: response.statusCode ?? 0,
              headers: (response.headers ?? {}) as Record<string, string | string[] | undefined>,
              body: data,
            })
          );
          debugSpotify(
            `http:${method.toLowerCase()}:done active=${activeSpotifyRequests} durationMs=${Date.now() - startedAt} status=${response.statusCode ?? 0}`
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
  error.retryAfterMs = parseRetryAfterMs(response.headers['retry-after']);
  return error;
}

async function spotifyGetJson<T>(path: string, timeoutMs: number): Promise<T> {
  if (!api) {
    throw createSpotifyAuthError('Spotify session is not connected. Connect Spotify and try again.');
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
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
        `spotifyGetJson:rate-limited waitMs=${waitMs} rawRetryAfter=${getHeaderString(response.headers['retry-after']) ?? 'n/a'} path=${truncateForLog(path)}`
      );

      if (path.startsWith('/v1/search')) {
        searchIntervalMs = Math.min(
          SEARCH_MAX_INTERVAL_MS,
          Math.max(searchIntervalMs * 2, SEARCH_MIN_INTERVAL_MS)
        );
        nextSearchNotBefore = Math.max(
          nextSearchNotBefore,
          Date.now() + Math.min(waitMs, SEARCH_RATE_LIMIT_AUTO_WAIT_CAP_MS)
        );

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

      throw createSpotifyAuthError(
        'Spotify session expired and refresh failed. Reconnect Spotify and try again.'
      );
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

  throw createSpotifyRequestError(
    'Spotify API request failed after multiple attempts.',
    'spotify',
    'spotify_auth',
    path
  );
}

async function spotifyJsonRequest<T>(
  method: 'POST' | 'PUT',
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<T> {
  if (!api) {
    throw createSpotifyAuthError('Spotify session is not connected. Connect Spotify and try again.');
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    debugSpotify(`spotifyJsonRequest:${method}:attempt=${attempt + 1} path=${truncateForLog(path)}`);
    const token = api.getAccessToken();
    const response = await httpsJsonRequest(
      method,
      `https://api.spotify.com${path}`,
      { Authorization: `Bearer ${token}` },
      body,
      timeoutMs
    );

    if (response.statusCode === 429) {
      const waitMs = parseRetryAfterMs(response.headers['retry-after']) ?? 1000;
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

      throw createSpotifyAuthError(
        'Spotify session expired and refresh failed. Reconnect Spotify and try again.'
      );
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw createSpotifyHttpError(response);
    }

    if (!response.body) {
      return {} as T;
    }

    return JSON.parse(response.body) as T;
  }

  throw createSpotifyRequestError(
    'Spotify API request failed after multiple attempts.',
    'transfer',
    'transfer',
    path
  );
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
    const response = await withTimeout(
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

    if (!response.ok) {
      debugSpotify(`refreshToken:failed status=${response.status}`);
      return false;
    }

    const { access_token, refresh_token: newRefresh } = await response.json();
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

async function withRetry<T>(
  fn: () => Promise<T>,
  timeoutMs = PAGINATION_TIMEOUT_MS
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const operation = fn();
      if (!isPromiseLike<T>(operation)) {
        throw new Error('Spotify API method did not return a promise.');
      }

      return await withTimeout(operation, timeoutMs, 'Spotify API request timed out');
    } catch (error) {
      const spotifyError = error as { statusCode?: number; headers?: Record<string, string> };
      if (spotifyError.statusCode === 429) {
        const wait = Number.parseInt(spotifyError.headers?.['retry-after'] || '1', 10) * 1000;
        await delay(wait);
        continue;
      }

      if (spotifyError.statusCode === 401) {
        const refreshed = await refreshToken();
        if (refreshed) continue;
      }

      throw error;
    }
  }

  throw new Error('Max retries exceeded');
}

function buildPlaylistUrl(playlistId: string, externalUrl?: string | null): string {
  return externalUrl || `https://open.spotify.com/playlist/${playlistId}`;
}

function extractTrackIdFromUri(uri: string): string | null {
  const parts = uri.split(':');
  const id = parts.at(-1)?.trim();
  return id || null;
}

export function startAuth(): void {
  const clientId = getRequiredClientId();
  codeVerifier = crypto.randomBytes(64).toString('base64url');

  const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const url = new URL('https://accounts.spotify.com/authorize');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('scope', SCOPES.join(' '));

  void shell.openExternal(url.toString());
}

export async function handleCallback(code: string): Promise<void> {
  if (!codeVerifier) {
    throw createSpotifyAuthError('Spotify authorization flow was not started.');
  }

  const clientId = getRequiredClientId();

  let response: Response;
  try {
    response = await withTimeout(
      fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          client_id: clientId,
          code_verifier: codeVerifier,
        }),
      }),
      REFRESH_TIMEOUT_MS,
      'Spotify token exchange timed out'
    );
  } catch (error) {
    throw createSpotifyTimeoutError(
      `Spotify token exchange timed out: ${(error as Error).message}`,
      'spotify',
      'spotify_auth'
    );
  }

  if (!response.ok) {
    const responseText = await response.text();
    throw createSpotifyRequestError(
      `Spotify token exchange failed: ${responseText}`,
      'spotify',
      'spotify_auth'
    );
  }

  const data = await response.json();
  const { access_token, refresh_token, scope } = data;
  const grantedScope =
    typeof scope === 'string' && scope.trim() ? scope.trim() : SCOPES.join(' ');

  if (!hasRequiredScopes(grantedScope)) {
    throw createSpotifyAuthError(
      `Spotify authorization succeeded but returned insufficient scopes: ${grantedScope}. Required scopes: ${SCOPES.join(', ')}. Remove app access in Spotify account settings and reconnect.`
    );
  }

  await keytar.setPassword(SERVICE_NAME, 'access', access_token);
  if (refresh_token) {
    await keytar.setPassword(SERVICE_NAME, 'refresh', refresh_token);
  }
  await keytar.setPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT, grantedScope);

  debugSpotify(`granted scopes: ${grantedScope}`);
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
    debugSpotify('restoreSession:access token invalid, attempting refresh');
    return refreshToken();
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

export async function searchTrack(query: string): Promise<SpotifyTrack[]> {
  await ensureSearchAllowed();

  return runInSearchQueue(async () => {
    const startedAt = Date.now();
    debugSpotify(`search:start query="${truncateForLog(query)}" intervalMs=${searchIntervalMs}`);

    try {
      const params = new URLSearchParams({
        q: query,
        type: 'track',
        limit: '10',
      });

      const data = await spotifyGetJson<SpotifySearchResponse>(
        `/v1/search?${params.toString()}`,
        SEARCH_TIMEOUT_MS
      );

      const tracks = (data.tracks?.items || []).map((track) => ({
        id: track.id,
        uri: track.uri,
        name: track.name,
        artists: track.artists.map((artist) => artist.name),
        durationMs: track.duration_ms,
        albumName: track.album?.name,
        explicit: track.explicit,
      }));

      debugSpotify(
        `search:done durationMs=${Date.now() - startedAt} results=${tracks.length} intervalMs=${searchIntervalMs} query="${truncateForLog(query)}"`
      );

      return tracks;
    } catch (error) {
      if ((error as SpotifyHttpError).statusCode === 403) {
        throw describeSpotifyForbidden({
          action: 'searching Spotify tracks',
          stage: 'matching',
          stepHint: 'matching',
        });
      }

      throwIfSerialized(error);

      if (isTimeoutLikeError(error)) {
        throw createSpotifyTimeoutError(
          `Spotify search timed out while matching "${query}".`,
          'matching',
          'matching',
          '/v1/search'
        );
      }

      throw createSpotifyRequestError(
        `Spotify search failed for "${query}": ${(error as Error).message}`,
        'matching',
        'matching',
        '/v1/search'
      );
    }
  });
}

export async function checkSavedTrackUris(trackUris: string[]): Promise<string[]> {
  if (!api) {
    throw createSpotifyAuthError('Spotify session is not connected. Connect Spotify and try again.');
  }

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    throw describeSpotifyForbidden({
      action: 'checking your Spotify library for duplicates',
      stage: 'duplicates',
      stepHint: 'matching',
      scopeString: storedScope,
    });
  }

  const uniqueUris = Array.from(new Set(trackUris.filter(Boolean)));
  const savedUris: string[] = [];

  for (let index = 0; index < uniqueUris.length; index += 40) {
    const batchUris = uniqueUris.slice(index, index + 40);
    const batchEntries = batchUris
      .map((uri) => ({
        uri,
        id: extractTrackIdFromUri(uri),
      }))
      .filter((entry): entry is { uri: string; id: string } => Boolean(entry.id));
    const ids = batchEntries.map((entry) => entry.id);

    if (ids.length === 0) continue;

    const idsToUri = new Map(batchEntries.map((entry) => [entry.id, entry.uri]));

    try {
      const params = new URLSearchParams({ ids: ids.join(',') });
      const result = await spotifyGetJson<boolean[]>(
        `/v1/me/tracks/contains?${params.toString()}`,
        PAGINATION_TIMEOUT_MS
      );

      result.forEach((isSaved, resultIndex) => {
        if (!isSaved) return;
        const uri = idsToUri.get(ids[resultIndex]);
        if (uri) {
          savedUris.push(uri);
        }
      });

      await delay(50);
    } catch (error) {
      if ((error as SpotifyHttpError).statusCode === 403) {
        throw describeSpotifyForbidden({
          action: 'checking your Spotify library for duplicates',
          stage: 'duplicates',
          stepHint: 'matching',
          scopeString: storedScope,
        });
      }

      throwIfSerialized(error);

      if (isTimeoutLikeError(error)) {
        throw createSpotifyTimeoutError(
          'Spotify duplicate check timed out.',
          'duplicates',
          'matching',
          '/v1/me/tracks/contains'
        );
      }

      throw createSpotifyRequestError(
        `Spotify duplicate check failed: ${(error as Error).message}`,
        'duplicates',
        'matching',
        '/v1/me/tracks/contains'
      );
    }
  }

  return savedUris;
}

export async function createPlaylistDetailed(
  request: CreatePlaylistDetailedRequest,
  onProgress?: (payload: PlaylistProgressPayload) => void
): Promise<CreatePlaylistDetailedResult> {
  if (!api) {
    throw createSpotifyAuthError('Spotify session is not connected. Connect Spotify and try again.');
  }

  const storedScope = await keytar.getPassword(SERVICE_NAME, STORED_SCOPE_ACCOUNT);
  if (!hasRequiredScopes(storedScope)) {
    throw describeSpotifyForbidden({
      action: 'creating a Spotify playlist',
      stage: 'transfer',
      stepHint: 'transfer',
      scopeString: storedScope,
    });
  }

  const trackUris = Array.from(new Set(request.uris.filter(Boolean)));
  if (trackUris.length === 0) {
    throw createSpotifyRequestError(
      'No matched Spotify tracks are available for transfer.',
      'transfer',
      'transfer'
    );
  }

  const totalBatches = Math.ceil(trackUris.length / 100);
  const completedSet = new Set(
    (request.completedBatchIndexes || []).filter((index) => index >= 0 && index < totalBatches)
  );

  let playlistId = request.existingPlaylistId || null;
  let playlistUrl = playlistId ? buildPlaylistUrl(playlistId, request.existingPlaylistUrl) : null;

  if (!playlistId) {
    try {
      const playlist = await spotifyJsonRequest<SpotifyPlaylistResponse>(
        'POST',
        '/v1/me/playlists',
        {
          name: request.name,
          public: false,
          description: 'Imported from VK',
        },
        PAGINATION_TIMEOUT_MS
      );

      playlistId = playlist.id;
      playlistUrl = buildPlaylistUrl(playlist.id, playlist.external_urls.spotify);
      onProgress?.({
        stage: 'creating_playlist',
        playlistId,
        playlistUrl,
        totalBatches,
        completedBatchIndexes: Array.from(completedSet).sort((left, right) => left - right),
        currentBatchIndex: null,
      });
    } catch (error) {
      if ((error as SpotifyHttpError).statusCode === 403) {
        throw describeSpotifyForbidden({
          action: 'creating a Spotify playlist',
          stage: 'transfer',
          stepHint: 'transfer',
          scopeString: storedScope,
        });
      }

      throwIfSerialized(error);

      if (isTimeoutLikeError(error)) {
        throw createSpotifyTimeoutError(
          'Spotify playlist creation timed out.',
          'transfer',
          'transfer',
          '/v1/me/playlists'
        );
      }

      throw createSpotifyRequestError(
        `Spotify playlist creation failed: ${(error as Error).message}`,
        'transfer',
        'transfer',
        '/v1/me/playlists'
      );
    }
  }

  if (!playlistId || !playlistUrl) {
    throw createSpotifyRequestError(
      'Playlist creation did not return a usable playlist reference.',
      'transfer',
      'transfer'
    );
  }

  for (let batchIndex = 0; batchIndex < totalBatches; batchIndex += 1) {
    if (completedSet.has(batchIndex)) {
      continue;
    }

    const batch = trackUris.slice(batchIndex * 100, batchIndex * 100 + 100);

    try {
      await spotifyJsonRequest(
        'POST',
        `/v1/playlists/${playlistId}/items`,
        { uris: batch },
        PAGINATION_TIMEOUT_MS
      );

      completedSet.add(batchIndex);
      onProgress?.({
        stage: 'adding_items',
        playlistId,
        playlistUrl,
        totalBatches,
        completedBatchIndexes: Array.from(completedSet).sort((left, right) => left - right),
        currentBatchIndex: batchIndex,
      });
      await delay(100);
    } catch (error) {
      if ((error as SpotifyHttpError).statusCode === 403) {
        throw describeSpotifyForbidden({
          action: 'adding tracks to the created Spotify playlist',
          stage: 'transfer',
          stepHint: 'transfer',
          scopeString: storedScope,
        });
      }

      throwIfSerialized(error);

      if (isTimeoutLikeError(error)) {
        throw createSpotifyTimeoutError(
          `Spotify timed out while adding batch ${batchIndex + 1} of ${totalBatches}.`,
          'transfer',
          'transfer',
          `/v1/playlists/${playlistId}/items`
        );
      }

      throw createSpotifyRequestError(
        `Spotify failed while adding batch ${batchIndex + 1} of ${totalBatches}: ${(error as Error).message}`,
        'transfer',
        'transfer',
        `/v1/playlists/${playlistId}/items`
      );
    }
  }

  const completedBatchIndexes = Array.from(completedSet).sort((left, right) => left - right);
  onProgress?.({
    stage: 'done',
    playlistId,
    playlistUrl,
    totalBatches,
    completedBatchIndexes,
    currentBatchIndex: null,
  });

  return {
    playlistId,
    playlistUrl,
    totalBatches,
    completedBatchIndexes,
  };
}
