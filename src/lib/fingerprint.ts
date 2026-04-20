import type { VKTrack } from './types';

function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function normalizeForFingerprint(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е')
    .replace(/[^\w\sа-я]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getCanonicalTrackKey(track: VKTrack): string {
  const artist = normalizeForFingerprint(track.artist);
  const title = normalizeForFingerprint(track.title);
  const duration = typeof track.duration === 'number' ? String(track.duration) : '';

  return `${artist}::${title}::${duration}`;
}

export function haveSameOrderedTrackKeys(left: VKTrack[], right: VKTrack[]): boolean {
  if (left.length !== right.length) return false;

  return left.every((track, index) => getCanonicalTrackKey(track) === getCanonicalTrackKey(right[index]));
}

export function createTrackFingerprint(tracks: VKTrack[]): string {
  const canonical = tracks.map(getCanonicalTrackKey).join('\n');
  return `fp_${fnv1a32(canonical)}_${tracks.length}`;
}
