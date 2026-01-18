import { useState } from 'react';
import { useStore } from '../store';
import { formatAsCSV, formatAsTXT, getDefaultFilename } from '../lib/exporter';
import './VKView.css';

export function SpotifyConnect() {
  const { vkTracks, setError } = useStore();
  const [isConnecting, setIsConnecting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const handleConnect = async () => {
    setIsConnecting(true);
    try {
      await window.api.spotify.connect();
      // The actual connection will be handled by the event listener in App.tsx
    } catch (error) {
      setError((error as Error).message);
      setIsConnecting(false);
    }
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

          {/* Export Options */}
          <div style={{ marginTop: '32px', marginBottom: '24px' }}>
            <h3 style={{ fontSize: '18px', marginBottom: '12px' }}>Export Your Tracks</h3>
            <p className="view-description" style={{ marginBottom: '16px' }}>
              Save your track list to a file:
            </p>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
              <button
                className="btn btn--primary"
                onClick={handleExportCSV}
                disabled={isExporting}
              >
                📊 Export as CSV
              </button>
              <button
                className="btn btn--primary"
                onClick={handleExportTXT}
                disabled={isExporting}
              >
                📄 Export as TXT
              </button>
            </div>
          </div>

          {/* Spotify API Notice */}
          <div
            style={{
              background: '#fff3cd',
              border: '1px solid #ffc107',
              borderRadius: '8px',
              padding: '16px',
              marginTop: '24px',
              marginBottom: '24px',
              maxWidth: '500px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'start', gap: '12px' }}>
              <span style={{ fontSize: '24px' }}>⚠️</span>
              <div style={{ textAlign: 'left' }}>
                <h4 style={{ margin: '0 0 8px 0', fontSize: '16px', color: '#856404' }}>
                  Spotify API Temporarily Unavailable
                </h4>
                <p style={{ margin: 0, fontSize: '14px', color: '#856404', lineHeight: '1.5' }}>
                  Spotify is currently updating their Developer Dashboard. Direct transfer to
                  Spotify is temporarily disabled. You can export your tracks and import them
                  manually once the API is restored.
                </p>
              </div>
            </div>
          </div>

          {/* Disabled Spotify Connection */}
          <button
            className="btn btn--secondary btn--large"
            onClick={handleConnect}
            disabled={true}
            style={{ opacity: 0.5, cursor: 'not-allowed' }}
            title="Spotify API is temporarily unavailable"
          >
            Connect Spotify (Temporarily Unavailable)
          </button>
        </div>
      </div>
    </div>
  );
}
