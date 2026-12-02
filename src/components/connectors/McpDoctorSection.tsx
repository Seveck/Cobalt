import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileCode2,
  FileWarning,
  Loader2,
  PowerOff,
  Puzzle,
  Server,
  ShieldCheck,
  Stethoscope,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { backendCall } from "@/lib/backend";
import { formatAiClientName } from "@/lib/format";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { staggerStyle } from "@/lib/motion";
import { ErrorAlert } from "@/components/ui";
import type { CheckStatus, DoctorCheck, DoctorReport } from "@/types/contracts";
import {
  isOtherMemoryCheckId,
  isOtherMemoryFindingCheck,
  isOtherMemorySummaryCheck,
  parseOtherMemoryFinding,
  type ParsedMemorySystemFinding,
} from "./doctorHelpers";

interface McpDoctorSectionProps {
  sectionNumber?: string;
  onAfterFix: () => Promise<void> | void;
  onNotice: (message: string) => void;
}

function checkStatusIcon(status: CheckStatus) {
  switch (status) {
    case "ok":
      return <CheckCircle2 size={14} className="shrink-0 text-verdigris" aria-hidden />;
    case "warning":
      return <AlertTriangle size={14} className="shrink-0 text-ochre" aria-hidden />;
    case "error":
      return <XCircle size={14} className="shrink-0 text-cinnabar" aria-hidden />;
    default:
      return <FileWarning size={14} className="shrink-0 text-bone-subtle" aria-hidden />;
  }
}

function resolveOtherMemoryStatus(
  summary: DoctorCheck | null,
  findings: DoctorCheck[],
): CheckStatus {
  if (summary?.status === "error" || findings.some((f) => f.status === "error")) {
    return "error";
  }
  if (summary?.status === "warning" || findings.some((f) => f.status === "warning")) {
    return "warning";
  }
  if (summary) return summary.status;
  return findings.length > 0 ? "warning" : "ok";
}

