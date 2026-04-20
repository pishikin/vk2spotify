import { create } from 'zustand';
import { findSerializedAppError } from './lib/app-error';
import type { TransferJob } from './lib/job-types';
import type { MatchResult, MatchStatus, Step, TransferStats, VKTrack } from './lib/types';

type MatchingMeta = {
  status: 'idle' | 'matching' | 'paused' | 'rate_limited' | 'done' | 'error';
  currentTrackName: string | null;
  currentQuery: string | null;
  cacheHits: number;
  cooldownUntil: number | null;
};

type TransferMeta = {
  status: 'idle' | 'creating_playlist' | 'adding_items' | 'partial' | 'done' | 'error';
  playlistId: string | null;
  playlistUrl: string | null;
  playlistName: string | null;
  completedBatchIndexes: number[];
};

interface TransferState {
  step: Step;

  vkTracks: VKTrack[];
  matches: MatchResult[];
  existingSavedUris: Set<string>;

  activeJob: TransferJob | null;
  jobFingerprint: string | null;
  resumeJobPreview: TransferJob | null;

  matchingProgress: { current: number; total: number } | null;
  matchingMeta: MatchingMeta;

  transferProgress: { current: number; total: number } | null;
  transferMeta: TransferMeta;

  error: string | null;
  notice: string | null;

  setStep(step: Step): void;
  setVkTracks(tracks: VKTrack[]): void;
  setMatches(matches: MatchResult[]): void;
  setMatchAt(index: number, match: MatchResult): void;
  updateMatchStatus(index: number, status: MatchStatus): void;
  setExistingSavedUris(uris: Set<string>): void;

  setActiveJob(job: TransferJob | null): void;
  setResumeJobPreview(job: TransferJob | null): void;
  hydrateFromJob(job: TransferJob): void;
  resetForNewTrackSet(tracks: VKTrack[], fingerprint: string): void;

  setMatchingProgress(current: number, total: number): void;
  setMatchingMeta(meta: Partial<MatchingMeta>): void;

  setTransferProgress(current: number, total: number): void;
  setTransferMeta(meta: Partial<TransferMeta>): void;

  setError(error: string | null): void;
  setNotice(notice: string | null): void;

  reset(): void;

  getStats(): TransferStats;
  getNeedsConfirmation(): MatchResult[];
  getTransferableMatches(): MatchResult[];
  getUnresolvedMatches(): MatchResult[];
}

const initialMatchingMeta: MatchingMeta = {
  status: 'idle',
  currentTrackName: null,
  currentQuery: null,
  cacheHits: 0,
  cooldownUntil: null,
};

const initialTransferMeta: TransferMeta = {
  status: 'idle',
  playlistId: null,
  playlistUrl: null,
  playlistName: null,
  completedBatchIndexes: [],
};

const initialState = {
  step: 'vk_auth' as Step,
  vkTracks: [] as VKTrack[],
  matches: [] as MatchResult[],
  existingSavedUris: new Set<string>(),
  activeJob: null as TransferJob | null,
  jobFingerprint: null as string | null,
  resumeJobPreview: null as TransferJob | null,
  matchingProgress: null as { current: number; total: number } | null,
  matchingMeta: initialMatchingMeta,
  transferProgress: null as { current: number; total: number } | null,
  transferMeta: initialTransferMeta,
  error: null as string | null,
  notice: null as string | null,
};

function mapMatchingStatus(
  status: TransferJob['matching']['status']
): MatchingMeta['status'] {
  if (status === 'review_ready') return 'done';
  if (status === 'failed') return 'error';
  return status;
}

function mapTransferStatus(
  status: TransferJob['transfer']['status']
): TransferMeta['status'] {
  if (status === 'failed') return 'error';
  return status;
}

function getStoredRateLimitUntil(job: TransferJob): number | null {
  const rateLimitError = findSerializedAppError(
    [job.matching.lastError, ...job.matches.map((match) => match.lastError)],
    'SPOTIFY_RATE_LIMIT'
  );

  return rateLimitError?.untilTs ?? job.matching.cooldownUntil ?? null;
}

