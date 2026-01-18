import { useEffect } from 'react';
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
  const { step, error, setError, setStep } = useStore();

  useEffect(() => {
    // Listen for Spotify connection events
    const handleSpotifyConnected = () => {
      setStep('matching');
    };

    const handleSpotifyError = (errorMessage: string) => {
      setError(errorMessage);
    };

    window.api.on('spotify:connected', handleSpotifyConnected);
    window.api.on('spotify:error', handleSpotifyError);

    // Check if Spotify is already connected
    window.api.spotify.isConnected().then((connected: boolean) => {
      if (connected && step === 'vk_auth') {
        // Skip to VK auth if Spotify is already connected
        console.log('Spotify already connected');
      }
    });

    return () => {
      window.api.off('spotify:connected', handleSpotifyConnected);
      window.api.off('spotify:error', handleSpotifyError);
    };
  }, [setStep, setError, step]);

  const renderStep = () => {
    switch (step) {
      case 'vk_auth':
        return <VKView />;
      case 'spotify_auth':
        return <SpotifyConnect />;
      case 'extracting':
        return <VKView />;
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
        {renderStep()}
      </main>
    </div>
  );
}

export default App;
