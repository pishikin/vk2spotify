import { useEffect, useMemo, useRef, useState } from 'react';
import { getReadableErrorMessage } from '../lib/app-error';
import type { TransferJob } from '../lib/job-types';
import { useStore } from '../store';
import './MatchingView.css';
import './TransferView.css';

type PlaylistProgressPayload = {
  stage: 'creating_playlist' | 'adding_items' | 'done';
  playlistId: string | null;
  playlistUrl: string | null;
  totalBatches: number;
  completedBatchIndexes: number[];
  currentBatchIndex: number | null;
};

function getPlaylistProgressStatus(
  stage: PlaylistProgressPayload['stage']
): 'creating_playlist' | 'adding_items' | 'done' {
  if (stage === 'creating_playlist') {
    return 'creating_playlist';
  }

  if (stage === 'adding_items') {
    return 'adding_items';
  }

  return 'done';
}

function getPreparedTransferStatus(hasPlaylistId: boolean): 'partial' | 'creating_playlist' {
  if (hasPlaylistId) {
    return 'partial';
  }

  return 'creating_playlist';
}

function getTransferErrorStatus(isPartial: boolean): 'partial' | 'error' {
  if (isPartial) {
    return 'partial';
  }

  return 'error';
}

function getPersistedTransferFailureStatus(isPartial: boolean): 'partial' | 'failed' {
  if (isPartial) {
    return 'partial';
  }

  return 'failed';
}

function getTransferStatusLabel(status: TransferViewStatus): string {
  if (status === 'creating_playlist') {
    return 'Creating playlist';
  }

  if (status === 'adding_items') {
    return 'Adding tracks';
  }

  if (status === 'partial') {
    return 'Partial transfer saved';
  }

  if (status === 'done') {
    return 'Transfer complete';
  }

  return 'Ready';
}

function getPartialTransferResumeStep(hasRetryFailed: boolean): 'matching' | 'confirm' {
  if (hasRetryFailed) {
    return 'matching';
  }

  return 'confirm';
}

function shouldResumeIncompleteTransfer(job: TransferJob, pendingTrackUris: string[]): boolean {
  return (
    Boolean(job.transfer.playlistId) &&
    job.transfer.totalBatches > 0 &&
    job.transfer.completedBatchIndexes.length < job.transfer.totalBatches &&
    job.transfer.totalUris === pendingTrackUris.length
  );
}

type TransferViewStatus = 'idle' | 'creating_playlist' | 'adding_items' | 'partial' | 'done' | 'error';