function getHydratedMatchingMeta(job: TransferJob): MatchingMeta {
  const storedRateLimitUntil = getStoredRateLimitUntil(job);

  if (job.matching.status === 'rate_limited' || storedRateLimitUntil) {
    return {
      status: 'rate_limited',
      currentTrackName: job.matching.currentTrackName,
      currentQuery: job.matching.currentQuery,
      cacheHits: job.matching.cacheHits,
      cooldownUntil: storedRateLimitUntil,
    };
  }

  return {
    status: mapMatchingStatus(job.matching.status),
    currentTrackName: job.matching.currentTrackName,
    currentQuery: job.matching.currentQuery,
    cacheHits: job.matching.cacheHits,
    cooldownUntil: job.matching.cooldownUntil,
  };
}

export const useStore = create<TransferState>((set, get) => ({
  ...initialState,

  setStep: (step) => set({ step }),
  setVkTracks: (vkTracks) => set({ vkTracks }),
  setMatches: (matches) => set({ matches }),
  setMatchAt: (index, match) =>
    set((state) => ({
      matches: state.matches.map((existing, currentIndex) =>
        currentIndex === index ? match : existing
      ),
    })),
  updateMatchStatus: (index, status) =>
    set((state) => ({
      matches: state.matches.map((match, currentIndex) =>
        currentIndex === index ? { ...match, status } : match
      ),
    })),
  setExistingSavedUris: (existingSavedUris) => set({ existingSavedUris }),

  setActiveJob: (activeJob) => set({ activeJob }),
  setResumeJobPreview: (resumeJobPreview) => set({ resumeJobPreview }),
  hydrateFromJob: (job) =>
    set({
      step: job.resumeStep,
      vkTracks: job.vkTracks,
      matches: job.matches,
      existingSavedUris: new Set(job.existingSavedUris),
      activeJob: job,
      jobFingerprint: job.fingerprint,
      matchingProgress: { current: job.matching.current, total: job.matching.total },
      matchingMeta: getHydratedMatchingMeta(job),
      transferProgress:
        job.transfer.totalBatches > 0
          ? {
              current: job.transfer.completedBatchIndexes.length,
              total: job.transfer.totalBatches,
            }
          : null,
      transferMeta: {
        status: mapTransferStatus(job.transfer.status),
        playlistId: job.transfer.playlistId,
        playlistUrl: job.transfer.playlistUrl,
        playlistName: job.transfer.playlistName,
        completedBatchIndexes: job.transfer.completedBatchIndexes,
      },
      error: null,
      notice: null,
    }),
  resetForNewTrackSet: (tracks, fingerprint) =>
    set({
      vkTracks: tracks,
      matches: [],
      existingSavedUris: new Set<string>(),
      activeJob: null,
      jobFingerprint: fingerprint,
      matchingProgress: null,
      matchingMeta: initialMatchingMeta,
      transferProgress: null,
      transferMeta: initialTransferMeta,
      error: null,
      notice: null,
    }),

  setMatchingProgress: (current, total) =>
    set({ matchingProgress: { current, total } }),
  setMatchingMeta: (meta) =>
    set((state) => ({
      matchingMeta: {
        ...state.matchingMeta,
        ...meta,
      },
    })),

  setTransferProgress: (current, total) =>
    set({ transferProgress: { current, total } }),
  setTransferMeta: (meta) =>
    set((state) => ({
      transferMeta: {
        ...state.transferMeta,
        ...meta,
      },
    })),

  setError: (error) => set({ error }),
  setNotice: (notice) => set({ notice }),
  reset: () =>
    set({
      ...initialState,
      existingSavedUris: new Set<string>(),
    }),

  getStats: () => {
    const { matches, vkTracks } = get();

    return {
      matched: matches.filter((match) => match.status === 'matched').length,
      lowConfidence: matches.filter((match) => match.status === 'low_confidence').length,
      notFound: matches.filter((match) => match.status === 'not_found').length,
      duplicateSaved: matches.filter((match) => match.status === 'duplicate_saved').length,
      duplicateBatch: matches.filter((match) => match.status === 'duplicate_batch').length,
      retryFailed: matches.filter((match) => match.status === 'retry_failed').length,
      userSkipped: matches.filter((match) => match.status === 'user_skipped').length,
      total: vkTracks.length,
    };
  },

  getNeedsConfirmation: () => {
    const { matches } = get();
    return matches.filter((match) => match.status === 'low_confidence');
  },

  getTransferableMatches: () => {
    const { matches } = get();
    return matches.filter((match) => match.status === 'matched' && match.spotify !== null);
  },

  getUnresolvedMatches: () => {
    const { matches } = get();
    return matches.filter(
      (match) =>
        match.status === 'low_confidence' ||
        match.status === 'not_found' ||
        match.status === 'retry_failed'
    );
  },
}));
