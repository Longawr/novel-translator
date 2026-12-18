import { Fragment, useEffect, useState } from "react";
import {
  ArrowDown,
  BookOpenCheck,
  BookPlus,
  Languages,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Wifi,
  Wrench,
} from "lucide-react";
import { api } from "../api/client";
import { useModelCatalog } from "../hooks/useModelCatalog";
import type {
  ProviderType,
  RuntimeSettings,
  WorkflowConfig,
  WorkflowStepConfig,
  WorkflowTaskKey,
} from "../types";
import {
  buildWorkflowProviderOptions,
  endpointKey,
  getProviderLabel,
  isEndpointReady,
} from "../utils/provider";
import { AlertBanner } from "./ui/AlertBanner";
import { BTN_PRIMARY, INPUT_SM_CLASS } from "./ui/styles";

interface Props {
  settings: RuntimeSettings | null;
  onSettingsUpdated: (updated: RuntimeSettings) => void;
  onDirtyChange?: (dirty: boolean) => void;
  embedded?: boolean;
}

interface StepMeta {
  key: WorkflowTaskKey;
  stepNumber: number;
  title: string;
  subtitle: string;
  recommendation: string;
  optional: boolean;
  icon: typeof Sparkles;
}

interface TestResult {
  ok: boolean;
  message: string;
}

const WORKFLOW_STEPS: StepMeta[] = [
  {
    key: "bootstrap",
    stepNumber: 1,
    title: "Phân tích văn phong & Thuật ngữ",
    subtitle:
      "Đọc các chương mẫu để tạo hướng dẫn văn phong và trích xuất tên riêng/thuật ngữ ban đầu.",
    recommendation:
      "Khuyên dùng model suy luận tốt (chạy 1 lần đầu truyện, temperature thấp 0.1–0.3).",
    optional: false,
    icon: BookOpenCheck,
  },
  {
    key: "translate",
    stepNumber: 2,
    title: "Dịch nội dung chính",
    subtitle:
      "Dịch từng đoạn theo ngữ cảnh nối tiếp, bảng thuật ngữ và tóm tắt chương trước.",
    recommendation:
      "Khuyên dùng model văn phong mượt, cân bằng tốc độ và chi phí (temperature 0.3–0.5).",
    optional: false,
    icon: Languages,
  },
  {
    key: "repair",
    stepNumber: 3,
    title: "Sửa sót chữ Hán (Pass 2)",
    subtitle:
      "Tự động chạy khi phát hiện bản dịch vẫn còn sót ký tự tiếng Trung chưa dịch.",
    recommendation:
      "Tác vụ nhẹ, phù hợp model nhanh/chi phí thấp hoặc model local (temperature 0.1).",
    optional: true,
    icon: Wrench,
  },
  {
    key: "polish",
    stepNumber: 4,
    title: "Chuốt văn phong toàn chương (Pass 3)",
    subtitle:
      "Rà soát lại toàn bộ chương dài để đồng nhất xưng hô, thuật ngữ và giọng văn đầu–cuối.",
    recommendation:
      "Bật mặc định nếu ưu tiên chất lượng tối đa (tốn thêm 1 lượt gọi API mỗi chương).",
    optional: true,
    icon: Sparkles,
  },
  {
    key: "dictionary",
    stepNumber: 5,
    title: "Tra cứu & Bổ sung từ điển (AI)",
    subtitle:
      "Dùng khi bôi đen từ cần bổ sung vào Glossary/Hán-Việt hoặc đối chiếu cụm từ gốc trong trình biên tập.",
    recommendation:
      "Nếu tắt, hệ thống tự dùng model của bước Sửa sót chữ Hán hoặc Dịch chính. Khi bật, nên chọn model nhanh (temperature 0.1–0.2).",
    optional: true,
    icon: BookPlus,
  },
];

