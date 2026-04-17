import { useState } from 'react';
import { useStore } from '../store';
import { parseTracksFromImportedFile } from '../lib/importer';
import './VKView.css';

export function VKView() {
  const { setVkTracks, setStep, setError } = useStore();
  const [isVKOpen, setIsVKOpen] = useState(false);
  const [extractMode, setExtractMode] = useState<'standard' | 'deep' | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const handleOpenVK = async () => {
    try {
      await window.api.vk.open();
      setIsVKOpen(true);
    } catch (error) {
      setError((error as Error).message);
    }
  };

  const handleCloseVK = async () => {
    try {
      await window.api.vk.close();
      setIsVKOpen(false);
      setError(null);
    } catch (error) {
      setError((error as Error).message);
    }
  };

  const handleExtract = async (mode: 'standard' | 'deep' = 'standard') => {
    setExtractMode(mode);
    try {
      const tracks = await window.api.vk.extract(mode);
      
      if (tracks.length === 0) {
        setError(
          mode === 'deep'
            ? 'No tracks found even in Deep Extract mode. Please check that you are on vk.com/audio and logged in.'
            : 'No tracks found. Please verify you are on vk.com/audio and try Deep Extract (Fallback).'
        );
        return;
      }

      setVkTracks(tracks);
      await window.api.vk.close();
      setIsVKOpen(false);
      setStep('spotify_auth');
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setExtractMode(null);
    }
  };

  const handleImportTracks = async () => {
    setIsImporting(true);
    try {
      const result = await window.api.file.open([
        { name: 'Track Exports', extensions: ['csv', 'txt'] },
        { name: 'CSV Files', extensions: ['csv'] },
        { name: 'Text Files', extensions: ['txt'] },
      ]);

      if (!result) return;

      const tracks = parseTracksFromImportedFile(result.filePath, result.content);
      if (tracks.length === 0) {
        setError(
          'No valid tracks found in selected file. Use CSV header Artist,Title,Duration or TXT lines in format "Artist - Title".'
        );
        return;
      }

      setError(null);
      setVkTracks(tracks);
      setStep('spotify_auth');
    } catch (error) {
      setError(`Failed to import tracks: ${(error as Error).message}`);
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="view">
      <div className="view-content">
        {!isVKOpen ? (
          <div className="view-center">
            <div className="view-icon">🎵</div>
            <h2 className="view-title">Welcome to VK → Spotify Transfer</h2>
            <p className="view-description">
              This app will help you export your music library from VK.
            </p>
            <div style={{ 
              background: 'rgba(99, 102, 241, 0.1)', 
              border: '1px solid rgba(99, 102, 241, 0.3)',
              borderRadius: '12px',
              padding: '20px',
              marginBottom: '8px',
              textAlign: 'left'
            }}>
              <h3 style={{ fontSize: '16px', marginBottom: '12px', fontWeight: 600 }}>
                📋 What will happen:
              </h3>
              <ol style={{ 
                fontSize: '14px', 
                lineHeight: '1.8', 
                paddingLeft: '20px',
                margin: 0,
                color: 'var(--color-text-secondary)'
              }}>
                <li>You&apos;ll log into VK in an embedded browser</li>
                <li>The app will extract your track list from the page</li>
                <li>You can export tracks to CSV or TXT format</li>
                <li>Your credentials are never stored</li>
              </ol>
            </div>
            <button
              className="btn btn--primary btn--large"
              onClick={handleOpenVK}
              disabled={isImporting}
            >
              🚀 Start - Open VK
            </button>
            <button
              className="btn btn--secondary"
              onClick={handleImportTracks}
              disabled={isImporting}
              style={{ marginTop: '12px' }}
            >
              {isImporting ? 'Importing...' : 'Import Tracks from CSV/TXT'}
            </button>
          </div>
        ) : (
          <>
            <div className="vk-webview-header">
              <div className="vk-webview-title">
                <span className="vk-webview-icon">🌐</span>
                <span>VK Music Browser</span>
              </div>
              <div className="vk-webview-status">
                <span className="status-dot"></span>
                <span>Connected</span>
              </div>
            </div>
            <div className="vk-webview-frame">
              {/* WebView will be rendered here by Electron */}
            </div>
            <div className="vk-view-controls">
              <div className="vk-view-info">
                <p className="vk-view-info-text">
                  ✓ VK browser opened. Please log in and navigate to your music library.
                </p>
                <p className="vk-view-info-text vk-view-info-text--secondary">
                  If standard extraction misses tracks, run Deep Extract (Fallback).
                </p>
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: '12px',
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                }}
              >
                <button
                  className="btn btn--primary btn--large"
                  onClick={() => handleExtract('standard')}
                  disabled={extractMode !== null}
                >
                  {extractMode === 'standard' ? (
                    <>
                      <span className="spinner"></span>
                      Extracting tracks...
                    </>
                  ) : (
                    'Extract My Tracks'
                  )}
                </button>
                <button
                  className="btn btn--secondary"
                  onClick={() => handleExtract('deep')}
                  disabled={extractMode !== null}
                >
                  {extractMode === 'deep' ? 'Deep extracting...' : 'Deep Extract (Fallback)'}
                </button>
                <button
                  className="btn btn--secondary"
                  onClick={handleCloseVK}
                  disabled={extractMode !== null}
                >
                  Back
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
