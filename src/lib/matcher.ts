import stringSimilarity from 'string-similarity';
import type { VKTrack, SpotifyTrack, MatchResult } from './types';

export const SAFE_SEARCH_INTERVAL_MS = 5000;
export const SAFE_SEARCHES_PER_30_SECONDS = Math.max(
  1,
  Math.floor(30000 / SAFE_SEARCH_INTERVAL_MS)
);

const DEFAULT_MATCHING_CONCURRENCY = 1;
const SPOTIFY_RATE_LIMIT_ERROR_PREFIX = 'SPOTIFY_RATE_LIMIT|';

/**
 * Normalize string for comparison:
 * - lowercase
 * - remove feat., brackets, special chars
 * - trim whitespace
 */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(feat\..*?\)/gi, '')
    .replace(/\(ft\..*?\)/gi, '')
    .replace(/\[.*?\]/g, '')
    .replace(/[^\w\sа-яё]/gi, '') // Keep Cyrillic
    .replace(/\s+/g, ' ')
    .trim();
}

function getPrimaryArtistForSearch(artist: string): string {
  const [primary] = artist
    .split(/(?:,|;|\/|\|| feat\. | ft\. )/i)
    .map((part) => part.trim())
    .filter(Boolean);

  return primary || artist.trim();
}

