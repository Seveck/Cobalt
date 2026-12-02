import { useTranslation } from "react-i18next";
import { Compass, Layers, Loader2, RefreshCw, Search } from "lucide-react";
import { ErrorAlert, Skeleton } from "@/components/ui";
import { formatAssistantRelativeTime } from "@/lib/assistant";
import { staggerStyle } from "@/lib/motion";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { useAssistantStore } from "@/stores";
import type { Project, Uuid } from "@/types/contracts";

interface AssistantGroupsListProps {
  projectMap: ReadonlyMap<Uuid, Project>;
}

export function AssistantGroupsList({ projectMap }: AssistantGroupsListProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();

  const groups = useAssistantStore((s) => s.groups);
  const groupsLoading = useAssistantStore((s) => s.groupsLoading);
  const groupsError = useAssistantStore((s) => s.groupsError);
  const openingGroupId = useAssistantStore((s) => s.openingGroupId);
  const loadGroups = useAssistantStore((s) => s.loadGroups);
  const openGroupIn3D = useAssistantStore((s) => s.openGroupIn3D);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-rule px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-bone-subtle">
            {t("assistant.groups.title")}
          </div>
          <p className="mt-0.5 text-[11px] text-bone-muted">{t("assistant.groups.subtitle")}</p>
        </div>
        <button
          type="button"
          disabled={groupsLoading}
          onClick={() => void loadGroups()}
          aria-label={t("common.refresh")}
          title={t("common.refresh")}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone disabled:opacity-45"
        >
          <RefreshCw
            size={12}
            className={groupsLoading && !prefersReducedMotion ? "animate-spin" : ""}
            aria-hidden
          />
        </button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
        <ErrorAlert error={groupsError} compact />

        {groupsLoading && groups.length === 0 ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : groups.length === 0 ? (
          <div className="rounded-[2px] border border-dashed border-rule-strong bg-void/50 px-4 py-8 text-center">
            <Layers size={18} className="mx-auto text-bone-subtle" aria-hidden />
            <p className="mt-2 text-xs leading-relaxed text-bone-muted">
              {t("assistant.groups.empty")}
            </p>
          </div>
        ) : (
          groups.map((group, idx) => {
            const project = group.project_id ? projectMap.get(group.project_id) ?? null : null;
            const isOpening = openingGroupId === group.id;

            return (
              <article
                key={group.id}
                style={prefersReducedMotion ? undefined : staggerStyle(idx, 20, 8)}
                className={`${
                  prefersReducedMotion ? "" : "cobalt-stagger-item"
                } space-y-2 rounded-[2px] border border-rule bg-surface-2/85 p-3 transition-colors hover:border-cobalt-rule/70`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Layers size={12} className="shrink-0 text-cobalt-ink" aria-hidden />
                      <h3 className="truncate text-xs font-semibold text-bone">{group.name}</h3>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-bone-subtle">
                      {group.memory_ids.length > 0 && (
                        <span>
                          {t("assistant.groups.memoriesCount", {
                            count: group.memory_ids.length,
                          })}
                        </span>
                      )}
                      {project && (
                        <span className="inline-flex max-w-[130px] items-center gap-1 rounded-[2px] border border-rule bg-void px-1.5 py-0.5 text-[9px] text-bone-muted">
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-[1px]"
                            style={{ backgroundColor: project.color_hex }}
                            aria-hidden
                          />
                          <span className="truncate">{project.name}</span>
                        </span>
                      )}
                      <span className="tabular-nums">
                        {formatAssistantRelativeTime(group.created_at, t)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isOpening}
                    onClick={() => void openGroupIn3D(group)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2.5 py-1 font-mono text-[10px] font-semibold text-cobalt-ink transition-colors hover:bg-cobalt hover:text-on-accent disabled:opacity-45"
                  >
                    {isOpening ? (
                      <Loader2 size={10} className="animate-spin" aria-hidden />
                    ) : (
                      <Compass size={10} aria-hidden />
                    )}
                    {isOpening ? t("assistant.groups.opening") : t("assistant.groups.openIn3D")}
                  </button>
                </div>

                {group.query && (
                  <div className="flex items-center gap-1.5 rounded-[2px] border border-rule bg-void/70 px-2 py-1 font-mono text-[10px] text-bone-muted">
                    <Search size={10} className="shrink-0 text-bone-subtle" aria-hidden />
                    <span className="truncate">
                      {t("assistant.groups.savedQuery", { query: group.query })}
                    </span>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
