export interface VKTrack {
  artist: string;
  title: string;
  duration?: number;
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  artists: string[];
  durationMs: number;
  albumName?: string;
  explicit?: boolean;
}

export type SearchStrategy =
  | 'artist_title'
  | 'artist_title_clean'
  | 'artist_title_translit'
  | 'title_only'
  | 'custom';

export interface MatchScoreBreakdown {
  artistScore: number;
  titleScore: number;
  durationScore: number | null;
  combinedScore: number;
  durationDeltaMs: number | null;
  notes: string[];
}

export interface MatchCandidate {
  spotify: SpotifyTrack;
  confidence: number;
  query: string;
  strategy: SearchStrategy;
  score: MatchScoreBreakdown;
}

export type DuplicateReason = 'saved_library' | 'same_import' | null;

export type MatchStatus =
  | 'pending'
  | 'matched'
  | 'low_confidence'
  | 'not_found'
  | 'duplicate_saved'
  | 'duplicate_batch'
  | 'retry_failed'
  | 'user_skipped';

export interface MatchResult {
  vk: VKTrack;
  spotify: SpotifyTrack | null;
  confidence: number;
  status: MatchStatus;
  query: string;
  cacheKey: string;
  strategy: SearchStrategy;
  candidates: MatchCandidate[];
  score: MatchScoreBreakdown | null;
  duplicateReason: DuplicateReason;
  lastError: string | null;
  reviewedAt: string | null;
}

export type Step =
  | 'vk_auth'
  | 'spotify_auth'
  | 'matching'
  | 'review'
  | 'confirm'
  | 'transfer'
  | 'done';

export interface TransferStats {
  matched: number;
  lowConfidence: number;
  notFound: number;
  duplicateSaved: number;
  duplicateBatch: number;
  retryFailed: number;
  userSkipped: number;
  total: number;
}

export interface MatchingPlanEstimate {
  totalTracks: number;
  uniqueSearchQueries: number;
  savedSearches: number;
  optimisticDurationMs: number;
  conservativeDurationMs: number;
}
