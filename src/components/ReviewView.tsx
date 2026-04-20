import { getReadableErrorMessage } from '../lib/app-error';
import { getDefaultReportFilename } from '../lib/exporter';
import { formatJobReportAsJSON, formatMatchReportAsCSV } from '../lib/report-export';
import { useStore } from '../store';
import './ReviewView.css';

export function ReviewView() {
  const {
    activeJob,
    getNeedsConfirmation,
    getStats,
    getUnresolvedMatches,
    matches,
    setActiveJob,
    setError,
    setNotice,
    setStep,
  } = useStore();
  const stats = getStats();
  const needsConfirmation = getNeedsConfirmation();
  const unresolvedMatches = getUnresolvedMatches();
  const isPartialMatchingReview =
    Boolean(activeJob) && activeJob.matching.current < activeJob.matching.total;

  const moveToStep = async (nextStep: 'confirm' | 'transfer') => {
    if (!activeJob) {
      setStep(nextStep);
      return;
    }

    try {
      const savedJob = await window.api.jobs.upsert({
        ...activeJob,
        resumeStep: nextStep,
      });
      setActiveJob(savedJob);
      setStep(nextStep);
      setError(null);
    } catch (error) {
      setError(`Failed to save job state: ${getReadableErrorMessage(error)}`);
    }
  };

  const exportReport = async (extension: 'csv' | 'json') => {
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
      setNotice(`Saved to: ${savedPath}`);
      setError(null);
    } catch (error) {
      setError(`Failed to export report: ${getReadableErrorMessage(error)}`);
    }
  };

  return (
    <div className="view">
      <div className="view-content">
        <div className="review-container">
          <h2 className="view-title">
            {isPartialMatchingReview ? 'Review current matches' : 'Review matches'}
          </h2>
          <p className="view-description">
            {isPartialMatchingReview
              ? `Matching paused after ${activeJob!.matching.current} of ${activeJob!.matching.total} tracks. You can review the current results or transfer only the matched subset now.`
              : `Matching finished for ${stats.total} VK tracks. Review the breakdown below before moving to confirm or transfer.`}
          </p>

          <div className="stats-grid">
            <div className="stat-card stat-card--success">
              <div className="stat-icon">✓</div>
              <div className="stat-value">{stats.matched}</div>
              <div className="stat-label">Matched</div>
            </div>
            <div className="stat-card stat-card--warning">
              <div className="stat-icon">?</div>
              <div className="stat-value">{stats.lowConfidence}</div>
              <div className="stat-label">Low confidence</div>
            </div>
            <div className="stat-card stat-card--error">
              <div className="stat-icon">✗</div>
              <div className="stat-value">{stats.notFound}</div>
              <div className="stat-label">Not found</div>
            </div>
            <div className="stat-card stat-card--neutral">
              <div className="stat-icon">♥</div>
              <div className="stat-value">{stats.duplicateSaved}</div>
              <div className="stat-label">Already in library</div>
            </div>
            <div className="stat-card stat-card--neutral">
              <div className="stat-icon">≡</div>
              <div className="stat-value">{stats.duplicateBatch}</div>
              <div className="stat-label">Duplicate in import</div>
            </div>
            <div className="stat-card stat-card--warning">
              <div className="stat-icon">↻</div>
              <div className="stat-value">{stats.retryFailed}</div>
              <div className="stat-label">Retry failed</div>
            </div>
            <div className="stat-card stat-card--neutral">
              <div className="stat-icon">⊘</div>
              <div className="stat-value">{stats.userSkipped}</div>
              <div className="stat-label">User skipped</div>
            </div>
          </div>

          {unresolvedMatches.length > 0 && (
            <div
              style={{
                marginTop: '24px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <h3 style={{ fontSize: '18px' }}>Unresolved summary</h3>
              {unresolvedMatches.slice(0, 8).map((match, index) => (
                <div
                  key={`${match.vk.artist}-${match.vk.title}-${index}`}
                  style={{
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-border)',
                    borderRadius: '12px',
                    padding: '14px 16px',
                  }}
                >
                  <div style={{ fontWeight: 600 }}>
                    {match.vk.artist} - {match.vk.title}
                  </div>
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: '14px' }}>
                    Status: {match.status}
                    {match.spotify ? ` | Best candidate: ${match.spotify.name}` : ''}
                    {match.lastError ? ` | Error: ${match.lastError}` : ''}
                  </div>
                </div>
              ))}
              {unresolvedMatches.length > 8 && (
                <div style={{ color: 'var(--color-text-secondary)', fontSize: '14px' }}>
                  And {unresolvedMatches.length - 8} more unresolved items.
                </div>
              )}
            </div>
          )}

          <div
            style={{
              display: 'flex',
              gap: '12px',
              flexWrap: 'wrap',
              justifyContent: 'center',
              marginTop: '32px',
            }}
          >
            <button className="btn btn--secondary" onClick={() => void exportReport('csv')}>
              Export report CSV
            </button>
            <button className="btn btn--secondary" onClick={() => void exportReport('json')}>
              Export report JSON
            </button>
          </div>

          <div className="review-actions">
            {needsConfirmation.length > 0 || stats.notFound > 0 || stats.retryFailed > 0 ? (
              <>
                <button className="btn btn--primary btn--large" onClick={() => void moveToStep('confirm')}>
                  Review unresolved matches
                </button>
                <button className="btn btn--secondary" onClick={() => void moveToStep('transfer')}>
                  Transfer matched tracks only
                </button>
              </>
            ) : (
              <button className="btn btn--primary btn--large" onClick={() => void moveToStep('transfer')}>
                Continue to Transfer
              </button>
            )}
          </div>

          {stats.matched === 0 && (
            <div className="review-warning">
              <p>No tracks are ready to transfer yet.</p>
              <ul>
                <li>Review unresolved matches in Confirm.</li>
                <li>Retry failed lookups or run manual rematch queries.</li>
                <li>Export the report if you want a local audit before continuing.</li>
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
