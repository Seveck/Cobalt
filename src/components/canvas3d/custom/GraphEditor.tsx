/**
 * Graph editor in the 3D layouts panel (graph spec v2 phase 3, docs/GRAPH_SPEC.md §6.5).
 * Every control edits the draft spec; the draft is shown live on the canvas (nodes travel with
 * the usual eased transition) and can be saved in "Mis gráficos". Undo/redo with the buttons or
 * Ctrl+Z / Ctrl+Y.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Check, Loader2, Redo2, Save, Undo2, X } from "lucide-react";
import { Select, Toggle, type SelectOption } from "@/components/ui";
import { backendCall } from "@/lib/backend";
import { toDisplayError } from "@/lib/friendlyError";
import { useCustomGraphStore, useGraphEditorStore, useMemoryStore } from "@/stores";
import type { GraphSpec } from "@/types/contracts";
import {
  ALL_DIMENSIONS,
  COLOR_BY,
  EDITABLE_KINDS,
  GROUP_DIMENSIONS,
  METRICS,
  RANGES,
  SIZE_BY,
  TIME_UNITS,
  canSwapAxes,
  freeId,
  isEditableKind,
  rangeChoice,
  sameSpec,
  slugify,
  swapAxes,
  withArrangeField,
  withKind,
  withProjects,
  withRange,
} from "./specEdit";

/** Wait this long after the last change before resolving the draft (dragging through a menu). */
const APPLY_DELAY_MS = 280;
const ALL_PROJECTS = "__all__";
/** Selects fill their column and cut long labels (the panel is narrow). */
const FULL_WIDTH = "w-full min-w-0";

function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block truncate font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
        {label}
      </span>
      {children}
    </label>
  );
}

