import { create } from 'zustand';
import type { VKTrack, MatchResult, Step, TransferStats } from './lib/types';

interface TransferState {
  // Current step
  step: Step;

  // Data
  vkTracks: VKTrack[];
  matches: MatchResult[];
  existingUris: Set<string>;

  // Progress
  matchingProgress: { current: number; total: number } | null;
  transferProgress: { current: number; total: number } | null;

  // Results
  playlistUrl: string | null;
  error: string | null;

  // Actions
  setStep: (step: Step) => void;
  setVkTracks: (tracks: VKTrack[]) => void;
  setMatches: (matches: MatchResult[]) => void;
  setMatchAt: (index: number, match: MatchResult) => void;
  addMatch: (match: MatchResult) => void;
  updateMatchStatus: (index: number, status: MatchResult['status']) => void;
  setExistingUris: (uris: Set<string>) => void;
  setMatchingProgress: (current: number, total: number) => void;
  setTransferProgress: (current: number, total: number) => void;
  setPlaylistUrl: (url: string) => void;
  setError: (error: string | null) => void;
  reset: () => void;
  
  // Computed
  getStats: () => TransferStats;
  getNeedsConfirmation: () => MatchResult[];
  getConfirmedMatches: () => MatchResult[];
}

const initialState = {
  step: 'vk_auth' as Step,
  vkTracks: [],
  matches: [],
  existingUris: new Set<string>(),
  matchingProgress: null,
  transferProgress: null,
  playlistUrl: null,
  error: null,
};

export const useStore = create<TransferState>((set, get) => ({
  ...initialState,

  setStep: (step) => set({ step }),

  setVkTracks: (vkTracks) => set({ vkTracks }),

  setMatches: (matches) => set({ matches }),

  setMatchAt: (index, match) =>
    set((state) => ({
      matches: state.matches.map((existing, currentIndex) =>
        currentIndex === index ? match : existing
      ),
    })),

  addMatch: (match) =>
    set((state) => ({
      matches: [...state.matches, match],
    })),

  updateMatchStatus: (index, status) =>
    set((state) => ({
      matches: state.matches.map((m, i) =>
        i === index ? { ...m, status } : m
      ),
    })),

  setExistingUris: (existingUris) => set({ existingUris }),

  setMatchingProgress: (current, total) =>
    set({ matchingProgress: { current, total } }),

  setTransferProgress: (current, total) =>
    set({ transferProgress: { current, total } }),

  setPlaylistUrl: (playlistUrl) => set({ playlistUrl }),

  setError: (error) => set({ error }),

  reset: () => set(initialState),

  // Computed getters
  getStats: () => {
    const { matches, vkTracks } = get();
    
    const matched = matches.filter((m) => m.status === 'matched').length;
    const lowConfidence = matches.filter((m) => m.status === 'low_confidence').length;
    const notFound = matches.filter((m) => m.status === 'not_found').length;
    const duplicates = matches.filter((m) => m.status === 'duplicate').length;
    
    return {
      matched,
      lowConfidence,
      notFound,
      duplicates,
      total: vkTracks.length,
    };
  },

  getNeedsConfirmation: () => {
    const { matches } = get();
    return matches.filter((m) => m.status === 'low_confidence');
  },

  getConfirmedMatches: () => {
    const { matches } = get();
    return matches.filter(
      (m) => m.status === 'matched' && m.spotify !== null
    );
  },
}));
