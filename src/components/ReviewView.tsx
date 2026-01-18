import { useStore } from '../store';
import './ReviewView.css';

export function ReviewView() {
  const { getStats, getNeedsConfirmation, setStep } = useStore();
  const stats = getStats();
  const needsConfirmation = getNeedsConfirmation();

  const handleNext = () => {
    if (needsConfirmation.length > 0) {
      setStep('confirm');
    } else {
      setStep('transfer');
    }
  };

  const handleSkipToTransfer = () => {
    setStep('transfer');
  };

  return (
    <div className="view">
      <div className="view-content">
        <div className="review-container">
          <h2 className="view-title">Review Matches</h2>
          <p className="view-description">
            Here is what we found from your {stats.total} VK tracks:
          </p>

          <div className="stats-grid">
            <div className="stat-card stat-card--success">
              <div className="stat-icon">✓</div>
              <div className="stat-value">{stats.matched}</div>
              <div className="stat-label">Matched</div>
            </div>

            {stats.lowConfidence > 0 && (
              <div className="stat-card stat-card--warning">
                <div className="stat-icon">⚠</div>
                <div className="stat-value">{stats.lowConfidence}</div>
                <div className="stat-label">Need Confirmation</div>
              </div>
            )}

            {stats.notFound > 0 && (
              <div className="stat-card stat-card--error">
                <div className="stat-icon">✗</div>
                <div className="stat-value">{stats.notFound}</div>
                <div className="stat-label">Not Found</div>
              </div>
            )}

            {stats.duplicates > 0 && (
              <div className="stat-card stat-card--neutral">
                <div className="stat-icon">○</div>
                <div className="stat-value">{stats.duplicates}</div>
                <div className="stat-label">Already in Spotify</div>
              </div>
            )}
          </div>

          <div className="review-actions">
            {needsConfirmation.length > 0 ? (
              <>
                <button className="btn btn--primary btn--large" onClick={handleNext}>
                  Review {needsConfirmation.length} Uncertain Match
                  {needsConfirmation.length > 1 ? 'es' : ''}
                </button>
                <button className="btn btn--secondary" onClick={handleSkipToTransfer}>
                  Skip to Transfer
                </button>
              </>
            ) : (
              <button className="btn btn--primary btn--large" onClick={handleNext}>
                Continue to Transfer
              </button>
            )}
          </div>

          {stats.matched + stats.lowConfidence === 0 && (
            <div className="review-warning">
              <p>
                No tracks were matched. This might happen if:
              </p>
              <ul>
                <li>The tracks are not available on Spotify</li>
                <li>Track names are very different between VK and Spotify</li>
                <li>There was an issue with the extraction</li>
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
