import type { Step } from './types';

export type AppErrorCode =
  | 'SPOTIFY_RATE_LIMIT'
  | 'SPOTIFY_AUTH'
  | 'SPOTIFY_FORBIDDEN'
  | 'SPOTIFY_TIMEOUT'
  | 'SPOTIFY_REQUEST'
  | 'VK_SESSION'
  | 'VK_EXTRACTION'
  | 'JOB_IO'
  | 'UNKNOWN';

export interface SerializedAppError {
  code: AppErrorCode;
  message: string;
  recoverable: boolean;
  retryAfterMs?: number;
  untilTs?: number;
  path?: string;
  stage?: 'vk' | 'spotify' | 'matching' | 'duplicates' | 'transfer' | 'job';
  stepHint?: Step;
  details?: string;
}

const PREFIX = 'VK2SPOTIFY_ERROR::';

function extractSerializedPayload(raw: string): string | null {
  const prefixIndex = raw.indexOf(PREFIX);
  if (prefixIndex < 0) return null;
  return raw.slice(prefixIndex + PREFIX.length);
}

function getRawErrorString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (value instanceof Error) {
    return value.message;
  }

  if (value && typeof value === 'object' && 'message' in value) {
    const message = (value as { message?: unknown }).message;
    if (typeof message === 'string') {
      return message;
    }
  }

  return String(value);
}

export function serializeAppError(payload: SerializedAppError): string {
  return `${PREFIX}${JSON.stringify(payload)}`;
}

export function createSerializedAppError(payload: SerializedAppError): Error {
  return new Error(serializeAppError(payload));
}

export function parseSerializedAppError(value: unknown): SerializedAppError | null {
  const raw = getRawErrorString(value);
  const payload = extractSerializedPayload(raw);

  if (!payload) return null;

  try {
    return JSON.parse(payload) as SerializedAppError;
  } catch {
    return null;
  }
}

export function findSerializedAppError(
  values: unknown[],
  code?: AppErrorCode
): SerializedAppError | null {
  let bestMatch: SerializedAppError | null = null;

  for (const value of values) {
    const parsed = parseSerializedAppError(value);
    if (!parsed) continue;
    if (code && parsed.code !== code) continue;

    if (!bestMatch) {
      bestMatch = parsed;
      continue;
    }

    if ((parsed.untilTs ?? 0) > (bestMatch.untilTs ?? 0)) {
      bestMatch = parsed;
    }
  }

  return bestMatch;
}

export function getReadableErrorMessage(value: unknown): string {
  const parsed = parseSerializedAppError(value);
  if (parsed) return parsed.message;
  return getRawErrorString(value);
}
