import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import type { MatchResult, SpotifyTrack } from '../lib/types';
import {
  SAFE_SEARCH_INTERVAL_MS,
  buildSearchCacheKey,
  countResolvedMatches,
  countRetryableMatches,
  createPendingMatches,
  estimateMatchingPlan,
  filterBatchDuplicates,
  filterDuplicates,
  matchTracks,
} from '../lib/matcher';
import './MatchingView.css';

type MatchingStatus = 'matching' | 'checking_duplicates' | 'done' | 'error';

const SEARCH_CONCURRENCY = 1;
const SEARCH_REQUEST_GUARD_MS = 45000;
const SPOTIFY_RATE_LIMIT_ERROR_PREFIX = 'SPOTIFY_RATE_LIMIT|';

function withPromiseTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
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

function normalizeMatchingError(error: unknown): Error {
  if (error instanceof Error && error.message.startsWith(SPOTIFY_RATE_LIMIT_ERROR_PREFIX)) {
    const [, retryAfterMsRaw, , details] = error.message.split('|', 4);
    const retryAfterMs = Number.parseInt(retryAfterMsRaw || '0', 10);
    const retryAfterMinutes = Number.isFinite(retryAfterMs) ? Math.ceil(retryAfterMs / 60000) : 0;
    const suffix =
      retryAfterMinutes > 0
        ? ` Spotify asked to wait about ${retryAfterMinutes} minute${
            retryAfterMinutes === 1 ? '' : 's'
          } before trying search again.`
        : '';

    const normalized = new Error(`${details || 'Spotify rate-limited matching.'}${suffix}`);
    normalized.name = 'SpotifyRateLimitError';
    return normalized;
  }

  if (error instanceof Error) {
    return error;
  }

  return new Error(String(error));
}

function extractTrackIdFromUri(uri: string): string {
  return uri.split(':').pop() || uri;
}

