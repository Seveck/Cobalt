import { create } from "zustand";
import { backendCall } from "@/lib/backend";
import { toStoreDisplayError, type DisplayError } from "@/lib/friendlyError";
import type { BoardEntry, Claim, Uuid } from "@/types/contracts";

export const MAX_BOARD_ENTRIES = 50;
export const AGENTS_POLL_INTERVAL_MS = 4000;

export interface AgentsState {
  claims: Claim[];
  board: BoardEntry[];
  loading: boolean;
  hasLoaded: boolean;
  unsupported: boolean;
  releasingIds: Record<Uuid, boolean>;
  error: DisplayError | null;
  fetchCoordination: (options?: { silent?: boolean }) => Promise<void>;
  releaseClaim: (id: Uuid) => Promise<void>;
}

let requestGeneration = 0;
let inFlightFetch: { generation: number; promise: Promise<void> } | null = null;

export const useAgentsStore = create<AgentsState>((set, get) => ({
  claims: [],
  board: [],
  loading: false,
  hasLoaded: false,
  unsupported: false,
  releasingIds: {},
  error: null,

  fetchCoordination: async (options) => {
    if (inFlightFetch && inFlightFetch.generation === requestGeneration) {
      return inFlightFetch.promise;
    }
    const silent = Boolean(options?.silent);
    const generation = ++requestGeneration;
    if (!silent) {
      set({ loading: true, error: null });
    }

    const run = (async () => {
      try {
        const snapshot = await backendCall("get_coordination", {
          limit: MAX_BOARD_ENTRIES,
        });
        if (generation !== requestGeneration) return;
        set({
          claims: snapshot.claims,
          board: snapshot.board.entries,
          loading: false,
          hasLoaded: true,
          unsupported: false,
          error: null,
        });
      } catch (err: unknown) {
        if (generation !== requestGeneration) return;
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
        if (inFlightFetch?.generation === generation) {
          inFlightFetch = null;
        }
      }
    })();

    inFlightFetch = { generation, promise: run };
    return run;
  },

  releaseClaim: async (id) => {
    set((state) => ({
      releasingIds: { ...state.releasingIds, [id]: true },
      error: null,
    }));
    try {
      await backendCall("force_release_claim", { id });
      requestGeneration += 1;
      inFlightFetch = null;
      set((state) => ({
        claims: state.claims.filter((claim) => claim.id !== id),
      }));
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