export function GraphEditor() {
  const { t } = useTranslation();
  const titleId = useId();
  const { draft, savedId, past, future, session, edit, undo, redo, markSaved, close } =
    useGraphEditorStore();
  const active = useCustomGraphStore((s) => s.active);
  const show = useCustomGraphStore((s) => s.show);
  const saved = useCustomGraphStore((s) => s.saved);
  const loadSaved = useCustomGraphStore((s) => s.loadSaved);
  const projects = useMemoryStore((s) => s.graph?.projects ?? []);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The draft last sent to the canvas: only a different draft is resolved again. (Never compare
  // with `active.spec`: the backend returns it normalized, so it rarely equals the draft.)
  const appliedRef = useRef<GraphSpec | null>(null);
  const hadGraphRef = useRef(active !== null);

  // A new editing session: if the canvas already shows exactly this spec, do not re-resolve it.
  useEffect(() => {
    const { draft: start } = useGraphEditorStore.getState();
    const shown = useCustomGraphStore.getState().active?.spec;
    appliedRef.current = start && shown && sameSpec(start, shown) ? start : null;
    setTitle(start?.title ?? "");
    setError(null);
  }, [session]);

  useEffect(() => {
    if (!draft) return;
    if (appliedRef.current && sameSpec(draft, appliedRef.current)) return;
    const timer = window.setTimeout(() => {
      appliedRef.current = draft;
      void show(draft, savedId === null, "cobalt-ui");
    }, APPLY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draft, savedId, show]);

  // "Volver al cerebro" (or another view) closes the graph: the editor closes with it.
  useEffect(() => {
    if (active) hadGraphRef.current = true;
    else if (hadGraphRef.current) close();
  }, [active, close]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || isTextTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const opts = useMemo(
    () => ({
      kinds: EDITABLE_KINDS.map((value) => ({
        value,
        label: t(`customGraph.editor.kinds.${value}`),
      })),
      dims: ALL_DIMENSIONS.map((value) => ({
        value,
        label: t(`customGraph.editor.dims.${value}`),
      })),
      groups: GROUP_DIMENSIONS.map((value) => ({
        value,
        label: t(`customGraph.editor.dims.${value}`),
      })),
      units: TIME_UNITS.map((value) => ({ value, label: t(`customGraph.editor.units.${value}`) })),
      metrics: METRICS.map((value) => ({
        value,
        label: t(`customGraph.editor.metrics.${value}`),
      })),
      sizes: SIZE_BY.map((value) => ({ value, label: t(`customGraph.editor.size.${value}`) })),
      colors: COLOR_BY.map((value) => ({ value, label: t(`customGraph.editor.color.${value}`) })),
      ranges: RANGES.map((value) => ({ value, label: t(`customGraph.editor.ranges.${value}`) })),
      rings: ["2", "3", "4", "5", "6", "7", "8"].map((value) => ({ value, label: value })),
    }),
    [t],
  );

  if (!draft) return null;
  const a = draft.arrange;
  const editable = isEditableKind(a.kind);
  const range = rangeChoice(draft);
  const projectNames = projects.map((p) => p.project.name);
  const selectedProject =
    draft.filter?.projects?.length === 1 ? draft.filter.projects[0]! : ALL_PROJECTS;
  const projectOptions: SelectOption[] = [
    { value: ALL_PROJECTS, label: t("customGraph.editor.allProjects") },
    ...projectNames.map((name) => ({ value: name, label: name })),
  ];

  const save = async () => {
    const name = title.trim();
    if (!name) {
      setError(t("customGraph.editor.titleRequired"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const taken = new Set(saved.map((g) => g.spec.id));
      const id = savedId ?? freeId(slugify(name), taken);
      const result = await backendCall("save_graph", {
        spec: { ...draft, id, title: name.slice(0, 80) },
        replace: savedId !== null,
      });
      appliedRef.current = result.spec;
      markSaved(result.spec);
      void loadSaved();
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1800);
    } catch (err) {
      setError(toDisplayError(err, t, "save_graph").message);
    } finally {
      setSaving(false);
    }
  };

  const iconButton =
    "inline-flex h-7 w-7 items-center justify-center rounded-[2px] text-bone-muted transition-colors hover:bg-surface-2 hover:text-bone disabled:opacity-35 disabled:hover:bg-transparent focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none";

  return (
    <section
      aria-labelledby={titleId}
      className="cobalt-panel-enter-up mt-3 space-y-3 rounded-[2px] border border-cobalt-rule bg-void/60 p-2.5"
    >
      <div className="flex items-center justify-between gap-1">
        <h3 id={titleId} className="text-[12px] font-semibold text-bone">
          {t("customGraph.editor.title")}
        </h3>
        <div className="flex items-center">
          <button
            type="button"
            className={iconButton}
            onClick={undo}
            disabled={past.length === 0}
            title={t("customGraph.editor.undo")}
            aria-label={t("customGraph.editor.undo")}
          >
            <Undo2 size={13} aria-hidden />
          </button>
          <button
            type="button"
            className={iconButton}
            onClick={redo}
            disabled={future.length === 0}
            title={t("customGraph.editor.redo")}
            aria-label={t("customGraph.editor.redo")}
          >
            <Redo2 size={13} aria-hidden />
          </button>
          <button
            type="button"
            className={iconButton}
            onClick={close}
            title={t("customGraph.editor.closeEditor")}
            aria-label={t("customGraph.editor.closeEditor")}
          >
            <X size={13} aria-hidden />
          </button>
        </div>
      </div>

      <Field label={t("customGraph.editor.shape")}>
        {editable ? (
          <Select
            size="sm"
            className={FULL_WIDTH}
            value={a.kind as (typeof EDITABLE_KINDS)[number]}
            options={opts.kinds}
            onChange={(kind) => edit((s) => withKind(s, kind))}
            ariaLabel={t("customGraph.editor.shape")}
          />
        ) : (
          <p className="text-[11px] leading-relaxed text-bone-muted">
            {t("customGraph.editor.chatOnlyShape")}
          </p>
        )}
      </Field>

      {a.kind === "grid" && (
        <div className="space-y-2">
          <Field label={t("customGraph.editor.rows")}>
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={a.rows ?? "project"}
              options={opts.dims}
              onChange={(v) => edit((s) => withArrangeField(s, "rows", v))}
              ariaLabel={t("customGraph.editor.rows")}
            />
          </Field>
          <Field label={t("customGraph.editor.columns")}>
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={a.columns ?? "weekday"}
              options={opts.dims}
              onChange={(v) => edit((s) => withArrangeField(s, "columns", v))}
              ariaLabel={t("customGraph.editor.columns")}
            />
          </Field>
          <button
            type="button"
            disabled={!canSwapAxes(draft)}
            onClick={() => edit(swapAxes)}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule px-2 py-1 font-mono text-[10px] text-bone-muted transition-colors hover:border-rule-strong hover:text-bone disabled:opacity-40 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            <ArrowLeftRight size={11} aria-hidden />
            {t("customGraph.editor.swapAxes")}
          </button>
        </div>
      )}

      {a.kind === "timeline" && (
        <div className="space-y-2">
          <Field label={t("customGraph.editor.timeUnit")}>
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={a.by}
              options={opts.units}
              onChange={(v) => edit((s) => withArrangeField(s, "by", v))}
              ariaLabel={t("customGraph.editor.timeUnit")}
            />
          </Field>
          <Field label={t("customGraph.editor.lanes")}>
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={(a.lanes ?? "project") as (typeof GROUP_DIMENSIONS)[number]}
              options={opts.groups}
              onChange={(v) => edit((s) => withArrangeField(s, "lanes", v))}
              ariaLabel={t("customGraph.editor.lanes")}
            />
          </Field>
        </div>
      )}

      {a.kind === "rings" && (
        <div className="grid grid-cols-2 gap-2">
          <Field label={t("customGraph.editor.ringsBy")}>
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={a.by}
              options={opts.metrics}
              onChange={(v) => edit((s) => withArrangeField(s, "by", v))}
              ariaLabel={t("customGraph.editor.ringsBy")}
            />
          </Field>
          <Field label={t("customGraph.editor.ringCount")}>
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={String(a.rings)}
              options={opts.rings}
              onChange={(v) => edit((s) => withArrangeField(s, "rings", Number(v)))}
              ariaLabel={t("customGraph.editor.ringCount")}
            />
          </Field>
        </div>
      )}

      {(a.kind === "orbits" || a.kind === "constellations") && (
        <Field label={t("customGraph.editor.groupBy")}>
          <Select
            size="sm"
            className={FULL_WIDTH}
            value={
              ((a.kind === "orbits" ? a.by : a.group_by) ??
                "project") as (typeof GROUP_DIMENSIONS)[number]
            }
            options={opts.groups}
            onChange={(v) =>
              edit((s) => withArrangeField(s, a.kind === "orbits" ? "by" : "group_by", v))
            }
            ariaLabel={t("customGraph.editor.groupBy")}
          />
        </Field>
      )}

      <div className="grid grid-cols-2 gap-2 border-t border-rule pt-3">
        <Field label={t("customGraph.editor.dates")}>
          {range === "custom" ? (
            <p className="text-[11px] text-bone-muted">{t("customGraph.editor.customDates")}</p>
          ) : (
            <Select
              size="sm"
              className={FULL_WIDTH}
              value={range}
              options={opts.ranges}
              onChange={(v) => edit((s) => withRange(s, v))}
              ariaLabel={t("customGraph.editor.dates")}
            />
          )}
        </Field>
        <Field label={t("customGraph.editor.view")}>
          <div
            role="group"
            aria-label={t("customGraph.editor.view")}
            className="grid grid-cols-2 rounded-[2px] border border-rule-strong bg-void p-0.5 font-mono text-[10px]"
          >
            {(["3d", "2d"] as const).map((view) => {
              const on = (draft.view ?? "3d") === view;
              return (
                <button
                  key={view}
                  type="button"
                  aria-pressed={on}
                  onClick={() => edit((s) => ({ ...s, view }))}
                  className={`rounded-[1px] py-1 uppercase transition-colors duration-200 ${
                    on ? "bg-cobalt-wash font-semibold text-cobalt-ink" : "text-bone-muted hover:text-bone"
                  }`}
                >
                  {view}
                </button>
              );
            })}
          </div>
        </Field>
      </div>

      <Field label={t("customGraph.editor.projects")}>
        <Select
          size="sm"
          className={FULL_WIDTH}
          value={selectedProject}
          options={projectOptions}
          onChange={(v) => edit((s) => withProjects(s, v === ALL_PROJECTS ? [] : [v]))}
          ariaLabel={t("customGraph.editor.projects")}
        />
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label={t("customGraph.editor.colorBy")}>
          <Select
            size="sm"
            className={FULL_WIDTH}
            value={draft.color?.by ?? "theme"}
            options={opts.colors}
            onChange={(by) => edit((s) => ({ ...s, color: { by } }))}
            ariaLabel={t("customGraph.editor.colorBy")}
          />
        </Field>
        <Field label={t("customGraph.editor.sizeBy")}>
          <Select
            size="sm"
            className={FULL_WIDTH}
            value={draft.size?.by ?? "fixed"}
            options={opts.sizes}
            onChange={(by) => edit((s) => ({ ...s, size: { by } }))}
            ariaLabel={t("customGraph.editor.sizeBy")}
          />
        </Field>
      </div>

      {/* App switches: native checkboxes render almost invisible in WebKitGTK's dark theme. */}
      <div className="space-y-1.5 text-[11px] text-bone-muted">
        <div className="flex items-center justify-between gap-2">
          <span id={`${titleId}-counts`}>{t("customGraph.editor.counts")}</span>
          <Toggle
            ariaLabelledBy={`${titleId}-counts`}
            checked={draft.labels?.counts ?? true}
            onChange={(counts) => edit((s) => ({ ...s, labels: { ...s.labels, counts } }))}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span id={`${titleId}-links`}>{t("customGraph.editor.links")}</span>
          <Toggle
            ariaLabelledBy={`${titleId}-links`}
            checked={(draft.edges ?? "none") !== "none"}
            onChange={(on) => edit((s) => ({ ...s, edges: on ? "similar" : "none" }))}
          />
        </div>
      </div>

      <div className="space-y-1.5 border-t border-rule pt-3">
        <Field label={t("customGraph.editor.name")}>
          <input
            type="text"
            value={title}
            maxLength={80}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("customGraph.editor.namePlaceholder")}
            className="w-full rounded-[2px] border border-rule bg-void px-2 py-1.5 text-[12px] text-bone placeholder:text-bone-subtle focus:border-cobalt-rule focus:outline-none"
          />
        </Field>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-1.5 font-mono text-[11px] font-medium text-cobalt-ink transition-colors hover:bg-surface-2 disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          {saving ? (
            <Loader2 size={12} className="animate-spin" aria-hidden />
          ) : savedFlash ? (
            <Check size={12} aria-hidden />
          ) : (
            <Save size={12} aria-hidden />
          )}
          {savedFlash
            ? t("customGraph.editor.saved")
            : savedId
              ? t("customGraph.editor.saveChanges")
              : t("customGraph.editor.save")}
        </button>
        {error && (
          <p role="alert" className="text-[11px] leading-relaxed text-cinnabar">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
