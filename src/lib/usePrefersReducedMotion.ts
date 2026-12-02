import { useSyncExternalStore } from "react";
import { useThemeStore } from "@/stores/theme";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

let osReducedMotionSnapshot = false;
let mediaQueryList: MediaQueryList | null = null;
const listeners = new Set<() => void>();

function readInitialOsReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

function handleMediaChange(event: MediaQueryListEvent): void {
  if (osReducedMotionSnapshot === event.matches) return;
  osReducedMotionSnapshot = event.matches;
  for (const listener of listeners) {
    listener();
  }
}

function ensureMediaListener(): void {
  if (mediaQueryList !== null) return;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  try {
    const mql = window.matchMedia(REDUCED_MOTION_QUERY);
    osReducedMotionSnapshot = mql.matches;
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", handleMediaChange);
    } else {
      mql.addListener(handleMediaChange);
    }
    mediaQueryList = mql;
  } catch {
    // Ignore environments where matchMedia throws.
  }
}

function detachMediaListenerIfUnused(): void {
  if (listeners.size > 0 || mediaQueryList === null) return;
  try {
    if (typeof mediaQueryList.removeEventListener === "function") {
      mediaQueryList.removeEventListener("change", handleMediaChange);
    } else {
      mediaQueryList.removeListener(handleMediaChange);
    }
  } catch {
    // Ignore cleanup errors.
  }
  mediaQueryList = null;
}

function subscribeOsReducedMotion(listener: () => void): () => void {
  ensureMediaListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    detachMediaListenerIfUnused();
  };
}

function getOsReducedMotionSnapshot(): boolean {
  if (mediaQueryList === null) {
    osReducedMotionSnapshot = readInitialOsReducedMotion();
  }
  return osReducedMotionSnapshot;
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Reactively tracks the OS "prefers-reduced-motion: reduce" setting combined with
 * Cobalt's in-app Appearance -> Reduced motion toggle using a single shared OS listener.
 */
export function usePrefersReducedMotion(): boolean {
  const appReducedMotion = useThemeStore((s) => s.reducedMotion);
  const osPrefersReducedMotion = useSyncExternalStore(
    subscribeOsReducedMotion,
    getOsReducedMotionSnapshot,
    getServerSnapshot,
  );
  return appReducedMotion || osPrefersReducedMotion;
}
