import type { TransferJob } from './job-types';
import type { MatchResult } from './types';

function escapeCsv(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }

  return value;
}

export function formatMatchReportAsCSV(matches: MatchResult[]): string {
  const header = [
    'artist',
    'title',
    'duration_seconds',
    'status',
    'confidence',
    'query',
    'spotify_uri',
    'spotify_name',
    'spotify_artists',
    'spotify_duration_ms',
    'duration_delta_ms',
    'duplicate_reason',
    'last_error',
  ].join(',');

  const rows = matches.map((match) => {
    const row = [
      match.vk.artist,
      match.vk.title,
      typeof match.vk.duration === 'number' ? String(match.vk.duration) : '',
      match.status,
      String(match.confidence),
      match.query,
      match.spotify?.uri ?? '',
      match.spotify?.name ?? '',
      match.spotify?.artists.join('; ') ?? '',
      typeof match.spotify?.durationMs === 'number' ? String(match.spotify.durationMs) : '',
      typeof match.score?.durationDeltaMs === 'number' ? String(match.score.durationDeltaMs) : '',
      match.duplicateReason ?? '',
      match.lastError ?? '',
    ];

    return row.map(escapeCsv).join(',');
  });

  return [header, ...rows].join('\n');
}

export function formatJobReportAsJSON(job: TransferJob): string {
  return JSON.stringify(job, null, 2);
}
