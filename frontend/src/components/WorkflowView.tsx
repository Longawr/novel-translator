import { Fragment, useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  BookOpenCheck,
  CheckCircle2,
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
  ApiProfile,
  RuntimeSettings,
  WorkflowConfig,
  WorkflowStepConfig,
  WorkflowTaskKey,
} from "../types";
import { getProviderLabel } from "../utils/provider";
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
];

const DEFAULT_WORKFLOW: WorkflowConfig = {
  bootstrap: { enabled: true, profile_id: "", model_name: "", temperature: 0.2 },
  translate: { enabled: true, profile_id: "", model_name: "", temperature: 0.3 },
  repair: { enabled: true, profile_id: "", model_name: "", temperature: 0.1 },
  polish: { enabled: false, profile_id: "", model_name: "", temperature: 0.3 },
};

export function WorkflowView({
  settings,
  onSettingsUpdated,
  onDirtyChange,
  embedded = false,
}: Props) {
  const [draft, setDraft] = useState<WorkflowConfig>(settings?.workflow ?? DEFAULT_WORKFLOW);
  const [maxConcurrency, setMaxConcurrency] = useState<number>(settings?.max_concurrency ?? 3);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const [testingStep, setTestingStep] = useState<WorkflowTaskKey | null>(null);
  const [stepTests, setStepTests] = useState<Partial<Record<WorkflowTaskKey, TestResult>>>({});

  const { getModelsForProfile, refreshModelsForProfile, isRefreshingProfile } = useModelCatalog();

  useEffect(() => {
    if (settings?.workflow) {
      setDraft(settings.workflow);
    }
    if (typeof settings?.max_concurrency === "number") {
      setMaxConcurrency(settings.max_concurrency);
    }
  }, [settings]);

  const profiles = settings?.api_profiles ?? [];

  const safeDraftConcurrency = Math.min(10, Math.max(1, Number(maxConcurrency) || 1));
  const isDirty =
    settings !== null &&
    (JSON.stringify(draft) !== JSON.stringify(settings.workflow) ||
      safeDraftConcurrency !== settings.max_concurrency);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const resolveStepProfile = (step: WorkflowStepConfig): ApiProfile | null => {
    if (!step.profile_id) return null;
    return profiles.find((p) => p.id === step.profile_id) ?? null;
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
      const profile = resolveStepProfile(step);
      if (!profile) {
        return `Bước "${meta.title}" đang bật nhưng chưa chọn API Key hợp lệ.`;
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
    const profile = resolveStepProfile(draft[key]);
    if (!profile) return;
    setError("");
    try {
      const models = await refreshModelsForProfile(profile);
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
    const profile = resolveStepProfile(step);
    const modelToTest = step.model_name.trim();
    if (!profile || !modelToTest) return;

    setTestingStep(key);
    setStepTests((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await api.testApiConnection({
        profile_id: profile.id,
        provider: profile.provider,
        base_url: profile.base_url,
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
              Mọi bước đang bật dùng trực tiếp API Key, Model và Temperature cấu hình tại đây.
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
            const resolvedProfile = resolveStepProfile(step);
            const modelChoices = getModelsForProfile(resolvedProfile);
            const testRes = stepTests[meta.key];
            const isTesting = testingStep === meta.key;
            const isFetching = isRefreshingProfile(resolvedProfile);
            const datalistId = `workflow-models-${meta.key}`;
            const stepIncomplete =
              step.enabled && (!resolvedProfile || !step.model_name.trim());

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
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-xs font-semibold ${
                          step.enabled
                            ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-500"
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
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
                              Thiếu API Key / Model
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-300">{meta.subtitle}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{meta.recommendation}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {meta.optional && (
                        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200">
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
                        disabled={isTesting || !resolvedProfile || !step.enabled || !step.model_name.trim()}
                        onClick={() => void handleTestStep(meta.key)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50"
                      >
                        {isTesting ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Wifi className="h-3 w-3" />
                        )}
                        Test bước này
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                    <div className="md:col-span-5">
                      <label
                        htmlFor={`wf-profile-${meta.key}`}
                        className="mb-1 block text-[11px] font-medium text-slate-400"
                      >
                        API Key / Provider
                      </label>
                      <select
                        id={`wf-profile-${meta.key}`}
                        disabled={!step.enabled}
                        value={step.profile_id}
                        onChange={(e) =>
                          updateStep(meta.key, {
                            profile_id: e.target.value,
                            model_name: "",
                          })
                        }
                        className={INPUT_SM_CLASS}
                      >
                        <option value="">-- Chọn API Key --</option>
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {getProviderLabel(p.provider, p.base_url)}
                            {p.key_masked ? ` (${p.key_masked})` : " (Local / Chưa có key)"}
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
                        <input
                          id={`wf-model-${meta.key}`}
                          type="text"
                          list={datalistId}
                          disabled={!step.enabled || !resolvedProfile}
                          value={step.model_name}
                          onChange={(e) => updateStep(meta.key, { model_name: e.target.value })}
                          placeholder={
                            resolvedProfile
                              ? "Nhập hoặc chọn tên model..."
                              : "Chọn API Key trước..."
                          }
                          className={INPUT_SM_CLASS}
                        />
                        <datalist id={datalistId}>
                          {modelChoices.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                        <button
                          type="button"
                          disabled={!step.enabled || isFetching || !resolvedProfile}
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
                    <div
                      className={`mt-3 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs ${
                        testRes.ok
                          ? "border border-emerald-800/60 bg-emerald-950/50 text-emerald-300"
                          : "border border-red-800/60 bg-red-950/50 text-red-300"
                      }`}
                    >
                      {testRes.ok ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="break-all">{testRes.message}</span>
                    </div>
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
