import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { matchTracks, filterDuplicates } from '../lib/matcher';
import './MatchingView.css';

export function MatchingView() {
  const {
    vkTracks,
    setMatches,
    setExistingUris,
    setStep,
    setError,
    matchingProgress,
    setMatchingProgress,
  } = useStore();

  const [status, setStatus] = useState<'loading_existing' | 'matching' | 'done'>('loading_existing');

  useEffect(() => {
    startMatching();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startMatching = async () => {
    try {
      // Step 1: Get existing tracks from Spotify
      setStatus('loading_existing');
      const existingUrisArray = await window.api.spotify.getExisting();
      const existingUrisSet = new Set<string>(existingUrisArray);
      setExistingUris(existingUrisSet);

      // Step 2: Match tracks
      setStatus('matching');
      const matches = await matchTracks(
        vkTracks,
        (query) => window.api.spotify.search(query),
        (current, total) => {
          setMatchingProgress(current, total);
        }
      );

      // Step 3: Filter duplicates
      const filteredMatches = filterDuplicates(matches, existingUrisSet);
      setMatches(filteredMatches);

      setStatus('done');
      
      // Move to review step after a short delay
      setTimeout(() => {
        setStep('review');
      }, 1000);
    } catch (error) {
      setError((error as Error).message);
    }
  };

  const progress = matchingProgress
    ? Math.round((matchingProgress.current / matchingProgress.total) * 100)
    : 0;

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center">
          <div className="matching-spinner">
            <div className="matching-spinner-circle"></div>
          </div>
          
          <h2 className="view-title">
            {status === 'loading_existing' && 'Loading your Spotify library...'}
            {status === 'matching' && 'Matching tracks...'}
            {status === 'done' && 'Done!'}
          </h2>
          
          {status === 'matching' && matchingProgress && (
            <>
              <p className="view-description">
                {matchingProgress.current} / {matchingProgress.total} tracks processed
              </p>
              <div className="progress-bar">
                <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
              </div>
              <p className="progress-percentage">{progress}%</p>
            </>
          )}

          {status === 'loading_existing' && (
            <p className="view-description">
              Checking for duplicates in your library...
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
