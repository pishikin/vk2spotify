# vk2spotify

Desktop Electron app for transferring a VK music library into Spotify with a local-first flow, resumable matching, and resumable playlist transfer.

## What It Does

The app works around the lack of a public VK Audio API by:

1. opening `vk.com/audio` in a temporary embedded browser
2. extracting artist, title, and optional duration from the DOM
3. matching tracks against Spotify Search in a conservative safe mode
4. letting you review unresolved rows before transfer
5. creating or resuming a private Spotify playlist

No backend, no analytics, no cloud sync.

## Current Features

- VK extraction through `BrowserView` plus CSV/TXT import fallback
- fingerprinted local `TransferJob` persistence under app user data
- resume/discard flow after full app relaunch
- temporary VK browser session that is cleared on close
- Spotify OAuth PKCE in the system browser
- safe-mode Spotify matching with persisted query cache
- pause/resume matching
- resumable recovery after long Spotify search rate limits
- split duplicate semantics:
  - already in Spotify saved library
  - duplicate inside the current import
- confirm screen with alternative candidates and manual rematch tools
- resumable partial playlist transfer with real progress events
- CSV/TXT backup export plus CSV/JSON report export

## Privacy & Security

### VK

- You sign in to VK yourself inside a temporary browser session.
- The app reads only artist, title, and duration from the page.
- VK credentials are not stored by the app.
- VK session data is cleared when the VK browser is closed.

### Spotify

- OAuth 2.0 Authorization Code with PKCE
- login happens in your system browser
- access and refresh tokens are stored in OS keychain via `keytar`
- playlists are created as private playlists

## Matching Safe Mode

Spotify does not publish a fixed exact search throughput, especially while an app is in development mode.

Current matching behavior is intentionally conservative:

- one Spotify search about every 5 seconds
- repeated lookups are cached in the saved job
- progress is persisted after every resolved match
- long rate limits are surfaced as resumable cooldowns instead of silent infinite waiting

The app shows an estimated time range based on unique deduplicated Spotify lookups, not raw track count.

## Resume Behavior

The app persists unfinished work locally:

- unfinished matching jobs can be resumed after relaunch
- saved query cache is reused after relaunch
- partial playlist transfers can be resumed without recreating the playlist

On startup the first screen shows a resume card when an unfinished job exists.

## Duplicate Semantics

The app distinguishes between:

- `duplicate_saved`: the track is already in Spotify saved tracks / Liked Songs
- `duplicate_batch`: multiple imported rows collapsed to the same Spotify URI in the current import

The app does **not** claim to scan every playlist in the account.

## Installation

### Prerequisites

- Node.js 18+
- npm
- Spotify Developer app with redirect URI `vk2spotify://callback`

### Setup

```bash
npm install
```

Create `.env.local` in the project root:

```bash
MAIN_VITE_SPOTIFY_CLIENT_ID=your_client_id_here
SPOTIFY_CLIENT_ID=your_client_id_here
```

## Development

```bash
npm run dev
```

## Build

```bash
npm run build
```

Platform-specific build scripts:

```bash
npm run build:mac
npm run build:win
npm run build:linux
```

## Usage

### 1. Load tracks

Choose one path:

- open VK, sign in manually, navigate to `vk.com/audio`, then run `Extract My Tracks` or `Deep Extract`
- import a previously saved CSV/TXT export

### 2. Spotify preflight

Before matching, the app shows:

- number of loaded tracks
- unique Spotify lookups
- saved repeated lookups
- estimated safe-mode time range

You can also export the loaded track list as CSV or TXT backup.

### 3. Match tracks

The matching screen shows:

- processed tracks count
- current track
- current query
- cache hits
- Spotify cooldown countdown when rate limited

You can pause and resume matching at any time.

### 4. Review and confirm

Review status counts for:

- matched
- low confidence
- not found
- duplicate saved
- duplicate batch
- retry failed
- user skipped

In Confirm you can:

- accept the best candidate
- skip the row
- pick an alternative candidate
- retry default search
- run clean/title-only/transliteration rematch
- run a custom Spotify query

### 5. Transfer

Only `matched` items go into transfer.

Transfer screen supports:

- creating a new private playlist
- resuming a partially created playlist
- batch progress display
- opening the playlist URL once it exists

### 6. Reports

You can export:

- CSV report for quick manual review
- JSON report containing the full saved job snapshot

Report export is available from Review and Done screens.

## Limitations

- VK extraction depends on current VK DOM structure.
- Spotify Search throughput is controlled by Spotify, not by the app.
- Development-mode restrictions may apply until the Spotify app/account is allowlisted properly.
- The app does not promise a fixed exact transfer speed.
- Duplicate detection does not scan arbitrary Spotify playlists.

## Project Layout

```text
electron/
  main.ts
  preload.ts
  spotify.ts
  vk-parser.ts
  job-store.ts

src/
  App.tsx
  store.ts
  lib/
    types.ts
    job-types.ts
    matcher.ts
    fingerprint.ts
    transliteration.ts
    exporter.ts
    report-export.ts
    app-error.ts
  components/
    VKView.tsx
    SpotifyConnect.tsx
    MatchingView.tsx
    ReviewView.tsx
    ConfirmView.tsx
    TransferView.tsx
    DoneView.tsx
```

## Validation

Current baseline validation:

```bash
npm run lint
npm run build
```
