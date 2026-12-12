import { create } from "zustand";
import { backendCall } from "@/lib/backend";
import { toStoreDisplayError, type DisplayError } from "@/lib/friendlyError";
import type { BoardEntry, Claim, Uuid } from "@/types/contracts";

export const MAX_BOARD_ENTRIES = 200;
export const MAX_BOARD_PAGES_PER_REFRESH = 10;
export const AGENTS_POLL_INTERVAL_MS = 4000;

export interface AgentsState {
  claims: Claim[];
  board: BoardEntry[];
  cursor: number;
  loading: boolean;
  hasLoaded: boolean;
  unsupported: boolean;
  releasingIds: Record<Uuid, boolean>;
  error: DisplayError | null;
  fetchCoordination: (options?: { silent?: boolean }) => Promise<void>;
  releaseClaim: (id: Uuid) => Promise<void>;
}

let inFlightFetch: Promise<void> | null = null;

function mergeBoardEntries(existing: BoardEntry[], incoming: BoardEntry[]): BoardEntry[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((entry) => entry.seq));
  const merged = [...existing];
  for (const entry of incoming) {
    if (!seen.has(entry.seq)) {
      seen.add(entry.seq);
      merged.push(entry);
    }
  }
  return merged.length > MAX_BOARD_ENTRIES
    ? merged.slice(merged.length - MAX_BOARD_ENTRIES)
    : merged;
}

export const useAgentsStore = create<AgentsState>((set, get) => ({
  claims: [],
  board: [],
  cursor: 0,
  loading: false,
  hasLoaded: false,
  unsupported: false,
  releasingIds: {},
  error: null,

  fetchCoordination: async (options) => {
    if (inFlightFetch) return inFlightFetch;
    const silent = Boolean(options?.silent);
    if (!silent) {
      set({ loading: true, error: null });
    }

    const run = (async () => {
      try {
        let after = get().cursor;
        for (let page = 0; page < MAX_BOARD_PAGES_PER_REFRESH; page++) {
          const snapshot = await backendCall("get_coordination", { after });
          const nextCursor = Math.max(after, snapshot.board.next_cursor);
          set((state) => ({
            claims: snapshot.claims,
            board: mergeBoardEntries(state.board, snapshot.board.entries),
            cursor: Math.max(state.cursor, nextCursor),
            loading: false,
            hasLoaded: true,
            unsupported: false,
            error: null,
          }));
          if (!snapshot.board.more || nextCursor <= after) break;
          after = nextCursor;
        }
      } catch (err: unknown) {
        const displayError = toStoreDisplayError(err, "get_coordination");
        if (displayError.kind === "unsupported") {
          set({
            claims: [],
            board: [],
            loading: false,
            hasLoaded: true,
            unsupported: true,
            error: null,
          });
        } else {
          set({
            loading: false,
            hasLoaded: true,
            error: displayError,
          });
        }
      } finally {
        inFlightFetch = null;
      }
    })();

    inFlightFetch = run;
    return run;
  },

  releaseClaim: async (id) => {
    set((state) => ({
      releasingIds: { ...state.releasingIds, [id]: true },
      error: null,
    }));
    try {
      await backendCall("force_release_claim", { id });
      await get().fetchCoordination({ silent: true });
    } catch (err: unknown) {
      const displayError = toStoreDisplayError(err, "force_release_claim");
      if (displayError.kind === "unsupported") {
        set({ unsupported: true, error: null });
      } else {
        set({ error: displayError });
      }
    } finally {
      set((state) => {
        const next = { ...state.releasingIds };
        delete next[id];
        return { releasingIds: next };
      });
    }
  },
}));
