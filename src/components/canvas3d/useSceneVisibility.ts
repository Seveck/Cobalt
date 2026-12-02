import { useEffect, useState, type RefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useShallow } from "zustand/react/shallow";
import { isTauri } from "@/lib/ipc";
import { useAssistantStore, useSettingsStore, useUiStore } from "@/stores";

function readDocumentHidden(): boolean {
  return typeof document !== "undefined" ? document.hidden : false;
}

function readWindowFocused(): boolean {
  return typeof document !== "undefined" ? document.hasFocus() : true;
}

/**
 * Tracks whether the 3D brain canvas is actually visible to the user.
 *
 * Returns `false` whenever:
 * - the document/window is hidden or minimized (`document.hidden`),
 * - the Cobalt window does not have OS/webview focus (`blur` / Tauri `onFocusChanged`),
 * - another section or onboarding is active (`activeNav !== "brain"`),
 * - full-screen chat or any registered full-screen panel covers the viewport, or
 * - the canvas container has zero area or is outside the viewport.
 */
export function useSceneVisibility(containerRef: RefObject<HTMLElement | null>): boolean {
  const { activeNav, showOnboardingOverride, fullscreenCoverCount } = useUiStore(
    useShallow((s) => ({
      activeNav: s.activeNav,
      showOnboardingOverride: s.showOnboardingOverride,
      fullscreenCoverCount: s.fullscreenCoverCount,
    })),
  );
  const onboardingCompleted = useSettingsStore((s) => s.settings.onboarding_completed);
  const assistantFullScreen = useAssistantStore((s) => s.panelOpen && s.fullScreen);

  const [documentHidden, setDocumentHidden] = useState<boolean>(readDocumentHidden);
  const [windowFocused, setWindowFocused] = useState<boolean>(readWindowFocused);
  const [containerInView, setContainerInView] = useState<boolean>(true);
  const [containerHasArea, setContainerHasArea] = useState<boolean>(true);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;

    let active = true;
    let focusEventSeen = false;
    let unlistenTauriFocus: (() => void) | null = null;

    const handleVisibilityChange = () => {
      setDocumentHidden(document.hidden);
      if (document.hidden) {
        focusEventSeen = true;
        setWindowFocused(false);
      } else if (document.hasFocus()) {
        focusEventSeen = true;
        setWindowFocused(true);
      }
    };

    const handleWindowFocus = () => {
      focusEventSeen = true;
      setDocumentHidden(document.hidden);
      setWindowFocused(true);
    };

    const handleWindowBlur = () => {
      focusEventSeen = true;
      setWindowFocused(false);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("blur", handleWindowBlur);

    if (isTauri()) {
      try {
        const currentWindow = getCurrentWindow();
        void currentWindow
          .isFocused()
          .then((focused) => {
            if (active && !focusEventSeen) {
              setWindowFocused(focused);
            }
          })
          .catch(() => {
            // Fall back to DOM focus/blur listeners.
          });

        void currentWindow
          .onFocusChanged(({ payload: focused }) => {
            if (active) {
              focusEventSeen = true;
              setWindowFocused(focused);
            }
          })
          .then((unlisten) => {
            if (active) {
              unlistenTauriFocus = unlisten;
            } else {
              unlisten();
            }
          })
          .catch(() => {
            // Fall back to DOM focus/blur listeners.
          });
      } catch {
        // Ignore outside full Tauri window context.
      }
    }

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("blur", handleWindowBlur);
      unlistenTauriFocus?.();
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const syncRect = () => {
      const rect = el.getBoundingClientRect();
      setContainerHasArea(rect.width > 1 && rect.height > 1);
    };
    syncRect();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          const { width, height } = entry.contentRect;
          setContainerHasArea(width > 1 && height > 1);
        } else {
          syncRect();
        }
      });
      resizeObserver.observe(el);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          const visible =
            entry.isIntersecting &&
            entry.intersectionRect.width > 1 &&
            entry.intersectionRect.height > 1;
          setContainerInView(visible);
        },
        { threshold: 0 },
      );
      intersectionObserver.observe(el);
    }

    return () => {
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
    };
  }, [containerRef]);

  return (
    activeNav === "brain" &&
    onboardingCompleted &&
    !showOnboardingOverride &&
    !assistantFullScreen &&
    fullscreenCoverCount === 0 &&
    !documentHidden &&
    windowFocused &&
    containerHasArea &&
    containerInView
  );
}
