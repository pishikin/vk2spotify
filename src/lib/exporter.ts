import type { VKTrack } from './types';

/**
 * Formats tracks as CSV content
 * Format: Artist,Title,Duration (in seconds)
 */
export function formatAsCSV(tracks: VKTrack[]): string {
  const header = 'Artist,Title,Duration\n';
  const rows = tracks.map((track) => {
    const artist = escapeCsvField(track.artist);
    const title = escapeCsvField(track.title);
    const duration = track.duration || '';
    return `${artist},${title},${duration}`;
  });

  return header + rows.join('\n');
}

/**
 * Formats tracks as plain text
 * Format: Artist - Title
 */
export function formatAsTXT(tracks: VKTrack[]): string {
  return tracks.map((track) => `${track.artist} - ${track.title}`).join('\n');
}

/**
 * Escapes a CSV field by wrapping in quotes if needed
 */
function escapeCsvField(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    // Escape quotes by doubling them, then wrap in quotes
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Generates default filename with current date
 */
export function getDefaultTrackExportFilename(extension: 'csv' | 'txt'): string {
  const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  return `vk-tracks-${date}.${extension}`;
}

export function getDefaultReportFilename(extension: 'csv' | 'json'): string {
  const date = new Date().toISOString().split('T')[0];
  return `vk2spotify-report-${date}.${extension}`;
}
