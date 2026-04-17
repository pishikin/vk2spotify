export interface VKTrack {
  artist: string;
  title: string;
  duration?: number;
}

export interface SpotifyTrack {
  uri: string;
  name: string;
  artists: string[];
  durationMs: number;
}

export interface MatchResult {
  vk: VKTrack;
  spotify: SpotifyTrack | null;
  confidence: number;
  status: MatchStatus;
}

export type MatchStatus =
  | 'pending'
  | 'matched'
  | 'low_confidence'
  | 'not_found'
  | 'duplicate'
  | 'skipped';

export type Step =
  | 'vk_auth'
  | 'spotify_auth'
  | 'extracting'
  | 'matching'
  | 'review'
  | 'confirm'
  | 'transfer'
  | 'done';

export interface TransferStats {
  matched: number;
  lowConfidence: number;
  notFound: number;
  duplicates: number;
  total: number;
}
