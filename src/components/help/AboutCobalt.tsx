/**
 * "Acerca de" at the end of Ayuda, after the questions: what Cobalt is, its principles, the
 * installed and contract versions, the update check and the system it runs on.
 */
import { useTranslation } from "react-i18next";
import { WelcomeExplainer } from "@/components/onboarding/WelcomeExplainer";
import { UpdatesRow } from "@/components/settings/UpdatesRow";
import { useUiStore } from "@/stores";
import { CONTRACT_VERSION } from "@/types/contracts";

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
          <span className="text-bone">{appInfo ? `v${appInfo.version}` : "—"}</span>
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
      </div>
    </div>
  );
}
