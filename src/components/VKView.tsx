import { useState, useEffect } from 'react';
import { useStore } from '../store';
import './VKView.css';

export function VKView() {
  const { setVkTracks, setStep, setError } = useStore();
  const [isVKOpen, setIsVKOpen] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);

  const handleOpenVK = async () => {
    try {
      await window.api.vk.open();
      setIsVKOpen(true);
    } catch (error) {
      setError((error as Error).message);
    }
  };

  const handleExtract = async () => {
    setIsExtracting(true);
    try {
      const tracks = await window.api.vk.extract();
      
      if (tracks.length === 0) {
        setError('No tracks found. Please make sure you are logged in to VK and have tracks in your library.');
        setIsExtracting(false);
        return;
      }

      setVkTracks(tracks);
      await window.api.vk.close();
      setIsVKOpen(false);
      setStep('spotify_auth');
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setIsExtracting(false);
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
                <li>You'll log into VK in an embedded browser</li>
                <li>The app will extract your track list from the page</li>
                <li>You can export tracks to CSV or TXT format</li>
                <li>Your credentials are never stored</li>
              </ol>
            </div>
            <button className="btn btn--primary btn--large" onClick={handleOpenVK}>
              🚀 Start - Open VK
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
                  Once logged in, click the button below to extract your tracks.
                </p>
              </div>
              <button
                className="btn btn--primary btn--large"
                onClick={handleExtract}
                disabled={isExtracting}
              >
                {isExtracting ? (
                  <>
                    <span className="spinner"></span>
                    Extracting tracks...
                  </>
                ) : (
                  'Extract My Tracks'
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
