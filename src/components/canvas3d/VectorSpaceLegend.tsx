import { useTranslation } from "react-i18next";
import { Loader2, Orbit } from "lucide-react";
import type { VectorMapState } from "./useVectorMap";

/** Top-left card for the "Espacio vectorial" layout: what the 3 PCA axes keep. */
export function VectorSpaceLegend({ state, top }: { state: VectorMapState; top: number }) {
  const { t } = useTranslation();

  let body: string;
  if (state.status === "ready") {
    body =
      state.map.points.length === 0
        ? t("brain.vectorSpace.noEngine")
        : t("brain.vectorSpace.summary", {
            count: state.map.points.length,
            dimensions: state.map.dimensions,
            percent: Math.round(state.map.explained_variance * 100),
          });
  } else if (state.status === "error") {
    body = t("brain.vectorSpace.error");
  } else {
    body = t("brain.vectorSpace.loading");
  }

  return (
    <div
      role="status"
      style={{ top }}
      className="cobalt-panel-enter-up pointer-events-none absolute left-3 transition-[top] duration-300 ease-out z-10 hidden max-w-xs rounded-[2px] border border-rule bg-surface/90 p-2.5 font-mono text-[10px] leading-relaxed text-bone-muted sm:block"
    >
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-bone">
        {state.status === "loading" ? (
          <Loader2 size={12} className="animate-spin text-cobalt-ink" aria-hidden />
        ) : (
          <Orbit size={12} className="text-cobalt-ink" aria-hidden />
        )}
        {t("brain.vectorSpace.title")}
      </div>
      <p className="tabular-nums text-bone">{body}</p>
      {state.status === "ready" && state.map.points.length > 0 && (
        <p className="mt-1">{t("brain.vectorSpace.explain")}</p>
      )}
    </div>
  );
}
