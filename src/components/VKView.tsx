import { useEffect, useMemo, useState } from 'react';
import { getReadableErrorMessage } from '../lib/app-error';
import { createTrackFingerprint } from '../lib/fingerprint';
import { parseTracksFromImportedFile } from '../lib/importer';
import {
  canReuseJobForTrackSet,
  createEmptyJob,
  createLocalJobId,
  isTransferJobDone,
  type TransferJob,
} from '../lib/job-types';
import { estimateMatchingPlan } from '../lib/matcher';
import type { VKTrack } from '../lib/types';
import { useStore } from '../store';
import './VKView.css';

type VkStatePayload = {
  state: 'opening' | 'loading' | 'ready' | 'cleaning' | 'closed';
  url?: string;
};

type VkExtractionProgressPayload = {
  mode: 'standard' | 'deep';
  phase: 'initial' | 'incremental' | 'to_bottom' | 'final_pass' | 'complete';
  uniqueTracks: number;
  scrollCount: number;
  maxScrolls: number;
  atBottom: boolean;
};

function formatUpdatedAt(value: string): string {
  return new Date(value).toLocaleString();
}

function formatResumeSummary(job: TransferJob): string | null {
  const transferredCount = job.transfer.transferredTrackUris?.length || 0;

  if (job.resumeStep === 'matching') {
    return transferredCount > 0
      ? `${job.matching.current} / ${job.matching.total} processed, ${transferredCount} already transferred`
      : `${job.matching.current} / ${job.matching.total} processed`;
  }

  if (job.resumeStep === 'transfer' && job.transfer.totalBatches > 0) {
    return `${job.transfer.completedBatchIndexes.length} / ${job.transfer.totalBatches} batches added`;
  }

  if ((job.resumeStep === 'review' || job.resumeStep === 'confirm') && transferredCount > 0) {
    return `${transferredCount} tracks already transferred to Spotify`;
  }

  return null;
}

function formatVkState(state: VkStatePayload['state']): string {
  if (state === 'opening') return 'Opening temporary VK session';
  if (state === 'loading') return 'Loading VK audio page';
  if (state === 'ready') return 'Ready';
  if (state === 'cleaning') return 'Clearing VK session data';
  return 'Closed';
}

function formatMode(mode: 'standard' | 'deep'): string {
  return mode === 'deep' ? 'Deep' : 'Standard';
}

