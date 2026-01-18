import stringSimilarity from 'string-similarity';
import type { VKTrack, SpotifyTrack, MatchResult } from './types';

/**
 * Normalize string for comparison:
 * - lowercase
 * - remove feat., brackets, special chars
 * - trim whitespace
 */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(feat\..*?\)/gi, '')
    .replace(/\(ft\..*?\)/gi, '')
    .replace(/\[.*?\]/g, '')
    .replace(/[^\w\sа-яё]/gi, '') // Keep Cyrillic
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Calculate confidence score (0-100) for VK and Spotify track match
 * Weight: 40% artist similarity, 60% title similarity
 */
export function calculateConfidence(
  vk: VKTrack,
  spotify: SpotifyTrack
): number {
  const vkArtist = normalize(vk.artist);
  const vkTitle = normalize(vk.title);
  const spArtist = normalize(spotify.artists.join(' '));
  const spTitle = normalize(spotify.name);

  // Using Dice's coefficient from string-similarity
  const artistSimilarity = stringSimilarity.compareTwoStrings(
    vkArtist,
    spArtist
  );
  const titleSimilarity = stringSimilarity.compareTwoStrings(vkTitle, spTitle);

  // Weighted average
  const confidence = artistSimilarity * 40 + titleSimilarity * 60;

  return Math.round(confidence * 100);
}

/**
 * Match a single VK track against Spotify search results
 */
export async function matchTrack(
  vk: VKTrack,
  searchFn: (query: string) => Promise<SpotifyTrack[]>
): Promise<MatchResult> {
  const query = `${vk.artist} ${vk.title}`;
  const results = await searchFn(query);

  if (results.length === 0) {
    return {
      vk,
      spotify: null,
      confidence: 0,
      status: 'not_found',
    };
  }

  // Find best match
  let bestMatch: SpotifyTrack | null = null;
  let bestConfidence = 0;

  for (const spotifyTrack of results) {
    const confidence = calculateConfidence(vk, spotifyTrack);
    if (confidence > bestConfidence) {
      bestConfidence = confidence;
      bestMatch = spotifyTrack;
    }
  }

  if (!bestMatch) {
    return {
      vk,
      spotify: null,
      confidence: 0,
      status: 'not_found',
    };
  }

  // Determine status based on confidence
  const status = bestConfidence >= 80 ? 'matched' : 'low_confidence';

  return {
    vk,
    spotify: bestMatch,
    confidence: bestConfidence,
    status,
  };
}

/**
 * Match multiple VK tracks with progress callback
 */
export async function matchTracks(
  vkTracks: VKTrack[],
  searchFn: (query: string) => Promise<SpotifyTrack[]>,
  onProgress?: (current: number, total: number) => void
): Promise<MatchResult[]> {
  const matches: MatchResult[] = [];

  for (let i = 0; i < vkTracks.length; i++) {
    const match = await matchTrack(vkTracks[i], searchFn);
    matches.push(match);

    if (onProgress) {
      onProgress(i + 1, vkTracks.length);
    }

    // Small delay to avoid rate limiting
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return matches;
}

/**
 * Filter out duplicates from matches
 */
export function filterDuplicates(
  matches: MatchResult[],
  existingUris: Set<string>
): MatchResult[] {
  return matches.map((match) => {
    if (match.spotify && existingUris.has(match.spotify.uri)) {
      return { ...match, status: 'duplicate' };
    }
    return match;
  });
}
