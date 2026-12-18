import { Fragment, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../../api/client";
import type { ApiProfile, RuntimeSettings } from "../../types";
import {
  PROVIDER_OPTIONS,
  buildWorkflowProviderOptions,
  getProviderLabel,
  isLocalEndpoint,
  isProfileReady,
  saveCachedModelsForEndpoint,
} from "../../utils/provider";
import { AlertBanner } from "../ui/AlertBanner";
import { BTN_PRIMARY, BTN_SECONDARY, INPUT_CLASS } from "../ui/styles";

interface Props {
  settings: RuntimeSettings | null;
  onSettingsUpdated: (updated: RuntimeSettings) => void;
}

interface TestResult {
  ok: boolean;
  message: string;
}

export function ApiKeyTab({ settings, onSettingsUpdated }: Props) {
  const [savingList, setSavingList] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [testingId, setTestingId] = useState<string | null>(null);
  const [rowTests, setRowTests] = useState<Record<string, TestResult>>({});

  const [showAddForm, setShowAddForm] = useState(false);
  const [optionId, setOptionId] = useState<string>("gemini");
  const [newBaseUrl, setNewBaseUrl] = useState("");
  const [newApiKey, setNewApiKey] = useState("");
  const [showNewKey, setShowNewKey] = useState(false);
  const [setActiveOnAdd, setSetActiveOnAdd] = useState(false);
  const [testingDraft, setTestingDraft] = useState(false);
  const [draftTest, setDraftTest] = useState<TestResult | null>(null);

  const profiles = settings?.api_profiles ?? [];
  const poolSummaries = buildWorkflowProviderOptions(profiles).filter((opt) => opt.readyCount > 0);
  const selectedOption =
    PROVIDER_OPTIONS.find((o) => o.id === optionId) ?? PROVIDER_OPTIONS[0];
  const isDraftLocal =
    selectedOption.provider === "openai" &&
    (!selectedOption.requiresKey || isLocalEndpoint(newBaseUrl));

  const persistProfiles = async (
    nextProfiles: Array<{
      id: string;
      name: string;
      provider: "gemini" | "openai";
      base_url: string;
      is_default: boolean;
      api_key?: string;
    }>,
  ) => {
    setSavingList(true);
    setError("");
    try {
      const updated = await api.updateSettings({ api_profiles: nextProfiles });
      onSettingsUpdated(updated);
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu danh sách API key");
      return null;
    } finally {
      setSavingList(false);
    }
  };

  const toPayloadItem = (p: ApiProfile, isDefault: boolean) => ({
    id: p.id,
    name: p.name,
    provider: p.provider,
    base_url: p.base_url,
    is_default: isDefault,
  });

  const handleActivate = async (id: string) => {
    const target = profiles.find((p) => p.id === id);
    if (!target || target.is_default || savingList) return;
    setNotice("");
    const updated = await persistProfiles(profiles.map((p) => toPayloadItem(p, p.id === id)));
    if (updated) {
      const label = getProviderLabel(target.provider, target.base_url);
      setNotice(`Đã đặt ${label} làm API key mặc định.`);
    }
  };

  const handleDelete = async (id: string) => {
    if (profiles.length <= 1 || savingList) return;
    setNotice("");
    const remaining = profiles.filter((p) => p.id !== id);
    const hasDefault = remaining.some((p) => p.is_default);
    const updated = await persistProfiles(
      remaining.map((p, idx) => toPayloadItem(p, hasDefault ? p.is_default : idx === 0)),
    );
    if (updated) {
      setRowTests((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const handleTestExisting = async (p: ApiProfile) => {
    setTestingId(p.id);
    setRowTests((prev) => {
      const next = { ...prev };
      delete next[p.id];
      return next;
    });
    try {
      const res = await api.testApiConnection({
        profile_id: p.id,
        provider: p.provider,
        base_url: p.base_url,
        api_key: "",
      });
      setRowTests((prev) => ({ ...prev, [p.id]: res }));
    } catch (err) {
      setRowTests((prev) => ({
        ...prev,
        [p.id]: {
          ok: false,
          message: err instanceof Error ? err.message : "Lỗi kiểm tra kết nối",
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleOptionChange = (nextId: string) => {
    const opt = PROVIDER_OPTIONS.find((o) => o.id === nextId) ?? PROVIDER_OPTIONS[0];
    setOptionId(opt.id);
    setNewBaseUrl(opt.baseUrl);
    setDraftTest(null);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");
    setDraftTest(null);

    if (selectedOption.needsUrl && !newBaseUrl.trim()) {
      setError("Vui lòng nhập Base URL.");
      return;
    }
    if (!isDraftLocal && !newApiKey.trim()) {
      setError("Vui lòng nhập API Key.");
      return;
    }

    const effectiveUrl = selectedOption.needsUrl ? newBaseUrl.trim() : "";
    const rowLabel = getProviderLabel(selectedOption.provider, effectiveUrl);

    setTestingDraft(true);
    try {
      const res = await api.verifyAndAddApiKey({
        provider: selectedOption.provider,
        base_url: effectiveUrl,
        api_key: newApiKey.trim(),
        name: rowLabel,
        is_default: setActiveOnAdd,
      });
      if (!res.ok || !res.settings) {
        setDraftTest({ ok: false, message: res.message });
        return;
      }
      if (res.models.length > 0) {
        saveCachedModelsForEndpoint(selectedOption.provider, effectiveUrl, res.models);
      }
      onSettingsUpdated(res.settings);
      setNewApiKey("");
      setDraftTest(null);
      setShowAddForm(false);
      setNotice(`${res.message} (${rowLabel})`);
    } catch (err) {
      setDraftTest({
        ok: false,
        message: err instanceof Error ? err.message : "Lỗi kiểm tra và thêm API key",
      });
    } finally {
      setTestingDraft(false);
    }
  };

  return (
    <div className="space-y-4">
      <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />
      <AlertBanner variant="success" message={notice} onDismiss={() => setNotice("")} />

      <p className="text-xs text-slate-400">
        Chọn provider và nhập API key; hệ thống sẽ kiểm tra tính hợp lệ rồi tự động thêm vào pool
        của provider đó. Workflow chỉ cần chọn Provider + Model và sẽ tự xoay vòng mọi key trong
        pool.
      </p>

      {poolSummaries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-slate-400">Pool sẵn sàng:</span>
          {poolSummaries.map((pool) => (
            <span
              key={pool.key}
              className="rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-slate-200"
            >
              {pool.label}:{" "}
              <strong className="text-sky-300">
                {pool.isLocal && pool.readyCount === 0 ? "Local" : `${pool.readyCount} key`}
              </strong>
            </span>
          ))}
        </div>
      )}

      <section aria-label="Danh sách API Key">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Danh sách API Key ({profiles.length})
          </h3>
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setError("");
              setDraftTest(null);
            }}
            className={BTN_PRIMARY}
          >
            <Plus className="h-3.5 w-3.5" />
            {showAddForm ? "Đóng form" : "Thêm key"}
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/70 text-slate-400">
                <th className="px-3 py-2.5 font-medium">Mặc định</th>
                <th className="px-3 py-2.5 font-medium">Provider</th>
                <th className="px-3 py-2.5 font-medium">API Key</th>
                <th className="px-3 py-2.5 text-right font-medium">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {profiles.map((p) => {
                const isLocal = p.provider === "openai" && isLocalEndpoint(p.base_url);
                const ready = isProfileReady(p);
                const label = getProviderLabel(p.provider, p.base_url);
                const testRes = rowTests[p.id];
                const isTesting = testingId === p.id;

                return (
                  <Fragment key={p.id}>
                    <tr
                      className={`transition-colors ${
                        p.is_default ? "bg-sky-950/25" : "hover:bg-slate-900/50"
                      }`}
                    >
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          disabled={savingList}
                          onClick={() => void handleActivate(p.id)}
                          aria-label={`Chọn ${label} ${p.key_masked || ""}`}
                          className={`flex h-4 w-4 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                            p.is_default
                              ? "border-sky-400 bg-sky-500"
                              : "border-slate-600 bg-slate-900 hover:border-sky-400"
                          }`}
                        >
                          {p.is_default && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                        </button>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-100">{label}</div>
                        {p.base_url && (
                          <div className="max-w-[260px] truncate text-[11px] text-slate-400">
                            {p.base_url}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        {isLocal ? (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-sky-300">
                            <Cpu className="h-3 w-3" />
                            Local
                          </span>
                        ) : ready ? (
                          <span className="inline-flex items-center gap-1 rounded bg-emerald-950/80 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            {p.key_masked}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-950/70 px-2 py-0.5 text-[11px] text-amber-300">
                            <AlertCircle className="h-3 w-3" />
                            Chưa có key
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isTesting}
                            onClick={() => void handleTestExisting(p)}
                            className={BTN_SECONDARY}
                          >
                            {isTesting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Wifi className="h-3 w-3" />
                            )}
                            Test
                          </button>

                          <button
                            type="button"
                            disabled={profiles.length <= 1 || savingList}
                            onClick={() => void handleDelete(p.id)}
                            title={
                              profiles.length <= 1
                                ? "Cần giữ lại ít nhất 1 dòng"
                                : "Xóa dòng này"
                            }
                            aria-label={`Xóa ${label} ${p.key_masked}`}
                            className="rounded-md border border-slate-700 p-1.5 text-slate-400 transition-colors hover:border-red-700 hover:bg-red-950/40 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>

                    {testRes && (
                      <tr className="bg-slate-950/90">
                        <td colSpan={4} className="px-3 py-1.5">
                          <div
                            className={`flex items-center justify-between gap-2 text-xs ${
                              testRes.ok ? "text-emerald-300" : "text-red-300"
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              {testRes.ok ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="break-all">{testRes.message}</span>
                            </div>
                            <button
                              type="button"
                              aria-label="Đóng thông báo kiểm tra kết nối"
                              onClick={() =>
                                setRowTests((prev) => {
                                  const next = { ...prev };
                                  delete next[p.id];
                                  return next;
                                })
                              }
                              className="shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {showAddForm && (
        <form
          onSubmit={handleAddSubmit}
          className="space-y-3 rounded-xl border border-sky-800/60 bg-slate-950/70 p-4"
        >
          <h4 className="text-sm font-semibold text-slate-100">Thêm API Key mới</h4>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="new-api-provider"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Provider
              </label>
              <select
                id="new-api-provider"
                value={optionId}
                onChange={(e) => handleOptionChange(e.target.value)}
                className={INPUT_CLASS}
              >
                {PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="new-api-key"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                API Key{" "}
                {isDraftLocal && (
                  <span className="font-normal text-slate-400">(không bắt buộc)</span>
                )}
              </label>
              <div className="relative">
                <input
                  id="new-api-key"
                  type={showNewKey ? "text" : "password"}
                  value={newApiKey}
                  onChange={(e) => setNewApiKey(e.target.value)}
                  autoComplete="off"
                  placeholder={isDraftLocal ? "Để trống khi chạy local" : "Dán API Key..."}
                  className={`${INPUT_CLASS} pr-9`}
                />
                <button
                  type="button"
                  onClick={() => setShowNewKey((v) => !v)}
                  aria-label={showNewKey ? "Ẩn API key" : "Hiện API key"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                >
                  {showNewKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
          </div>

          {selectedOption.needsUrl && (
            <div>
              <label
                htmlFor="new-api-url"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Base URL
              </label>
              <input
                id="new-api-url"
                type="url"
                value={newBaseUrl}
                onChange={(e) => setNewBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className={INPUT_CLASS}
              />
            </div>
          )}

          {draftTest && (
            <AlertBanner
              variant={draftTest.ok ? "success" : "error"}
              message={draftTest.message}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={setActiveOnAdd}
                onChange={(e) => setSetActiveOnAdd(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
              />
              Ưu tiên dùng trước trong pool của provider
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={testingDraft}
                onClick={() => {
                  setShowAddForm(false);
                  setDraftTest(null);
                  setError("");
                }}
                className={BTN_SECONDARY}
              >
                Hủy
              </button>

              <button type="submit" disabled={testingDraft || savingList} className={BTN_PRIMARY}>
                {testingDraft ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                {testingDraft ? "Đang kiểm tra..." : "Kiểm tra & Thêm vào pool"}
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
