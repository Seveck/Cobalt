/**
 * "Acerca de" at the end of Ayuda, after the questions: what Cobalt is, its principles, the
 * installed and contract versions, the update check, the system it runs on, and where to report
 * a bug or suggest an improvement (GitHub issue forms, opened pre-filled in the browser).
 */
import { useTranslation } from "react-i18next";
import { Bug, Lightbulb, ScrollText } from "lucide-react";
import { WelcomeExplainer } from "@/components/onboarding/WelcomeExplainer";
import { UpdatesRow } from "@/components/settings/UpdatesRow";
import { backendCall } from "@/lib/backend";
import { openIssueForm } from "@/lib/reportIssue";
import { useUiStore } from "@/stores";
import { CONTRACT_VERSION } from "@/types/contracts";

const REPO_URL = "https://github.com/Seveck/Cobalt/";

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-[2px] border border-rule bg-void px-3 py-1.5 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none";

const inlineButtonClass =
  "inline-flex items-center gap-1.5 rounded-[2px] border border-rule bg-void px-2.5 py-1 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none";

async function openRepository(): Promise<void> {
  try {
    await backendCall("open_update_page", { url: REPO_URL });
  } catch {
    window.open(REPO_URL, "_blank", "noopener");
  }
}

export function AboutCobalt() {
  const { t } = useTranslation();
  const appInfo = useUiStore((s) => s.appInfo);

  return (
    <div className="rounded-[2px] border border-rule bg-surface">
      <div className="border-b border-rule p-5">
        <WelcomeExplainer compact />
      </div>
      <div className="divide-y divide-rule px-5 font-mono text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <span className="text-bone-muted">{t("settings.aboutAppVersion")}</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-bone">{appInfo ? `v${appInfo.version}` : "—"}</span>
            <button
              type="button"
              onClick={() => useUiStore.getState().setWhatsNewOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule bg-void px-2.5 py-1 font-mono text-[11px] font-semibold text-cobalt-ink transition-colors hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              <ScrollText size={11} aria-hidden />
              {t("whatsNew.open")}
            </button>
            <button
              type="button"
              onClick={() => void openRepository()}
              className={inlineButtonClass}
            >
              {t("settings.aboutViewOnGithub")}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <span className="text-bone-muted">{t("settings.aboutContractVersion")}</span>
          <span className="text-bone">v{appInfo?.contract_version ?? CONTRACT_VERSION}</span>
        </div>
        <UpdatesRow />
        {appInfo && (
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
            <span className="text-bone-muted">{t("onboarding.os")}</span>
            <span className="text-bone-subtle">
              {appInfo.os} · {appInfo.arch}
            </span>
          </div>
        )}
        <div className="space-y-2.5 py-3.5">
          <p className="font-sans text-[13px] text-bone-muted">{t("report.aboutHint")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void openIssueForm("bug")} className={buttonClass}>
              <Bug size={12} aria-hidden />
              {t("report.reportBug")}
            </button>
            <button type="button" onClick={() => void openIssueForm("idea")} className={buttonClass}>
              <Lightbulb size={12} aria-hidden />
              {t("report.suggest")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
