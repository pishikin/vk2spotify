import type { VKTrack } from './types';

export function parseTracksFromImportedFile(
  filePath: string,
  content: string
): VKTrack[] {
  const normalizedPath = filePath.toLowerCase();

  if (normalizedPath.endsWith('.csv')) {
    return parseCSV(content);
  }

  if (normalizedPath.endsWith('.txt')) {
    return parseTXT(content);
  }

  const csvTracks = parseCSV(content);
  if (csvTracks.length > 0) return csvTracks;

  return parseTXT(content);
}

function parseCSV(content: string): VKTrack[] {
  const rows = parseDelimitedRows(content, ',');
  const fallbackRows =
    rows.length > 0 &&
    rows.every((row) => row.length <= 1) &&
    (content.includes(';') || rows[0]?.[0]?.includes(';'));

  const normalizedRows = fallbackRows ? parseDelimitedRows(content, ';') : rows;
  if (normalizedRows.length === 0) return [];

  const startIndex = hasHeader(normalizedRows[0]) ? 1 : 0;
  const trackMap = new Map<string, VKTrack>();

  for (let i = startIndex; i < normalizedRows.length; i++) {
    const row = normalizedRows[i];
    if (!row || row.length < 2) continue;

    const artist = (row[0] || '').trim();
    const title = (row[1] || '').trim();
    if (!artist || !title) continue;

    const parsedDuration = parseDurationValue(row[2]);
    const track: VKTrack =
      parsedDuration === undefined
        ? { artist, title }
        : { artist, title, duration: parsedDuration };

    trackMap.set(buildTrackKey(track), track);
  }

  return Array.from(trackMap.values());
}

function parseTXT(content: string): VKTrack[] {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/g);
  const trackMap = new Map<string, VKTrack>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const match = line.match(/^(.+?)\s*[-–—]\s*(.+)$/);
    if (!match) continue;

    const artist = match[1].trim();
    const title = match[2].trim();
    if (!artist || !title) continue;

    const track: VKTrack = { artist, title };
    trackMap.set(buildTrackKey(track), track);
  }

  return Array.from(trackMap.values());
}

function parseDelimitedRows(content: string, delimiter: ',' | ';'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const normalizedContent = content.replace(/^\uFEFF/, '');

  for (let i = 0; i < normalizedContent.length; i++) {
    const char = normalizedContent[i];
    const next = normalizedContent[i + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === delimiter && !inQuotes) {
      row.push(field.trim());
      field = '';
      continue;
    }

    if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && next === '\n') i++;
      row.push(field.trim());
      field = '';

      if (row.some((value) => value.length > 0)) {
        rows.push(row);
      }

      row = [];
      continue;
    }

    field += char;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((value) => value.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

function hasHeader(row: string[]): boolean {
  if (row.length < 2) return false;
  const c1 = normalizeHeaderCell(row[0]);
  const c2 = normalizeHeaderCell(row[1]);
  return c1 === 'artist' && c2 === 'title';
}

function normalizeHeaderCell(value: string): string {
  return value.trim().toLowerCase().replace(/[^\wа-яё]/gi, '');
}

function parseDurationValue(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (!value) return undefined;

  if (/^\d+$/.test(value)) {
    return Number(value);
  }

  if (/^\d{1,2}:\d{2}$/.test(value)) {
    const [min, sec] = value.split(':').map(Number);
    return min * 60 + sec;
  }

  if (/^\d{1,2}:\d{2}:\d{2}$/.test(value)) {
    const [hour, min, sec] = value.split(':').map(Number);
    return hour * 3600 + min * 60 + sec;
  }

  return undefined;
}

function buildTrackKey(track: VKTrack): string {
  const artist = track.artist.trim().toLowerCase().replace(/\s+/g, ' ');
  const title = track.title.trim().toLowerCase().replace(/\s+/g, ' ');
  const duration = typeof track.duration === 'number' ? String(track.duration) : '';
  return `${artist}::${title}::${duration}`;
}
