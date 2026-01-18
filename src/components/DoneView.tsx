import { useStore } from '../store';
import './DoneView.css';

export function DoneView() {
  const { playlistUrl, getStats, matches, reset } = useStore();
  const stats = getStats();
  const notFoundTracks = matches.filter((m) => m.status === 'not_found');

  const handleOpenPlaylist = () => {
    if (playlistUrl) {
      window.api.shell.openExternal(playlistUrl);
    }
  };

  const handleStartOver = () => {
    reset();
  };

  return (
    <div className="view">
      <div className="view-content">
        <div className="done-container">
          <div className="done-success">
            <div className="done-icon">🎉</div>
            <h2 className="view-title">Transfer Complete!</h2>
            <p className="view-description">
              Successfully added {stats.matched} track{stats.matched !== 1 ? 's' : ''} to your
              Spotify playlist
            </p>

            {playlistUrl && (
              <button className="btn btn--primary btn--large" onClick={handleOpenPlaylist}>
                Open in Spotify
              </button>
            )}
          </div>

          {stats.notFound > 0 && (
            <div className="done-not-found">
              <h3 className="done-section-title">
                {stats.notFound} Track{stats.notFound !== 1 ? 's' : ''} Not Found
              </h3>
              <p className="done-section-description">
                These tracks could not be found on Spotify:
              </p>
              <div className="done-tracks-list">
                {notFoundTracks.slice(0, 10).map((match, index) => (
                  <div key={index} className="done-track-item">
                    <span className="done-track-artist">{match.vk.artist}</span>
                    <span className="done-track-separator">—</span>
                    <span className="done-track-title">{match.vk.title}</span>
                  </div>
                ))}
                {notFoundTracks.length > 10 && (
                  <div className="done-track-item done-track-item--more">
                    And {notFoundTracks.length - 10} more...
                  </div>
                )}
              </div>
            </div>
          )}

          {stats.duplicates > 0 && (
            <div className="done-info-box">
              ℹ️ {stats.duplicates} track{stats.duplicates !== 1 ? 's were' : ' was'} skipped
              because they are already in your Spotify library
            </div>
          )}

          <button className="btn btn--secondary" onClick={handleStartOver}>
            Start Over
          </button>
        </div>
      </div>
    </div>
  );
}
