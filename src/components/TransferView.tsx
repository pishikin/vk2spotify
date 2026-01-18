import { useState } from 'react';
import { useStore } from '../store';
import './MatchingView.css';
import './TransferView.css';

export function TransferView() {
  const {
    getConfirmedMatches,
    setPlaylistUrl,
    setStep,
    setError,
    transferProgress,
    setTransferProgress,
  } = useStore();

  const [playlistName, setPlaylistName] = useState(
    `VK Import ${new Date().toISOString().split('T')[0]}`
  );
  const [isTransferring, setIsTransferring] = useState(false);

  const confirmedMatches = getConfirmedMatches();
  const trackUris = confirmedMatches
    .filter((m) => m.spotify)
    .map((m) => m.spotify!.uri);

  const handleTransfer = async () => {
    if (trackUris.length === 0) {
      setError('No tracks to transfer');
      return;
    }

    setIsTransferring(true);

    try {
      // Simulate progress (since we're adding in batches)
      const totalBatches = Math.ceil(trackUris.length / 100);
      for (let i = 0; i < totalBatches; i++) {
        setTransferProgress(i + 1, totalBatches);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      const url = await window.api.spotify.createPlaylist(playlistName, trackUris);
      setPlaylistUrl(url);
      setStep('done');
    } catch (error) {
      setError((error as Error).message);
      setIsTransferring(false);
    }
  };

  const progress = transferProgress
    ? Math.round((transferProgress.current / transferProgress.total) * 100)
    : 0;

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center">
          {!isTransferring ? (
            <>
              <div className="view-icon">📝</div>
              <h2 className="view-title">Create Playlist</h2>
              <p className="view-description">
                Ready to create a playlist with {trackUris.length} track
                {trackUris.length !== 1 ? 's' : ''}
              </p>

              <div className="transfer-form">
                <label className="transfer-label">
                  Playlist Name
                  <input
                    type="text"
                    className="transfer-input"
                    value={playlistName}
                    onChange={(e) => setPlaylistName(e.target.value)}
                    placeholder="Enter playlist name"
                  />
                </label>

                <button
                  className="btn btn--primary btn--large"
                  onClick={handleTransfer}
                  disabled={!playlistName.trim() || trackUris.length === 0}
                >
                  Create Playlist
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="matching-spinner">
                <div className="matching-spinner-circle"></div>
              </div>
              <h2 className="view-title">Creating playlist...</h2>
              {transferProgress && (
                <>
                  <p className="view-description">
                    Adding tracks to Spotify...
                  </p>
                  <div className="progress-bar">
                    <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
                  </div>
                  <p className="progress-percentage">{progress}%</p>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
