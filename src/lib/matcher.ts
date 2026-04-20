import stringSimilarity from 'string-similarity';
import { parseSerializedAppError, getReadableErrorMessage } from './app-error';
import { buildTransliterationVariants } from './transliteration';
import type {
  MatchCandidate,
  MatchResult,
  MatchScoreBreakdown,
  MatchingPlanEstimate,
  SearchStrategy,
  SpotifyTrack,
  VKTrack,
} from './types';

export const SAFE_SEARCH_INTERVAL_MS = 5000;
export const SAFE_SEARCHES_PER_30_SECONDS = Math.max(
  1,
  Math.floor(30000 / SAFE_SEARCH_INTERVAL_MS)
);

const DEFAULT_MATCHING_CONCURRENCY = 1;
const AUTO_MATCH_THRESHOLD = 82;
const LOW_CONFIDENCE_THRESHOLD = 60;

const VERSION_NOISE_PATTERNS = [
  /\bremaster(?:ed)?\b/gi,
  /\bradio edit\b/gi,
  /\bedit\b/gi,
  /\blive\b/gi,
  /\bversion\b/gi,
  /\bexplicit\b/gi,
  /\bclean\b/gi,
  /\bmono\b/gi,
  /\bstereo\b/gi,
  /\bdemo\b/gi,
  /\bbonus track\b/gi,
  /\boriginal mix\b/gi,
  /\bextended mix\b/gi,
];

export function stripFeaturing(value: string): string {
  return value
    .replace(/\(feat\..*?\)/gi, '')
    .replace(/\(ft\..*?\)/gi, '')
    .replace(/\bfeat\..*$/gi, '')
    .replace(/\bft\..*$/gi, '')
    .trim();
}

export function stripVersionNoise(value: string): string {
  return VERSION_NOISE_PATTERNS.reduce((acc, pattern) => acc.replace(pattern, ' '), value);
}