const DEFAULT_WORKFLOW: WorkflowConfig = {
  bootstrap: {
    enabled: true,
    provider: "",
    base_url: "",
    profile_id: "",
    model_name: "",
    temperature: 0.2,
  },
  translate: {
    enabled: true,
    provider: "",
    base_url: "",
    profile_id: "",
    model_name: "",
    temperature: 0.3,
  },
  repair: {
    enabled: true,
    provider: "",
    base_url: "",
    profile_id: "",
    model_name: "",
    temperature: 0.1,
  },
  polish: {
    enabled: false,
    provider: "",
    base_url: "",
    profile_id: "",
    model_name: "",
    temperature: 0.3,
  },
  dictionary: {
    enabled: false,
    provider: "",
    base_url: "",
    profile_id: "",
    model_name: "",
    temperature: 0.1,
  },
};

export function WorkflowView({
  settings,
  onSettingsUpdated,
  onDirtyChange,
  embedded = false,
}: Props) {
  const [draft, setDraft] = useState<WorkflowConfig>(() =>
    settings?.workflow ? { ...DEFAULT_WORKFLOW, ...settings.workflow } : DEFAULT_WORKFLOW,
  );
  const [maxConcurrency, setMaxConcurrency] = useState<number>(settings?.max_concurrency ?? 3);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const [testingStep, setTestingStep] = useState<WorkflowTaskKey | null>(null);
  const [stepTests, setStepTests] = useState<Partial<Record<WorkflowTaskKey, TestResult>>>({});
  const [customModelSteps, setCustomModelSteps] = useState<Partial<Record<WorkflowTaskKey, boolean>>>(
    {},
  );

  const { getModelsForEndpoint, refreshModelsForEndpoint, isRefreshingEndpoint } = useModelCatalog();

  useEffect(() => {
    if (settings?.workflow) {
      setDraft({ ...DEFAULT_WORKFLOW, ...settings.workflow });
    }
    if (typeof settings?.max_concurrency === "number") {
      setMaxConcurrency(settings.max_concurrency);
    }
  }, [settings]);

  const profiles = settings?.api_profiles ?? [];
  const providerOptions = buildWorkflowProviderOptions(profiles, draft);

  const safeDraftConcurrency = Math.min(10, Math.max(1, Number(maxConcurrency) || 1));
  const isDirty =
    settings !== null &&
    (JSON.stringify(draft) !== JSON.stringify(settings.workflow) ||
      safeDraftConcurrency !== settings.max_concurrency);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const resolveStepEndpoint = (
    step: WorkflowStepConfig,
  ): { provider: ProviderType | ""; baseUrl: string } => {
    if (step.provider) {
      return { provider: step.provider, baseUrl: step.base_url };
    }
    if (step.profile_id) {
      const matched = profiles.find((p) => p.id === step.profile_id);
      if (matched) {
        return { provider: matched.provider, baseUrl: matched.base_url };
      }
    }
    return { provider: "", baseUrl: "" };
  };

  const updateStep = (key: WorkflowTaskKey, patch: Partial<WorkflowStepConfig>) => {
    setNotice("");
    setError("");
    setStepTests((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setDraft((prev) => ({
      ...prev,
      [key]: { ...prev[key], ...patch },
    }));
  };

  const validateWorkflow = (): string | null => {
    for (const meta of WORKFLOW_STEPS) {
      const step = draft[meta.key];
      if (!step.enabled) continue;
      const { provider, baseUrl } = resolveStepEndpoint(step);
      if (!provider) {
        return `Bước "${meta.title}" đang bật nhưng chưa chọn Provider.`;
      }
      if (!isEndpointReady(profiles, provider, baseUrl)) {
        const label = getProviderLabel(provider, baseUrl);
        return `Bước "${meta.title}" đang bật nhưng provider "${label}" chưa có API Key hợp lệ trong tab API Key.`;
      }
      if (!step.model_name.trim()) {
        return `Bước "${meta.title}" đang bật nhưng chưa chọn Model.`;
      }
    }
    return null;
  };

  const handleSave = async () => {
    const validationErr = validateWorkflow();
    if (validationErr) {
      setError(validationErr);
      setNotice("");
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await api.updateSettings({
        workflow: draft,
        max_concurrency: safeDraftConcurrency,
      });
      setDraft(updated.workflow);
      setMaxConcurrency(updated.max_concurrency);
      onSettingsUpdated(updated);
      setNotice("Đã lưu cấu hình Workflow & thực thi.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu Workflow");
    } finally {
      setSaving(false);
    }
  };

  const handleApplyPreset = (preset: "fast" | "balanced" | "quality") => {
    setNotice("");
    setError("");
    if (preset === "fast") {
      setDraft((prev) => ({
        ...prev,
        bootstrap: { ...prev.bootstrap, enabled: true, temperature: 0.2 },
        translate: { ...prev.translate, enabled: true, temperature: 0.25 },
        repair: { ...prev.repair, enabled: false, temperature: 0.1 },
        polish: { ...prev.polish, enabled: false, temperature: 0.25 },
      }));
    } else if (preset === "balanced") {
      setDraft((prev) => ({
        ...prev,
        bootstrap: { ...prev.bootstrap, enabled: true, temperature: 0.2 },
        translate: { ...prev.translate, enabled: true, temperature: 0.3 },
        repair: { ...prev.repair, enabled: true, temperature: 0.1 },
        polish: { ...prev.polish, enabled: false, temperature: 0.3 },
      }));
    } else {
      setDraft((prev) => ({
        ...prev,
        bootstrap: { ...prev.bootstrap, enabled: true, temperature: 0.2 },
        translate: { ...prev.translate, enabled: true, temperature: 0.35 },
        repair: { ...prev.repair, enabled: true, temperature: 0.1 },
        polish: { ...prev.polish, enabled: true, temperature: 0.35 },
      }));
    }
  };

  const handleFetchModelsForStep = async (key: WorkflowTaskKey) => {
    const { provider, baseUrl } = resolveStepEndpoint(draft[key]);
    if (!provider) return;
    setError("");
    try {
      const models = await refreshModelsForEndpoint(provider, baseUrl);
      if (models.length === 0) {
        setStepTests((prev) => ({
          ...prev,
          [key]: { ok: false, message: "Endpoint không trả về model phù hợp nào." },
        }));
      }
    } catch (err) {
      setStepTests((prev) => ({
        ...prev,
        [key]: {
          ok: false,
          message: err instanceof Error ? err.message : "Không thể tải danh sách model",
        },
      }));
    }
  };

  const handleTestStep = async (key: WorkflowTaskKey) => {
    const step = draft[key];
    const { provider, baseUrl } = resolveStepEndpoint(step);
    const modelToTest = step.model_name.trim();
    if (!provider || !modelToTest) return;

    setTestingStep(key);
    setStepTests((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await api.testApiConnection({
        provider,
        base_url: baseUrl,
        model_name: modelToTest,
      });
      setStepTests((prev) => ({ ...prev, [key]: res }));
    } catch (err) {
      setStepTests((prev) => ({
        ...prev,
        [key]: {
          ok: false,
          message: err instanceof Error ? err.message : "Lỗi kiểm tra kết nối",
        },
      }));
    } finally {
      setTestingStep(null);
    }
  };

  return (
    <div className={embedded ? "space-y-4" : "flex h-full flex-col overflow-y-auto p-6"}>
      <div className={embedded ? "space-y-4" : "mx-auto w-full max-w-4xl space-y-5"}>
        {/* Top Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              Workflow dịch thuật theo từng công việc
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Chọn Provider, Model và Temperature cho từng bước; hệ thống tự lấy các key hợp lệ
              trong pool của Provider đó để chạy và xoay vòng khi gặp lỗi.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">Mẫu nhanh:</span>
              <button
                type="button"
                onClick={() => handleApplyPreset("fast")}
                className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 transition-colors hover:border-sky-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                Nhanh & Tiết kiệm
              </button>
              <button
                type="button"
                onClick={() => handleApplyPreset("balanced")}
                className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 transition-colors hover:border-sky-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                Cân bằng
              </button>
              <button
                type="button"
                onClick={() => handleApplyPreset("quality")}
                className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 transition-colors hover:border-sky-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                Chất lượng tối đa
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className={BTN_PRIMARY}
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {saving ? "Đang lưu..." : isDirty ? "Lưu Workflow *" : "Lưu Workflow"}
          </button>
        </div>

        <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />
        <AlertBanner variant="success" message={notice} onDismiss={() => setNotice("")} />

        {/* Pipeline Flow Cards */}
        <div className="space-y-2">
          {WORKFLOW_STEPS.map((meta, idx) => {
            const step = draft[meta.key];
            const Icon = meta.icon;
            const { provider, baseUrl } = resolveStepEndpoint(step);
            const selectedEndpointKey = endpointKey(provider, baseUrl);
            const endpointReady = isEndpointReady(profiles, provider, baseUrl);
            const modelChoices = getModelsForEndpoint(provider, baseUrl);
            const currentModel = step.model_name.trim();
            const effectiveModelChoices =
              currentModel && !modelChoices.includes(currentModel)
                ? [currentModel, ...modelChoices]
                : modelChoices;
            const isCustomModel = Boolean(customModelSteps[meta.key]);
            const testRes = stepTests[meta.key];
            const isTesting = testingStep === meta.key;
            const isFetching = isRefreshingEndpoint(provider, baseUrl);
            const stepIncomplete =
              step.enabled && (!provider || !endpointReady || !currentModel);

            return (
              <Fragment key={meta.key}>
                <section
                  aria-label={meta.title}
                  className={`rounded-xl border p-4 transition-colors ${
                    step.enabled
                      ? stepIncomplete
                        ? "border-amber-700/70 bg-slate-900/80"
                        : "border-slate-700/90 bg-slate-900/80"
                      : "border-slate-800/70 bg-slate-950/60 opacity-75"
                  }`}
                >
                  <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-xs font-semibold ${
                          step.enabled
                            ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-500"
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                            Bước {meta.stepNumber}
                          </span>
                          <h4 className="text-sm font-semibold text-slate-100">{meta.title}</h4>
                          {!meta.optional && (
                            <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-400">
                              Bắt buộc
                            </span>
                          )}
                          {stepIncomplete && (
                            <span className="rounded bg-amber-950/80 px-1.5 py-0.5 text-[10px] text-amber-300">
                              {!provider
                                ? "Chưa chọn Provider"
                                : !endpointReady
                                  ? "Chưa có key cho Provider"
                                  : "Thiếu Model"}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-300">{meta.subtitle}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{meta.recommendation}</p>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-nowrap items-center gap-2">
                      {meta.optional && (
                        <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200">
                          <input
                            type="checkbox"
                            checked={step.enabled}
                            onChange={(e) => updateStep(meta.key, { enabled: e.target.checked })}
                            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
                          />
                          {step.enabled ? "Đang bật" : "Đang tắt"}
                        </label>
                      )}

                      <button
                        type="button"
                        disabled={
                          isTesting || !provider || !endpointReady || !step.enabled || !step.model_name.trim()
                        }
                        onClick={() => void handleTestStep(meta.key)}
                        title="Gửi request kiểm tra kết nối tới model đang chọn"
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50"
                      >
                        {isTesting ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Wifi className="h-3 w-3" />
                        )}
                        Kiểm tra kết nối
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                    <div className="md:col-span-5">
                      <label
                        htmlFor={`wf-provider-${meta.key}`}
                        className="mb-1 block text-[11px] font-medium text-slate-400"
                      >
                        Provider
                      </label>
                      <select
                        id={`wf-provider-${meta.key}`}
                        disabled={!step.enabled}
                        value={selectedEndpointKey}
                        onChange={(e) => {
                          const picked = providerOptions.find((o) => o.key === e.target.value);
                          setCustomModelSteps((prev) => ({ ...prev, [meta.key]: false }));
                          updateStep(meta.key, {
                            provider: picked ? picked.provider : "",
                            base_url: picked ? picked.baseUrl : "",
                            profile_id: "",
                            model_name: "",
                          });
                        }}
                        className={INPUT_SM_CLASS}
                      >
                        <option value="">-- Chọn Provider --</option>
                        {providerOptions.map((opt) => (
                          <option key={opt.key} value={opt.key}>
                            {opt.label}
                            {opt.isLocal
                              ? " (Local)"
                              : opt.readyCount > 0
                                ? ` (${opt.readyCount} key)`
                                : " (chưa có key)"}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="md:col-span-5">
                      <label
                        htmlFor={`wf-model-${meta.key}`}
                        className="mb-1 block text-[11px] font-medium text-slate-400"
                      >
                        Model cho bước này
                      </label>
                      <div className="flex items-center gap-1.5">
                        {isCustomModel && provider ? (
                          <>
                            <input
                              id={`wf-model-${meta.key}`}
                              type="text"
                              disabled={!step.enabled}
                              value={step.model_name}
                              onChange={(e) => updateStep(meta.key, { model_name: e.target.value })}
                              placeholder="Nhập tên model..."
                              className={INPUT_SM_CLASS}
                            />
                            <button
                              type="button"
                              disabled={!step.enabled}
                              onClick={() =>
                                setCustomModelSteps((prev) => ({ ...prev, [meta.key]: false }))
                              }
                              className="shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-[11px] text-slate-300 hover:border-sky-500 hover:text-white disabled:opacity-50"
                            >
                              Danh sách
                            </button>
                          </>
                        ) : (
                          <select
                            id={`wf-model-${meta.key}`}
                            disabled={!step.enabled || !provider}
                            value={step.model_name}
                            onChange={(e) => {
                              if (e.target.value === "__custom__") {
                                setCustomModelSteps((prev) => ({ ...prev, [meta.key]: true }));
                                return;
                              }
                              updateStep(meta.key, { model_name: e.target.value });
                            }}
                            className={INPUT_SM_CLASS}
                          >
                            <option value="">
                              {provider ? "-- Chọn Model --" : "Chọn Provider trước..."}
                            </option>
                            {effectiveModelChoices.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                            {provider && (
                              <option value="__custom__">+ Nhập tên model khác...</option>
                            )}
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={!step.enabled || isFetching || !provider || !endpointReady}
                          onClick={() => void handleFetchModelsForStep(meta.key)}
                          title="Làm mới danh sách model"
                          aria-label={`Làm mới danh sách model cho ${meta.title}`}
                          className="inline-flex shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-950 p-1.5 text-slate-300 transition-colors hover:border-sky-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                        </button>
                      </div>
                    </div>

                    <div className="md:col-span-2">
                      <label
                        htmlFor={`wf-temp-${meta.key}`}
                        className="mb-1 block text-[11px] font-medium text-slate-400"
                      >
                        Temperature
                      </label>
                      <input
                        id={`wf-temp-${meta.key}`}
                        type="number"
                        min={0}
                        max={1.5}
                        step={0.1}
                        disabled={!step.enabled}
                        value={step.temperature}
                        onChange={(e) =>
                          updateStep(meta.key, {
                            temperature: Math.max(0, Math.min(1.5, Number(e.target.value) || 0)),
                          })
                        }
                        className={INPUT_SM_CLASS}
                      />
                    </div>
                  </div>

                  {testRes && (
                    <AlertBanner
                      variant={testRes.ok ? "success" : "error"}
                      message={testRes.message}
                      className="mt-3"
                      onDismiss={() =>
                        setStepTests((prev) => {
                          const next = { ...prev };
                          delete next[meta.key];
                          return next;
                        })
                      }
                    />
                  )}
                </section>

                {idx < WORKFLOW_STEPS.length - 1 && (
                  <div className="flex justify-center py-0.5 text-slate-600" aria-hidden="true">
                    <ArrowDown className="h-4 w-4" />
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>

        {/* Parallel execution config */}
        <section
          aria-label="Cấu hình thực thi song song"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4"
        >
          <div>
            <label
              htmlFor="wf-max-concurrency"
              className="block text-sm font-medium text-slate-100"
            >
              Số luồng dịch song song
            </label>
            <p className="mt-0.5 text-xs text-slate-400">
              Áp dụng khi dịch hàng loạt và tắt tùy chọn &quot;Nối tóm tắt ngữ cảnh&quot; (1–10 luồng).
            </p>
          </div>
          <input
            id="wf-max-concurrency"
            type="number"
            min={1}
            max={10}
            value={maxConcurrency}
            onChange={(e) => {
              setNotice("");
              setError("");
              setMaxConcurrency(Number(e.target.value));
            }}
            className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-center text-sm text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
          />
        </section>
      </div>
    </div>
  );
}
