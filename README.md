# 🎵 vk2spotify

A desktop application for transferring your music library from VK (VKontakte) to Spotify. This is a personal tool I built to migrate my own music collection, and I'm sharing it in case it might be useful to others facing the same challenge.

> **Note:** This project was developed with the assistance of Claude Code (Anthropic's AI coding assistant) for initial planning, implementation, and iterative improvements.

## Why This Exists

VK closed their Audio API in 2016, making it impossible to programmatically access music libraries. This app works around that limitation by:

1. Opening VK in an embedded browser where you log in manually
2. Extracting track metadata (artist + title) directly from the page DOM
3. Matching tracks with Spotify's catalog
4. Creating a playlist with all matched tracks

**No passwords stored, no shady APIs** — just DOM parsing from your own authenticated session.

## Features

- ✅ **Secure** — No credentials stored, Spotify uses OAuth 2.0 PKCE
- ✅ **Smart Matching** — Uses string similarity algorithm (Dice's coefficient) to match tracks, handles Cyrillic characters
- ✅ **Duplicate Detection** — Automatically skips tracks already in your Spotify library
- ✅ **Confidence Check** — Asks confirmation for matches below 80% confidence
- ✅ **Export Options** — Export tracks to CSV/TXT format as an optional backup
- ✅ **Import Options** — Import tracks back from previously exported CSV/TXT files
- ✅ **Transparent** — Open source, you can audit the code yourself

## Tech Stack

- **Framework:** Electron (cross-platform desktop)
- **UI:** React 18 + TypeScript
- **Build Tool:** Vite
- **State Management:** Zustand
- **Spotify Integration:** spotify-web-api-node
- **Security:** keytar (OS keychain for token storage)
- **String Matching:** string-similarity (Dice's coefficient)

## How It Works

### Architecture Overview

The application follows Electron's multi-process architecture:

1. **Main Process** (`electron/main.ts`) — Manages windows, BrowserView, and IPC handlers
2. **Preload Script** (`electron/preload.ts`) — Secure bridge between main and renderer processes
3. **Renderer Process** (`src/`) — React UI that communicates with main process via IPC

### Key Implementation Details

#### VK Track Extraction

- Uses Electron's `BrowserView` to embed VK website
- Automatically scrolls through the music library to load all tracks
- Parses DOM using CSS selectors (`.audio_row`, `.audio_row__performers`, etc.)
- Extracts: artist, title, and duration (if available)
- Handles infinite scroll by detecting when no new tracks are loaded

**File:** `electron/vk-parser.ts`

#### Track Matching Logic

- Normalizes both VK and Spotify track names:
  - Lowercase conversion
  - Removes "feat.", brackets, special characters
  - Preserves Cyrillic characters
- Calculates similarity using Dice's coefficient
- Weighted scoring: 40% artist similarity + 60% title similarity
- Confidence threshold: ≥80% = auto-match, <80% = requires confirmation

**File:** `src/lib/matcher.ts`

#### Spotify Integration

- OAuth 2.0 with PKCE flow (no client secret needed)
- Tokens stored in OS keychain (encrypted):
  - macOS: Keychain
  - Windows: Credential Manager
  - Linux: libsecret (GNOME Keyring)
- Automatic token refresh
- Rate limiting handling with retry logic

**File:** `electron/spotify.ts`

#### State Management

- Uses Zustand for global state
- Tracks: current step, VK tracks, matches, progress, errors
- Computed getters for statistics and filtered results

**File:** `src/store.ts`

## Setup

### Prerequisites

- Node.js 18+ and npm
- Spotify Developer Account (for Client ID)

### Installation

1. **Clone the repository:**
```bash
git clone <your-repo-url>
cd vk2spotify
npm install
```

2. **Configure Spotify API:**
   - Go to [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   - Create a new app (or use existing)
   - Add redirect URI: `vk2spotify://callback`
   - Copy your **Client ID**

3. **Create environment file:**
```bash
# Create .env.local in project root
cat > .env.local <<'EOF'
MAIN_VITE_SPOTIFY_CLIENT_ID=your_client_id_here
SPOTIFY_CLIENT_ID=your_client_id_here
EOF
```

### Development

```bash
npm run dev
```

This starts the Electron app in development mode with hot reload.

### Production Build

```bash
# Build for current platform
npm run build

# Platform-specific builds
npm run build:mac    # macOS .dmg
npm run build:win    # Windows .exe
npm run build:linux  # Linux .AppImage
```

Built applications will be in the `dist/` folder.

## Usage

### Step 1: Load Your VK Tracks

**Option A: Extract from VK directly**
1. Click "Start - Open VK" button
2. An embedded browser window will open with VK website
3. Log in to your VK account
4. Navigate to your music library (vk.com/audio)
5. Click "Extract My Tracks" (or "Deep Extract (Fallback)")
6. The app will automatically scroll and extract tracks

**Option B: Import previously exported file**
1. Click "Import Tracks from CSV/TXT"
2. Select a file exported earlier from this app
3. Continue to Spotify connection step

### Step 2: Connect Spotify (or export backup)

**Primary flow: Connect Spotify**
1. Click "Connect Spotify"
2. Your default browser opens with Spotify login
3. Authorize the app
4. You'll be redirected back automatically

**Optional backup: Export to File**
- Click "Export as CSV" or "Export as TXT"
- Save a local copy of your tracks

### Step 3: Review Matches

The app shows match statistics:
- ✓ **Matched** — High confidence matches (≥80%)
- ⚠ **Need Confirmation** — Low confidence (<80%)
- ✗ **Not Found** — Track not available on Spotify
- ○ **Already in Library** — Duplicates (skipped)

### Step 4: Confirm Uncertain Matches

Review tracks with low confidence one by one:
- Click **✓ Add** to include in playlist
- Click **✗ Skip** to exclude

### Step 5: Create Playlist

1. Enter playlist name (default: "VK Import YYYY-MM-DD")
2. Click "Create Playlist"
3. Wait for transfer to complete
4. Click "Open in Spotify" to view your new playlist

## Security

### VK Authentication

- You log in **yourself** in an embedded browser
- The app only reads track names from the page DOM
- **No VK passwords or cookies are stored**
- Session is cleared when you close the app
- VK WebView is isolated from the main application

### Spotify Authentication

- Uses **OAuth 2.0 with PKCE** (industry standard, no client secret)
- No credentials in the app binary
- Tokens stored in **OS keychain** (encrypted):
  - macOS: Keychain
  - Windows: Credential Manager
  - Linux: libsecret (GNOME Keyring)
- Automatic token refresh
- Minimal permissions requested:
  - `playlist-modify-public` — Create public playlists
  - `playlist-modify-private` — Create private playlists
  - `user-library-read` — Check for duplicates

### Privacy

- ❌ No analytics
- ❌ No crash reporting
- ❌ No data sent to third parties
- ✅ Only connects to vk.com and api.spotify.com
- ✅ All processing happens locally

## Project Structure

```
vk2spotify/
├── electron/
│   ├── main.ts              # Electron main process (window management, IPC)
│   ├── preload.ts           # IPC bridge (secure context)
│   ├── vk-parser.ts         # VK WebView + DOM extraction
│   └── spotify.ts           # Spotify OAuth + API wrapper
├── src/
│   ├── components/          # React UI components
│   │   ├── VKView.tsx      # VK connection & extraction UI
│   │   ├── SpotifyConnect.tsx
│   │   ├── MatchingView.tsx
│   │   ├── ReviewView.tsx
│   │   ├── ConfirmView.tsx
│   │   ├── TransferView.tsx
│   │   └── DoneView.tsx
│   ├── lib/
│   │   ├── types.ts         # TypeScript type definitions
│   │   ├── matcher.ts       # Track matching algorithm
│   │   └── exporter.ts      # CSV/TXT export utilities
│   ├── App.tsx              # Main app component
│   ├── store.ts             # Zustand state management
│   └── main.tsx             # React entry point
├── package.json
└── electron.vite.config.ts  # Vite configuration
```

## Troubleshooting

### VK extraction fails

**Problem:** VK changed their DOM structure  
**Solution:** Update CSS selectors in `electron/vk-parser.ts`
- Look for: `.audio_row`, `.audio_row__performers`, `.audio_row__title_inner`
- Test with browser DevTools on vk.com/audio

### Spotify authentication fails

- Verify `.env.local` has correct `MAIN_VITE_SPOTIFY_CLIENT_ID` (and/or `SPOTIFY_CLIENT_ID`)
- Check redirect URI `vk2spotify://callback` is added in Spotify Dashboard
- Try disconnecting and reconnecting
- Clear tokens: Remove from OS keychain manually

### Tracks not matching

- The matcher uses Dice's coefficient for string similarity
- Works with both Cyrillic and Latin characters
- Some tracks may not exist on Spotify or have very different names
- Low confidence matches (<80%) require manual confirmation

### Build errors

- Ensure Node.js 18+ is installed
- Delete `node_modules` and `package-lock.json`, then `npm install`
- For native modules (keytar), you may need:
  - macOS: Xcode Command Line Tools
  - Windows: Visual Studio Build Tools
  - Linux: `build-essential` package

## Limitations

- **VK DOM dependency:** If VK changes their website structure, selectors need updating
- **Manual VK login:** Requires manual login in embedded browser (by design, for security)
- **No batch operations:** Tracks are processed one by one (to respect rate limits)

## Contributing

This is a personal project, but if you find it useful and want to improve it:

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Test thoroughly
5. Submit a pull request

## License

MIT License — see [LICENSE](./LICENSE) file for details

## Acknowledgments

- Built with [Electron](https://www.electronjs.org/)
- UI powered by [React](https://react.dev/)
- Developed with assistance from Claude Code (Anthropic)

---

**Disclaimer:** This is a personal tool I created for my own use. I'm sharing it publicly in case it helps others with similar needs. Use at your own discretion. The app is provided "as-is" without warranties.

Made with ♥ for music lovers who want to migrate from VK to Spotify
