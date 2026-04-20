import { getReadableErrorMessage } from '../lib/app-error';
import { getDefaultReportFilename } from '../lib/exporter';
import { formatJobReportAsJSON, formatMatchReportAsCSV } from '../lib/report-export';
import { useStore } from '../store';
import './DoneView.css';

export function DoneView() {
  const {
    activeJob,
    getStats,
    matches,
    reset,
    setActiveJob,
    setError,
    setNotice,
    setResumeJobPreview,
    transferMeta,
  } = useStore();
  const stats = getStats();
  const notFoundTracks = matches.filter((match) => match.status === 'not_found');
  const userSkippedTracks = matches.filter((match) => match.status === 'user_skipped');
  const playlistUrl = transferMeta.playlistUrl || activeJob?.transfer.playlistUrl || null;

  const handleOpenPlaylist = () => {
    if (playlistUrl) {
      void window.api.shell.openExternal(playlistUrl);
    }
  };

  const handleExportReport = async (extension: 'csv' | 'json') => {
    if (!activeJob) {
      setError('No active transfer job loaded.');
      return;
    }

    try {
      const content =
        extension === 'csv'
          ? formatMatchReportAsCSV(matches)
          : formatJobReportAsJSON(activeJob);
      const savedPath = await window.api.file.save(
        content,
        getDefaultReportFilename(extension),
        [
          extension === 'csv'
            ? { name: 'CSV Files', extensions: ['csv'] }
            : { name: 'JSON Files', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ]
      );

      if (!savedPath) return;

      const savedJob = await window.api.jobs.upsert({
        ...activeJob,
        reportExportedAt: new Date().toISOString(),
      });
      setActiveJob(savedJob);
      await window.api.jobs.clearActive();
      setNotice(`Saved to: ${savedPath}`);
      setError(null);
    } catch (error) {
      setError(`Failed to export report: ${getReadableErrorMessage(error)}`);
    }
  };

  const handleStartOver = async () => {
    try {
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

  return (
    <div className="view">
      <div className="view-content">
        <div className="done-container">
          <div className="done-success">
            <div className="done-icon">🎉</div>
            <h2 className="view-title">Transfer complete</h2>
            <p className="view-description">
              {stats.matched} matched tracks were transferred to Spotify.
            </p>

            {playlistUrl && (
              <button className="btn btn--primary btn--large" onClick={handleOpenPlaylist}>
                Open in Spotify
              </button>
            )}

            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn btn--secondary" onClick={() => void handleExportReport('csv')}>
                Export report CSV
              </button>
              <button className="btn btn--secondary" onClick={() => void handleExportReport('json')}>
                Export report JSON
              </button>
            </div>
          </div>

          <div className="done-info-box">
            Duplicate breakdown: {stats.duplicateSaved} already in Spotify library,{' '}
            {stats.duplicateBatch} duplicates inside this import.
          </div>

          {notFoundTracks.length > 0 && (
            <div className="done-not-found">
              <h3 className="done-section-title">
                {notFoundTracks.length} track{notFoundTracks.length !== 1 ? 's' : ''} not found
              </h3>
              <p className="done-section-description">
                These tracks still had no suitable Spotify result after review:
              </p>
              <div className="done-tracks-list">
                {notFoundTracks.slice(0, 10).map((match, index) => (
                  <div key={index} className="done-track-item">
                    <span className="done-track-artist">{match.vk.artist}</span>
                    <span className="done-track-separator">—</span>
                    <span className="done-track-title">{match.vk.title}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {userSkippedTracks.length > 0 && (
            <div className="done-not-found">
              <h3 className="done-section-title">
                {userSkippedTracks.length} track{userSkippedTracks.length !== 1 ? 's' : ''} skipped
              </h3>
              <p className="done-section-description">
                These items were excluded manually during confirm:
              </p>
              <div className="done-tracks-list">
                {userSkippedTracks.slice(0, 10).map((match, index) => (
                  <div key={index} className="done-track-item">
                    <span className="done-track-artist">{match.vk.artist}</span>
                    <span className="done-track-separator">—</span>
                    <span className="done-track-title">{match.vk.title}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button className="btn btn--secondary" onClick={() => void handleStartOver()}>
            Start Over
          </button>
        </div>
      </div>
    </div>
  );
}
