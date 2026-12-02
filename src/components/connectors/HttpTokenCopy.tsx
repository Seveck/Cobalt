/**
 * "Copiar clave" next to the MCP HTTP address (contract v1.32.0). The key is read on click and
 * copied straight to the clipboard; it is never rendered on screen.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, KeyRound, XCircle } from "lucide-react";
import { backendCall } from "@/lib/backend";
import { copyToClipboard } from "@/lib/dialogs";

export function HttpTokenCopy() {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    let ok = false;
    try {
      ok = await copyToClipboard(await backendCall("get_mcp_http_token", {}));
    } catch {
      ok = false;
    }
    setState(ok ? "copied" : "failed");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), ok ? 2000 : 2600);
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={t("connectors.httpTokenHint")}
      className={`ml-2 inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 align-middle font-mono text-[10px] transition-colors duration-200 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
        state === "copied"
          ? "border-verdigris-rule bg-verdigris-wash text-verdigris"
          : state === "failed"
            ? "border-cinnabar-rule bg-cinnabar-wash text-cinnabar"
            : "border-rule-strong bg-surface text-bone-muted hover:border-cobalt-ink/60 hover:text-bone"
      }`}
    >
      {state === "copied" ? (
        <Check size={11} aria-hidden />
      ) : state === "failed" ? (
        <XCircle size={11} aria-hidden />
      ) : (
        <KeyRound size={11} aria-hidden />
      )}
      {state === "copied"
        ? t("common.copied")
        : state === "failed"
          ? t("common.copyFailed")
          : t("connectors.copyHttpToken")}
    </button>
  );
}
