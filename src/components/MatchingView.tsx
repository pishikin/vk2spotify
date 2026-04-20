import { useCallback, useEffect, useRef, useState } from 'react';
import {
  findSerializedAppError,
  getReadableErrorMessage,
  parseSerializedAppError,
} from '../lib/app-error';
import type { TransferJob } from '../lib/job-types';
import {
  buildSearchCacheKey,
  countResolvedMatches,
  countRetryableMatches,
  createPendingMatches,
  filterBatchDuplicates,
  filterSavedDuplicates,
  matchTracks,
  SAFE_SEARCH_INTERVAL_MS,
} from '../lib/matcher';
import type { MatchResult, SpotifyTrack } from '../lib/types';
import { useStore } from '../store';
import './MatchingView.css';

function formatCooldown(untilTs: number | null, now: number): string | null {
  if (!untilTs) return null;

  const remainingMs = untilTs - now;
  if (remainingMs <= 0) {
    return 'Cooldown expired';
  }

  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}:${String(seconds).padStart(2, '0')} remaining`;
}

function formatAvailableAt(untilTs: number | null): string | null {
  if (!untilTs) return null;
  return new Date(untilTs).toLocaleString();
}

function getDuplicateCheckNotice(error: unknown): string {
  const parsed = parseSerializedAppError(error);

  if (parsed?.code === 'SPOTIFY_FORBIDDEN') {
    return (
      'Spotify blocked the library duplicate check. Continuing without checking whether these tracks are already saved in your Spotify library. ' +
      'Transfer can continue, but some tracks may already exist in your library. Reconnect Spotify and confirm your account is allowlisted in Spotify Dashboard if needed.'
    );
  }

  if (parsed?.code === 'SPOTIFY_AUTH') {
    return (
      'Spotify library duplicate check could not verify your current session. Continuing without library duplicate detection. ' +
      'Reconnect Spotify if you want duplicate detection before transfer.'
    );
  }

  return (
    `Could not refresh Spotify library duplicates. Continuing with current matches. ${getReadableErrorMessage(
      error
    )}`
  );
}

export function MatchingView() {
  const {
    activeJob,
    existingSavedUris,
    matches,
    matchingMeta,
    matchingProgress,
    setActiveJob,
    setError,
    setExistingSavedUris,
    setMatches,
    setMatchAt,
    setMatchingMeta,
    setMatchingProgress,
    setNotice,
    setStep,
    vkTracks,
  } = useStore();
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);
  const [matchingError, setMatchingError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const isRunningRef = useRef(false);
  const pauseRequestedRef = useRef(false);
  const matchesRef = useRef<MatchResult[]>(matches);
  const activeJobRef = useRef<TransferJob | null>(activeJob);

  useEffect(() => {
    matchesRef.current = matches;
  }, [matches]);

  useEffect(() => {
    activeJobRef.current = activeJob;
  }, [activeJob]);

  useEffect(() => {
    if (matchingMeta.status !== 'rate_limited' || !matchingMeta.cooldownUntil) {
      return;
    }

    const intervalId = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [matchingMeta.cooldownUntil, matchingMeta.status]);

  const persistJob = useCallback(
    async (job: TransferJob) => {
      const savedJob = await window.api.jobs.upsert(job);
      activeJobRef.current = savedJob;
      setActiveJob(savedJob);
      return savedJob;
    },
    [setActiveJob]
  );

  const getSearchResults = useCallback(
    async (query: string): Promise<SpotifyTrack[]> => {
      if (!activeJobRef.current) {
        throw new Error('No active job loaded.');
      }

      const key = buildSearchCacheKey(query, 'artist_title');
      const cached = activeJobRef.current.queryCache[key];

      setMatchingMeta({ currentQuery: query });

      if (cached) {
        const nextJob = {
          ...activeJobRef.current,
          matching: {
            ...activeJobRef.current.matching,
            cacheHits: activeJobRef.current.matching.cacheHits + 1,
            currentQuery: query,
          },
        };

        activeJobRef.current = nextJob;
        setMatchingMeta({
          cacheHits: nextJob.matching.cacheHits,
          currentQuery: query,
        });

        return cached.results;
      }

      const results = await window.api.spotify.search(query);
      const nextJob = {
        ...activeJobRef.current,
        queryCache: {
          ...activeJobRef.current.queryCache,
          [key]: {
            key,
            query,
            strategy: 'artist_title',
            results,
            savedAt: new Date().toISOString(),
          },
        },
        matching: {
          ...activeJobRef.current.matching,
          currentQuery: query,
        },
      };

      await persistJob(nextJob);
      return results;
    },
    [persistJob, setMatchingMeta]
  );

  const handleMatchResolved = useCallback(
    async (
      index: number,
      match: MatchResult,
      completed: number,
      total: number,
      currentTrack?: string,
      currentQuery?: string
    ) => {
      const nextMatches = [...matchesRef.current];
      nextMatches[index] = match;
      matchesRef.current = nextMatches;

      setMatchAt(index, match);
      setMatchingProgress(completed, total);
      setMatchingMeta({
        status: 'matching',
        currentTrackName: currentTrack || null,
        currentQuery: currentQuery || null,
        cooldownUntil: null,
      });

      if (!activeJobRef.current) return;

      await persistJob({
        ...activeJobRef.current,
        matches: nextMatches,
        resumeStep: 'matching',
        matching: {
          ...activeJobRef.current.matching,
          status: 'matching',
          current: completed,
          total,
          currentTrackName: currentTrack || null,
          currentQuery: currentQuery || null,
          cooldownUntil: null,
          lastError: match.lastError,
        },
      });
    },
    [persistJob, setMatchAt, setMatchingMeta, setMatchingProgress]
  );

  const loadSavedDuplicateSet = useCallback(
    async (matchedUris: string[]): Promise<Set<string>> => {
      if (matchedUris.length === 0) {
        return new Set(existingSavedUris);
      }

      try {
        return new Set(await window.api.spotify.checkSavedTrackUris(matchedUris));
      } catch (error) {
        setNotice(getDuplicateCheckNotice(error));
        return new Set(existingSavedUris);
      }
    },
    [existingSavedUris, setNotice]
  );

  const prepareCurrentResults = useCallback(
    async (nextStep: 'review' | 'transfer') => {
      if (!activeJobRef.current) {
        setError('No active transfer job is loaded.');
        return;
      }

      const currentMatches = matchesRef.current;
      if (currentMatches.length === 0) {
        setError('There are no matching results to review yet.');
        return;
      }

      setIsCheckingDuplicates(true);
      setNotice(null);

      try {
        const matchedUris = currentMatches
          .filter(
            (match) =>
              match.spotify?.uri && (match.status === 'matched' || match.status === 'low_confidence')
          )
          .map((match) => match.spotify!.uri);

        const savedSet = await loadSavedDuplicateSet(matchedUris);

        const withSavedDuplicates = filterSavedDuplicates(currentMatches, savedSet);
        const finalizedMatches = filterBatchDuplicates(withSavedDuplicates);

        matchesRef.current = finalizedMatches;
        setMatches(finalizedMatches);
        setExistingSavedUris(savedSet);

        await persistJob({
          ...activeJobRef.current,
          matches: finalizedMatches,
          existingSavedUris: Array.from(savedSet),
          resumeStep: nextStep,
        });

        setError(null);
        setStep(nextStep);
      } catch (error) {
        setError(getReadableErrorMessage(error));
      } finally {
        setIsCheckingDuplicates(false);
      }
    },
    [loadSavedDuplicateSet, persistJob, setError, setExistingSavedUris, setMatches, setNotice, setStep]
  );

  const startMatching = useCallback(async () => {
    if (isRunningRef.current) return;
    if (!activeJobRef.current) {
      setError('No active transfer job is loaded. Return to VK step and load tracks again.');
      return;
    }

    isRunningRef.current = true;
    pauseRequestedRef.current = false;
    setMatchingError(null);
    setError(null);
    setNotice(null);
    setIsCheckingDuplicates(false);

    try {
      if (vkTracks.length === 0) {
        throw new Error('No tracks loaded. Return to VK step and load tracks first.');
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

      const resolvedBeforeStart = countResolvedMatches(checkpointMatches);
      setMatchingProgress(resolvedBeforeStart, vkTracks.length);
      setMatchingMeta({
        status: 'matching',
        currentTrackName: null,
        currentQuery: null,
        cooldownUntil: null,
      });

      await persistJob({
        ...activeJobRef.current,
        matches: checkpointMatches,
        resumeStep: 'matching',
        matching: {
          ...activeJobRef.current.matching,
          status: 'matching',
          current: resolvedBeforeStart,
          total: vkTracks.length,
          currentTrackName: null,
          currentQuery: null,
          cooldownUntil: null,
          lastError: null,
        },
      });

      const resolvedMatches = await matchTracks(vkTracks, getSearchResults, {
        concurrency: 1,
        existingMatches: checkpointMatches,
        shouldPause: () => pauseRequestedRef.current,
        onMatchResolved: handleMatchResolved,
      });

      matchesRef.current = resolvedMatches;
      setMatches(resolvedMatches);

      if (pauseRequestedRef.current && activeJobRef.current) {
        const resolvedCount = countResolvedMatches(resolvedMatches);
        setMatchingProgress(resolvedCount, vkTracks.length);
        setMatchingMeta({
          status: 'paused',
          currentTrackName: null,
          currentQuery: null,
        });

        await persistJob({
          ...activeJobRef.current,
          matches: resolvedMatches,
          resumeStep: 'matching',
          matching: {
            ...activeJobRef.current.matching,
            status: 'paused',
            current: resolvedCount,
            total: vkTracks.length,
            currentTrackName: null,
            currentQuery: null,
            lastError: null,
          },
        });
        return;
      }

      const retryableCount = countRetryableMatches(resolvedMatches);
      if (retryableCount > 0 && activeJobRef.current) {
        const resolvedCount = countResolvedMatches(resolvedMatches);
        const message = `Spotify requests failed for ${retryableCount} ${
          retryableCount === 1 ? 'track' : 'tracks'
        }. Resume matching to continue from the saved checkpoint.`;

        setMatchingError(message);
        setError(message);
        setMatchingProgress(resolvedCount, vkTracks.length);
        setMatchingMeta({
          status: 'error',
          currentTrackName: null,
          currentQuery: null,
        });

        await persistJob({
          ...activeJobRef.current,
          matches: resolvedMatches,
          resumeStep: 'matching',
          matching: {
            ...activeJobRef.current.matching,
            status: 'failed',
            current: resolvedCount,
            total: vkTracks.length,
            currentTrackName: null,
            currentQuery: null,
            lastError: message,
          },
        });
        return;
      }

      setIsCheckingDuplicates(true);
      const matchedUris = resolvedMatches
        .filter((item) => item.spotify?.uri)
        .map((item) => item.spotify!.uri);

      const savedSet = await loadSavedDuplicateSet(matchedUris);
      const withSavedDuplicates = filterSavedDuplicates(resolvedMatches, savedSet);
      const finalMatches = filterBatchDuplicates(withSavedDuplicates);

      matchesRef.current = finalMatches;
      setMatches(finalMatches);
      setExistingSavedUris(savedSet);
      setMatchingProgress(vkTracks.length, vkTracks.length);
      setMatchingMeta({
        status: 'done',
        currentTrackName: null,
        currentQuery: null,
        cooldownUntil: null,
      });

      if (activeJobRef.current) {
        await persistJob({
          ...activeJobRef.current,
          matches: finalMatches,
          existingSavedUris: Array.from(savedSet),
          resumeStep: 'review',
          matching: {
            ...activeJobRef.current.matching,
            status: 'review_ready',
            current: vkTracks.length,
            total: vkTracks.length,
            currentTrackName: null,
            currentQuery: null,
            cooldownUntil: null,
            lastError: null,
          },
        });
      }

      setStep('review');
    } catch (error) {
      const parsed = parseSerializedAppError(error);
      const message = getReadableErrorMessage(error);

      setMatchingError(message);
      setError(message);
      setIsCheckingDuplicates(false);

      if (!activeJobRef.current) {
        return;
      }

      if (parsed?.code === 'SPOTIFY_RATE_LIMIT') {
        const resolvedCount = countResolvedMatches(matchesRef.current);
        setMatchingProgress(resolvedCount, vkTracks.length);
        setMatchingMeta({
          status: 'rate_limited',
          cooldownUntil: parsed.untilTs ?? null,
          currentTrackName: null,
          currentQuery: null,
        });

        await persistJob({
          ...activeJobRef.current,
          matches: matchesRef.current,
          resumeStep: 'matching',
          matching: {
            ...activeJobRef.current.matching,
            status: 'rate_limited',
            current: resolvedCount,
            total: vkTracks.length,
            currentTrackName: null,
            currentQuery: null,
            cooldownUntil: parsed.untilTs ?? null,
            lastError: message,
          },
        });
      } else {
        const resolvedCount = countResolvedMatches(matchesRef.current);
        setMatchingProgress(resolvedCount, vkTracks.length);
        setMatchingMeta({
          status: 'error',
          currentTrackName: null,
          currentQuery: null,
        });

        await persistJob({
          ...activeJobRef.current,
          matches: matchesRef.current,
          resumeStep: 'matching',
          matching: {
            ...activeJobRef.current.matching,
            status: 'failed',
            current: resolvedCount,
            total: vkTracks.length,
            currentTrackName: null,
            currentQuery: null,
            lastError: message,
          },
        });
      }
    } finally {
      isRunningRef.current = false;
    }
  }, [
    getSearchResults,
    handleMatchResolved,
    persistJob,
    loadSavedDuplicateSet,
    setError,
    setExistingSavedUris,
    setMatches,
    setMatchingMeta,
    setMatchingProgress,
    setNotice,
    setStep,
    vkTracks,
  ]);

  useEffect(() => {
    if (!activeJob || vkTracks.length === 0 || isRunningRef.current || isCheckingDuplicates) {
      return;
    }

    if (
      matchingMeta.status === 'paused' ||
      matchingMeta.status === 'rate_limited' ||
      matchingMeta.status === 'error' ||
      matchingMeta.status === 'done'
    ) {
      return;
    }

    void startMatching();
  }, [activeJob, isCheckingDuplicates, matchingMeta.status, startMatching, vkTracks.length]);

  const handlePause = () => {
    pauseRequestedRef.current = true;
    setMatchingMeta({ status: 'paused' });
  };

  const handleResume = async () => {
    pauseRequestedRef.current = false;
    await startMatching();
  };

  const transferableMatchesCount = matches.filter(
    (match) => match.status === 'matched' && match.spotify !== null
  ).length;
  const hasCurrentResults = matches.some((match) => match.status !== 'pending');
  const canOpenCurrentResults = !isRunningRef.current && !isCheckingDuplicates && hasCurrentResults;
  const detectedRateLimit = findSerializedAppError(
    [activeJob?.matching.lastError, ...matches.map((match) => match.lastError)],
    'SPOTIFY_RATE_LIMIT'
  );
  const rateLimitedMessage =
    detectedRateLimit?.message ||
    activeJob?.matching.lastError ||
    'Spotify search is temporarily rate-limited. Matching progress is saved. Resume after the cooldown.';

  const progress = matchingProgress
    ? Math.round((matchingProgress.current / Math.max(1, matchingProgress.total)) * 100)
    : 0;
  const cooldownLabel = formatCooldown(matchingMeta.cooldownUntil, now);
  const availableAt = formatAvailableAt(matchingMeta.cooldownUntil);
  const canNavigateBack = !isRunningRef.current && !isCheckingDuplicates;
  const canResumeAfterCooldown =
    matchingMeta.status !== 'rate_limited' ||
    !matchingMeta.cooldownUntil ||
    matchingMeta.cooldownUntil <= now;
  const plan = activeJob?.matching.plan;

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center" style={{ maxWidth: '720px' }}>
          {matchingMeta.status === 'error' ? (
            <>
              <h2 className="view-title">Matching paused by an error</h2>
              <p className="view-description">
                {matchingError || 'Matching stopped because Spotify search requests failed.'}
              </p>
            </>
          ) : matchingMeta.status === 'rate_limited' ? (
            <>
              <div className="matching-spinner">
                <div className="matching-spinner-circle"></div>
              </div>
              <h2 className="view-title">Waiting for Spotify cooldown</h2>
              <p className="view-description">{rateLimitedMessage}</p>
            </>
          ) : (
            <>
              <div className="matching-spinner">
                <div className="matching-spinner-circle"></div>
              </div>
              <h2 className="view-title">
                {isCheckingDuplicates
                  ? 'Checking duplicates...'
                  : matchingMeta.status === 'paused'
                    ? 'Matching paused'
                    : 'Matching tracks...'}
              </h2>
            </>
          )}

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

          <div
            style={{
              width: '100%',
              maxWidth: '520px',
              background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-border)',
              borderRadius: '12px',
              padding: '16px',
              textAlign: 'left',
            }}
          >
            <p className="view-description" style={{ marginBottom: '8px' }}>
              Current track: <strong>{matchingMeta.currentTrackName || 'Waiting...'}</strong>
            </p>
            <p className="view-description" style={{ marginBottom: '8px' }}>
              Current query: <strong>{matchingMeta.currentQuery || 'n/a'}</strong>
            </p>
            <p className="view-description" style={{ marginBottom: '8px' }}>
              Cache hits: <strong>{matchingMeta.cacheHits}</strong>
            </p>
            {plan && (
              <p className="view-description" style={{ marginBottom: '8px' }}>
                Unique lookups: <strong>{plan.uniqueSearchQueries}</strong>
              </p>
            )}
            <p className="view-description" style={{ marginBottom: 0 }}>
              Safe mode sends one Spotify search about every{' '}
              <strong>{Math.round(SAFE_SEARCH_INTERVAL_MS / 1000)} seconds</strong>.
            </p>
            {matchingMeta.status === 'rate_limited' && (
              <>
                <p className="view-description" style={{ marginTop: '8px', marginBottom: '8px' }}>
                  Cooldown: <strong>{cooldownLabel}</strong>
                </p>
                {availableAt && (
                  <p className="view-description" style={{ marginBottom: 0 }}>
                    Resume after: <strong>{availableAt}</strong>
                  </p>
                )}
              </>
            )}
          </div>

          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
            {matchingMeta.status === 'matching' && !isCheckingDuplicates ? (
              <button className="btn btn--secondary" onClick={handlePause}>
                Pause Matching
              </button>
            ) : (
              <button
                className="btn btn--primary"
                onClick={() => void handleResume()}
                disabled={!canResumeAfterCooldown}
              >
                {matchingMeta.status === 'rate_limited'
                  ? 'Resume after cooldown'
                  : 'Resume Matching'}
              </button>
            )}
            <button
              className="btn btn--secondary"
              onClick={() => setStep('spotify_auth')}
              disabled={!canNavigateBack}
            >
              Back to Spotify Step
            </button>
            {canOpenCurrentResults && (
              <button
                className="btn btn--secondary"
                onClick={() => void prepareCurrentResults('review')}
                disabled={isCheckingDuplicates}
              >
                Review current results
              </button>
            )}
            {canOpenCurrentResults && transferableMatchesCount > 0 && (
              <button
                className="btn btn--secondary"
                onClick={() => void prepareCurrentResults('transfer')}
                disabled={isCheckingDuplicates}
              >
                Transfer matched tracks now
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
