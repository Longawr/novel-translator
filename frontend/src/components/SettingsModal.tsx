import { useCallback, useEffect, useState } from "react";
import { BookText, GitBranch, KeyRound, X } from "lucide-react";
import { api } from "../api/client";
import type { RuntimeSettings } from "../types";
import { getActiveProfile, isProfileReady } from "../utils/provider";
import { ApiKeyTab } from "./settings/ApiKeyTab";
import { DictionaryTab } from "./settings/DictionaryTab";
import { AlertBanner } from "./ui/AlertBanner";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { BTN_SECONDARY } from "./ui/styles";
import { WorkflowView } from "./WorkflowView";

export type SettingsTab = "workflow" | "api" | "dict";

interface Props {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  onSaved: (settings: RuntimeSettings) => void;
  onDictionaryChanged?: () => void;
}

export function SettingsModal({
  open,
  initialTab = "workflow",
  onClose,
  onSaved,
  onDictionaryChanged,
}: Props) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [data, setData] = useState<RuntimeSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [workflowDirty, setWorkflowDirty] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setLoadError("");
    setWorkflowDirty(false);
    setPendingAction(null);
    setLoading(true);
    api
      .getSettings()
      .then((res) => setData(res))
      .catch((e: Error) => setLoadError(e.message))
      .finally(() => setLoading(false));
  }, [open, initialTab]);

  const requestLeaveWorkflow = useCallback(
    (action: () => void) => {
      if (activeTab === "workflow" && workflowDirty) {
        setPendingAction(() => action);
      } else {
        action();
      }
    },
    [activeTab, workflowDirty],
  );

  const handleClose = useCallback(() => {
    requestLeaveWorkflow(() => onClose());
  }, [requestLeaveWorkflow, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pendingAction) {
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pendingAction, handleClose]);

  if (!open) return null;

  const activeProfile = getActiveProfile(data);
  const activeApiReady = activeProfile ? isProfileReady(activeProfile) : false;

  const handleTabClick = (nextTab: SettingsTab) => {
    if (nextTab === activeTab) return;
    requestLeaveWorkflow(() => {
      setWorkflowDirty(false);
      setActiveTab(nextTab);
    });
  };

  const handleUpdated = (updated: RuntimeSettings) => {
    setData(updated);
    onSaved(updated);
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) handleClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          className="flex h-[min(88vh,820px)] w-full max-w-4xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
        >
          {/* Header */}
          <div className="shrink-0 border-b border-slate-800 px-6 pb-3 pt-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="settings-title" className="text-lg font-semibold text-slate-100">
                  Cài đặt hệ thống
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Thiết lập quy trình dịch, API Key và từ điển Hán-Việt dùng chung cho mọi truyện.
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Đóng"
                className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1 text-xs">
              <button
                type="button"
                onClick={() => handleTabClick("workflow")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  activeTab === "workflow"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                Workflow & Dịch thuật
                {workflowDirty && <span className="text-amber-400">*</span>}
              </button>
              <button
                type="button"
                onClick={() => handleTabClick("api")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  activeTab === "api"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                API Key
                {data && !activeApiReady && (
                  <span
                    className="h-2 w-2 rounded-full bg-amber-400"
                    title="Chưa cấu hình API Key"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => handleTabClick("dict")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  activeTab === "dict"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <BookText className="h-3.5 w-3.5" />
                Từ điển Hán-Việt
              </button>
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4 [scrollbar-gutter:stable]">
            <AlertBanner variant="error" message={loadError} />

            {loading && !data ? (
              <div className="space-y-2.5" aria-busy="true">
                <div className="h-24 animate-pulse rounded-xl bg-slate-800/70" />
                <div className="h-20 animate-pulse rounded-xl bg-slate-800/70" />
              </div>
            ) : activeTab === "workflow" ? (
              <WorkflowView
                embedded
                settings={data}
                onSettingsUpdated={handleUpdated}
                onDirtyChange={setWorkflowDirty}
              />
            ) : activeTab === "api" ? (
              <ApiKeyTab settings={data} onSettingsUpdated={handleUpdated} />
            ) : (
              <DictionaryTab
                settings={data}
                onSettingsUpdated={handleUpdated}
                onDictionaryChanged={onDictionaryChanged}
              />
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 justify-end border-t border-slate-800 px-6 py-3.5">
            <button type="button" onClick={handleClose} className={BTN_SECONDARY}>
              Đóng
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={pendingAction !== null}
        title="Chưa lưu thay đổi Workflow"
        message="Bạn có thay đổi chưa lưu trong cấu hình Workflow. Nếu tiếp tục, các thay đổi này sẽ bị hủy."
        confirmLabel="Bỏ thay đổi"
        cancelLabel="Ở lại"
        variant="danger"
        onConfirm={() => {
          const action = pendingAction;
          setPendingAction(null);
          setWorkflowDirty(false);
          action?.();
        }}
        onCancel={() => setPendingAction(null)}
      />
    </>
  );
}