export function McpDoctorSection({
  sectionNumber = "06",
  onAfterFix,
  onNotice,
}: McpDoctorSectionProps) {
  const { t } = useTranslation();

  const [doctorReport, setDoctorReport] = useState<DoctorReport | null>(null);
  const [runningDoctor, setRunningDoctor] = useState(false);
  const [fixingCheckId, setFixingCheckId] = useState<string | null>(null);
  const [doctorError, setDoctorError] = useState<DisplayError | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  const handleRunDoctor = async () => {
    setRunningDoctor(true);
    setDoctorError(null);
    setBackupNotice(null);
    try {
      const report = await backendCall("run_doctor");
      setDoctorReport(report);
    } catch (err: unknown) {
      setDoctorError(toDisplayError(err, t, "run_doctor"));
    } finally {
      setRunningDoctor(false);
    }
  };

  const handleDoctorFix = async (
    checkId: string,
    parsedFinding?: ParsedMemorySystemFinding,
  ) => {
    setFixingCheckId(checkId);
    setDoctorError(null);
    try {
      const report = await backendCall("doctor_fix", { check_id: checkId });
      setDoctorReport(report);
      await onAfterFix();

      if (isOtherMemoryCheckId(checkId)) {
        const entry = parsedFinding?.entry;
        const file = parsedFinding?.file;
        const noticeText =
          entry && file
            ? t("doctor.otherMemory.backupNoticeWithDetails", { entry, file })
            : file
              ? t("doctor.otherMemory.backupNoticeWithFile", { file })
              : t("doctor.otherMemory.backupNoticeGeneric");
        setBackupNotice(noticeText);
        onNotice(noticeText);
      } else {
        setBackupNotice(null);
        onNotice(t("doctor.fixApplied"));
      }
    } catch (err: unknown) {
      setDoctorError(toDisplayError(err, t, "doctor_fix"));
    } finally {
      setFixingCheckId(null);
    }
  };

  // Preserve backend order while grouping `other_memory_systems` and `other_memory_systems.<id>`
  const renderedRows = useMemo(() => {
    if (!doctorReport) return [];

    let otherMemorySummary: DoctorCheck | null = null;
    const otherMemoryFindings: DoctorCheck[] = [];
    let otherMemoryInserted = false;

    for (const check of doctorReport.checks) {
      if (isOtherMemorySummaryCheck(check)) {
        otherMemorySummary = check;
      } else if (isOtherMemoryFindingCheck(check)) {
        otherMemoryFindings.push(check);
      }
    }

    type Row =
      | { kind: "regular"; check: DoctorCheck }
      | {
          kind: "other_memory_group";
          summary: DoctorCheck | null;
          findings: DoctorCheck[];
        };

    const rows: Row[] = [];
    for (const check of doctorReport.checks) {
      if (isOtherMemorySummaryCheck(check) || isOtherMemoryFindingCheck(check)) {
        if (!otherMemoryInserted) {
          otherMemoryInserted = true;
          rows.push({
            kind: "other_memory_group",
            summary: otherMemorySummary,
            findings: otherMemoryFindings,
          });
        }
        continue;
      }
      rows.push({ kind: "regular", check });
    }

    return rows;
  }, [doctorReport]);

  return (
    <section className="rounded-[2px] border border-rule bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-4">
        <div>
          <h2 className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-bone">
            <Stethoscope size={13} className="text-cobalt-ink" aria-hidden />
            {sectionNumber} — {t("doctor.title")}
          </h2>
          <p className="mt-1 text-xs text-bone-muted">{t("doctor.subtitle")}</p>
        </div>

        <button
          type="button"
          disabled={runningDoctor || fixingCheckId !== null}
          onClick={() => void handleRunDoctor()}
          className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3.5 py-1.5 font-mono text-xs font-semibold text-bone hover:bg-cobalt-bright disabled:opacity-45"
        >
          {runningDoctor ? (
            <Loader2 size={12} className="animate-spin" aria-hidden />
          ) : (
            <ShieldCheck size={13} aria-hidden />
          )}
          {runningDoctor ? t("doctor.running") : t("doctor.runButton")}
        </button>
      </div>

      {doctorError && (
        <div className="mt-4">
          <ErrorAlert error={doctorError} />
        </div>
      )}

      {backupNotice && (
        <div
          role="status"
          className="cobalt-panel-enter-down mt-4 flex items-start justify-between gap-3 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-3.5 py-2.5 text-xs text-verdigris"
        >
          <div className="flex min-w-0 items-start gap-2">
            <ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span className="leading-relaxed">{backupNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setBackupNotice(null)}
            aria-label={t("doctor.otherMemory.dismissNotice")}
            className="shrink-0 rounded-[2px] p-0.5 text-verdigris/80 hover:text-verdigris"
          >
            <X size={13} aria-hidden />
          </button>
        </div>
      )}

      {!doctorReport ? (
        <p className="mt-4 text-xs text-bone-subtle">{t("doctor.emptyHint")}</p>
      ) : (
        <div key={doctorReport.generated_at} className="cobalt-view-enter mt-4 space-y-3">
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-[2px] border px-3.5 py-2 font-mono text-xs ${
              doctorReport.healthy
                ? "border-verdigris-rule bg-verdigris-wash text-verdigris"
                : "border-ochre-rule bg-ochre-wash text-ochre"
            }`}
          >
            <span>
              {doctorReport.healthy ? t("doctor.healthy") : t("doctor.issuesFound")}
            </span>
            <span className="text-[10px] opacity-80">
              {new Date(doctorReport.generated_at).toLocaleTimeString()}
            </span>
          </div>

          <div className="divide-y divide-rule rounded-[2px] border border-rule bg-void">
            {renderedRows.map((row, idx) => {
              if (row.kind === "other_memory_group") {
                const groupStatus = resolveOtherMemoryStatus(row.summary, row.findings);
                const activeFindings = row.findings.filter((f) => f.status !== "ok");
                const hasWarning = groupStatus === "warning" || groupStatus === "error";
                const countLabel =
                  activeFindings.length === 1
                    ? t("doctor.otherMemory.foundOne")
                    : t("doctor.otherMemory.foundMany", { count: activeFindings.length });

                return (
                  <div
                    key="other_memory_systems"
                    style={staggerStyle(idx, 20, 8)}
                    className="cobalt-stagger-item space-y-3 px-3.5 py-3"
                  >
                    {/* Group header */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {checkStatusIcon(groupStatus)}
                        <span className="text-xs font-medium text-bone">
                          {t("doctor.other_memory_systems")}
                        </span>
                        {activeFindings.length > 0 && (
                          <span className="rounded-[2px] border border-ochre-rule bg-ochre-wash px-1.5 py-0.5 font-mono text-[10px] font-medium text-ochre">
                            {countLabel}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-[10px] uppercase text-bone-subtle">
                          {t(`doctor.status.${groupStatus}`)}
                        </span>
                        {row.findings.length === 0 && row.summary?.fixable && (
                          <button
                            type="button"
                            disabled={fixingCheckId !== null}
                            onClick={() => void handleDoctorFix(row.summary!.id)}
                            className="inline-flex items-center gap-1 rounded-[2px] border border-ochre-rule bg-ochre-wash px-2.5 py-1 font-mono text-[10px] font-semibold text-ochre hover:bg-ochre hover:text-void disabled:opacity-45"
                          >
                            {fixingCheckId === row.summary.id ? (
                              <Loader2 size={10} className="animate-spin" aria-hidden />
                            ) : (
                              <PowerOff size={10} aria-hidden />
                            )}
                            {fixingCheckId === row.summary.id
                              ? t("doctor.otherMemory.disabling")
                              : t("doctor.otherMemory.disableButton")}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Clean state */}
                    {!hasWarning && row.findings.length === 0 ? (
                      <p className="pl-6 text-xs text-bone-muted">
                        {t("doctor.otherMemory.clean")}
                      </p>
                    ) : (
                      <div className="space-y-2.5 pl-6">
                        {/* General reason why overlapping memory systems hurt */}
                        {hasWarning && (
                          <p className="rounded-[2px] border border-ochre-rule/60 bg-ochre-wash/50 px-3 py-2 text-xs leading-relaxed text-bone-muted">
                            {t("doctor.otherMemory.generalReason")}
                          </p>
                        )}

                        {/* Fallback summary detail if no individual findings were emitted */}
                        {row.findings.length === 0 && row.summary?.detail && (
                          <div className="font-mono text-[11px] text-bone-muted">
                            {row.summary.detail}
                          </div>
                        )}

                        {/* Individual findings */}
                        {row.findings.length > 0 && (
                          <div className="space-y-2">
                            {row.findings.map((finding, fIdx) => {
                              const parsed = parseOtherMemoryFinding(finding);
                              const fixing = fixingCheckId === finding.id;
                              const isResolved = finding.status === "ok" && !finding.fixable;
                              const EntryIcon = parsed.entryKind === "plugin" ? Puzzle : Server;
                              const entryFieldLabel = t(
                                `doctor.otherMemory.fields.${parsed.entryKind}`,
                              );

                              return (
                                <div
                                  key={finding.id}
                                  style={staggerStyle(fIdx, 20, 8)}
                                  className={`cobalt-stagger-item flex flex-wrap items-start justify-between gap-3 rounded-[2px] border p-3 ${
                                    isResolved
                                      ? "border-verdigris-rule/60 bg-surface/60"
                                      : "border-rule-strong bg-surface"
                                  }`}
                                >
                                  <div className="min-w-0 flex-1 space-y-1.5">
                                    {/* AI + server/plugin line */}
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                      {parsed.client && (
                                        <span className="inline-flex items-center gap-1.5 font-medium text-bone">
                                          <Bot
                                            size={12}
                                            className="shrink-0 text-cobalt-ink"
                                            aria-hidden
                                          />
                                          <span className="text-[11px] font-normal text-bone-subtle">
                                            {t("doctor.otherMemory.fields.ai")}:
                                          </span>
                                          <span>{parsed.client}</span>
                                        </span>
                                      )}

                                      {parsed.entry && (
                                        <span className="inline-flex items-center gap-1.5 text-bone">
                                          <EntryIcon
                                            size={12}
                                            className="shrink-0 text-ochre"
                                            aria-hidden
                                          />
                                          <span className="text-[11px] text-bone-subtle">
                                            {entryFieldLabel}:
                                          </span>
                                          <code className="rounded-[2px] border border-rule bg-void px-1.5 py-0.5 font-mono text-[11px] text-bone">
                                            {parsed.entry}
                                          </code>
                                        </span>
                                      )}
                                    </div>

                                    {/* Config file path */}
                                    {parsed.file && (
                                      <div className="flex items-start gap-1.5 font-mono text-[11px] text-bone-muted">
                                        <FileCode2
                                          size={12}
                                          className="mt-0.5 shrink-0 text-bone-subtle"
                                          aria-hidden
                                        />
                                        <span className="shrink-0 text-bone-subtle">
                                          {t("doctor.otherMemory.fields.file")}:
                                        </span>
                                        <span className="min-w-0 break-all text-bone">
                                          {parsed.file}
                                        </span>
                                      </div>
                                    )}

                                    {/* Fallback raw detail when any field could not be structured */}
                                    {parsed.showRawDetail && parsed.rawDetail && (
                                      <div className="font-mono text-[11px] text-bone-subtle">
                                        {parsed.rawDetail}
                                      </div>
                                    )}
                                  </div>

                                  <div className="flex shrink-0 items-center gap-2 pt-0.5">
                                    {isResolved ? (
                                      <span className="inline-flex items-center gap-1 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-2 py-0.5 font-mono text-[10px] font-medium text-verdigris">
                                        <CheckCircle2 size={10} aria-hidden />
                                        {t("doctor.otherMemory.disabledBadge")}
                                      </span>
                                    ) : finding.fixable ? (
                                      <button
                                        type="button"
                                        disabled={fixingCheckId !== null}
                                        onClick={() => void handleDoctorFix(finding.id, parsed)}
                                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-ochre-rule bg-ochre-wash px-2.5 py-1 font-mono text-[10px] font-semibold text-ochre transition-colors hover:bg-ochre hover:text-void disabled:opacity-45"
                                      >
                                        {fixing ? (
                                          <Loader2 size={10} className="animate-spin" aria-hidden />
                                        ) : (
                                          <PowerOff size={10} aria-hidden />
                                        )}
                                        {fixing
                                          ? t("doctor.otherMemory.disabling")
                                          : t("doctor.otherMemory.disableButton")}
                                      </button>
                                    ) : (
                                      <span className="font-mono text-[10px] text-bone-subtle">
                                        {t("doctor.otherMemory.manualHint")}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              }

              // Regular doctor check
              const { check } = row;
              const fixing = fixingCheckId === check.id;
              const translatedLabel =
                check.label_key === "doctor.client"
                  ? (() => {
                      const rawClient = check.id.startsWith("client.")
                        ? check.id.slice("client.".length)
                        : check.id;
                      const clientName = formatAiClientName(rawClient);
                      return t("doctor.client", {
                        client: clientName,
                        defaultValue: clientName,
                      });
                    })()
                  : t(check.label_key, { defaultValue: check.id });

              return (
                <div
                  key={check.id}
                  style={staggerStyle(idx, 20, 8)}
                  className="cobalt-stagger-item flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <div className="mt-0.5">{checkStatusIcon(check.status)}</div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-bone">{translatedLabel}</div>
                      {check.detail && (
                        <div className="mt-0.5 font-mono text-[11px] text-bone-muted">
                          {check.detail}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-[10px] uppercase text-bone-subtle">
                      {t(`doctor.status.${check.status}`)}
                    </span>
                    {check.fixable && (
                      <button
                        type="button"
                        disabled={fixingCheckId !== null}
                        onClick={() => void handleDoctorFix(check.id)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-ochre-rule bg-ochre-wash px-2.5 py-1 font-mono text-[10px] font-semibold text-ochre hover:bg-ochre hover:text-void disabled:opacity-45"
                      >
                        {fixing ? (
                          <Loader2 size={10} className="animate-spin" aria-hidden />
                        ) : (
                          <Wrench size={10} aria-hidden />
                        )}
                        {t("doctor.fixButton")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