export function TransferView() {
  const {
    activeJob,
    getTransferableMatches,
    getUnresolvedMatches,
    setActiveJob,
    setError,
    setNotice,
    setStep,
    setTransferMeta,
    setTransferProgress,
    transferMeta,
    transferProgress,
  } = useStore();
  const [playlistName, setPlaylistName] = useState(
    activeJob?.transfer.playlistName || `VK Import ${new Date().toISOString().split('T')[0]}`
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const activeJobRef = useRef<TransferJob | null>(activeJob);

  useEffect(() => {
    activeJobRef.current = activeJob;
  }, [activeJob]);

  const confirmedMatches = getTransferableMatches();
  const unresolvedMatches = getUnresolvedMatches();
  const confirmedTrackUris = useMemo(
    () => Array.from(new Set(confirmedMatches.map((match) => match.spotify!.uri))),
    [confirmedMatches]
  );
  const transferredTrackUris = useMemo(
    () => activeJob?.transfer.transferredTrackUris ?? [],
    [activeJob?.transfer.transferredTrackUris]
  );
  const transferredTrackUriSet = useMemo(
    () => new Set(transferredTrackUris),
    [transferredTrackUris]
  );
  const pendingTrackUris = useMemo(
    () => confirmedTrackUris.filter((uri) => !transferredTrackUriSet.has(uri)),
    [confirmedTrackUris, transferredTrackUriSet]
  );
  const hasRetryFailedMatches = unresolvedMatches.some((match) => match.status === 'retry_failed');
  const returnStep = getPartialTransferResumeStep(hasRetryFailedMatches);
  const hasExistingPlaylist = Boolean(transferMeta.playlistId || activeJob?.transfer.playlistId);
  const hasPartialTransfer =
    Boolean(transferMeta.playlistId) &&
    (transferProgress?.current || 0) < (transferProgress?.total || 0);

  useEffect(() => {
    const onPlaylistProgress = async (payload: PlaylistProgressPayload) => {
      const nextStatus = getPlaylistProgressStatus(payload.stage);

      setTransferMeta({
        status: nextStatus,
        playlistId: payload.playlistId,
        playlistUrl: payload.playlistUrl,
        completedBatchIndexes: payload.completedBatchIndexes,
      });
      setTransferProgress(payload.completedBatchIndexes.length, payload.totalBatches);

      if (!activeJobRef.current) return;

      const savedJob = await window.api.jobs.upsert({
        ...activeJobRef.current,
        resumeStep: 'transfer',
        transfer: {
          ...activeJobRef.current.transfer,
          status: nextStatus,
          playlistName,
          playlistId: payload.playlistId,
          playlistUrl: payload.playlistUrl,
          transferredTrackUris: activeJobRef.current.transfer.transferredTrackUris || [],
          totalUris: activeJobRef.current.transfer.totalUris || pendingTrackUris.length,
          totalBatches: payload.totalBatches,
          completedBatchIndexes: payload.completedBatchIndexes,
          nextBatchIndex: payload.completedBatchIndexes.length,
          lastError: null,
        },
      });

      activeJobRef.current = savedJob;
      setActiveJob(savedJob);
    };

    window.api.on('spotify:playlistProgress', onPlaylistProgress);
    return () => window.api.off('spotify:playlistProgress', onPlaylistProgress);
  }, [pendingTrackUris.length, playlistName, setActiveJob, setTransferMeta, setTransferProgress]);

  useEffect(() => {
    if (activeJob?.resumeStep === 'done') {
      setStep('done');
    }
  }, [activeJob, setStep]);

  const handleOpenPlaylist = () => {
    if (transferMeta.playlistUrl) {
      void window.api.shell.openExternal(transferMeta.playlistUrl);
    }
  };

  const handleReturnToPendingWork = async () => {
    if (!activeJobRef.current) {
      setStep(returnStep);
      return;
    }

    try {
      const savedJob = await window.api.jobs.upsert({
        ...activeJobRef.current,
        resumeStep: returnStep,
      });
      activeJobRef.current = savedJob;
      setActiveJob(savedJob);
      setStep(returnStep);
      setError(null);
    } catch (error) {
      setError(`Failed to save job state: ${getReadableErrorMessage(error)}`);
    }
  };

  const handleTransfer = async () => {
    if (!activeJobRef.current) {
      setError('No active transfer job loaded.');
      return;
    }

    if (confirmedTrackUris.length === 0) {
      setError('No matched Spotify tracks are available to transfer.');
      return;
    }

    if (pendingTrackUris.length === 0) {
      setNotice('All currently matched tracks are already transferred to the target playlist.');
      setError(null);
      return;
    }

    const totalBatches = Math.ceil(pendingTrackUris.length / 100);
    const isResumingTransfer = shouldResumeIncompleteTransfer(activeJobRef.current, pendingTrackUris);
    const completedBatchIndexes = isResumingTransfer
      ? activeJobRef.current.transfer.completedBatchIndexes
      : [];

    try {
      setIsSubmitting(true);
      setError(null);
      setNotice(null);

      const preparedJob = await window.api.jobs.upsert({
        ...activeJobRef.current,
        resumeStep: 'transfer',
        transfer: {
          ...activeJobRef.current.transfer,
          status: getPreparedTransferStatus(Boolean(activeJobRef.current.transfer.playlistId)),
          playlistName: playlistName.trim(),
          transferredTrackUris: activeJobRef.current.transfer.transferredTrackUris || [],
          totalUris: pendingTrackUris.length,
          totalBatches,
          completedBatchIndexes,
          nextBatchIndex: completedBatchIndexes.length,
          lastError: null,
        },
      });

      activeJobRef.current = preparedJob;
      setActiveJob(preparedJob);
      setTransferMeta({
        status: getPreparedTransferStatus(Boolean(preparedJob.transfer.playlistId)),
        playlistId: preparedJob.transfer.playlistId,
        playlistUrl: preparedJob.transfer.playlistUrl,
        playlistName: playlistName.trim(),
        completedBatchIndexes: preparedJob.transfer.completedBatchIndexes,
      });
      setTransferProgress(preparedJob.transfer.completedBatchIndexes.length, totalBatches);

      const result = await window.api.spotify.createPlaylistDetailed({
        name: playlistName.trim(),
        uris: pendingTrackUris,
        existingPlaylistId: preparedJob.transfer.playlistId,
        existingPlaylistUrl: preparedJob.transfer.playlistUrl,
        completedBatchIndexes: preparedJob.transfer.completedBatchIndexes,
      });

      const mergedTransferredTrackUris = Array.from(
        new Set([
          ...((activeJobRef.current || preparedJob).transfer.transferredTrackUris || []),
          ...pendingTrackUris,
        ])
      );
      const hasRemainingUnresolved = unresolvedMatches.length > 0;

      if (hasRemainingUnresolved) {
        const partialJob = await window.api.jobs.upsert({
          ...(activeJobRef.current || preparedJob),
          resumeStep: returnStep,
          transfer: {
            ...(activeJobRef.current || preparedJob).transfer,
            status: 'partial',
            playlistName: playlistName.trim(),
            playlistId: result.playlistId,
            playlistUrl: result.playlistUrl,
            transferredTrackUris: mergedTransferredTrackUris,
            totalUris: pendingTrackUris.length,
            totalBatches: result.totalBatches,
            completedBatchIndexes: result.completedBatchIndexes,
            nextBatchIndex: result.completedBatchIndexes.length,
            lastError: null,
          },
        });

        activeJobRef.current = partialJob;
        setActiveJob(partialJob);
        setTransferMeta({
          status: 'partial',
          playlistId: result.playlistId,
          playlistUrl: result.playlistUrl,
          playlistName: playlistName.trim(),
          completedBatchIndexes: result.completedBatchIndexes,
        });
        setTransferProgress(result.completedBatchIndexes.length, result.totalBatches);
        setNotice(
          `Playlist updated with ${pendingTrackUris.length} matched tracks. You can continue unresolved items later.`
        );
        return;
      }

      const finalJob = await window.api.jobs.upsert({
        ...(activeJobRef.current || preparedJob),
        resumeStep: 'done',
        transfer: {
          ...(activeJobRef.current || preparedJob).transfer,
          status: 'done',
          playlistName: playlistName.trim(),
          playlistId: result.playlistId,
          playlistUrl: result.playlistUrl,
          transferredTrackUris: mergedTransferredTrackUris,
          totalUris: confirmedTrackUris.length,
          totalBatches: result.totalBatches,
          completedBatchIndexes: result.completedBatchIndexes,
          nextBatchIndex: result.completedBatchIndexes.length,
          lastError: null,
        },
      });

      activeJobRef.current = finalJob;
      setActiveJob(finalJob);
      setTransferMeta({
        status: 'done',
        playlistId: result.playlistId,
        playlistUrl: result.playlistUrl,
        playlistName: playlistName.trim(),
        completedBatchIndexes: result.completedBatchIndexes,
      });
      setTransferProgress(result.completedBatchIndexes.length, result.totalBatches);
      await window.api.jobs.clearActive();
      setStep('done');
    } catch (error) {
      const message = getReadableErrorMessage(error);
      const currentJob = activeJobRef.current;
      const isPartial =
        Boolean(currentJob?.transfer.playlistId) &&
        currentJob!.transfer.completedBatchIndexes.length < currentJob!.transfer.totalBatches;

      setTransferMeta({
        status: getTransferErrorStatus(isPartial),
        playlistId: currentJob?.transfer.playlistId || null,
        playlistUrl: currentJob?.transfer.playlistUrl || null,
        playlistName: playlistName.trim(),
        completedBatchIndexes: currentJob?.transfer.completedBatchIndexes || [],
      });
      setError(message);

      if (currentJob) {
        const savedJob = await window.api.jobs.upsert({
          ...currentJob,
          resumeStep: 'transfer',
          transfer: {
            ...currentJob.transfer,
            status: getPersistedTransferFailureStatus(isPartial),
            playlistName: playlistName.trim(),
            transferredTrackUris: currentJob.transfer.transferredTrackUris || [],
            totalUris: currentJob.transfer.totalUris || pendingTrackUris.length,
            totalBatches: currentJob.transfer.totalBatches || totalBatches,
            lastError: message,
          },
        });
        activeJobRef.current = savedJob;
        setActiveJob(savedJob);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const progress = transferProgress
    ? Math.round((transferProgress.current / Math.max(1, transferProgress.total)) * 100)
    : 0;

  return (
    <div className="view">
      <div className="view-content">
        <div className="view-center" style={{ maxWidth: '640px' }}>
          {hasPartialTransfer && (
            <div
              style={{
                width: '100%',
                background: 'rgba(245, 158, 11, 0.08)',
                border: '1px solid var(--color-warning)',
                borderRadius: '12px',
                padding: '16px',
                textAlign: 'left',
              }}
            >
              <strong>Resume previous playlist transfer</strong>
              <p className="view-description" style={{ marginTop: '8px', marginBottom: 0 }}>
                Playlist already exists. {transferMeta.completedBatchIndexes.length} /{' '}
                {transferProgress?.total || 0} batches have been added so far.
              </p>
            </div>
          )}

          <div className="view-icon">📝</div>
          <h2 className="view-title">Transfer matched tracks</h2>
          <p className="view-description">
            {pendingTrackUris.length} matched tracks are ready to add right now.
          </p>
          {transferredTrackUris.length > 0 && (
            <p className="view-description">
              {transferredTrackUris.length} track{transferredTrackUris.length !== 1 ? 's' : ''}{' '}
              already transferred to this playlist.
            </p>
          )}
          {unresolvedMatches.length > 0 && (
            <p className="view-description">
              {unresolvedMatches.length} unresolved track{unresolvedMatches.length !== 1 ? 's' : ''}{' '}
              remain outside the playlist for now.
            </p>
          )}

          <div className="transfer-form">
            <label className="transfer-label">
              Playlist Name
              <input
                type="text"
                className="transfer-input"
                value={playlistName}
                onChange={(event) => setPlaylistName(event.target.value)}
                placeholder="Enter playlist name"
              />
            </label>

            {(isSubmitting ||
              transferMeta.status === 'creating_playlist' ||
              transferMeta.status === 'adding_items' ||
              transferMeta.status === 'partial' ||
              transferMeta.status === 'done') && (
              <div
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '12px',
                  padding: '16px',
                }}
              >
                <p className="view-description" style={{ marginBottom: '8px' }}>
                  Status: <strong>{getTransferStatusLabel(transferMeta.status)}</strong>
                </p>
                {transferProgress && (
                  <>
                    <p className="view-description">
                      Batches completed: {transferProgress.current} / {transferProgress.total}
                    </p>
                    <div className="progress-bar">
                      <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
                    </div>
                    <p className="progress-percentage">{progress}%</p>
                  </>
                )}
                {transferMeta.playlistUrl && (
                  <button className="btn btn--secondary" onClick={handleOpenPlaylist}>
                    Open playlist
                  </button>
                )}
              </div>
            )}

            <button
              className="btn btn--primary btn--large"
              onClick={() => void handleTransfer()}
              disabled={!playlistName.trim() || pendingTrackUris.length === 0 || isSubmitting}
            >
              {hasPartialTransfer
                ? 'Resume Transfer'
                : hasExistingPlaylist
                  ? 'Add matched tracks'
                  : 'Create Playlist'}
            </button>
            {unresolvedMatches.length > 0 && (
              <button
                className="btn btn--secondary"
                onClick={() => void handleReturnToPendingWork()}
                disabled={isSubmitting}
              >
                {returnStep === 'matching' ? 'Back to Matching' : 'Back to Unresolved Review'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
