import { useEffect, useMemo, useState } from 'react';
import { getReadableErrorMessage } from '../lib/app-error';
import type { TransferJob } from '../lib/job-types';
import {
  buildSearchCacheKey,
  buildSearchQuery,
  matchTrack,
  reconcileReviewedMatches,
} from '../lib/matcher';
import type { MatchCandidate, MatchResult, SearchStrategy, SpotifyTrack } from '../lib/types';
import { useStore } from '../store';
import './ConfirmView.css';
import './TransferView.css';

function formatDurationSeconds(seconds?: number): string {
  if (typeof seconds !== 'number') return 'n/a';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatDurationMs(durationMs?: number): string {
  if (typeof durationMs !== 'number') return 'n/a';
  return `${Math.floor(durationMs / 60000)}:${String(
    Math.floor((durationMs % 60000) / 1000)
  ).padStart(2, '0')}`;
}

function getBestCandidate(match: MatchResult): MatchCandidate | null {
  if (match.candidates.length > 0) {
    return match.candidates[0];
  }

  if (match.spotify) {
    return {
      spotify: match.spotify,
      confidence: match.confidence,
      query: match.query,
      strategy: match.strategy,
      score:
        match.score || {
          artistScore: 0,
          titleScore: 0,
          durationScore: null,
          combinedScore: match.confidence,
          durationDeltaMs: null,
          notes: [],
        },
    };
  }

  return null;
}

function toMatchedFromCandidate(match: MatchResult, candidate: MatchCandidate): MatchResult {
  return {
    ...match,
    spotify: candidate.spotify,
    confidence: candidate.confidence,
    status: 'matched',
    query: candidate.query,
    cacheKey: buildSearchCacheKey(candidate.query, candidate.strategy),
    strategy: candidate.strategy,
    score: candidate.score,
    duplicateReason: null,
    lastError: null,
    reviewedAt: new Date().toISOString(),
  };
}

export function ConfirmView() {
  const {
    activeJob,
    existingSavedUris,
    getUnresolvedMatches,
    matches,
    setActiveJob,
    setError,
    setMatches,
    setNotice,
    setStep,
  } = useStore();
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [customQueries, setCustomQueries] = useState<Record<number, string>>({});
  const [busyIndex, setBusyIndex] = useState<number | null>(null);

  const unresolvedItems = useMemo(
    () =>
      matches
        .map((match, index) => ({ match, index }))
        .filter(({ match }) =>
          ['low_confidence', 'not_found', 'retry_failed'].includes(match.status)
        ),
    [matches]
  );
  const visibleUnresolved = getUnresolvedMatches();

  useEffect(() => {
    if (visibleUnresolved.length === 0) {
      setStep('transfer');
    }
  }, [setStep, visibleUnresolved.length]);

  const persistMatches = async (nextMatches: MatchResult[], jobOverride?: TransferJob) => {
    if (!activeJob && !jobOverride) {
      throw new Error('No active transfer job loaded.');
    }

    const baseJob = jobOverride || activeJob!;
    const normalizedMatches = reconcileReviewedMatches(nextMatches, existingSavedUris);
    const hasRemainingUnresolved = normalizedMatches.some((match) =>
      ['low_confidence', 'not_found', 'retry_failed'].includes(match.status)
    );
    setMatches(normalizedMatches);

    const savedJob = await window.api.jobs.upsert({
      ...baseJob,
      matches: normalizedMatches,
      resumeStep: hasRemainingUnresolved ? 'confirm' : 'transfer',
    });

    setActiveJob(savedJob);
    return savedJob;
  };

  const updateMatch = async (index: number, nextMatch: MatchResult) => {
    const nextMatches = matches.map((match, currentIndex) =>
      currentIndex === index ? nextMatch : match
    );
    await persistMatches(nextMatches);
  };

  const handleAcceptBest = async (index: number) => {
    const match = matches[index];
    const candidate = getBestCandidate(match);
    if (!candidate) {
      setError('No candidate is available to accept for this row.');
      return;
    }

    try {
      setBusyIndex(index);
      await updateMatch(index, toMatchedFromCandidate(match, candidate));
      setError(null);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    } finally {
      setBusyIndex(null);
    }
  };

  const handleSkip = async (index: number) => {
    try {
      setBusyIndex(index);
      await updateMatch(index, {
        ...matches[index],
        status: 'user_skipped',
        reviewedAt: new Date().toISOString(),
      });
      setError(null);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    } finally {
      setBusyIndex(null);
    }
  };

  const handleUseAlternative = async (index: number, candidate: MatchCandidate) => {
    try {
      setBusyIndex(index);
      await updateMatch(index, toMatchedFromCandidate(matches[index], candidate));
      setError(null);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    } finally {
      setBusyIndex(null);
    }
  };

  const handleRematch = async (
    index: number,
    strategy: SearchStrategy,
    customQuery?: string
  ) => {
    if (!activeJob) {
      setError('No active transfer job loaded.');
      return;
    }

    if (strategy === 'custom' && !customQuery?.trim()) {
      setError('Enter a custom query before running manual rematch.');
      return;
    }

    let workingJob = activeJob;

    const searchFn = async (query: string): Promise<SpotifyTrack[]> => {
      const key = buildSearchCacheKey(query, strategy);
      const cached = workingJob.queryCache[key];

      if (cached) {
        return cached.results;
      }

      const results = await window.api.spotify.search(query);
      workingJob = await window.api.jobs.upsert({
        ...workingJob,
        queryCache: {
          ...workingJob.queryCache,
          [key]: {
            key,
            query,
            strategy,
            results,
            savedAt: new Date().toISOString(),
          },
        },
      });
      setActiveJob(workingJob);

      return results;
    };

    try {
      setBusyIndex(index);
      setNotice(null);
      setError(null);

      const rematched = await matchTrack(matches[index].vk, searchFn, strategy, customQuery);
      const nextMatch: MatchResult = {
        ...rematched,
        reviewedAt: matches[index].reviewedAt,
      };

      await persistMatches(
        matches.map((match, currentIndex) => (currentIndex === index ? nextMatch : match)),
        workingJob
      );
      setExpandedIndex(index);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    } finally {
      setBusyIndex(null);
    }
  };

  const handleAcceptAll75Plus = async () => {
    if (!activeJob) {
      setError('No active transfer job loaded.');
      return;
    }

    try {
      const nextMatches = matches.map((match) => {
        if (match.status === 'low_confidence' && match.confidence >= 75) {
          const candidate = getBestCandidate(match);
          if (candidate) {
            return toMatchedFromCandidate(match, candidate);
          }
        }

        return match;
      });

      await persistMatches(nextMatches);
      setError(null);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    }
  };

  const handleSkipAllUnresolved = async () => {
    if (!activeJob) {
      setError('No active transfer job loaded.');
      return;
    }

    try {
      const nextMatches = matches.map((match) =>
        ['low_confidence', 'not_found', 'retry_failed'].includes(match.status)
          ? {
              ...match,
              status: 'user_skipped' as const,
              reviewedAt: new Date().toISOString(),
            }
          : match
      );

      await persistMatches(nextMatches);
      setError(null);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    }
  };

  const handleMoveToTransfer = async () => {
    if (!activeJob) {
      setStep('transfer');
      return;
    }

    try {
      const savedJob = await window.api.jobs.upsert({
        ...activeJob,
        resumeStep: 'transfer',
      });
      setActiveJob(savedJob);
      setStep('transfer');
      setError(null);
    } catch (error) {
      setError(`Failed to save job state: ${getReadableErrorMessage(error)}`);
    }
  };

  return (
    <div className="view">
      <div className="view-content">
        <div className="confirm-container">
          <div className="confirm-header">
            <h2 className="view-title">Confirm unresolved matches</h2>
            <p className="view-description">
              Resolve low-confidence, not-found, and retry-failed rows before transfer.
            </p>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn btn--secondary" onClick={() => void handleAcceptAll75Plus()}>
                Accept all 75%+
              </button>
              <button className="btn btn--secondary" onClick={() => void handleSkipAllUnresolved()}>
                Skip all unresolved
              </button>
              <button className="btn btn--secondary" onClick={() => void handleMoveToTransfer()}>
                Transfer matched tracks only
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {unresolvedItems.map(({ match, index }) => {
              const bestCandidate = getBestCandidate(match);
              const isExpanded = expandedIndex === index;
              const isBusy = busyIndex === index;
              const defaultCustomQuery =
                customQueries[index] ?? buildSearchQuery(match.vk, 'artist_title');

              return (
                <div
                  key={`${match.vk.artist}-${match.vk.title}-${index}`}
                  style={{
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-border)',
                    borderRadius: '16px',
                    padding: '20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      gap: '16px',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div style={{ flex: '1 1 260px' }}>
                      <div className="confirm-track-label">VK Track</div>
                      <div className="confirm-track-title">{match.vk.artist} - {match.vk.title}</div>
                      <div className="confirm-track-artist">
                        Duration: {formatDurationSeconds(match.vk.duration)}
                      </div>
                    </div>

                    <div style={{ flex: '1 1 260px' }}>
                      <div className="confirm-track-label">Best Candidate</div>
                      {bestCandidate ? (
                        <>
                          <div className="confirm-track-title">{bestCandidate.spotify.name}</div>
                          <div className="confirm-track-artist">
                            {bestCandidate.spotify.artists.join(', ')}
                          </div>
                          <div className="confirm-track-duration">
                            Confidence {bestCandidate.confidence}% | Spotify duration{' '}
                            {formatDurationMs(bestCandidate.spotify.durationMs)}
                          </div>
                        </>
                      ) : (
                        <div className="confirm-track-artist">No candidate yet</div>
                      )}
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      gap: '10px',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                    }}
                  >
                    <span className="confirm-track-duration">Status: {match.status}</span>
                    {match.lastError && (
                      <span className="confirm-track-duration">Last error: {match.lastError}</span>
                    )}
                    {match.score?.durationDeltaMs !== null && (
                      <span className="confirm-track-duration">
                        Duration delta: {match.score?.durationDeltaMs} ms
                      </span>
                    )}
                  </div>

                  <div className="confirm-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                    <button
                      className="btn btn--primary"
                      onClick={() => void handleAcceptBest(index)}
                      disabled={!bestCandidate || isBusy}
                    >
                      Accept best
                    </button>
                    <button
                      className="btn btn--danger"
                      onClick={() => void handleSkip(index)}
                      disabled={isBusy}
                    >
                      Skip
                    </button>
                    <button
                      className="btn btn--secondary"
                      onClick={() => setExpandedIndex(isExpanded ? null : index)}
                      disabled={isBusy}
                    >
                      {isExpanded ? 'Hide tools' : 'Show tools'}
                    </button>
                  </div>

                  {isExpanded && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '16px',
                        borderTop: '1px solid var(--color-border)',
                        paddingTop: '16px',
                      }}
                    >
                      <div>
                        <div className="confirm-track-label" style={{ marginBottom: '8px' }}>
                          Alternatives
                        </div>
                        {match.candidates.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            {match.candidates.map((candidate) => (
                              <div
                                key={`${candidate.spotify.uri}-${candidate.strategy}`}
                                style={{
                                  background: 'var(--color-bg)',
                                  border: '1px solid var(--color-border)',
                                  borderRadius: '12px',
                                  padding: '12px',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: '8px',
                                }}
                              >
                                <div style={{ fontWeight: 600 }}>
                                  {candidate.spotify.name} ({candidate.confidence}%)
                                </div>
                                <div className="confirm-track-artist">
                                  {candidate.spotify.artists.join(', ')}
                                </div>
                                <div className="confirm-track-duration">
                                  Strategy: {candidate.strategy} | Query: {candidate.query}
                                </div>
                                <button
                                  className="btn btn--secondary"
                                  onClick={() => void handleUseAlternative(index, candidate)}
                                  disabled={isBusy}
                                >
                                  Use this candidate
                                </button>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="confirm-track-artist">No alternatives available yet.</div>
                        )}
                      </div>

                      <div>
                        <div className="confirm-track-label" style={{ marginBottom: '8px' }}>
                          Rematch tools
                        </div>
                        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                          <button
                            className="btn btn--secondary"
                            onClick={() => void handleRematch(index, 'artist_title')}
                            disabled={isBusy}
                          >
                            Retry default
                          </button>
                          <button
                            className="btn btn--secondary"
                            onClick={() => void handleRematch(index, 'artist_title_clean')}
                            disabled={isBusy}
                          >
                            Clean query
                          </button>
                          <button
                            className="btn btn--secondary"
                            onClick={() => void handleRematch(index, 'title_only')}
                            disabled={isBusy}
                          >
                            Title only
                          </button>
                          <button
                            className="btn btn--secondary"
                            onClick={() => void handleRematch(index, 'artist_title_translit')}
                            disabled={isBusy}
                          >
                            Transliteration
                          </button>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            gap: '10px',
                            marginTop: '12px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <input
                            className="transfer-input"
                            type="text"
                            value={defaultCustomQuery}
                            onChange={(event) =>
                              setCustomQueries((current) => ({
                                ...current,
                                [index]: event.target.value,
                              }))
                            }
                            placeholder="Custom Spotify query"
                            style={{ flex: '1 1 320px' }}
                          />
                          <button
                            className="btn btn--secondary"
                            onClick={() => void handleRematch(index, 'custom', defaultCustomQuery)}
                            disabled={isBusy}
                          >
                            Run custom query
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