export function MatchingView() {
  const {
    vkTracks,
    matches,
    setMatches,
    setMatchAt,
    setExistingUris,
    setStep,
    setError,
    matchingProgress,
    setMatchingProgress,
  } = useStore();

  const [status, setStatus] = useState<MatchingStatus>('matching');
  const [matchingError, setMatchingError] = useState<string | null>(null);
  const [currentTrackName, setCurrentTrackName] = useState<string | null>(null);
  const isRunningRef = useRef(false);
  const nextStepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const matchesRef = useRef<MatchResult[]>(matches);
  const searchCacheRef = useRef(new Map<string, Promise<SpotifyTrack[]>>());

  useEffect(() => {
    matchesRef.current = matches;
  }, [matches]);

  const matchingPlan = estimateMatchingPlan(vkTracks);

  const updateMatchCheckpoint = useCallback(
    (index: number, match: MatchResult) => {
      const nextMatches = [...matchesRef.current];
      nextMatches[index] = match;
      matchesRef.current = nextMatches;
      setMatchAt(index, match);
    },
    [setMatchAt]
  );

  const getCachedSearchResults = useCallback((query: string): Promise<SpotifyTrack[]> => {
    const key = buildSearchCacheKey(query);
    const cached = searchCacheRef.current.get(key);
    if (cached) return cached;

    const request = withPromiseTimeout(
      window.api.spotify.search(query),
      SEARCH_REQUEST_GUARD_MS,
      `Spotify search timed out while matching "${query}".`
    ).catch((error) => {
      searchCacheRef.current.delete(key);
      throw normalizeMatchingError(error);
    });
    searchCacheRef.current.set(key, request);
    return request;
  }, []);

  const startMatching = useCallback(async () => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;
    setMatchingError(null);
    setError(null);

    if (nextStepTimerRef.current) {
      clearTimeout(nextStepTimerRef.current);
      nextStepTimerRef.current = null;
    }

    try {
      if (vkTracks.length === 0) {
        throw new Error('No tracks loaded. Return to VK step and extract/import tracks first.');
      }

      const isSpotifyReady = await window.api.spotify.verifyConnection();
      if (!isSpotifyReady) {
        throw new Error('Spotify session is not valid. Reconnect Spotify and retry.');
      }

      const checkpointMatches =
        matchesRef.current.length === vkTracks.length
          ? matchesRef.current
          : createPendingMatches(vkTracks);

      if (matchesRef.current.length !== vkTracks.length) {
        matchesRef.current = checkpointMatches;
        setMatches(checkpointMatches);
      }

      setStatus('matching');
      setMatchingProgress(countResolvedMatches(checkpointMatches), vkTracks.length);

      const matched = await matchTracks(vkTracks, getCachedSearchResults, {
        concurrency: SEARCH_CONCURRENCY,
        existingMatches: checkpointMatches,
        onMatchResolved: (index, match, completed, total, currentTrack) => {
          updateMatchCheckpoint(index, match);
          setMatchingProgress(completed, total);
          if (currentTrack) setCurrentTrackName(currentTrack);
        },
      });

      matchesRef.current = matched;
      setMatches(matched);

      const retryableCount = countRetryableMatches(matched);
      if (retryableCount > 0) {
        const message = `Spotify requests failed for ${retryableCount} ${
          retryableCount === 1 ? 'track' : 'tracks'
        }. Retry matching to continue from where it stopped.`;
        setStatus('error');
        setMatchingError(message);
        setError(message);
        return;
      }

      setStatus('checking_duplicates');
      setCurrentTrackName(null);

      const trackIdToUri = new Map<string, string>();
      for (const match of matched) {
        if (!match.spotify) continue;
        trackIdToUri.set(extractTrackIdFromUri(match.spotify.uri), match.spotify.uri);
      }

      const savedTrackIds = await window.api.spotify.checkSavedTracks(
        Array.from(trackIdToUri.keys())
      );
      const existingUrisSet = new Set(
        savedTrackIds
          .map((trackId) => trackIdToUri.get(trackId))
          .filter((uri): uri is string => Boolean(uri))
      );

      setExistingUris(existingUrisSet);
      const withLibraryDuplicates = filterDuplicates(matched, existingUrisSet);
      const fullyDeduplicated = filterBatchDuplicates(withLibraryDuplicates);
      matchesRef.current = fullyDeduplicated;
      setMatches(fullyDeduplicated);
      setMatchingProgress(vkTracks.length, vkTracks.length);
      setStatus('done');

      nextStepTimerRef.current = setTimeout(() => {
        setStep('review');
        nextStepTimerRef.current = null;
      }, 1000);
    } catch (error) {
      const message = (error as Error).message;
      setStatus('error');
      setMatchingError(message);
      setError(message);
    } finally {
      isRunningRef.current = false;
    }
  }, [
    getCachedSearchResults,
    setError,
    setExistingUris,
    setMatches,
    setMatchingProgress,
    setStep,
    updateMatchCheckpoint,
    vkTracks,
  ]);

  useEffect(() => {
    void startMatching();

    return () => {
      if (nextStepTimerRef.current) {
        clearTimeout(nextStepTimerRef.current);
        nextStepTimerRef.current = null;
      }
    };
  }, [startMatching]);

  const progress = matchingProgress
    ? Math.round((matchingProgress.current / matchingProgress.total) * 100)
    : 0;

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center">
          {status === 'error' ? (
            <>
              <h2 className="view-title">Matching Failed</h2>
              <p className="view-description">
                {matchingError || 'Matching failed due to an unexpected error.'}
              </p>
              {matchingProgress && (
                <p className="view-description">
                  Progress saved: {matchingProgress.current} / {matchingProgress.total}
                </p>
              )}
              <div style={{ display: 'flex', gap: '12px', marginTop: '12px' }}>
                <button className="btn btn--primary btn--large" onClick={() => void startMatching()}>
                  {matchingProgress && matchingProgress.current > 0
                    ? 'Resume Matching'
                    : 'Retry Matching'}
                </button>
                <button className="btn btn--secondary" onClick={() => setStep('spotify_auth')}>
                  Back to Spotify Step
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="matching-spinner">
                <div className="matching-spinner-circle"></div>
              </div>

              <h2 className="view-title">
                {status === 'matching' && 'Matching tracks...'}
                {status === 'checking_duplicates' && 'Checking duplicates...'}
                {status === 'done' && 'Done!'}
              </h2>

              {matchingProgress && (
                <>
                  <p className="view-description">
                    {matchingProgress.current} / {matchingProgress.total} tracks processed
                  </p>
                  <div className="progress-bar">
                    <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
                  </div>
                  <p className="progress-percentage">{progress}%</p>
                </>
              )}

              {status === 'matching' && currentTrackName && (
                <p
                  className="view-description"
                  style={{ fontSize: '13px', opacity: 0.7, marginTop: '8px' }}
                >
                  {currentTrackName}
                </p>
              )}

              {status === 'matching' && (
                <p
                  className="view-description"
                  style={{ fontSize: '13px', opacity: 0.8, marginTop: '8px', maxWidth: '640px' }}
                >
                  Safe mode is active: Spotify search runs one request about every{' '}
                  {Math.round(SAFE_SEARCH_INTERVAL_MS / 1000)} seconds. Spotify does not publish an
                  exact search quota, so the app stays conservative and collapses duplicate lookups
                  before calling the API.
                </p>
              )}

              {status === 'matching' && (
                <p
                  className="view-description"
                  style={{ fontSize: '13px', opacity: 0.7, marginTop: '4px', maxWidth: '640px' }}
                >
                  Estimated Spotify lookups for this import: {matchingPlan.uniqueSearchQueries}
                  {matchingPlan.savedSearches > 0
                    ? `, with about ${matchingPlan.savedSearches} repeated tracks already deduplicated.`
                    : '.'}
                </p>
              )}

              {status === 'checking_duplicates' && (
                <p className="view-description">
                  Verifying matched tracks against your Spotify library...
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