function sanitizeSearchTerm(value: string): string {
  return value
    .replace(/\(feat\..*?\)/gi, '')
    .replace(/\(ft\..*?\)/gi, '')
    .replace(/\[.*?\]/g, '')
    .replace(/[–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSearchQuery(vk: VKTrack): string {
  const artist = sanitizeSearchTerm(getPrimaryArtistForSearch(vk.artist));
  const title = sanitizeSearchTerm(vk.title);
  return [artist, title].filter(Boolean).join(' ').trim();
}

export function buildSearchCacheKey(query: string): string {
  return normalize(query);
}

export function estimateUniqueSearchQueries(vkTracks: VKTrack[]): number {
  return new Set(vkTracks.map((track) => buildSearchCacheKey(buildSearchQuery(track)))).size;
}

/**
 * Calculate confidence score (0-100) for VK and Spotify track match
 * Weight: 40% artist similarity, 60% title similarity
 */
export function calculateConfidence(
  vk: VKTrack,
  spotify: SpotifyTrack
): number {
  const vkArtist = normalize(vk.artist);
  const vkTitle = normalize(vk.title);
  const spArtist = normalize(spotify.artists.join(' '));
  const spTitle = normalize(spotify.name);

  // Using Dice's coefficient from string-similarity
  const artistSimilarity = stringSimilarity.compareTwoStrings(
    vkArtist,
    spArtist
  );
  const titleSimilarity = stringSimilarity.compareTwoStrings(vkTitle, spTitle);

  // Weighted average
  const confidence = artistSimilarity * 40 + titleSimilarity * 60;

  return Math.round(confidence * 100);
}

/**
 * Match a single VK track against Spotify search results
 */
export async function matchTrack(
  vk: VKTrack,
  searchFn: (query: string) => Promise<SpotifyTrack[]>
): Promise<MatchResult> {
  const query = buildSearchQuery(vk);
  const results = await searchFn(query);

  if (results.length === 0) {
    return {
      vk,
      spotify: null,
      confidence: 0,
      status: 'not_found',
    };
  }

  // Find best match
  let bestMatch: SpotifyTrack | null = null;
  let bestConfidence = 0;

  for (const spotifyTrack of results) {
    const confidence = calculateConfidence(vk, spotifyTrack);
    if (confidence > bestConfidence) {
      bestConfidence = confidence;
      bestMatch = spotifyTrack;
    }
  }

  if (!bestMatch) {
    return {
      vk,
      spotify: null,
      confidence: 0,
      status: 'not_found',
    };
  }

  // Determine status based on confidence
  const status = bestConfidence >= 80 ? 'matched' : 'low_confidence';

  return {
    vk,
    spotify: bestMatch,
    confidence: bestConfidence,
    status,
  };
}

export function createPendingMatch(vk: VKTrack): MatchResult {
  return {
    vk,
    spotify: null,
    confidence: 0,
    status: 'pending',
  };
}

export function createPendingMatches(vkTracks: VKTrack[]): MatchResult[] {
  return vkTracks.map((vk) => createPendingMatch(vk));
}

export function isRetryableMatchStatus(status: MatchResult['status']): boolean {
  return status === 'pending' || status === 'skipped';
}

export function countResolvedMatches(matches: MatchResult[]): number {
  return matches.filter((match) => !isRetryableMatchStatus(match.status)).length;
}

export function countRetryableMatches(matches: MatchResult[]): number {
  return matches.filter((match) => isRetryableMatchStatus(match.status)).length;
}

export interface MatchingPlanEstimate {
  totalTracks: number;
  uniqueSearchQueries: number;
  savedSearches: number;
  estimatedDurationMs: number;
}

export function estimateMatchingPlan(vkTracks: VKTrack[]): MatchingPlanEstimate {
  const totalTracks = vkTracks.length;
  const uniqueSearchQueries = estimateUniqueSearchQueries(vkTracks);

  return {
    totalTracks,
    uniqueSearchQueries,
    savedSearches: Math.max(0, totalTracks - uniqueSearchQueries),
    estimatedDurationMs: uniqueSearchQueries * SAFE_SEARCH_INTERVAL_MS,
  };
}

function isFatalMatchingError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    error.message.startsWith(SPOTIFY_RATE_LIMIT_ERROR_PREFIX)
  );
}

interface MatchTracksOptions {
  concurrency?: number;
  existingMatches?: MatchResult[];
  onMatchResolved?: (
    index: number,
    match: MatchResult,
    completed: number,
    total: number,
    currentTrack?: string
  ) => void;
}

/**
 * Match multiple VK tracks with progress callback.
 * Individual track failures are recorded as 'skipped' instead of aborting the whole run.
 */
export async function matchTracks(
  vkTracks: VKTrack[],
  searchFn: (query: string) => Promise<SpotifyTrack[]>,
  options: MatchTracksOptions = {}
): Promise<MatchResult[]> {
  const baseMatches =
    options.existingMatches && options.existingMatches.length === vkTracks.length
      ? options.existingMatches.map((match, index) => ({
          ...match,
          vk: vkTracks[index],
        }))
      : createPendingMatches(vkTracks);

  const indicesToProcess = baseMatches
    .map((match, index) => (isRetryableMatchStatus(match.status) ? index : -1))
    .filter((index) => index >= 0);

  let completed = countResolvedMatches(baseMatches);
  let cursor = 0;
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_MATCHING_CONCURRENCY, indicesToProcess.length || 1)
  );

  const runWorker = async (): Promise<void> => {
    while (cursor < indicesToProcess.length) {
      const index = indicesToProcess[cursor];
      cursor += 1;

      const vk = vkTracks[index];
      let resolvedMatch: MatchResult;

      try {
        resolvedMatch = await matchTrack(vk, searchFn);
      } catch (error) {
        if (isFatalMatchingError(error)) {
          throw error;
        }

        resolvedMatch = {
          vk,
          spotify: null,
          confidence: 0,
          status: 'skipped',
        };
      }

      baseMatches[index] = resolvedMatch;
      completed += 1;
      options.onMatchResolved?.(
        index,
        resolvedMatch,
        completed,
        vkTracks.length,
        `${vk.artist} — ${vk.title}`
      );
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return baseMatches;
}

/**
 * Filter out duplicates from matches
 */
export function filterDuplicates(
  matches: MatchResult[],
  existingUris: Set<string>
): MatchResult[] {
  return matches.map((match) => {
    if (match.spotify && existingUris.has(match.spotify.uri)) {
      return { ...match, status: 'duplicate' };
    }
    return match;
  });
}

/**
 * Deduplicate tracks inside the current transfer batch by Spotify URI.
 * Keeps the strongest candidate (higher status priority, then confidence).
 */
export function filterBatchDuplicates(matches: MatchResult[]): MatchResult[] {
  const bestByUri = new Map<
    string,
    { index: number; statusRank: number; confidence: number }
  >();

  const getStatusRank = (status: MatchResult['status']): number => {
    if (status === 'matched') return 3;
    if (status === 'low_confidence') return 2;
    if (status === 'duplicate') return 1;
    return 0;
  };

  const result = matches.map((match) => ({ ...match }));

  for (let i = 0; i < result.length; i++) {
    const match = result[i];
    if (!match.spotify) continue;

    const uri = match.spotify.uri;
    const candidate = {
      index: i,
      statusRank: getStatusRank(match.status),
      confidence: match.confidence,
    };

    const currentBest = bestByUri.get(uri);
    if (!currentBest) {
      bestByUri.set(uri, candidate);
      continue;
    }

    const isBetter =
      candidate.statusRank > currentBest.statusRank ||
      (candidate.statusRank === currentBest.statusRank &&
        candidate.confidence > currentBest.confidence);

    if (isBetter) {
      if (result[currentBest.index].status !== 'duplicate') {
        result[currentBest.index] = {
          ...result[currentBest.index],
          status: 'duplicate',
        };
      }
      bestByUri.set(uri, candidate);
    } else {
      if (result[i].status !== 'duplicate') {
        result[i] = { ...result[i], status: 'duplicate' };
      }
    }
  }

  return result;
}