export function normalizeBase(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е')
    .replace(/&/g, ' and ')
    .replace(/[“”„"]/g, ' ')
    .replace(/[’']/g, '')
    .replace(/[^\w\sа-я]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeLiteTitle(value: string): string {
  return normalizeBase(stripVersionNoise(stripFeaturing(value)));
}

function sanitizeSearchTerm(value: string): string {
  return normalizeBase(stripVersionNoise(stripFeaturing(value)));
}

export function getPrimaryArtistForSearch(artist: string): string {
  const [primary] = artist
    .split(/(?:,|;|\/|\|| feat\. | ft\. )/i)
    .map((part) => part.trim())
    .filter(Boolean);

  return primary || artist.trim();
}

export function buildSearchQuery(
  vk: VKTrack,
  strategy: SearchStrategy = 'artist_title',
  customQuery?: string
): string {
  if (strategy === 'custom') {
    return (customQuery || '').trim();
  }

  if (strategy === 'title_only') {
    return sanitizeSearchTerm(vk.title);
  }

  if (strategy === 'artist_title_clean') {
    return [sanitizeSearchTerm(getPrimaryArtistForSearch(vk.artist)), sanitizeSearchTerm(vk.title)]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  if (strategy === 'artist_title_translit') {
    const translitArtist =
      buildTransliterationVariants(getPrimaryArtistForSearch(vk.artist)).at(-1) || vk.artist;
    const translitTitle = buildTransliterationVariants(vk.title).at(-1) || vk.title;

    return [sanitizeSearchTerm(translitArtist), sanitizeSearchTerm(translitTitle)]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  return [sanitizeSearchTerm(getPrimaryArtistForSearch(vk.artist)), sanitizeSearchTerm(vk.title)]
    .filter(Boolean)
    .join(' ')
    .trim();
}

export function buildSearchCacheKey(query: string, strategy: SearchStrategy): string {
  return `${strategy}::${normalizeBase(query)}`;
}

export function estimateUniqueSearchQueries(vkTracks: VKTrack[]): number {
  return new Set(
    vkTracks.map((track) =>
      buildSearchCacheKey(buildSearchQuery(track, 'artist_title'), 'artist_title')
    )
  ).size;
}

export function estimateMatchingPlan(vkTracks: VKTrack[]): MatchingPlanEstimate {
  const totalTracks = vkTracks.length;
  const uniqueSearchQueries = estimateUniqueSearchQueries(vkTracks);

  return {
    totalTracks,
    uniqueSearchQueries,
    savedSearches: Math.max(0, totalTracks - uniqueSearchQueries),
    optimisticDurationMs: uniqueSearchQueries * SAFE_SEARCH_INTERVAL_MS,
    conservativeDurationMs: uniqueSearchQueries * 11000,
  };
}

function buildSimilarityVariants(value: string, lite = false): string[] {
  const normalized = lite ? normalizeLiteTitle(value) : normalizeBase(value);
  const transliterated = buildTransliterationVariants(normalized).map((variant) =>
    lite ? normalizeLiteTitle(variant) : normalizeBase(variant)
  );

  return Array.from(new Set([normalized, ...transliterated].filter(Boolean)));
}

function computeBestSimilarity(left: string, right: string, lite = false): number {
  const leftVariants = buildSimilarityVariants(left, lite);
  const rightVariants = buildSimilarityVariants(right, lite);

  let best = 0;

  for (const leftVariant of leftVariants) {
    for (const rightVariant of rightVariants) {
      best = Math.max(best, stringSimilarity.compareTwoStrings(leftVariant, rightVariant));
    }
  }

  return best;
}

export function calculateDurationScore(
  vk: VKTrack,
  spotify: SpotifyTrack
): { score: number | null; deltaMs: number | null; notes: string[] } {
  if (typeof vk.duration !== 'number') {
    return { score: null, deltaMs: null, notes: [] };
  }

  const deltaMs = Math.abs(vk.duration * 1000 - spotify.durationMs);
  const deltaSeconds = deltaMs / 1000;

  if (deltaSeconds <= 2) return { score: 100, deltaMs, notes: ['duration almost exact'] };
  if (deltaSeconds <= 5) return { score: 96, deltaMs, notes: ['duration very close'] };
  if (deltaSeconds <= 10) return { score: 88, deltaMs, notes: ['duration close'] };
  if (deltaSeconds <= 20) return { score: 72, deltaMs, notes: ['duration moderately close'] };
  if (deltaSeconds <= 30) return { score: 55, deltaMs, notes: ['duration noticeably different'] };
  if (deltaSeconds <= 45) return { score: 35, deltaMs, notes: ['duration weak match'] };

  return { score: 0, deltaMs, notes: ['duration mismatch'] };
}

export function calculateConfidence(vk: VKTrack, spotify: SpotifyTrack): MatchScoreBreakdown {
  const artistScore = Math.round(
    computeBestSimilarity(vk.artist, spotify.artists.join(' ')) * 100
  );
  const titleScore = Math.round(
    Math.max(
      computeBestSimilarity(vk.title, spotify.name),
      computeBestSimilarity(vk.title, spotify.name, true)
    ) * 100
  );
  const duration = calculateDurationScore(vk, spotify);

  let combined =
    typeof duration.score === 'number'
      ? artistScore * 0.35 + titleScore * 0.5 + duration.score * 0.15
      : artistScore * 0.4 + titleScore * 0.6;

  const notes = [...duration.notes];
  const exactNormalizedTitle = normalizeBase(vk.title) === normalizeBase(spotify.name);

  if (exactNormalizedTitle) {
    combined += 5;
    notes.push('exact normalized title match');
  }

  const versionTokensPattern = /\b(live|remix|instrumental|karaoke)\b/i;
  const vkHasVersionToken = versionTokensPattern.test(vk.title);
  const spotifyHasVersionToken = versionTokensPattern.test(spotify.name);

  if (vkHasVersionToken !== spotifyHasVersionToken) {
    combined -= 10;
    notes.push('version token mismatch');
  }

  if (typeof duration.deltaMs === 'number' && duration.deltaMs > 45000 && !exactNormalizedTitle) {
    combined -= 10;
    notes.push('large duration delta penalty');
  }

  combined = Math.max(0, Math.min(100, combined));

  return {
    artistScore,
    titleScore,
    durationScore: duration.score,
    combinedScore: Math.round(combined),
    durationDeltaMs: duration.deltaMs,
    notes,
  };
}

export function scoreSpotifyCandidates(
  vk: VKTrack,
  results: SpotifyTrack[],
  query: string,
  strategy: SearchStrategy
): MatchCandidate[] {
  return results
    .map((spotify) => {
      const score = calculateConfidence(vk, spotify);

      return {
        spotify,
        confidence: score.combinedScore,
        query,
        strategy,
        score,
      } satisfies MatchCandidate;
    })
    .sort((left, right) => right.confidence - left.confidence)
    .slice(0, 5);
}

export function createPendingMatch(vk: VKTrack): MatchResult {
  return {
    vk,
    spotify: null,
    confidence: 0,
    status: 'pending',
    query: '',
    cacheKey: '',
    strategy: 'artist_title',
    candidates: [],
    score: null,
    duplicateReason: null,
    lastError: null,
    reviewedAt: null,
  };
}

export function createPendingMatches(vkTracks: VKTrack[]): MatchResult[] {
  return vkTracks.map(createPendingMatch);
}

export function getStatusFromConfidence(confidence: number): MatchResult['status'] {
  if (confidence >= AUTO_MATCH_THRESHOLD) {
    return 'matched';
  }

  if (confidence >= LOW_CONFIDENCE_THRESHOLD) {
    return 'low_confidence';
  }

  return 'not_found';
}

export function getRecalculatedMatchStatus(match: MatchResult): MatchResult['status'] {
  if (match.status === 'user_skipped' || match.status === 'retry_failed') {
    return match.status;
  }

  if (!match.spotify) {
    return 'not_found';
  }

  if (match.reviewedAt) {
    return 'matched';
  }

  return getStatusFromConfidence(match.confidence);
}

export function isRetryableMatchStatus(status: MatchResult['status']): boolean {
  return status === 'pending' || status === 'retry_failed';
}

export function countResolvedMatches(matches: MatchResult[]): number {
  return matches.filter((match) => !isRetryableMatchStatus(match.status)).length;
}

export function countRetryableMatches(matches: MatchResult[]): number {
  return matches.filter((match) => isRetryableMatchStatus(match.status)).length;
}

export async function matchTrack(
  vk: VKTrack,
  searchFn: (query: string) => Promise<SpotifyTrack[]>,
  strategy: SearchStrategy = 'artist_title',
  customQuery?: string
): Promise<MatchResult> {
  const query = buildSearchQuery(vk, strategy, customQuery);
  const cacheKey = buildSearchCacheKey(query, strategy);
  const results = await searchFn(query);
  const candidates = scoreSpotifyCandidates(vk, results, query, strategy);
  const best = candidates[0];

  if (!best) {
    return {
      vk,
      spotify: null,
      confidence: 0,
      status: 'not_found',
      query,
      cacheKey,
      strategy,
      candidates: [],
      score: null,
      duplicateReason: null,
      lastError: null,
      reviewedAt: null,
    };
  }

  const status = getStatusFromConfidence(best.confidence);

  return {
    vk,
    spotify: status === 'not_found' ? null : best.spotify,
    confidence: best.confidence,
    status,
    query,
    cacheKey,
    strategy,
    candidates,
    score: best.score,
    duplicateReason: null,
    lastError: null,
    reviewedAt: null,
  };
}

function isFatalMatchingError(error: unknown): boolean {
  const parsed = parseSerializedAppError(error);
  if (!parsed) return false;

  return (
    parsed.code === 'SPOTIFY_RATE_LIMIT' ||
    parsed.code === 'SPOTIFY_AUTH' ||
    parsed.code === 'SPOTIFY_FORBIDDEN'
  );
}

interface MatchTracksOptions {
  concurrency?: number;
  existingMatches?: MatchResult[];
  shouldPause?: () => boolean;
  onCacheHit?: (query: string) => void;
  onMatchResolved?: (
    index: number,
    match: MatchResult,
    completed: number,
    total: number,
    currentTrack?: string,
    currentQuery?: string
  ) => Promise<void> | void;
}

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
      if (options.shouldPause?.()) return;

      const index = indicesToProcess[cursor];
      cursor += 1;

      const vk = vkTracks[index];
      let resolvedMatch: MatchResult;

      try {
        resolvedMatch = await matchTrack(vk, searchFn, 'artist_title');
      } catch (error) {
        if (isFatalMatchingError(error)) {
          throw error;
        }

        const query = buildSearchQuery(vk, 'artist_title');
        resolvedMatch = {
          ...createPendingMatch(vk),
          status: 'retry_failed',
          query,
          cacheKey: buildSearchCacheKey(query, 'artist_title'),
          strategy: 'artist_title',
          lastError: getReadableErrorMessage(error),
        };
      }

      baseMatches[index] = resolvedMatch;
      completed += 1;

      await options.onMatchResolved?.(
        index,
        resolvedMatch,
        completed,
        vkTracks.length,
        `${vk.artist} — ${vk.title}`,
        resolvedMatch.query
      );
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return baseMatches;
}

export function filterSavedDuplicates(
  matches: MatchResult[],
  existingUris: Set<string>
): MatchResult[] {
  return matches.map((match) => {
    if (
      match.spotify &&
      (match.status === 'matched' || match.status === 'low_confidence') &&
      existingUris.has(match.spotify.uri)
    ) {
      return {
        ...match,
        status: 'duplicate_saved',
        duplicateReason: 'saved_library',
      };
    }

    return match;
  });
}

export function filterBatchDuplicates(matches: MatchResult[]): MatchResult[] {
  const bestByUri = new Map<string, { index: number; statusRank: number; confidence: number }>();
  const result = matches.map((match) => ({ ...match }));

  const getStatusRank = (status: MatchResult['status']): number => {
    if (status === 'matched') return 2;
    if (status === 'low_confidence') return 1;
    return 0;
  };

  for (let index = 0; index < result.length; index += 1) {
    const match = result[index];

    if (!match.spotify || (match.status !== 'matched' && match.status !== 'low_confidence')) {
      continue;
    }

    const uri = match.spotify.uri;
    const candidate = {
      index,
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
      result[currentBest.index] = {
        ...result[currentBest.index],
        status: 'duplicate_batch',
        duplicateReason: 'same_import',
      };
      bestByUri.set(uri, candidate);
    } else {
      result[index] = {
        ...result[index],
        status: 'duplicate_batch',
        duplicateReason: 'same_import',
      };
    }
  }

  return result;
}

export function reconcileReviewedMatches(
  matches: MatchResult[],
  existingUris: Set<string>
): MatchResult[] {
  const normalizedMatches = matches.map((match) => {
    const nextStatus = getRecalculatedMatchStatus(match);

    return {
      ...match,
      status: nextStatus,
      duplicateReason: null,
    };
  });

  return filterBatchDuplicates(filterSavedDuplicates(normalizedMatches, existingUris));
}
