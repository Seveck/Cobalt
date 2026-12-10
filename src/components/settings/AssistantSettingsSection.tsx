import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Pencil,
  PlugZap,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { ProviderModelField } from "@/components/settings/ProviderModelField";
import { ErrorAlert, Select, Skeleton, type SelectOption } from "@/components/ui";
import {
  isLocalProviderEndpoint,
  pickDefaultProviderModel,
  PROVIDER_KIND_META,
  SUGGESTED_MODELS,
  PROVIDER_KINDS,
} from "@/lib/assistant";
import { backendOn } from "@/lib/backend";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { staggerStyle } from "@/lib/motion";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { useAssistantStore, useUiStore } from "@/stores";
import type { AssistantProvider, AssistantProviderKind, Uuid } from "@/types/contracts";

interface AssistantSettingsSectionProps {
  onSaved: () => void;
}

type ProviderPresetId = AssistantProviderKind | "custom";

const PRESET_ORDER: readonly ProviderPresetId[] = [
  "ollama",
  "anthropic",
  "open_ai",
  "gemini",
  "open_ai_compatible",
  "custom",
] as const;

interface ProviderFormState {
  id: Uuid | null;
  preset: ProviderPresetId;
  name: string;
  kind: AssistantProviderKind;
  baseUrl: string;
  model: string;
  activate: boolean;
  apiKey: string;
  originalKind: AssistantProviderKind | null;
  originalBaseUrl: string | null;
  hasKey: boolean;
}

function createEmptyForm(preset: ProviderPresetId, makeActive: boolean): ProviderFormState {
  const kind: AssistantProviderKind = preset === "custom" ? "open_ai_compatible" : preset;
  const meta = PROVIDER_KIND_META[kind];
  return {
    id: null,
    preset,
    name: preset === "custom" ? "" : meta.defaultName,
    kind,
    baseUrl: "",
    model: "",
    activate: makeActive,
    apiKey: "",
    originalKind: null,
    originalBaseUrl: null,
    hasKey: false,
  };
}

function createEditForm(provider: AssistantProvider, isActive: boolean): ProviderFormState {
  const isCustomBase =
    Boolean(provider.base_url) &&
    provider.base_url !== PROVIDER_KIND_META[provider.kind].defaultBaseUrl &&
    provider.kind !== "open_ai_compatible";
  return {
    id: provider.id,
    preset: isCustomBase ? "custom" : provider.kind,
    name: provider.name,
    kind: provider.kind,
    baseUrl: provider.base_url ?? "",
    model: provider.model,
    activate: isActive,
    apiKey: "",
    originalKind: provider.kind,
    originalBaseUrl: provider.base_url ?? null,
    hasKey: provider.has_key,
  };
}

