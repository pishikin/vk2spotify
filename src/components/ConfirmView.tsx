import { useState } from 'react';
import { useStore } from '../store';
import './ConfirmView.css';

export function ConfirmView() {
  const { getNeedsConfirmation, updateMatchStatus, matches, setStep } = useStore();
  const needsConfirmation = getNeedsConfirmation();
  const [currentIndex, setCurrentIndex] = useState(0);

  if (needsConfirmation.length === 0) {
    setStep('transfer');
    return null;
  }

  const currentMatch = needsConfirmation[currentIndex];
  const matchIndex = matches.indexOf(currentMatch);

  const handleAccept = () => {
    updateMatchStatus(matchIndex, 'matched');
    goToNext();
  };

  const handleSkip = () => {
    updateMatchStatus(matchIndex, 'skipped');
    goToNext();
  };

  const goToNext = () => {
    if (currentIndex < needsConfirmation.length - 1) {
      setCurrentIndex(currentIndex + 1);
    } else {
      setStep('transfer');
    }
  };

  const progress = ((currentIndex + 1) / needsConfirmation.length) * 100;

  return (
    <div className="view">
      <div className="view-content">
        <div className="confirm-container">
          <div className="confirm-header">
            <h2 className="view-title">Confirm Uncertain Matches</h2>
            <p className="view-description">
              {currentIndex + 1} of {needsConfirmation.length}
            </p>
            <div className="progress-bar">
              <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>

          <div className="confirm-match">
            <div className="confirm-track">
              <div className="confirm-track-label">VK Track</div>
              <div className="confirm-track-info">
                <div className="confirm-track-title">{currentMatch.vk.title}</div>
                <div className="confirm-track-artist">{currentMatch.vk.artist}</div>
                {currentMatch.vk.duration && (
                  <div className="confirm-track-duration">
                    {Math.floor(currentMatch.vk.duration / 60)}:
                    {String(currentMatch.vk.duration % 60).padStart(2, '0')}
                  </div>
                )}
              </div>
            </div>

            <div className="confirm-arrow">
              <svg
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M5 12H19M19 12L12 5M19 12L12 19"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            <div className="confirm-track">
              <div className="confirm-track-label">
                Spotify Match ({currentMatch.confidence}% confidence)
              </div>
              {currentMatch.spotify && (
                <div className="confirm-track-info">
                  <div className="confirm-track-title">{currentMatch.spotify.name}</div>
                  <div className="confirm-track-artist">
                    {currentMatch.spotify.artists.join(', ')}
                  </div>
                  <div className="confirm-track-duration">
                    {Math.floor(currentMatch.spotify.durationMs / 60000)}:
                    {String(Math.floor((currentMatch.spotify.durationMs % 60000) / 1000)).padStart(
                      2,
                      '0'
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="confirm-actions">
            <button className="btn btn--danger" onClick={handleSkip}>
              ✗ Skip
            </button>
            <button className="btn btn--primary btn--large" onClick={handleAccept}>
              ✓ Add to Playlist
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
