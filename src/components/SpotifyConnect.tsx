import { useEffect, useMemo, useState } from 'react';
import { getReadableErrorMessage } from '../lib/app-error';
import { formatAsCSV, formatAsTXT, getDefaultTrackExportFilename } from '../lib/exporter';
import { estimateMatchingPlan, SAFE_SEARCH_INTERVAL_MS } from '../lib/matcher';
import { useStore } from '../store';
import './VKView.css';

function formatMinutes(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  return `${minutes} min`;
}

function formatEstimateRange(optimisticMs: number, conservativeMs: number): string {
  return `~${formatMinutes(optimisticMs)}-${formatMinutes(conservativeMs)}`;
}

export function SpotifyConnect() {
  const {
    activeJob,
    vkTracks,
    setError,
    setNotice,
    setResumeJobPreview,
    setStep,
    reset,
  } = useStore();
  const [isConnecting, setIsConnecting] = useState(false);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isExporting, setIsExporting] = useState(false);

  const matchingPlan = useMemo(
    () => activeJob?.matching.plan ?? estimateMatchingPlan(vkTracks),
    [activeJob, vkTracks]
  );

  useEffect(() => {
    let cancelled = false;

    const verifyExistingSession = async () => {
      setIsCheckingSession(true);

      try {
        const isSpotifyReady = await window.api.spotify.verifyConnection();
        if (cancelled) return;

        if (isSpotifyReady) {
          setError(null);
          setStep('matching');
          return;
        }
      } catch (error) {
        if (!cancelled) {
          setError(`Failed to verify Spotify session: ${getReadableErrorMessage(error)}`);
        }
      }

      if (!cancelled) {
        setIsCheckingSession(false);
      }
    };

    const handleSpotifyConnected = () => {
      if (cancelled) return;
      setIsCheckingSession(false);
      setIsConnecting(false);
    };

    const handleSpotifyError = (payload: unknown) => {
      if (cancelled) return;
      setIsCheckingSession(false);
      setIsConnecting(false);
      setError(getReadableErrorMessage(payload));
    };

    void verifyExistingSession();

    window.api.on('spotify:connected', handleSpotifyConnected);
    window.api.on('spotify:error', handleSpotifyError);

    return () => {
      cancelled = true;
      window.api.off('spotify:connected', handleSpotifyConnected);
      window.api.off('spotify:error', handleSpotifyError);
    };
  }, [setError, setStep]);

  const handleConnect = async () => {
    if (isConnecting || isCheckingSession) return;

    setIsConnecting(true);
    setNotice(null);

    try {
      await window.api.spotify.connect();
    } catch (error) {
      setError(getReadableErrorMessage(error));
      setIsConnecting(false);
    }
  };

  const handleBackToVK = async () => {
    await window.api.vk.close().catch(() => undefined);
    setError(null);
    setNotice(null);
    setStep('vk_auth');
  };

  const handleStartOver = async () => {
    try {
      await window.api.vk.close().catch(() => undefined);
      if (activeJob) {
        await window.api.jobs.delete(activeJob.id);
      } else {
        await window.api.jobs.clearActive();
      }
      setResumeJobPreview(null);
      reset();
    } catch (error) {
      setError(getReadableErrorMessage(error));
    }
  };

  const handleExport = async (extension: 'csv' | 'txt') => {
    setIsExporting(true);

    try {
      const content = extension === 'csv' ? formatAsCSV(vkTracks) : formatAsTXT(vkTracks);
      const savedPath = await window.api.file.save(
        content,
        getDefaultTrackExportFilename(extension),
        [
          extension === 'csv'
            ? { name: 'CSV Files', extensions: ['csv'] }
            : { name: 'Text Files', extensions: ['txt'] },
          { name: 'All Files', extensions: ['*'] },
        ]
      );

      if (savedPath) {
        setError(null);
        setNotice(`Saved to: ${savedPath}`);
      }
    } catch (error) {
      setError(`Failed to export ${extension.toUpperCase()}: ${getReadableErrorMessage(error)}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center" style={{ maxWidth: '680px' }}>
          <div className="view-icon">✓</div>
          <h2 className="view-title">Spotify preflight</h2>
          <p className="view-description">
            {vkTracks.length} tracks loaded and ready for Spotify matching.
          </p>

          <div
            style={{
              width: '100%',
              background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-border)',
              borderRadius: '16px',
              padding: '20px',
              textAlign: 'left',
            }}
          >
            <h3 style={{ fontSize: '18px', marginBottom: '12px' }}>Matching safe mode</h3>
            <p className="view-description" style={{ marginBottom: '10px' }}>
              Matching stays conservative to reduce Spotify search rate-limit risk. The app sends
              about one Spotify search every <strong>{Math.round(SAFE_SEARCH_INTERVAL_MS / 1000)} seconds</strong>
              , caches repeated lookups, and saves progress so long cooldowns can be resumed later.
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '12px',
              }}
            >
              <div>
                <div style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                  Tracks loaded
                </div>
                <div style={{ fontSize: '24px', fontWeight: 700 }}>{matchingPlan.totalTracks}</div>
              </div>
              <div>
                <div style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                  Unique Spotify lookups
                </div>
                <div style={{ fontSize: '24px', fontWeight: 700 }}>
                  {matchingPlan.uniqueSearchQueries}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                  Saved repeated lookups
                </div>
                <div style={{ fontSize: '24px', fontWeight: 700 }}>
                  {matchingPlan.savedSearches}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                  Estimated safe-mode time
                </div>
                <div style={{ fontSize: '24px', fontWeight: 700 }}>
                  {formatEstimateRange(
                    matchingPlan.optimisticDurationMs,
                    matchingPlan.conservativeDurationMs
                  )}
                </div>
              </div>
            </div>
            <p className="view-description" style={{ marginTop: '12px', marginBottom: 0 }}>
              Spotify does not publish an exact fixed throughput for Search, especially in
              development mode, so the app cannot promise a precise transfer speed.
            </p>
          </div>

          <div style={{ width: '100%' }}>
            <h3 style={{ fontSize: '18px', marginBottom: '12px' }}>Optional backup export</h3>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                className="btn btn--secondary"
                onClick={() => void handleExport('csv')}
                disabled={isExporting}
              >
                Export as CSV
              </button>
              <button
                className="btn btn--secondary"
                onClick={() => void handleExport('txt')}
                disabled={isExporting}
              >
                Export as TXT
              </button>
            </div>
          </div>

          <p className="view-description" style={{ marginBottom: 0 }}>
            {isCheckingSession
              ? 'Checking for an existing Spotify session before opening a new authorization window.'
              : 'Connect Spotify to continue, or go back to reload a different VK track set.'}
          </p>

          <button
            className="btn btn--primary btn--large"
            onClick={() => void handleConnect()}
            disabled={isConnecting || isCheckingSession || isExporting}
          >
            {isCheckingSession
              ? 'Checking Spotify Session...'
              : isConnecting
                ? 'Connecting to Spotify...'
                : 'Connect Spotify'}
          </button>

          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              className="btn btn--secondary"
              onClick={() => void handleBackToVK()}
              disabled={isConnecting || isCheckingSession || isExporting}
            >
              Back to VK Step
            </button>
            <button
              className="btn btn--secondary"
              onClick={() => void handleStartOver()}
              disabled={isConnecting || isCheckingSession || isExporting}
            >
              Start Over
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