export function AssistantSettingsSection({ onSaved }: AssistantSettingsSectionProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();
  const sectionRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const testAbortRef = useRef<AbortController | null>(null);
  const testIntervalRef = useRef<number | null>(null);
  const modelsAbortRef = useRef<AbortController | null>(null);

  const protocolLabelId = useId();
  const nameInputId = useId();
  const baseUrlInputId = useId();
  const modelInputId = useId();
  const apiKeyInputId = useId();

  const providers = useAssistantStore((s) => s.providers);
  const activeProviderId = useAssistantStore((s) => s.activeProviderId);
  const providersLoading = useAssistantStore((s) => s.providersLoading);
  const providersError = useAssistantStore((s) => s.providersError);
  const providerModelsById = useAssistantStore((s) => s.providerModelsById);
  const loadProviders = useAssistantStore((s) => s.loadProviders);
  const saveProvider = useAssistantStore((s) => s.saveProvider);
  const deleteProvider = useAssistantStore((s) => s.deleteProvider);
  const setProviderKey = useAssistantStore((s) => s.setProviderKey);
  const testProvider = useAssistantStore((s) => s.testProvider);
  const listProviderModels = useAssistantStore((s) => s.listProviderModels);
  const clearProvidersError = useAssistantStore((s) => s.clearProvidersError);

  const settingsFocusSection = useUiStore((s) => s.settingsFocusSection);
  const clearSettingsFocusSection = useUiStore((s) => s.clearSettingsFocusSection);

  const [highlight, setHighlight] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ProviderFormState>(() => createEmptyForm("ollama", true));
  const [showKeyText, setShowKeyText] = useState(false);
  const [formValidationError, setFormValidationError] = useState<string | null>(null);
  const [savingForm, setSavingForm] = useState(false);
  const [savingKeyInForm, setSavingKeyInForm] = useState(false);
  const [clearingKeyInForm, setClearingKeyInForm] = useState(false);

  // Model listing state for the open form
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<DisplayError | null>(null);
  const [modelsLoadedForId, setModelsLoadedForId] = useState<Uuid | null>(null);
  const [modelResetNonce, setModelResetNonce] = useState(0);

  // Per-provider inline key editor (never echoes existing keys)
  const [keyEditorId, setKeyEditorId] = useState<Uuid | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [showInlineKeyText, setShowInlineKeyText] = useState(false);
  const [keyBusyId, setKeyBusyId] = useState<Uuid | null>(null);
  const [keyNoticeById, setKeyNoticeById] = useState<Record<Uuid, string>>({});

  // Connection test state (with elapsed seconds + retry status + cancel + unmount cleanup)
  const [testingId, setTestingId] = useState<Uuid | null>(null);
  const [testElapsedSeconds, setTestElapsedSeconds] = useState(0);
  const [testRetryAttempt, setTestRetryAttempt] = useState<number | null>(null);
  const [testResultById, setTestResultById] = useState<
    Record<Uuid, { ok: boolean; error: DisplayError | null }>
  >({});

  // Activation & deletion state
  const [activatingId, setActivatingId] = useState<Uuid | null>(null);
  const [deletingId, setDeletingId] = useState<Uuid | null>(null);
  const [deleteActiveTarget, setDeleteActiveTarget] = useState<AssistantProvider | null>(null);
  const [replacementId, setReplacementId] = useState<string>("");

  const stopActiveTest = useCallback(() => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
    if (testIntervalRef.current !== null) {
      window.clearInterval(testIntervalRef.current);
      testIntervalRef.current = null;
    }
    if (mountedRef.current) {
      setTestingId(null);
      setTestElapsedSeconds(0);
      setTestRetryAttempt(null);
    }
  }, []);

  const cancelModelFetch = useCallback(() => {
    modelsAbortRef.current?.abort();
    modelsAbortRef.current = null;
    if (mountedRef.current) {
      setModelsLoading(false);
    }
  }, []);

  // Reset all in-flight async UI state & timers when leaving the view
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      if (testIntervalRef.current !== null) {
        window.clearInterval(testIntervalRef.current);
        testIntervalRef.current = null;
      }
      modelsAbortRef.current?.abort();
      modelsAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  useEffect(() => {
    if (!testingId) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void backendOn("cobalt://provider-test-status", (payload) => {
      if (!active || payload.provider_id !== testingId) return;
      if (payload.kind === "retrying") {
        setTestRetryAttempt(Math.max(1, Math.trunc(payload.attempt)));
      }
    })
      .then((fn) => {
        if (!active) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [testingId]);

  useEffect(() => {
    if (settingsFocusSection !== "assistant") return;
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setHighlight(true);
    clearSettingsFocusSection();
    const timer = window.setTimeout(() => setHighlight(false), 2400);
    return () => window.clearTimeout(timer);
  }, [clearSettingsFocusSection, settingsFocusSection]);

  const fetchModelsForProvider = useCallback(
    async (
      providerId: Uuid,
      options?: { autoPickIfEmpty?: boolean; preferredDefault?: string },
    ) => {
      modelsAbortRef.current?.abort();
      const controller = new AbortController();
      modelsAbortRef.current = controller;

      setModelsLoading(true);
      setModelsError(null);

      try {
        const res = await listProviderModels(providerId, { signal: controller.signal });
        if (!mountedRef.current || modelsAbortRef.current !== controller || res.cancelled) {
          return;
        }
        if (res.error) {
          setModelsError(res.error);
          return;
        }
        setModelsLoadedForId(providerId);
        if (options?.autoPickIfEmpty && res.models.length > 0) {
          setForm((prev) => {
            if (prev.id !== providerId || prev.model.trim()) return prev;
            const nextModel = pickDefaultProviderModel(
              res.models,
              prev.kind,
              options.preferredDefault,
            );
            return { ...prev, model: nextModel };
          });
        }
      } catch (err: unknown) {
        if (!mountedRef.current || modelsAbortRef.current !== controller) return;
        setModelsError(toDisplayError(err, t, { command: "list_provider_models" }));
      } finally {
        if (modelsAbortRef.current === controller) {
          modelsAbortRef.current = null;
          if (mountedRef.current) {
            setModelsLoading(false);
          }
        }
      }
    },
    [listProviderModels, t],
  );

  const protocolOptions = useMemo<SelectOption<AssistantProviderKind>[]>(
    () =>
      PROVIDER_KINDS.map((kind) => ({
        value: kind,
        label: t(`assistant.settings.kinds.${kind}`),
      })),
    [t],
  );

  const closeForm = () => {
    cancelModelFetch();
    setFormOpen(false);
  };

  const openAddForm = (preset: ProviderPresetId = "ollama") => {
    clearProvidersError();
    cancelModelFetch();
    setFormValidationError(null);
    setModelsError(null);
    setModelsLoadedForId(null);
    setModelResetNonce((n) => n + 1);
    setShowKeyText(false);
    setForm(createEmptyForm(preset, providers.length === 0));
    setFormOpen(true);
    setKeyEditorId(null);
    setDeleteActiveTarget(null);
  };

  const openEditForm = (provider: AssistantProvider) => {
    clearProvidersError();
    cancelModelFetch();
    setFormValidationError(null);
    setModelsError(null);
    setModelsLoadedForId(null);
    setModelResetNonce((n) => n + 1);
    setShowKeyText(false);
    setForm(createEditForm(provider, provider.id === activeProviderId));
    setFormOpen(true);
    setKeyEditorId(null);
    setDeleteActiveTarget(null);

    if (provider.has_key || isLocalProviderEndpoint(provider.kind, provider.base_url)) {
      void fetchModelsForProvider(provider.id);
    }
  };

  const handlePresetChange = (preset: ProviderPresetId) => {
    setFormValidationError(null);
    setModelsError(null);
    setForm((prev) => {
      const nextKind: AssistantProviderKind =
        preset === "custom" ? prev.kind : preset;
      const prevDefaultName =
        prev.preset === "custom" ? "" : PROVIDER_KIND_META[prev.kind].defaultName;
      const shouldUpdateName = !prev.id && (!prev.name.trim() || prev.name === prevDefaultName);
      return {
        ...prev,
        preset,
        kind: nextKind,
        name: shouldUpdateName
          ? preset === "custom"
            ? ""
            : PROVIDER_KIND_META[nextKind].defaultName
          : prev.name,
      };
    });
  };

  const formMeta = PROVIDER_KIND_META[form.kind];
  const formIsLocal = isLocalProviderEndpoint(form.kind, form.baseUrl || null);
  const willDetachKey =
    Boolean(form.id) &&
    form.hasKey &&
    (form.kind !== form.originalKind ||
      (form.baseUrl.trim() || null) !== (form.originalBaseUrl?.trim() || null));

  const persistProviderBeforeFetch = async (): Promise<AssistantProvider | null> => {
    const trimmedName = form.name.trim();
    const trimmedBaseUrl = form.baseUrl.trim();
    const requiresBaseUrl =
      form.kind === "open_ai_compatible" || form.preset === "custom";

    if (!trimmedName) {
      setFormValidationError(t("assistant.settings.form.validationName"));
      return null;
    }
    if (requiresBaseUrl && !trimmedBaseUrl) {
      setFormValidationError(t("assistant.settings.form.validationBaseUrl"));
      return null;
    }

    setFormValidationError(null);
    const saved = await saveProvider({
      id: form.id,
      name: trimmedName,
      kind: form.kind,
      base_url: trimmedBaseUrl ? trimmedBaseUrl : null,
      model: form.model.trim() || formMeta.modelPlaceholder,
      activate: form.activate,
    });
    if (!saved) return null;

    setForm((prev) => ({
      ...prev,
      id: saved.id,
      originalKind: saved.kind,
      originalBaseUrl: saved.base_url ?? null,
      hasKey: saved.has_key,
    }));
    return saved;
  };

  /**
   * Saves the API key entered in the form (creating/updating the provider first when needed
   * so the key binds to the right endpoint) and immediately fetches `list_provider_models({id})`.
   */
  const handleSaveKeyInForm = async () => {
    const trimmedKey = form.apiKey.trim();
    if (!trimmedKey) return;

    setSavingKeyInForm(true);
    setModelsError(null);
    try {
      let targetId = form.id;
      const endpointChanged =
        Boolean(form.id) &&
        (form.kind !== form.originalKind ||
          (form.baseUrl.trim() || null) !== (form.originalBaseUrl?.trim() || null));

      if (!targetId || endpointChanged) {
        const saved = await persistProviderBeforeFetch();
        if (!saved) return;
        targetId = saved.id;
      }

      const keyOk = await setProviderKey(targetId, trimmedKey);
      if (!keyOk) return;

      setForm((prev) => ({
        ...prev,
        id: targetId,
        hasKey: true,
        apiKey: "",
      }));
      setShowKeyText(false);
      setModelResetNonce((n) => n + 1);
      onSaved();

      await fetchModelsForProvider(targetId, {
        autoPickIfEmpty: true,
        preferredDefault: formMeta.modelPlaceholder,
      });
    } finally {
      if (mountedRef.current) {
        setSavingKeyInForm(false);
      }
    }
  };

  const handleLoadModelsInForm = async () => {
    setModelsError(null);
    const endpointChanged =
      Boolean(form.id) &&
      (form.kind !== form.originalKind ||
        (form.baseUrl.trim() || null) !== (form.originalBaseUrl?.trim() || null));

    if (!form.id || (endpointChanged && formIsLocal)) {
      const saved = await persistProviderBeforeFetch();
      if (!saved) return;
      onSaved();
      await fetchModelsForProvider(saved.id, {
        autoPickIfEmpty: true,
        preferredDefault: formMeta.modelPlaceholder,
      });
      return;
    }

    await fetchModelsForProvider(form.id, {
      autoPickIfEmpty: true,
      preferredDefault: formMeta.modelPlaceholder,
    });
  };

  const handleSubmitForm = async () => {
    const trimmedName = form.name.trim();
    const trimmedModel = form.model.trim();
    const trimmedBaseUrl = form.baseUrl.trim();
    const trimmedKey = form.apiKey.trim();
    const requiresBaseUrl =
      form.kind === "open_ai_compatible" || form.preset === "custom";

    if (!trimmedName) {
      setFormValidationError(t("assistant.settings.form.validationName"));
      return;
    }
    if (requiresBaseUrl && !trimmedBaseUrl) {
      setFormValidationError(t("assistant.settings.form.validationBaseUrl"));
      return;
    }

    // New provider with key entered but no model picked yet: save key & load models in-place
    if (!trimmedModel && trimmedKey) {
      await handleSaveKeyInForm();
      return;
    }

    if (!trimmedModel) {
      setFormValidationError(t("assistant.settings.form.validationModel"));
      return;
    }

    setFormValidationError(null);
    setSavingForm(true);
    try {
      const saved = await saveProvider({
        id: form.id,
        name: trimmedName,
        kind: form.kind,
        base_url: trimmedBaseUrl ? trimmedBaseUrl : null,
        model: trimmedModel,
        activate: form.activate,
      });

      if (!saved) return;

      if (testingId === saved.id) {
        stopActiveTest();
      }

      // Save key separately if entered; clear draft immediately so keys are never retained
      if (trimmedKey) {
        const keyOk = await setProviderKey(saved.id, trimmedKey);
        if (!keyOk) return;
        // Prefetch available models after saving the key so edits open with a populated list
        void listProviderModels(saved.id);
      }

      setForm((prev) => ({ ...prev, apiKey: "" }));
      cancelModelFetch();
      setFormOpen(false);
      onSaved();
    } finally {
      if (mountedRef.current) {
        setSavingForm(false);
      }
    }
  };

  const handleClearKeyInForm = async () => {
    if (!form.id) return;
    setClearingKeyInForm(true);
    try {
      const ok = await setProviderKey(form.id, null);
      if (ok) {
        setForm((prev) => ({ ...prev, hasKey: false, apiKey: "" }));
        onSaved();
      }
    } finally {
      if (mountedRef.current) {
        setClearingKeyInForm(false);
      }
    }
  };

  const handleActivateProvider = async (provider: AssistantProvider) => {
    setActivatingId(provider.id);
    try {
      const saved = await saveProvider({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        base_url: provider.base_url,
        model: provider.model,
        activate: true,
      });
      if (saved) onSaved();
    } finally {
      if (mountedRef.current) {
        setActivatingId(null);
      }
    }
  };

  const handleTestProvider = async (provider: AssistantProvider) => {
    stopActiveTest();

    const controller = new AbortController();
    testAbortRef.current = controller;
    const startedAt = Date.now();

    setTestingId(provider.id);
    setTestElapsedSeconds(0);
    setTestRetryAttempt(null);
    setTestResultById((prev) => {
      const next = { ...prev };
      delete next[provider.id];
      return next;
    });

    testIntervalRef.current = window.setInterval(() => {
      if (!mountedRef.current || testAbortRef.current !== controller) return;
      setTestElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 250);

    try {
      const res = await testProvider(provider.id, {
        signal: controller.signal,
        model: provider.model,
      });
      if (!mountedRef.current || testAbortRef.current !== controller || res.cancelled) {
        return;
      }
      setTestResultById((prev) => ({
        ...prev,
        [provider.id]: { ok: res.ok, error: res.error },
      }));
    } catch (err: unknown) {
      if (!mountedRef.current || testAbortRef.current !== controller) {
        return;
      }
      setTestResultById((prev) => ({
        ...prev,
        [provider.id]: {
          ok: false,
          error: toDisplayError(err, t, {
            command: "test_provider",
            model: provider.model,
          }),
        },
      }));
    } finally {
      if (testAbortRef.current === controller) {
        testAbortRef.current = null;
        if (testIntervalRef.current !== null) {
          window.clearInterval(testIntervalRef.current);
          testIntervalRef.current = null;
        }
        if (mountedRef.current) {
          setTestingId(null);
          setTestElapsedSeconds(0);
          setTestRetryAttempt(null);
        }
      }
    }
  };

  const handleSaveInlineKey = async (providerId: Uuid) => {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    setKeyBusyId(providerId);
    try {
      const ok = await setProviderKey(providerId, trimmed);
      if (ok) {
        setKeyDraft("");
        setShowInlineKeyText(false);
        setKeyEditorId(null);
        setKeyNoticeById((prev) => ({
          ...prev,
          [providerId]: t("assistant.settings.form.keyUpdatedNotice"),
        }));
        onSaved();

        if (formOpen && form.id === providerId) {
          setForm((prev) => ({ ...prev, hasKey: true }));
          setModelResetNonce((n) => n + 1);
          void fetchModelsForProvider(providerId);
        } else {
          void listProviderModels(providerId);
        }
      }
    } finally {
      if (mountedRef.current) {
        setKeyBusyId(null);
      }
    }
  };

  const handleClearInlineKey = async (providerId: Uuid) => {
    setKeyBusyId(providerId);
    try {
      const ok = await setProviderKey(providerId, null);
      if (ok) {
        setKeyDraft("");
        setKeyNoticeById((prev) => ({
          ...prev,
          [providerId]: t("assistant.settings.form.keyClearedNotice"),
        }));
        if (formOpen && form.id === providerId) {
          setForm((prev) => ({ ...prev, hasKey: false }));
        }
        onSaved();
      }
    } finally {
      if (mountedRef.current) {
        setKeyBusyId(null);
      }
    }
  };

  const handleRequestDelete = async (provider: AssistantProvider) => {
    clearProvidersError();
    if (testingId === provider.id) {
      stopActiveTest();
    }
    if (provider.id === activeProviderId) {
      const others = providers.filter((p) => p.id !== provider.id);
      setDeleteActiveTarget(provider);
      setReplacementId(others[0]?.id ?? "");
      return;
    }

    setDeletingId(provider.id);
    try {
      const ok = await deleteProvider(provider.id);
      if (ok) {
        if (formOpen && form.id === provider.id) {
          closeForm();
        }
        onSaved();
      }
    } finally {
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const handleConfirmDeleteActive = async () => {
    if (!deleteActiveTarget) return;
    const targetId = deleteActiveTarget.id;
    if (testingId === targetId) {
      stopActiveTest();
    }
    setDeletingId(targetId);
    try {
      const ok = await deleteProvider(targetId, replacementId || null);
      if (ok) {
        if (formOpen && form.id === targetId) {
          closeForm();
        }
        setDeleteActiveTarget(null);
        setReplacementId("");
        onSaved();
      }
    } finally {
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const formModels = useMemo(
    () => (form.id ? providerModelsById[form.id] ?? [] : []),
    [form.id, providerModelsById],
  );
  const canFetchModelsInForm =
    (Boolean(form.id) && (form.hasKey || formIsLocal) && (!willDetachKey || formIsLocal)) ||
    (!form.id && formIsLocal);
  const needsKeyToFetchModels = !formIsLocal && !form.hasKey;

  const otherProvidersForReplacement = useMemo(
    () =>
      deleteActiveTarget
        ? providers.filter((p) => p.id !== deleteActiveTarget.id)
        : [],
    [deleteActiveTarget, providers],
  );

  const formBusy = savingForm || savingKeyInForm;

  return (
    <section
      id="settings-assistant"
      ref={sectionRef}
      className={`rounded-[2px] border bg-surface transition-colors duration-300 ${
        highlight ? "border-cobalt-ink ring-1 ring-cobalt-ink" : "border-rule"
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3">
        <div>
          <h2 className="flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-bone-subtle">
            <Bot size={13} className="text-cobalt-ink" aria-hidden />
            04 — {t("assistant.settings.title")}
          </h2>
          <p className="mt-1 text-xs text-bone-muted">{t("assistant.settings.subtitle")}</p>
        </div>

        <button
          type="button"
          onClick={() => openAddForm("ollama")}
          className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          <Plus size={13} aria-hidden />
          {t("assistant.settings.addProvider")}
        </button>
      </div>

      <div className="space-y-4 p-5">
        {/* Privacy note — always clear & visible */}
        <div
          role="note"
          className="space-y-1.5 rounded-[2px] border border-cobalt-rule/60 bg-cobalt-wash/40 px-4 py-3 text-xs leading-relaxed text-bone-muted"
        >
          <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-cobalt-ink">
            <ShieldCheck size={12} aria-hidden />
            {t("assistant.privacy.title")}
          </div>
          <p className="text-bone">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-verdigris align-middle" />
            {t("assistant.privacy.localNote")}
          </p>
          <p>{t("assistant.privacy.remoteNote")}</p>
        </div>

        <ErrorAlert error={providersError} onDismiss={clearProvidersError} />

        {/* Deleting active provider prompt: asks user to pick replacement */}
        {deleteActiveTarget && (
          <div
            role="dialog"
            aria-label={t("assistant.settings.deleteActive.title", {
              name: deleteActiveTarget.name,
            })}
            className={`${
              prefersReducedMotion ? "" : "cobalt-panel-enter-down"
            } space-y-3 rounded-[2px] border border-ochre-rule bg-ochre-wash/75 p-4 text-xs`}
          >
            <div className="flex items-start gap-2 text-ochre">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
              <div className="min-w-0 space-y-1">
                <div className="font-semibold text-bone">
                  {t("assistant.settings.deleteActive.title", {
                    name: deleteActiveTarget.name,
                  })}
                </div>
                {otherProvidersForReplacement.length > 0 ? (
                  <p className="text-bone-muted">
                    {t("assistant.settings.deleteActive.pickReplacement")}
                  </p>
                ) : (
                  <p className="text-bone-muted">
                    {t("assistant.settings.deleteActive.onlyProviderDesc")}
                  </p>
                )}
              </div>
            </div>

            {otherProvidersForReplacement.length > 0 && (
              <div className="space-y-1.5 pl-5">
                {otherProvidersForReplacement.map((candidate) => (
                  <label
                    key={candidate.id}
                    className="flex cursor-pointer items-center gap-2 rounded-[2px] border border-rule bg-void/80 px-3 py-2 text-bone hover:border-cobalt-rule"
                  >
                    <input
                      type="radio"
                      name="replacement-provider"
                      checked={replacementId === candidate.id}
                      onChange={() => setReplacementId(candidate.id)}
                      className="h-3.5 w-3.5 rounded-full border border-rule-strong checked:border-cobalt checked:bg-cobalt"
                    />
                    <span className="font-medium">{candidate.name}</span>
                    <span className="font-mono text-[10px] text-bone-subtle">
                      {candidate.model}
                    </span>
                  </label>
                ))}
                <label className="flex cursor-pointer items-center gap-2 rounded-[2px] border border-rule bg-void/60 px-3 py-2 text-bone-muted hover:border-rule-strong">
                  <input
                    type="radio"
                    name="replacement-provider"
                    checked={replacementId === ""}
                    onChange={() => setReplacementId("")}
                    className="h-3.5 w-3.5 rounded-full border border-rule-strong checked:border-cobalt checked:bg-cobalt"
                  />
                  <span>{t("assistant.settings.deleteActive.leaveNone")}</span>
                </label>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={() => setDeleteActiveTarget(null)}
                className="rounded-[2px] border border-rule-strong bg-surface px-3 py-1.5 text-xs text-bone-muted hover:text-bone disabled:opacity-45"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={() => void handleConfirmDeleteActive()}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cinnabar-rule bg-cinnabar px-3 py-1.5 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-45"
              >
                {deletingId === deleteActiveTarget.id ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden />
                ) : (
                  <Trash2 size={12} aria-hidden />
                )}
                {t("assistant.settings.deleteActive.confirm")}
              </button>
            </div>
          </div>
        )}

        {/* Add / Edit Provider Form */}
        {formOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmitForm();
            }}
            className={`${
              prefersReducedMotion ? "" : "cobalt-panel-enter-down"
            } space-y-4 rounded-[2px] border border-cobalt-rule bg-void p-4`}
          >
            <div className="flex items-center justify-between gap-2 border-b border-rule pb-2.5">
              <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-cobalt-ink">
                {form.id
                  ? t("assistant.settings.editProvider")
                  : t("assistant.settings.addProvider")}
              </h3>
              <button
                type="button"
                onClick={closeForm}
                aria-label={t("common.close")}
                className="rounded-[2px] p-1 text-bone-muted hover:bg-surface-2 hover:text-bone"
              >
                <X size={14} aria-hidden />
              </button>
            </div>

            {/* Preset selector chips */}
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
                {t("assistant.settings.form.presetLabel")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_ORDER.map((preset) => {
                  const selected = form.preset === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={formBusy}
                      onClick={() => handlePresetChange(preset)}
                      className={`rounded-[2px] border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-45 ${
                        selected
                          ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
                          : "border-rule bg-surface text-bone-muted hover:border-rule-strong hover:text-bone"
                      }`}
                    >
                      {t(`assistant.settings.kinds.${preset}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            {formValidationError && (
              <ErrorAlert
                error={formValidationError}
                compact
                onDismiss={() => setFormValidationError(null)}
              />
            )}

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={nameInputId}
                  className="mb-1 block font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle"
                >
                  {t("assistant.settings.form.nameLabel")}
                </label>
                <input
                  id={nameInputId}
                  type="text"
                  maxLength={80}
                  value={form.name}
                  disabled={formBusy}
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={t("assistant.settings.form.namePlaceholder")}
                  className="h-8 w-full rounded-[2px] border border-rule-strong bg-surface px-2.5 text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none disabled:opacity-45"
                />
              </div>

              {form.preset === "custom" ? (
                <div>
                  <div
                    id={protocolLabelId}
                    className="mb-1 font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle"
                  >
                    {t("assistant.settings.form.protocolLabel")}
                  </div>
                  <Select<AssistantProviderKind>
                    value={form.kind}
                    options={protocolOptions}
                    disabled={formBusy}
                    ariaLabelledBy={protocolLabelId}
                    size="sm"
                    className="w-full"
                    onChange={(kind) => setForm((prev) => ({ ...prev, kind }))}
                  />
                </div>
              ) : null}

              <div className={form.preset === "custom" ? "sm:col-span-2" : ""}>
                <label
                  htmlFor={baseUrlInputId}
                  className="mb-1 block font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle"
                >
                  {t("assistant.settings.form.baseUrlLabel")}
                </label>
                <input
                  id={baseUrlInputId}
                  type="url"
                  value={form.baseUrl}
                  disabled={formBusy}
                  onChange={(e) => setForm((prev) => ({ ...prev, baseUrl: e.target.value }))}
                  placeholder={formMeta.baseUrlPlaceholder}
                  className="h-8 w-full rounded-[2px] border border-rule-strong bg-surface px-2.5 font-mono text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none disabled:opacity-45"
                />
                <p className="mt-1 text-[11px] text-bone-subtle">
                  {form.kind === "open_ai_compatible" || form.preset === "custom"
                    ? t("assistant.settings.form.baseUrlRequired")
                    : t("assistant.settings.form.baseUrlOptional", {
                        url: formMeta.defaultBaseUrl ?? "",
                      })}
                </p>
              </div>
            </div>

            {/* Key detach warning when changing kind or base_url on an existing provider */}
            {willDetachKey && (
              <div className="flex items-start gap-2 rounded-[2px] border border-ochre-rule bg-ochre-wash/70 px-3 py-2 text-[11px] text-ochre">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
                <span>{t("assistant.settings.form.apiKeyDetachWarning")}</span>
              </div>
            )}

            {/* API Key field (never echoes stored key) — save key to fetch available models */}
            <div className="space-y-1.5 border-t border-rule pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor={apiKeyInputId}
                  className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle"
                >
                  <KeyRound size={11} aria-hidden />
                  {t("assistant.settings.form.apiKeyLabel")}
                </label>
                {form.hasKey && (
                  <span className="inline-flex items-center gap-1 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-1.5 py-0.5 font-mono text-[10px] text-verdigris">
                    <Check size={10} aria-hidden />
                    {t("assistant.settings.keySavedBadge")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative min-w-[200px] flex-1">
                  <input
                    id={apiKeyInputId}
                    type={showKeyText ? "text" : "password"}
                    autoComplete="off"
                    spellCheck={false}
                    value={form.apiKey}
                    disabled={formBusy}
                    onChange={(e) => setForm((prev) => ({ ...prev, apiKey: e.target.value }))}
                    placeholder={t("assistant.settings.form.apiKeyPlaceholder")}
                    className="h-8 w-full rounded-[2px] border border-rule-strong bg-surface pr-8 pl-2.5 font-mono text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none disabled:opacity-45"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKeyText((v) => !v)}
                    aria-label={showKeyText ? t("inspector.hidePlaintext") : t("inspector.revealPlaintext")}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[2px] p-1 text-bone-subtle hover:text-bone"
                  >
                    {showKeyText ? <EyeOff size={12} aria-hidden /> : <Eye size={12} aria-hidden />}
                  </button>
                </div>

                {form.apiKey.trim().length > 0 && (
                  <button
                    type="button"
                    disabled={formBusy}
                    onClick={() => void handleSaveKeyInForm()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2.5 text-xs font-medium text-cobalt-ink transition-colors hover:bg-cobalt hover:text-on-accent disabled:opacity-45"
                  >
                    {savingKeyInForm ? (
                      <Loader2 size={11} className="animate-spin" aria-hidden />
                    ) : (
                      <KeyRound size={11} aria-hidden />
                    )}
                    {savingKeyInForm
                      ? t("assistant.settings.form.savingKey")
                      : form.id
                        ? t("assistant.settings.form.saveKey")
                        : t("assistant.settings.form.saveKeyAndLoadModels")}
                  </button>
                )}

                {form.id && form.hasKey && (
                  <button
                    type="button"
                    disabled={formBusy || clearingKeyInForm}
                    onClick={() => void handleClearKeyInForm()}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[2px] border border-rule-strong bg-surface px-2.5 text-xs text-bone-muted hover:border-cinnabar-rule hover:bg-cinnabar-wash hover:text-cinnabar disabled:opacity-45"
                  >
                    {clearingKeyInForm ? (
                      <Loader2 size={11} className="animate-spin" aria-hidden />
                    ) : (
                      <Trash2 size={11} aria-hidden />
                    )}
                    {clearingKeyInForm
                      ? t("assistant.settings.form.clearingKey")
                      : t("assistant.settings.form.clearKey")}
                  </button>
                )}
              </div>

              <p className="text-[11px] text-bone-subtle">
                {form.hasKey
                  ? t("assistant.settings.form.apiKeySavedHint")
                  : formIsLocal
                    ? t("assistant.settings.form.apiKeyLocalHint")
                    : t("assistant.privacy.remoteNote")}
              </p>
            </div>

            {/* Model picker: searchable dropdown from list_provider_models + free-text fallback */}
            <div className="space-y-1.5 border-t border-rule pt-3">
              <ProviderModelField
                id={modelInputId}
                value={form.model}
                onChange={(model) => setForm((prev) => ({ ...prev, model }))}
                providerKind={form.kind}
                models={formModels}
                suggestions={SUGGESTED_MODELS[form.kind]}
                loading={modelsLoading}
                hasLoadedOnce={form.id !== null && modelsLoadedForId === form.id}
                error={modelsError}
                onDismissError={() => setModelsError(null)}
                canFetch={canFetchModelsInForm}
                needsKeyToFetch={needsKeyToFetchModels}
                onFetchModels={() => void handleLoadModelsInForm()}
                placeholder={formMeta.modelPlaceholder}
                disabled={formBusy}
                resetModeNonce={modelResetNonce}
              />
              <p className="text-[11px] text-bone-muted">
                {t("assistant.settings.form.modelHint")}
              </p>
            </div>

            {/* Activate checkbox + form buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-bone-muted">
                <input
                  type="checkbox"
                  checked={form.activate}
                  disabled={formBusy}
                  onChange={(e) => setForm((prev) => ({ ...prev, activate: e.target.checked }))}
                  className="h-3.5 w-3.5 rounded-[2px] border border-rule-strong bg-surface checked:border-cobalt checked:bg-cobalt"
                />
                <span>{t("assistant.settings.form.activateOnSave")}</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={formBusy}
                  onClick={closeForm}
                  className="rounded-[2px] border border-rule-strong bg-surface px-3 py-1.5 text-xs text-bone-muted hover:text-bone disabled:opacity-45"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={formBusy}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3.5 py-1.5 text-xs font-semibold text-on-accent hover:bg-cobalt-bright disabled:opacity-45"
                >
                  {savingForm ? (
                    <Loader2 size={12} className="animate-spin" aria-hidden />
                  ) : (
                    <Check size={12} aria-hidden />
                  )}
                  {savingForm
                    ? t("assistant.settings.form.saving")
                    : t("assistant.settings.form.save")}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Providers list */}
        {providersLoading && providers.length === 0 ? (
          <div className="space-y-2.5">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : providers.length === 0 ? (
          <div className="rounded-[2px] border border-dashed border-rule-strong bg-void/60 px-5 py-7 text-center">
            <Bot size={20} className="mx-auto text-cobalt-ink" aria-hidden />
            <h3 className="mt-2.5 text-sm font-semibold text-bone">
              {t("assistant.settings.emptyTitle")}
            </h3>
            <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-bone-muted">
              {t("assistant.settings.emptyDesc")}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {PRESET_ORDER.slice(0, 4).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => openAddForm(preset)}
                  className="rounded-[2px] border border-rule-strong bg-surface px-3 py-1.5 text-xs font-medium text-bone hover:border-cobalt-rule hover:bg-cobalt-wash hover:text-cobalt-ink"
                >
                  + {t(`assistant.settings.kinds.${preset}`)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            {providers.map((provider, idx) => {
              const isActive = provider.id === activeProviderId;
              const isLocal = isLocalProviderEndpoint(provider.kind, provider.base_url);
              const meta = PROVIDER_KIND_META[provider.kind];
              const testRes = testResultById[provider.id];
              const isTesting = testingId === provider.id;
              const isActivating = activatingId === provider.id;
              const isDeleting = deletingId === provider.id;
              const isEditingKey = keyEditorId === provider.id;
              const keyBusy = keyBusyId === provider.id;
              const keyNotice = keyNoticeById[provider.id];

              return (
                <article
                  key={provider.id}
                  style={prefersReducedMotion ? undefined : staggerStyle(idx, 20, 8)}
                  className={`${
                    prefersReducedMotion ? "" : "cobalt-stagger-item"
                  } space-y-2.5 rounded-[2px] border bg-void p-4 transition-colors ${
                    isActive ? "border-cobalt-rule" : "border-rule"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-bone">
                          {provider.name}
                        </h3>
                        {isActive && (
                          <span className="inline-flex items-center gap-1 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-1.5 py-0.5 font-mono text-[10px] font-semibold text-verdigris">
                            <Check size={10} aria-hidden />
                            {t("assistant.settings.activeBadge")}
                          </span>
                        )}
                        <span className="rounded-[2px] border border-rule bg-surface px-1.5 py-0.5 font-mono text-[10px] text-bone-muted">
                          {t(`assistant.settings.kinds.${provider.kind}`)}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${
                            isLocal
                              ? "border-verdigris-rule/60 bg-verdigris-wash/40 text-verdigris"
                              : "border-rule bg-surface text-bone-subtle"
                          }`}
                        >
                          {isLocal ? (
                            <HardDrive size={10} aria-hidden />
                          ) : (
                            <Globe size={10} aria-hidden />
                          )}
                          {isLocal
                            ? t("assistant.settings.localBadge")
                            : t("assistant.settings.remoteBadge")}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${
                            provider.has_key
                              ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
                              : "border-rule bg-surface text-bone-subtle"
                          }`}
                        >
                          <KeyRound size={10} aria-hidden />
                          {provider.has_key
                            ? t("assistant.settings.keySavedBadge")
                            : t("assistant.settings.noKeyBadge")}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-bone-subtle">
                        <span className="text-bone-muted">{provider.model}</span>
                        <span className="truncate">
                          {provider.base_url
                            ? provider.base_url
                            : meta.defaultBaseUrl
                              ? t("assistant.settings.defaultUrlLabel", {
                                  url: meta.defaultBaseUrl,
                                })
                              : "—"}
                        </span>
                      </div>
                    </div>

                    {/* Provider actions */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!isActive && (
                        <button
                          type="button"
                          disabled={isActivating || isDeleting}
                          onClick={() => void handleActivateProvider(provider)}
                          className="inline-flex items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2.5 py-1 text-xs font-medium text-cobalt-ink hover:bg-cobalt hover:text-on-accent disabled:opacity-45"
                        >
                          {isActivating ? (
                            <Loader2 size={11} className="animate-spin" aria-hidden />
                          ) : (
                            <Check size={11} aria-hidden />
                          )}
                          {t("assistant.settings.activateButton")}
                        </button>
                      )}

                      {isTesting ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled
                            aria-live="polite"
                            className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2.5 py-1 text-xs font-medium tabular-nums text-cobalt-ink"
                          >
                            <Loader2 size={11} className="animate-spin" aria-hidden />
                            <span>
                              {t("assistant.settings.testingElapsed", {
                                seconds: testElapsedSeconds,
                              })}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={stopActiveTest}
                            className="inline-flex items-center gap-1 rounded-[2px] border border-cinnabar-rule bg-cinnabar-wash px-2 py-1 text-xs font-medium text-cinnabar transition-colors hover:bg-cinnabar hover:text-on-accent"
                          >
                            <X size={11} aria-hidden />
                            {t("common.cancel")}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleTestProvider(provider)}
                          className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2.5 py-1 text-xs font-medium text-bone hover:border-cobalt-ink/60 hover:bg-surface-3 disabled:opacity-45"
                        >
                          <PlugZap size={11} aria-hidden />
                          {t("assistant.settings.testButton")}
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => {
                          setKeyDraft("");
                          setShowInlineKeyText(false);
                          setKeyEditorId((curr) =>
                            curr === provider.id ? null : provider.id,
                          );
                        }}
                        className={`inline-flex items-center gap-1 rounded-[2px] border px-2.5 py-1 text-xs font-medium disabled:opacity-45 ${
                          isEditingKey
                            ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
                            : "border-rule-strong bg-surface text-bone-muted hover:text-bone"
                        }`}
                      >
                        <KeyRound size={11} aria-hidden />
                        {t("assistant.settings.keyButton")}
                      </button>

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => openEditForm(provider)}
                        aria-label={t("assistant.settings.editButton")}
                        title={t("assistant.settings.editButton")}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] border border-rule-strong bg-surface text-bone-muted hover:border-cobalt-ink/60 hover:text-bone disabled:opacity-45"
                      >
                        <Pencil size={12} aria-hidden />
                      </button>

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void handleRequestDelete(provider)}
                        aria-label={t("assistant.settings.deleteButton")}
                        title={t("assistant.settings.deleteButton")}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] border border-rule-strong bg-surface text-bone-muted hover:border-cinnabar-rule hover:bg-cinnabar-wash hover:text-cinnabar disabled:opacity-45"
                      >
                        {isDeleting ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden />
                        ) : (
                          <Trash2 size={12} aria-hidden />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Inline API key editor (never echoes key) */}
                  {isEditingKey && (
                    <div
                      className={`${
                        prefersReducedMotion ? "" : "cobalt-panel-enter-down"
                      } space-y-2 rounded-[2px] border border-rule bg-surface p-3`}
                    >
                      <div className="text-[11px] text-bone-muted">
                        {provider.has_key
                          ? t("assistant.settings.form.apiKeySavedHint")
                          : t("assistant.settings.form.apiKeyPlaceholder")}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative min-w-[200px] flex-1">
                          <input
                            type={showInlineKeyText ? "text" : "password"}
                            autoComplete="off"
                            spellCheck={false}
                            value={keyDraft}
                            disabled={keyBusy}
                            onChange={(e) => setKeyDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && keyDraft.trim()) {
                                e.preventDefault();
                                void handleSaveInlineKey(provider.id);
                              }
                            }}
                            placeholder={t("assistant.settings.form.apiKeyPlaceholder")}
                            className="h-8 w-full rounded-[2px] border border-rule-strong bg-void pr-8 pl-2.5 font-mono text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none disabled:opacity-45"
                          />
                          <button
                            type="button"
                            onClick={() => setShowInlineKeyText((v) => !v)}
                            className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[2px] p-1 text-bone-subtle hover:text-bone"
                          >
                            {showInlineKeyText ? (
                              <EyeOff size={12} aria-hidden />
                            ) : (
                              <Eye size={12} aria-hidden />
                            )}
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={keyBusy || !keyDraft.trim()}
                          onClick={() => void handleSaveInlineKey(provider.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 text-xs font-semibold text-on-accent hover:bg-cobalt-bright disabled:opacity-45"
                        >
                          {keyBusy ? (
                            <Loader2 size={11} className="animate-spin" aria-hidden />
                          ) : (
                            <Check size={11} aria-hidden />
                          )}
                          {t("assistant.settings.form.saveKey")}
                        </button>

                        {provider.has_key && (
                          <button
                            type="button"
                            disabled={keyBusy}
                            onClick={() => void handleClearInlineKey(provider.id)}
                            className="inline-flex h-8 items-center gap-1 rounded-[2px] border border-rule-strong bg-void px-2.5 text-xs text-bone-muted hover:border-cinnabar-rule hover:bg-cinnabar-wash hover:text-cinnabar disabled:opacity-45"
                          >
                            <Trash2 size={11} aria-hidden />
                            {t("assistant.settings.form.clearKey")}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {keyNotice && (
                    <div className="flex items-center gap-1.5 font-mono text-[11px] text-verdigris">
                      <CheckCircle2 size={12} aria-hidden />
                      <span>{keyNotice}</span>
                    </div>
                  )}

                  {isTesting && testRetryAttempt !== null && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex items-center gap-1.5 font-mono text-[11px] text-ochre"
                    >
                      <Loader2
                        size={11}
                        className={`shrink-0 ${prefersReducedMotion ? "" : "animate-spin"}`}
                        aria-hidden
                      />
                      <span>
                        {t("assistant.streaming.retrying", { attempt: testRetryAttempt })}
                      </span>
                    </div>
                  )}

                  {/* Connection test result */}
                  {testRes &&
                    (testRes.ok ? (
                      <div
                        role="status"
                        className="flex items-center gap-1.5 rounded-[2px] border border-verdigris-rule bg-verdigris-wash/60 px-3 py-2 font-mono text-[11px] text-verdigris"
                      >
                        <CheckCircle2 size={13} aria-hidden />
                        <span>{t("assistant.settings.testSuccess")}</span>
                      </div>
                    ) : (
                      <ErrorAlert
                        error={testRes.error}
                        compact
                        onDismiss={() =>
                          setTestResultById((prev) => {
                            const next = { ...prev };
                            delete next[provider.id];
                            return next;
                          })
                        }
                      />
                    ))}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
