import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { formatAsCSV, formatAsTXT, getDefaultFilename } from '../lib/exporter';
import {
  SAFE_SEARCH_INTERVAL_MS,
  SAFE_SEARCHES_PER_30_SECONDS,
  estimateMatchingPlan,
} from '../lib/matcher';
import './VKView.css';

function formatEstimatedDuration(ms: number): string {
  const totalMinutes = Math.ceil(ms / 60000);
  if (totalMinutes < 1) return 'less than a minute';

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) return `${totalMinutes} min`;
  if (minutes === 0) return `${hours} h`;
  return `${hours} h ${minutes} min`;
}

export function SpotifyConnect() {
  const { vkTracks, setError, setStep, reset } = useStore();
  const [isConnecting, setIsConnecting] = useState(false);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const matchingPlan = estimateMatchingPlan(vkTracks);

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
          setError(`Failed to verify Spotify session: ${(error as Error).message}`);
        }
      }

      if (!cancelled) {
        setIsCheckingSession(false);
      }
    };

    const handleSpotifyConnected = () => {
      setIsCheckingSession(false);
      setIsConnecting(false);
    };

    const handleSpotifyError = () => {
      setIsCheckingSession(false);
      setIsConnecting(false);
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
    try {
      await window.api.spotify.connect();
      // The actual connection will be handled by the event listener in App.tsx
    } catch (error) {
      setError((error as Error).message);
      setIsConnecting(false);
    }
  };

  const handleBackToVK = async () => {
    await window.api.vk.close().catch(() => undefined);
    setError(null);
    setStep('vk_auth');
  };

  const handleStartOver = async () => {
    await window.api.vk.close().catch(() => undefined);
    reset();
  };

  const handleExportCSV = async () => {
    setIsExporting(true);
    try {
      const content = formatAsCSV(vkTracks);
      const filename = getDefaultFilename('csv');
      const filters = [
        { name: 'CSV Files', extensions: ['csv'] },
        { name: 'All Files', extensions: ['*'] },
      ];

      const savedPath = await window.api.file.save(content, filename, filters);
      if (savedPath) {
        setError(null);
        // Success notification could be added here
      }
    } catch (error) {
      setError(`Failed to export CSV: ${(error as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportTXT = async () => {
    setIsExporting(true);
    try {
      const content = formatAsTXT(vkTracks);
      const filename = getDefaultFilename('txt');
      const filters = [
        { name: 'Text Files', extensions: ['txt'] },
        { name: 'All Files', extensions: ['*'] },
      ];

      const savedPath = await window.api.file.save(content, filename, filters);
      if (savedPath) {
        setError(null);
        // Success notification could be added here
      }
    } catch (error) {
      setError(`Failed to export TXT: ${(error as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center">
          <div className="view-icon">✓</div>
          <h2 className="view-title">Tracks Extracted Successfully!</h2>
          <p className="view-description">
            Found <strong>{vkTracks.length}</strong> track{vkTracks.length !== 1 ? 's' : ''} in
            your VK library.
          </p>

          <div
            style={{
              marginTop: '20px',
              marginBottom: '8px',
              padding: '18px',
              borderRadius: '12px',
              textAlign: 'left',
              background: 'rgba(15, 23, 42, 0.04)',
              border: '1px solid rgba(15, 23, 42, 0.08)',
              maxWidth: '640px',
              marginInline: 'auto',
            }}
          >
            <h3 style={{ fontSize: '16px', marginBottom: '10px', fontWeight: 600 }}>
              Spotify Matching Safe Mode
            </h3>
            <p className="view-description" style={{ marginBottom: '8px' }}>
              Spotify does not publish an exact Web API search quota, so the app cannot truthfully
              guarantee a fixed maximum number of tracks per run.
            </p>
            <p className="view-description" style={{ marginBottom: '8px' }}>
              To reduce rate-limit risk, matching now sends one Spotify search about every{' '}
              <strong>{Math.round(SAFE_SEARCH_INTERVAL_MS / 1000)} seconds</strong>, which is about{' '}
              <strong>{SAFE_SEARCHES_PER_30_SECONDS} searches per 30 seconds</strong>.
            </p>
            <p className="view-description" style={{ marginBottom: 0 }}>
              This import should require about <strong>{matchingPlan.uniqueSearchQueries}</strong>{' '}
              Spotify lookups after deduplication, saving roughly{' '}
              <strong>{matchingPlan.savedSearches}</strong> repeated lookups. Estimated matching
              time: <strong>{formatEstimatedDuration(matchingPlan.estimatedDurationMs)}</strong>.
            </p>
          </div>

          {/* Export Options */}
          <div style={{ marginTop: '32px', marginBottom: '24px' }}>
            <h3 style={{ fontSize: '18px', marginBottom: '12px' }}>Optional: Export Backup</h3>
            <p className="view-description" style={{ marginBottom: '16px' }}>
              Save your track list to CSV or TXT before transfer:
            </p>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
              <button
                className="btn btn--secondary"
                onClick={handleExportCSV}
                disabled={isExporting}
              >
                📊 Export as CSV
              </button>
              <button
                className="btn btn--secondary"
                onClick={handleExportTXT}
                disabled={isExporting}
              >
                📄 Export as TXT
              </button>
            </div>
          </div>

          <p className="view-description" style={{ marginBottom: '16px' }}>
            {isCheckingSession
              ? 'Checking for an existing Spotify session before opening a new authorization window.'
              : 'Continue with direct transfer by connecting your Spotify account.'}
          </p>

          <button
            className="btn btn--primary btn--large"
            onClick={handleConnect}
            disabled={isConnecting || isCheckingSession || isExporting}
          >
            {isCheckingSession
              ? 'Checking Spotify Session...'
              : isConnecting
                ? 'Connecting to Spotify...'
                : 'Connect Spotify'}
          </button>
          <div
            style={{
              marginTop: '12px',
              display: 'flex',
              gap: '12px',
              justifyContent: 'center',
              flexWrap: 'wrap',
            }}
          >
            <button
              className="btn btn--secondary"
              onClick={handleBackToVK}
              disabled={isConnecting || isCheckingSession || isExporting}
            >
              Back to VK Step
            </button>
            <button
              className="btn btn--secondary"
              onClick={handleStartOver}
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
