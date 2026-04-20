import { haveSameOrderedTrackKeys } from './fingerprint';
import type {
  MatchResult,
  MatchingPlanEstimate,
  SpotifyTrack,
  Step,
  VKTrack,
} from './types';

export interface JobSourceDescriptor {
  kind: 'vk' | 'import';
  importedFilePath: string | null;
  extractMode: 'standard' | 'deep' | null;
}

export interface JobQueryCacheEntry {
  key: string;
  query: string;
  strategy: string;
  results: SpotifyTrack[];
  savedAt: string;
}

export type MatchingJobStatus =
  | 'idle'
  | 'matching'
  | 'paused'
  | 'rate_limited'
  | 'review_ready'
  | 'failed';

export interface JobMatchingState {
  status: MatchingJobStatus;
  current: number;
  total: number;
  currentTrackName: string | null;
  currentQuery: string | null;
  cacheHits: number;
  cooldownUntil: number | null;
  lastError: string | null;
  plan: MatchingPlanEstimate;
}

export type TransferJobStatus =
  | 'idle'
  | 'creating_playlist'
  | 'adding_items'
  | 'partial'
  | 'done'
  | 'failed';

export interface JobTransferState {
  status: TransferJobStatus;
  playlistName: string | null;
  playlistId: string | null;
  playlistUrl: string | null;
  transferredTrackUris: string[];
  totalUris: number;
  totalBatches: number;
  completedBatchIndexes: number[];
  nextBatchIndex: number;
  lastError: string | null;
}

export interface TransferJob {
  version: 2;
  id: string;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
  resumeStep: Step;
  source: JobSourceDescriptor;
  vkTracks: VKTrack[];
  matches: MatchResult[];
  existingSavedUris: string[];
  queryCache: Record<string, JobQueryCacheEntry>;
  matching: JobMatchingState;
  transfer: JobTransferState;
  reportExportedAt: string | null;
}

export function createLocalJobId(): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const random = Math.random().toString(36).slice(2, 10);
  return `job_${timestamp}_${random}`;
}

export function createEmptyJob(params: {
  id: string;
  fingerprint: string;
  tracks: VKTrack[];
  plan: MatchingPlanEstimate;
  source: JobSourceDescriptor;
}): TransferJob {
  const now = new Date().toISOString();

  return {
    version: 2,
    id: params.id,
    fingerprint: params.fingerprint,
    createdAt: now,
    updatedAt: now,
    resumeStep: 'spotify_auth',
    source: params.source,
    vkTracks: params.tracks,
    matches: [],
    existingSavedUris: [],
    queryCache: {},
    matching: {
      status: 'idle',
      current: 0,
      total: params.tracks.length,
      currentTrackName: null,
      currentQuery: null,
      cacheHits: 0,
      cooldownUntil: null,
      lastError: null,
      plan: params.plan,
    },
    transfer: {
      status: 'idle',
      playlistName: null,
      playlistId: null,
      playlistUrl: null,
      transferredTrackUris: [],
      totalUris: 0,
      totalBatches: 0,
      completedBatchIndexes: [],
      nextBatchIndex: 0,
      lastError: null,
    },
    reportExportedAt: null,
  };
}

export function isTransferJobDone(job: TransferJob | null): boolean {
  if (!job) {
    return false;
  }

  return job.transfer.status === 'done' || job.resumeStep === 'done';
}

export function canReuseJobForTrackSet(
  job: TransferJob | null,
  tracks: VKTrack[],
  fingerprint: string
): boolean {
  if (!job) return false;
  if (job.fingerprint !== fingerprint) return false;
  return haveSameOrderedTrackKeys(job.vkTracks, tracks);
}
