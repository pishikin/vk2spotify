import { useEffect } from 'react';
import { getReadableErrorMessage } from './lib/app-error';
import { useStore } from './store';
import { Steps } from './components/Steps';
import { VKView } from './components/VKView';
import { SpotifyConnect } from './components/SpotifyConnect';
import { MatchingView } from './components/MatchingView';
import { ReviewView } from './components/ReviewView';
import { ConfirmView } from './components/ConfirmView';
import { TransferView } from './components/TransferView';
import { DoneView } from './components/DoneView';
import { ErrorBanner } from './components/ErrorBanner';
import './App.css';

function App() {
  const { step, error, notice, setError, setNotice } = useStore();

  useEffect(() => {
    let cancelled = false;

    const handleSpotifyConnected = () => {
      const state = useStore.getState();
      if (state.step === 'spotify_auth' && state.vkTracks.length > 0) {
        state.setError(null);
        state.setStep('matching');
      }
    };

    const handleSpotifyError = (payload: unknown) => {
      if (cancelled) return;
      useStore.getState().setError(getReadableErrorMessage(payload));
    };

    const loadActiveJobPreview = async () => {
      try {
        const activeJob = await window.api.jobs.getActive();
        if (cancelled || !activeJob || activeJob.transfer.status === 'done') {
          return;
        }

        useStore.getState().setResumeJobPreview(activeJob);
      } catch (error) {
        if (!cancelled) {
          useStore.getState().setError(getReadableErrorMessage(error));
        }
      }
    };

    window.api.on('spotify:connected', handleSpotifyConnected);
    window.api.on('spotify:error', handleSpotifyError);
    void loadActiveJobPreview();

    return () => {
      cancelled = true;
      window.api.off('spotify:connected', handleSpotifyConnected);
      window.api.off('spotify:error', handleSpotifyError);
    };
  }, [setError]);

  const renderStep = () => {
    switch (step) {
      case 'vk_auth':
        return <VKView />;
      case 'spotify_auth':
        return <SpotifyConnect />;
      case 'matching':
        return <MatchingView />;
      case 'review':
        return <ReviewView />;
      case 'confirm':
        return <ConfirmView />;
      case 'transfer':
        return <TransferView />;
      case 'done':
        return <DoneView />;
      default:
        return <VKView />;
    }
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1 className="app-title">VK → Spotify</h1>
        <Steps currentStep={step} />
      </header>

      <main className="app-main">
        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
        {notice && (
          <div
            style={{
              marginBottom: '16px',
              padding: '14px 16px',
              borderRadius: '12px',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              background: 'rgba(16, 185, 129, 0.08)',
              color: 'var(--color-text)',
              display: 'flex',
              justifyContent: 'space-between',
              gap: '16px',
              alignItems: 'center',
            }}
          >
            <span>{notice}</span>
            <button className="btn btn--secondary" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
        {renderStep()}
      </main>
    </div>
  );
}

export default App;