export function VKView() {
  const {
    activeJob,
    resumeJobPreview,
    hydrateFromJob,
    reset,
    resetForNewTrackSet,
    setActiveJob,
    setError,
    setNotice,
    setResumeJobPreview,
    setStep,
  } = useStore();
  const [isVKOpen, setIsVKOpen] = useState(false);
  const [extractMode, setExtractMode] = useState<'standard' | 'deep' | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [vkState, setVkState] = useState<VkStatePayload['state']>('closed');
  const [progress, setProgress] = useState<VkExtractionProgressPayload | null>(null);

  const resumeSummary = useMemo(
    () => (resumeJobPreview ? formatResumeSummary(resumeJobPreview) : null),
    [resumeJobPreview]
  );

  useEffect(() => {
    const handleVkState = (payload: VkStatePayload) => {
      setVkState(payload.state);
      setIsVKOpen(payload.state !== 'closed');

      if (payload.state === 'closed') {
        setExtractMode(null);
        setProgress(null);
      }
    };

    const handleVkProgress = (payload: VkExtractionProgressPayload) => {
      setProgress(payload);
    };

    window.api.on('vk:state', handleVkState);
    window.api.on('vk:extractionProgress', handleVkProgress);

    return () => {
      window.api.off('vk:state', handleVkState);
      window.api.off('vk:extractionProgress', handleVkProgress);
    };
  }, []);

  const persistTrackSet = async (
    tracks: VKTrack[],
    source: TransferJob['source']
  ): Promise<{ job: TransferJob; reused: boolean }> => {
    const fingerprint = createTrackFingerprint(tracks);
    const sourceJob = activeJob || resumeJobPreview;
    const reusableJob =
      !isTransferJobDone(sourceJob) && canReuseJobForTrackSet(sourceJob, tracks, fingerprint)
        ? sourceJob
        : null;

    if (reusableJob) {
      const savedJob = await window.api.jobs.upsert({
        ...reusableJob,
        source,
      });
      hydrateFromJob(savedJob);
      setActiveJob(savedJob);
      setResumeJobPreview(null);
      setNotice('Reused saved progress for this track list.');
      return { job: savedJob, reused: true };
    }

    resetForNewTrackSet(tracks, fingerprint);
    const newJob = createEmptyJob({
      id: createLocalJobId(),
      fingerprint,
      tracks,
      plan: estimateMatchingPlan(tracks),
      source,
    });
    const savedJob = await window.api.jobs.upsert(newJob);
    setActiveJob(savedJob);
    setResumeJobPreview(null);
    setNotice(null);
    return { job: savedJob, reused: false };
  };

  const handleOpenVK = async () => {
    try {
      setError(null);
      setNotice(null);
      await window.api.vk.open();
    } catch (error) {
      setError(getReadableErrorMessage(error));
    }
  };

  const handleCloseVK = async () => {
    try {
      await window.api.vk.close();
      setError(null);
    } catch (error) {
      setError(getReadableErrorMessage(error));
    }
  };

  const handleResumeJob = () => {
    if (!resumeJobPreview) return;
    hydrateFromJob(resumeJobPreview);
    setResumeJobPreview(null);
    setStep(resumeJobPreview.resumeStep);
  };

  const handleDiscardResumeJob = async () => {
    if (!resumeJobPreview) return;

    try {
      await window.api.jobs.delete(resumeJobPreview.id);
      setResumeJobPreview(null);
      reset();
    } catch (error) {
      setError(getReadableErrorMessage(error));
    }
  };

  const handleExtract = async (mode: 'standard' | 'deep') => {
    setExtractMode(mode);
    setProgress(null);

    try {
      const tracks = await window.api.vk.extract(mode);

      if (tracks.length === 0) {
        setError(
          mode === 'deep'
            ? 'Deep Extract also found no tracks. Check that you are signed in and viewing your VK audio list.'
            : 'No tracks were found. Make sure you are on vk.com/audio, wait until the list is visible, then try Deep Extract.'
        );
        return;
      }

      const { job, reused } = await persistTrackSet(tracks, {
        kind: 'vk',
        importedFilePath: null,
        extractMode: mode,
      });

      await window.api.vk.close();
      setError(null);
      setStep(reused ? job.resumeStep : 'spotify_auth');
    } catch (error) {
      setError(getReadableErrorMessage(error));
    } finally {
      setExtractMode(null);
    }
  };

  const handleImportTracks = async () => {
    setIsImporting(true);

    try {
      const result = await window.api.file.open([
        { name: 'Track Exports', extensions: ['csv', 'txt'] },
        { name: 'CSV Files', extensions: ['csv'] },
        { name: 'Text Files', extensions: ['txt'] },
      ]);

      if (!result) return;

      const tracks = parseTracksFromImportedFile(result.filePath, result.content);
      if (tracks.length === 0) {
        setError(
          'No valid tracks found in the selected file. Use CSV header Artist,Title,Duration or TXT lines in format "Artist - Title".'
        );
        return;
      }

      const { job, reused } = await persistTrackSet(tracks, {
        kind: 'import',
        importedFilePath: result.filePath,
        extractMode: null,
      });

      setError(null);
      setStep(reused ? job.resumeStep : 'spotify_auth');
    } catch (error) {
      setError(`Failed to import tracks: ${getReadableErrorMessage(error)}`);
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="view">
      <div className="view-content">
        {!isVKOpen ? (
          <div className="view-center" style={{ maxWidth: '640px' }}>
            <div className="view-icon">🎵</div>
            <h2 className="view-title">Welcome to VK → Spotify Transfer</h2>
            <p className="view-description">
              Load your VK track list, connect Spotify, then review and transfer only the matches
              you want to keep.
            </p>

            {resumeJobPreview && (
              <div
                style={{
                  width: '100%',
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '16px',
                  padding: '20px',
                  textAlign: 'left',
                }}
              >
                <h3 style={{ fontSize: '18px', marginBottom: '10px' }}>Resume previous transfer</h3>
                <p className="view-description" style={{ marginBottom: '8px' }}>
                  {resumeJobPreview.vkTracks.length} tracks, step:{' '}
                  <strong>{resumeJobPreview.resumeStep}</strong>
                </p>
                <p className="view-description" style={{ marginBottom: '8px' }}>
                  Last updated: <strong>{formatUpdatedAt(resumeJobPreview.updatedAt)}</strong>
                </p>
                {resumeSummary && (
                  <p className="view-description" style={{ marginBottom: '16px' }}>
                    {resumeSummary}
                  </p>
                )}
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                  <button className="btn btn--primary" onClick={handleResumeJob}>
                    Resume previous transfer
                  </button>
                  <button className="btn btn--secondary" onClick={() => void handleDiscardResumeJob()}>
                    Discard saved progress
                  </button>
                </div>
              </div>
            )}

            <div
              style={{
                width: '100%',
                background: 'rgba(15, 23, 42, 0.04)',
                border: '1px solid var(--color-border)',
                borderRadius: '16px',
                padding: '20px',
                textAlign: 'left',
              }}
            >
              <h3 style={{ fontSize: '18px', marginBottom: '12px' }}>Privacy &amp; Security</h3>
              <ul style={{ paddingLeft: '20px', margin: 0, color: 'var(--color-text-secondary)' }}>
                <li>You sign in to VK yourself inside a temporary browser session.</li>
                <li>The app reads only artist, title, and duration from the page.</li>
                <li>VK session data is cleared when you close the VK browser.</li>
              </ul>
            </div>

            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn btn--primary btn--large" onClick={handleOpenVK} disabled={isImporting}>
                Start - Open VK
              </button>
              <button
                className="btn btn--secondary"
                onClick={() => void handleImportTracks()}
                disabled={isImporting}
              >
                {isImporting ? 'Importing...' : 'Import Tracks from CSV/TXT'}
              </button>
            </div>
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
                <span>{formatVkState(vkState)}</span>
              </div>
            </div>
            <div className="vk-webview-frame" />
            <div className="vk-view-controls">
              <div className="vk-view-info">
                <p className="vk-view-info-text">
                  {formatVkState(vkState)}. Navigate to <strong>vk.com/audio</strong> and wait until
                  your list is visible.
                </p>
                <p className="vk-view-info-text vk-view-info-text--secondary">
                  Temporary VK session — cleared on close
                </p>
              </div>

              {progress && (
                <div
                  style={{
                    width: '100%',
                    maxWidth: '520px',
                    background: 'var(--color-bg)',
                    border: '1px solid var(--color-border)',
                    borderRadius: '12px',
                    padding: '16px',
                    textAlign: 'left',
                  }}
                >
                  <p className="vk-view-info-text">Mode: {formatMode(progress.mode)}</p>
                  <p className="vk-view-info-text">Phase: {progress.phase}</p>
                  <p className="vk-view-info-text">Unique tracks found: {progress.uniqueTracks}</p>
                  <p className="vk-view-info-text">
                    Scroll pass: {progress.scrollCount} / {progress.maxScrolls || 0}
                  </p>
                  <p className="vk-view-info-text vk-view-info-text--secondary">
                    Reached bottom: {progress.atBottom ? 'Yes' : 'No'}
                  </p>
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  gap: '12px',
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                }}
              >
                <button
                  className="btn btn--primary btn--large"
                  onClick={() => void handleExtract('standard')}
                  disabled={extractMode !== null}
                >
                  {extractMode === 'standard' ? (
                    <>
                      <span className="spinner"></span>
                      Extracting...
                    </>
                  ) : (
                    'Extract My Tracks'
                  )}
                </button>
                <button
                  className="btn btn--secondary"
                  onClick={() => void handleExtract('deep')}
                  disabled={extractMode !== null}
                >
                  {extractMode === 'deep' ? 'Deep extracting...' : 'Deep Extract'}
                </button>
                <button
                  className="btn btn--secondary"
                  onClick={() => void handleCloseVK()}
                  disabled={extractMode !== null}
                >
                  Back
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
