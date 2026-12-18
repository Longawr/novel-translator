import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  BookText,
  Edit3,
  GitBranch,
  KeyRound,
  List,
  Loader2,
  Menu,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { api } from "./api/client";
import { ChapterListView } from "./components/ChapterListView";
import { EditorView } from "./components/EditorView";
import { GlossaryView } from "./components/GlossaryView";
import { ProjectModal } from "./components/ProjectModal";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { AlertBanner } from "./components/ui/AlertBanner";
import { ConfirmDialog } from "./components/ui/ConfirmDialog";
import { useBatchTranslation } from "./hooks/useBatchTranslation";
import type { ChapterSummary, Project, RuntimeSettings } from "./types";
import { isEndpointReady, isProfileReady } from "./utils/provider";

type ActiveTab = "chapters" | "editor" | "glossary";

export default function App() {
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const [selectedChapterId, setSelectedChapterId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("chapters");
  const [appError, setAppError] = useState("");

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("workflow");
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);

  const [dictVersion, setDictVersion] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [pendingNavAction, setPendingNavAction] = useState<(() => void) | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const activeApiReady = (settings?.api_profiles ?? []).some((p) => isProfileReady(p));

  const translateStep = settings?.workflow?.translate;
  const legacyTranslateProfile =
    !translateStep?.provider && translateStep?.profile_id
      ? (settings?.api_profiles ?? []).find((p) => p.id === translateStep.profile_id) ?? null
      : null;
  const translateProvider = translateStep?.provider || legacyTranslateProfile?.provider || "";
  const translateBaseUrl = translateStep?.provider
    ? translateStep.base_url
    : (legacyTranslateProfile?.base_url ?? "");
  const workflowTranslateReady = Boolean(
    translateProvider &&
      isEndpointReady(settings?.api_profiles ?? [], translateProvider, translateBaseUrl) &&
      translateStep?.model_name?.trim(),
  );

  const openSettings = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    setSidebarOpen(false);
  };

  const guardUnsavedEditor = useCallback(
    (action: () => void) => {
      if (activeTab === "editor" && editorDirty) {
        setPendingNavAction(() => action);
      } else {
        action();
      }
    },
    [activeTab, editorDirty],
  );

  const loadProjects = useCallback(async () => {
    try {
      const list = await api.listProjects();
      setProjects(list);
      setSelectedProjectId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setAppError(err instanceof Error ? err.message : "Không thể tải danh sách truyện.");
    }
  }, []);

  const loadChaptersForProject = useCallback(
    async (projectId: number) => {
      try {
        const list = await api.listChapters(projectId);
        setChapters((prev) => (selectedProjectId === projectId ? list : prev));
        await loadProjects();
      } catch (err) {
        setAppError(err instanceof Error ? err.message : "Không thể tải danh sách chương.");
      }
    },
    [loadProjects, selectedProjectId],
  );

  const loadChapters = useCallback(async () => {
    if (!selectedProjectId) {
      setChapters([]);
      return;
    }
    await loadChaptersForProject(selectedProjectId);
  }, [selectedProjectId, loadChaptersForProject]);

  const {
    batchProgress,
    batchError,
    setBatchError,
    startBatch,
    cancelBatch,
    dismissBatchStatus,
  } = useBatchTranslation({
    selectedProjectId,
    onChaptersChanged: loadChaptersForProject,
  });

  useEffect(() => {
    void api
      .getSettings()
      .then((res) => setSettings(res))
      .catch((err) => {
        setAppError(
          err instanceof Error
            ? `Không thể kết nối Backend: ${err.message}`
            : "Không thể tải cấu hình hệ thống.",
        );
      });
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    setSelectedChapterId(null);
    setEditorDirty(false);
    setActiveTab("chapters");
    if (!selectedProjectId) {
      setChapters([]);
      setLoadingChapters(false);
      return;
    }
    let cancelled = false;
    setLoadingChapters(true);
    void api
      .listChapters(selectedProjectId)
      .then((list) => {
        if (!cancelled) setChapters(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setChapters([]);
          setAppError(err instanceof Error ? err.message : "Không thể tải danh sách chương.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProjectId]);

  const handleConfirmDeleteProject = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    setDeleteTarget(null);
    try {
      await api.deleteProject(id);
      if (selectedProjectId === id) {
        setSelectedProjectId(null);
        setEditorDirty(false);
      }
      await loadProjects();
    } catch (err) {
      setAppError(err instanceof Error ? err.message : "Lỗi xóa bộ truyện.");
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-950 text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900 transition-transform md:static md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <BookOpen className="h-5 w-5 text-sky-400" />
            <span>Dịch Truyện AI</span>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Đóng thanh bên"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white md:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-3">
          <button
            type="button"
            onClick={() => {
              setEditingProject(null);
              setProjectModalOpen(true);
              setSidebarOpen(false);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Plus className="h-4 w-4" /> Thêm truyện mới
          </button>
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-4">
          {projects.map((p) => {
            const active = p.id === selectedProjectId;
            return (
              <div
                key={p.id}
                onClick={() => {
                  if (p.id === selectedProjectId) {
                    setSidebarOpen(false);
                    return;
                  }
                  guardUnsavedEditor(() => {
                    setSelectedProjectId(p.id);
                    setSidebarOpen(false);
                  });
                }}
                className={`group flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors ${
                  active
                    ? "bg-slate-800 text-white"
                    : "text-slate-300 hover:bg-slate-800/50"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{p.title}</div>
                  <div className="truncate text-xs text-slate-400">
                    {p.done_count}/{p.chapter_count} chương
                  </div>
                </div>
                <div className="ml-1 flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingProject(p);
                      setProjectModalOpen(true);
                    }}
                    title="Sửa cấu hình truyện"
                    aria-label={`Sửa ${p.title}`}
                    className="rounded p-1 text-slate-400 hover:text-sky-400 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteTarget(p);
                    }}
                    title="Xóa truyện"
                    aria-label={`Xóa ${p.title}`}
                    className="rounded p-1 text-slate-400 hover:text-red-400 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
          {projects.length === 0 && (
            <p className="px-3 py-4 text-center text-xs text-slate-500">
              Chưa có bộ truyện nào.
            </p>
          )}
        </div>

        {/* Global System Settings at Sidebar Footer */}
        <div className="space-y-1 border-t border-slate-800 p-3">
          <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Cài đặt hệ thống
          </div>
          <button
            type="button"
            onClick={() => openSettings("workflow")}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <span className="flex items-center gap-2">
              <GitBranch className="h-3.5 w-3.5 text-sky-400" />
              <span>Workflow & Dịch thuật</span>
            </span>
            {settings && !workflowTranslateReady && (
              <span
                className="h-2 w-2 rounded-full bg-amber-400"
                title="Chưa cấu hình đầy đủ Workflow"
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => openSettings("api")}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <span className="flex items-center gap-2">
              <KeyRound className="h-3.5 w-3.5 text-sky-400" />
              <span>API Key</span>
            </span>
            {settings && !activeApiReady && (
              <span
                className="h-2 w-2 rounded-full bg-amber-400"
                title="Chưa cấu hình API Key"
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => openSettings("dict")}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <BookText className="h-3.5 w-3.5 text-sky-400" />
            <span>Từ điển Hán-Việt</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex min-w-0 flex-1 flex-col">
        {appError && (
          <div className="border-b border-slate-800 bg-slate-950 px-4 py-2">
            <AlertBanner variant="error" message={appError} onDismiss={() => setAppError("")} />
          </div>
        )}

        {selectedProject ? (
          <>
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/60 px-4 py-3 md:px-6">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  aria-label="Mở danh sách truyện"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 md:hidden"
                >
                  <Menu className="h-4 w-4" />
                </button>
                <div>
                  <h1 className="text-base font-semibold text-slate-100">
                    {selectedProject.title}
                  </h1>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {selectedProject.done_count}/{selectedProject.chapter_count} chương đã dịch
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    if (activeTab === "chapters") return;
                    guardUnsavedEditor(() => setActiveTab("chapters"));
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                    activeTab === "chapters"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <List className="h-3.5 w-3.5" /> Chương ({chapters.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (activeTab === "glossary") return;
                    guardUnsavedEditor(() => setActiveTab("glossary"));
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                    activeTab === "glossary"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <BookText className="h-3.5 w-3.5" /> Từ điển & Văn phong
                </button>
                <button
                  type="button"
                  disabled={!selectedChapterId && chapters.length === 0}
                  onClick={() => {
                    if (activeTab === "editor") return;
                    if (!selectedChapterId && chapters.length > 0) {
                      setSelectedChapterId(chapters[0].id);
                    }
                    setActiveTab("editor");
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-40 ${
                    activeTab === "editor"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Edit3 className="h-3.5 w-3.5" /> Biên tập
                  {activeTab === "editor" && editorDirty && (
                    <span className="text-amber-400">*</span>
                  )}
                </button>
              </div>
            </header>

            {/* Compact background batch bar when viewing other tabs */}
            {batchProgress?.running && activeTab !== "chapters" && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-6 py-2 text-xs">
                <div className="flex items-center gap-2 text-slate-200">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  <span>{batchProgress.message}</span>
                  <span className="font-mono text-slate-400">
                    ({batchProgress.completed}/{batchProgress.total})
                  </span>
                </div>
                <button
                  type="button"
                  disabled={batchProgress.cancelling}
                  onClick={() => void cancelBatch()}
                  className="inline-flex items-center gap-1 rounded border border-red-800/70 bg-red-950/50 px-2 py-1 text-red-300 hover:bg-red-900/60 disabled:opacity-50"
                >
                  <Square className="h-3 w-3" />
                  {batchProgress.cancelling ? "Đang dừng..." : "Dừng dịch"}
                </button>
              </div>
            )}

            <div className="min-h-0 flex-1">
              {activeTab === "chapters" && (
                <ChapterListView
                  project={selectedProject}
                  chapters={chapters}
                  loadingChapters={loadingChapters}
                  maxConcurrency={settings?.max_concurrency ?? 3}
                  batchProgress={batchProgress}
                  batchError={batchError}
                  onDismissBatchError={() => setBatchError("")}
                  onStartBatch={(payload) => startBatch(selectedProject.id, payload)}
                  onCancelBatch={cancelBatch}
                  onDismissBatchStatus={dismissBatchStatus}
                  onRefreshChapters={loadChapters}
                  onProjectUpdated={loadProjects}
                  onOpenChapter={(cid) => {
                    setSelectedChapterId(cid);
                    setActiveTab("editor");
                  }}
                />
              )}
              {activeTab === "editor" && selectedChapterId && (
                <EditorView
                  projectId={selectedProject.id}
                  chapterId={selectedChapterId}
                  chapters={chapters}
                  dictVersion={dictVersion}
                  onSelectChapter={(cid) => setSelectedChapterId(cid)}
                  onBackToList={() => setActiveTab("chapters")}
                  onChapterUpdated={loadChapters}
                  onOpenDictSettings={() => openSettings("dict")}
                  onDirtyChange={setEditorDirty}
                />
              )}
              {activeTab === "glossary" && (
                <GlossaryView
                  project={selectedProject}
                  chapterCount={chapters.length}
                  onProjectUpdated={loadProjects}
                  onGoToChapters={() => setActiveTab("chapters")}
                />
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col">
            <div className="border-b border-slate-800 px-4 py-3 md:hidden">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200"
              >
                <Menu className="h-4 w-4" /> Danh sách truyện
              </button>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-slate-400">
              <BookOpen className="h-12 w-12 text-slate-700" />
              <p className="text-sm">
                Tạo một bộ truyện mới và cấu hình API Key / Workflow trong Cài đặt hệ thống để bắt
                đầu.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openSettings("api")}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
                >
                  Cấu hình API Key
                </button>
                <button
                  type="button"
                  onClick={() => openSettings("workflow")}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
                >
                  Cấu hình Workflow
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingProject(null);
                    setProjectModalOpen(true);
                  }}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500"
                >
                  Tạo truyện mới
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        onSaved={(updated) => setSettings(updated)}
        onDictionaryChanged={() => setDictVersion((v) => v + 1)}
      />

      <ProjectModal
        open={projectModalOpen}
        editingProject={editingProject}
        onClose={() => setProjectModalOpen(false)}
        onSaved={(saved) => {
          void loadProjects().then(() => setSelectedProjectId(saved.id));
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Xóa bộ truyện"
        message={
          deleteTarget
            ? `Xóa bộ truyện "${deleteTarget.title}" cùng toàn bộ chương và từ điển liên quan? Thao tác này không thể hoàn tác.`
            : ""
        }
        confirmLabel="Xóa truyện"
        cancelLabel="Hủy"
        variant="danger"
        onConfirm={() => void handleConfirmDeleteProject()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={pendingNavAction !== null}
        title="Chưa lưu nội dung chương"
        message="Bạn có thay đổi chưa lưu trong trình biên tập. Nếu rời đi ngay, các chỉnh sửa sẽ bị mất."
        confirmLabel="Rời đi"
        cancelLabel="Ở lại"
        variant="danger"
        onConfirm={() => {
          const action = pendingNavAction;
          setPendingNavAction(null);
          setEditorDirty(false);
          action?.();
        }}
        onCancel={() => setPendingNavAction(null)}
      />
    </div>
  );
}
