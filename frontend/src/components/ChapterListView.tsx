import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FileUp,
  GitMerge,
  GripVertical,
  Loader2,
  Play,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import type { BatchProgressState } from "../hooks/useBatchTranslation";
import type { ChapterSummary, Project } from "../types";
import { CHAPTER_TYPE_META } from "../utils/chapterType";
import { ImportPreviewModal } from "./ImportPreviewModal";
import { SplitMergePreviewModal } from "./SplitMergePreviewModal";
import { AlertBanner } from "./ui/AlertBanner";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, BTN_SUCCESS } from "./ui/styles";

interface Props {
  project: Project;
  chapters: ChapterSummary[];
  loadingChapters?: boolean;
  maxConcurrency?: number;
  batchProgress: BatchProgressState | null;
  batchError: string;
  onDismissBatchError: () => void;
  onStartBatch: (payload: {
    start_index?: number;
    end_index?: number;
    chapter_ids?: number[];
    use_rolling_summary: boolean;
    overwrite_done: boolean;
  }) => Promise<void>;
  onCancelBatch: () => Promise<void>;
  onDismissBatchStatus: () => void;
  onRefreshChapters: () => Promise<void>;
  onProjectUpdated?: () => Promise<void>;
  onOpenChapter: (chapterId: number) => void;
}

type StatusFilter = "all" | "pending" | "done" | "error" | "qa";

export function ChapterListView({
  project,
  chapters,
  loadingChapters = false,
  maxConcurrency = 3,
  batchProgress,
  batchError,
  onDismissBatchError,
  onStartBatch,
  onCancelBatch,
  onDismissBatchStatus,
  onRefreshChapters,
  onProjectUpdated,
  onOpenChapter,
}: Props) {
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [translatingId, setTranslatingId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [selectionAnchorId, setSelectionAnchorId] = useState<number | null>(null);
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<number[] | null>(null);
  const [previewModalMode, setPreviewModalMode] = useState<"split" | "merge" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<"txt" | "epub" | null>(null);
  const [reordering, setReordering] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [editingOrderVal, setEditingOrderVal] = useState("");
  const cancelOrderEditRef = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [contextWarning, setContextWarning] = useState("");
  const [bootstrapping, setBootstrapping] = useState(false);

  const [startIdx, setStartIdx] = useState(1);
  const [endIdx, setEndIdx] = useState(10);
  const [overwriteDone, setOverwriteDone] = useState(false);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");

  useEffect(() => {
    setError("");
    setNotice("");
    setContextWarning("");
    setStatusFilter("all");
    setSearch("");
    setSelectedIds(new Set());
    setSelectionAnchorId(null);
    setPreviewModalMode(null);
    setEditingOrderId(null);
  }, [project.id]);

  // Keep endIdx and selectedIds synced with current chapters list
  useEffect(() => {
    const validIds = new Set(chapters.map((c) => c.id));
    setSelectedIds((prev) => {
      const next = new Set<number>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });

    if (chapters.length === 0) {
      setStartIdx(1);
      setEndIdx(10);
      return;
    }
    const maxChapIdx = chapters[chapters.length - 1].chapter_index;
    const minChapIdx = chapters[0].chapter_index;
    setStartIdx((prev) => (prev < minChapIdx || prev > maxChapIdx ? minChapIdx : prev));
    setEndIdx((prev) => {
      if (prev < minChapIdx) return maxChapIdx;
      return Math.min(prev, maxChapIdx);
    });
  }, [project.id, chapters]);

  const filteredChapters = useMemo(() => {
    return chapters.filter((ch) => {
      if (statusFilter === "pending" && ch.status !== "pending") return false;
      if (statusFilter === "done" && ch.status !== "done") return false;
      if (statusFilter === "error" && ch.status !== "error") return false;
      if (statusFilter === "qa" && !ch.qa_warnings) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          ch.title_raw.toLowerCase().includes(q) ||
          ch.title_translated.toLowerCase().includes(q) ||
          ch.volume_title.toLowerCase().includes(q) ||
          ch.display_label.toLowerCase().includes(q) ||
          String(ch.chapter_index).includes(q)
        );
      }
      return true;
    });
  }, [chapters, statusFilter, search]);

  const usingManualSelection = selectedIds.size > 0;

  const batchPreview = useMemo(() => {
    const pool = usingManualSelection
      ? chapters.filter((ch) => selectedIds.has(ch.id))
      : chapters.filter((ch) => {
          const low = Math.min(startIdx, endIdx);
          const high = Math.max(startIdx, endIdx);
          return ch.chapter_index >= low && ch.chapter_index <= high;
        });

    const targets = pool.filter(
      (ch) => overwriteDone || ch.status === "pending" || ch.status === "error",
    );
    return {
      poolCount: pool.length,
      targetCount: targets.length,
      skippedDoneCount: pool.length - targets.length,
    };
  }, [chapters, selectedIds, usingManualSelection, startIdx, endIdx, overwriteDone]);

  const hasPendingOrError = useMemo(
    () => chapters.some((ch) => ch.status === "pending" || ch.status === "error"),
    [chapters],
  );

  const handleSelectPendingRange = () => {
    const pendingList = chapters.filter(
      (ch) => ch.status === "pending" || ch.status === "error",
    );
    if (pendingList.length === 0) return;
    setSelectedIds(new Set());
    setOverwriteDone(false);
    setStartIdx(pendingList[0].chapter_index);
    setEndIdx(pendingList[pendingList.length - 1].chapter_index);
  };

  const handleStartBatch = async (useRollingSummary: boolean) => {
    setError("");
    if (usingManualSelection) {
      await onStartBatch({
        chapter_ids: Array.from(selectedIds),
        use_rolling_summary: useRollingSummary,
        overwrite_done: overwriteDone,
      });
    } else {
      await onStartBatch({
        start_index: Math.min(startIdx, endIdx),
        end_index: Math.max(startIdx, endIdx),
        use_rolling_summary: useRollingSummary,
        overwrite_done: overwriteDone,
      });
    }
  };

  const handleTranslateOne = async (chapterId: number) => {
    setError("");
    setTranslatingId(chapterId);
    try {
      const res = await api.translateChapter(chapterId, true);
      if (res.status === "error" && res.error_message) {
        setError(res.error_message);
      }
      await onRefreshChapters();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi dịch chương");
    } finally {
      setTranslatingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteIds || confirmDeleteIds.length === 0) return;
    const ids = confirmDeleteIds;
    setConfirmDeleteIds(null);
    setDeleting(true);
    setError("");
    setNotice("");
    try {
      const res = await api.deleteChaptersBatch(project.id, ids);
      setSelectedIds(new Set());
      setSelectionAnchorId(null);
      setNotice(`Đã xóa ${res.deleted} chương và cập nhật lại STT.`);
      await onRefreshChapters();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa chương.");
    } finally {
      setDeleting(false);
    }
  };

  const hasStylePrompt = Boolean(project.style_prompt.trim());
  const hasTranslatedChapter = useMemo(
    () => chapters.some((ch) => ch.status === "done"),
    [chapters],
  );

  const handleQuickBootstrap = async () => {
    if (chapters.length === 0 || bootstrapping) return;
    const sampleCount = Math.min(3, chapters.length);
    setBootstrapping(true);
    setError("");
    setNotice("");
    try {
      const res = await api.bootstrapStoryBible(project.id, {
        sample_chapters: sampleCount,
        overwrite_style: true,
      });
      await onProjectUpdated?.();
      setNotice(
        `Đã đọc ${sampleCount} chương đầu: tạo hướng dẫn văn phong và nạp ${res.entities_found} thực thể vào tab Từ điển & Văn phong.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi chuẩn bị văn phong & từ điển.");
    } finally {
      setBootstrapping(false);
    }
  };

  const handleExport = async (format: "txt" | "epub") => {
    if (chapters.length === 0) {
      setError("Truyện chưa có chương nào để xuất.");
      return;
    }
    setExportingFormat(format);
    setError("");
    try {
      await api.downloadExport(project.id, format, project.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xuất file.");
    } finally {
      setExportingFormat(null);
    }
  };

  const setAllRange = () => {
    if (chapters.length === 0) return;
    setSelectedIds(new Set());
    setSelectionAnchorId(null);
    setStartIdx(chapters[0].chapter_index);
    setEndIdx(chapters[chapters.length - 1].chapter_index);
  };

  const selectedChaptersOrdered = useMemo(
    () => chapters.filter((ch) => selectedIds.has(ch.id)),
    [chapters, selectedIds],
  );

  const hasTranslatingSelected = useMemo(
    () => selectedChaptersOrdered.some((ch) => ch.status === "translating"),
    [selectedChaptersOrdered],
  );

  const allFilteredSelected =
    filteredChapters.length > 0 && filteredChapters.every((ch) => selectedIds.has(ch.id));

  const selectAllFiltered = () => {
    setSelectedIds(new Set(filteredChapters.map((ch) => ch.id)));
    if (filteredChapters.length > 0) {
      setSelectionAnchorId(filteredChapters[0].id);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (importModalOpen || previewModalMode !== null || confirmDeleteIds !== null) return;
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT")
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && filteredChapters.length > 0) {
        e.preventDefault();
        setSelectedIds(new Set(filteredChapters.map((ch) => ch.id)));
        setSelectionAnchorId(filteredChapters[0].id);
      } else if (e.key === "Escape" && selectedIds.size > 0) {
        setSelectedIds(new Set());
        setSelectionAnchorId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    confirmDeleteIds,
    filteredChapters,
    importModalOpen,
    previewModalMode,
    selectedIds.size,
  ]);

  const canReorder =
    statusFilter === "all" &&
    !search.trim() &&
    !batchProgress?.running &&
    !reordering &&
    chapters.length > 1;

  const commitReorder = async (orderedIds: number[]) => {
    setReordering(true);
    setError("");
    setNotice("");
    setContextWarning("");
    try {
      const res = await api.reorderChapters(project.id, orderedIds);
      if (res.affected_done > 0) {
        setContextWarning(
          `Đã cập nhật thứ tự. Lưu ý: có ${res.affected_done} chương đã dịch bị đổi chương đứng trước; nếu cần nối lại mạch văn, hãy dịch lại 1–2 chương kế tiếp.`,
        );
      } else {
        setNotice("Đã cập nhật thứ tự chương.");
      }
      await onRefreshChapters();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi cập nhật thứ tự chương.");
    } finally {
      setReordering(false);
    }
  };

  const moveChapterByOffset = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (!canReorder || target < 0 || target >= chapters.length) return;
    const orderedIds = chapters.map((c) => c.id);
    const [moved] = orderedIds.splice(idx, 1);
    orderedIds.splice(target, 0, moved);
    void commitReorder(orderedIds);
  };

  const moveChapterToPosition = (chapterId: number, rawTarget: string) => {
    setEditingOrderId(null);
    if (!canReorder) return;
    const parsed = Number(rawTarget);
    if (!Number.isFinite(parsed)) return;
    const targetIdx = Math.max(0, Math.min(chapters.length - 1, Math.round(parsed) - 1));
    const currentIdx = chapters.findIndex((c) => c.id === chapterId);
    if (currentIdx === -1 || currentIdx === targetIdx) return;
    const orderedIds = chapters.map((c) => c.id);
    const [moved] = orderedIds.splice(currentIdx, 1);
    orderedIds.splice(targetIdx, 0, moved);
    void commitReorder(orderedIds);
  };

  const handleDropOnChapter = (targetId: number) => {
    if (!canReorder || dragId === null || dragId === targetId) {
      setDragId(null);
      return;
    }
    const fromIdx = chapters.findIndex((c) => c.id === dragId);
    const toIdx = chapters.findIndex((c) => c.id === targetId);
    setDragId(null);
    if (fromIdx === -1 || toIdx === -1) return;
    const orderedIds = chapters.map((c) => c.id);
    const [moved] = orderedIds.splice(fromIdx, 1);
    orderedIds.splice(toIdx, 0, moved);
    void commitReorder(orderedIds);
  };

  const handleRowClick = (e: React.MouseEvent, ch: ChapterSummary, rowIdx: number) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, input, select, a")) return;

    if (e.shiftKey) {
      window.getSelection()?.removeAllRanges();
      const anchorIdx =
        selectionAnchorId !== null
          ? filteredChapters.findIndex((item) => item.id === selectionAnchorId)
          : -1;
      const start = anchorIdx >= 0 ? Math.min(anchorIdx, rowIdx) : rowIdx;
      const end = anchorIdx >= 0 ? Math.max(anchorIdx, rowIdx) : rowIdx;
      setSelectedIds((prev) => {
        const next = e.ctrlKey || e.metaKey ? new Set(prev) : new Set<number>();
        for (let i = start; i <= end; i += 1) {
          next.add(filteredChapters[i].id);
        }
        return next;
      });
      if (anchorIdx < 0) setSelectionAnchorId(ch.id);
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(ch.id)) next.delete(ch.id);
        else next.add(ch.id);
        return next;
      });
      setSelectionAnchorId(ch.id);
      return;
    }

    if (selectedIds.size === 1 && selectedIds.has(ch.id)) {
      setSelectedIds(new Set());
      setSelectionAnchorId(null);
    } else {
      setSelectedIds(new Set([ch.id]));
      setSelectionAnchorId(ch.id);
    }
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLTableRowElement>, ch: ChapterSummary, rowIdx: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onOpenChapter(ch.id);
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(ch.id)) next.delete(ch.id);
        else next.add(ch.id);
        return next;
      });
      setSelectionAnchorId(ch.id);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const nextIdx = e.key === "ArrowDown" ? rowIdx + 1 : rowIdx - 1;
      if (nextIdx < 0 || nextIdx >= filteredChapters.length) return;
      e.preventDefault();
      const nextCh = filteredChapters[nextIdx];
      const nextRow =
        e.key === "ArrowDown"
          ? (e.currentTarget.nextElementSibling as HTMLElement | null)
          : (e.currentTarget.previousElementSibling as HTMLElement | null);
      nextRow?.focus();
      if (e.shiftKey) {
        const anchorIdx =
          selectionAnchorId !== null
            ? filteredChapters.findIndex((item) => item.id === selectionAnchorId)
            : rowIdx;
        const start = anchorIdx >= 0 ? Math.min(anchorIdx, nextIdx) : Math.min(rowIdx, nextIdx);
        const end = anchorIdx >= 0 ? Math.max(anchorIdx, nextIdx) : Math.max(rowIdx, nextIdx);
        const next = new Set<number>();
        for (let i = start; i <= end; i += 1) {
          next.add(filteredChapters[i].id);
        }
        setSelectedIds(next);
        if (anchorIdx < 0) setSelectionAnchorId(ch.id);
      } else {
        setSelectedIds(new Set([nextCh.id]));
        setSelectionAnchorId(nextCh.id);
      }
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      {/* Top Action & Batch Controls */}
      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        {/* Row 1: File I/O + Filter/Search */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className={BTN_PRIMARY}
            >
              <FileUp className="h-3.5 w-3.5" />
              Thêm chương
            </button>

            <button
              type="button"
              disabled={chapters.length === 0 || exportingFormat !== null}
              onClick={() => void handleExport("txt")}
              title={
                chapters.length === 0 ? "Truyện chưa có chương nào để xuất" : "Xuất toàn bộ ra file .TXT"
              }
              className={BTN_SECONDARY}
            >
              {exportingFormat === "txt" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Xuất TXT
            </button>
            <button
              type="button"
              disabled={chapters.length === 0 || exportingFormat !== null}
              onClick={() => void handleExport("epub")}
              title={
                chapters.length === 0
                  ? "Truyện chưa có chương nào để xuất"
                  : "Xuất toàn bộ ra file .EPUB"
              }
              className={BTN_SECONDARY}
            >
              {exportingFormat === "epub" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Xuất EPUB
            </button>
          </div>

          {chapters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                {(
                  [
                    ["all", "Tất cả"],
                    ["pending", "Chờ dịch"],
                    ["done", "Đã dịch"],
                    ["error", "Lỗi"],
                    ["qa", "QA"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={`rounded-md px-2.5 py-1 transition-colors ${
                      statusFilter === key
                        ? "bg-slate-800 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Tìm số / quyển / tiêu đề..."
                  className="w-48 rounded-lg border border-slate-700 bg-slate-950 py-1 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
                />
              </div>
            </div>
          )}
        </div>

        {/* Row 2: Batch Translate & Selection Controls */}
        {chapters.length >= 2 && !hasStylePrompt && !hasTranslatedChapter && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-800/60 bg-sky-950/30 px-3 py-2 text-xs">
            <div className="flex items-start gap-2 text-slate-300">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span>
                <strong className="text-sky-300">Chuẩn bị trước khi dịch chương đầu tiên</strong>{" "}
                (tùy chọn): Bấm để xem/chỉnh trước văn phong &amp; từ điển từ{" "}
                {Math.min(3, chapters.length)} chương đầu, hoặc hệ thống sẽ tự chạy bước này khi
                bạn bấm dịch chương 1.
              </span>
            </div>
            <button
              type="button"
              disabled={bootstrapping || batchProgress?.running}
              onClick={() => void handleQuickBootstrap()}
              className={BTN_PRIMARY}
            >
              {bootstrapping ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {bootstrapping ? "Đang chuẩn bị..." : "Chuẩn bị văn phong & từ điển"}
            </button>
          </div>
        )}

        {chapters.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            {usingManualSelection ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-700/60 bg-sky-950/40 px-2.5 py-1 text-sky-200">
                <span>
                  Đã chọn <strong>{selectedIds.size}</strong> chương
                </span>
                {selectedIds.size === 1 && (
                  <button
                    type="button"
                    disabled={deleting || hasTranslatingSelected || batchProgress?.running}
                    onClick={() => setPreviewModalMode("split")}
                    title={
                      hasTranslatingSelected
                        ? "Chương đang được dịch, không thể tách"
                        : "Chọn vị trí tách và xem trước 2 chương kết quả"
                    }
                    className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-0.5 font-medium text-white transition-colors hover:bg-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
                  >
                    <Scissors className="h-3 w-3" /> Tách chương
                  </button>
                )}
                {selectedIds.size >= 2 && (
                  <button
                    type="button"
                    disabled={deleting || hasTranslatingSelected || batchProgress?.running}
                    onClick={() => setPreviewModalMode("merge")}
                    title={
                      hasTranslatingSelected
                        ? "Có chương đang được dịch, không thể gộp"
                        : "Xem trước kết quả sau khi gộp"
                    }
                    className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-0.5 font-medium text-white transition-colors hover:bg-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
                  >
                    <GitMerge className="h-3 w-3" /> Gộp thành 1 chương
                  </button>
                )}
                <button
                  type="button"
                  disabled={deleting || batchProgress?.running}
                  onClick={() => setConfirmDeleteIds(Array.from(selectedIds))}
                  className="inline-flex items-center gap-1 rounded bg-red-900/70 px-2 py-0.5 text-red-200 transition-colors hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" /> Xóa đã chọn
                </button>
                {!allFilteredSelected && filteredChapters.length > 1 && (
                  <button
                    type="button"
                    onClick={selectAllFiltered}
                    className="text-sky-300 underline hover:text-white"
                  >
                    Chọn tất cả
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedIds(new Set());
                    setSelectionAnchorId(null);
                  }}
                  className="text-sky-300 underline hover:text-white"
                >
                  Bỏ chọn
                </button>
                {selectedIds.size === 1 && (
                  <span className="text-[11px] text-sky-300/80">
                    · Shift/Ctrl+Click để chọn thêm để gộp
                  </span>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">STT:</span>
                  <input
                    type="number"
                    min={1}
                    aria-label="Từ STT"
                    value={startIdx}
                    onChange={(e) => setStartIdx(Math.max(1, Number(e.target.value) || 1))}
                    className="w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-center text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
                  />
                  <span className="text-slate-500">→</span>
                  <input
                    type="number"
                    min={1}
                    aria-label="Đến STT"
                    value={endIdx}
                    onChange={(e) => setEndIdx(Math.max(1, Number(e.target.value) || 1))}
                    className="w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-center text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
                  />
                  {chapters.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={setAllRange}
                        className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-sky-500 hover:text-white"
                      >
                        Tất cả
                      </button>
                      <button
                        type="button"
                        disabled={!hasPendingOrError}
                        onClick={handleSelectPendingRange}
                        className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-sky-500 hover:text-white disabled:opacity-40"
                      >
                        Chưa dịch
                      </button>
                    </>
                  )}
                </div>
                <span className="text-[11px] text-slate-500">
                  Click chọn 1 chương để tách · Shift/Ctrl+Click ≥ 2 chương để gộp · Double-click
                  để sửa
                </span>
              </div>
            )}

            <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
              <input
                type="checkbox"
                checked={overwriteDone}
                onChange={(e) => setOverwriteDone(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
              />
              Dịch lại chương đã xong
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!batchProgress?.running && batchPreview.skippedDoneCount > 0 && (
              <span className="text-[11px] text-slate-400">
                Bỏ qua {batchPreview.skippedDoneCount} chương đã dịch
              </span>
            )}

            {batchProgress?.running ? (
              <button
                type="button"
                disabled={batchProgress.cancelling}
                onClick={() => void onCancelBatch()}
                className={BTN_DANGER}
              >
                <Square className="h-3.5 w-3.5" />
                {batchProgress.cancelling ? "Đang dừng..." : "Dừng dịch"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={chapters.length === 0 || batchPreview.targetCount === 0}
                  onClick={() => void handleStartBatch(true)}
                  title="Dịch lần lượt từng chương, nối tóm tắt ngữ cảnh giữa các chương"
                  className={BTN_SUCCESS}
                >
                  <Play className="h-3.5 w-3.5" />
                  {batchPreview.targetCount > 0
                    ? `Dịch ${batchPreview.targetCount} chương`
                    : "Không có chương cần dịch"}
                </button>
                <button
                  type="button"
                  disabled={chapters.length === 0 || batchPreview.targetCount === 0}
                  onClick={() => void handleStartBatch(false)}
                  title={`Dịch đồng thời ${maxConcurrency} chương cùng lúc (không nối tóm tắt giữa các chương)`}
                  className={BTN_SECONDARY}
                >
                  <Zap className="h-3.5 w-3.5 text-amber-400" />
                  Dịch song song ({maxConcurrency} luồng)
                </button>
              </>
            )}
          </div>
        </div>
        )}
      </div>

      <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />
      <AlertBanner variant="error" message={batchError} onDismiss={onDismissBatchError} />
      <AlertBanner variant="success" message={notice} onDismiss={() => setNotice("")} />
      <AlertBanner
        variant="warning"
        message={contextWarning}
        onDismiss={() => setContextWarning("")}
      />

      {batchProgress && (
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <div className="mb-2 flex items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2 text-slate-200">
              {batchProgress.running && (
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              )}
              {batchProgress.message}
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-slate-400">
                {batchProgress.completed} / {batchProgress.total}
              </span>
              {!batchProgress.running && (
                <button
                  type="button"
                  onClick={onDismissBatchStatus}
                  aria-label="Ẩn tiến độ"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{
                width:
                  batchProgress.total > 0
                    ? `${Math.round((batchProgress.completed / batchProgress.total) * 100)}%`
                    : "0%",
              }}
            />
          </div>
        </div>
      )}

      {/* Chapter Table */}
      <div className="flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-900/50">
        <table aria-multiselectable="true" className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-900 text-xs uppercase text-slate-400">
            <tr>
              <th scope="col" className="w-28 px-3 py-3">STT</th>
              <th scope="col" className="w-40 px-3 py-3">Mục / Quyển</th>
              <th scope="col" className="px-3 py-3">Tiêu đề gốc</th>
              <th scope="col" className="px-3 py-3">Tiêu đề dịch</th>
              <th scope="col" className="w-32 px-3 py-3">Trạng thái</th>
              <th scope="col" className="w-48 px-4 py-3 text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {loadingChapters ? (
              <tr>
                <td colSpan={6} className="px-4 py-16 text-center text-sm text-slate-400">
                  <span className="inline-flex items-center justify-center">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Đang tải danh sách chương...
                  </span>
                </td>
              </tr>
            ) : chapters.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-14 text-center text-sm text-slate-400">
                  <div className="mx-auto max-w-xl space-y-3">
                    <p className="text-slate-300">Chưa có chương nào trong truyện này.</p>
                    <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 text-left text-xs leading-5 text-slate-300">
                      <div className="mb-1 font-medium text-sky-300">
                        Nên chuẩn bị bao nhiêu để bắt đầu dịch?
                      </div>
                      <ul className="list-disc space-y-1 pl-4 text-slate-400">
                        <li>
                          <strong className="text-slate-200">Tối thiểu kỹ thuật:</strong> 1 chương
                          (dịch thẳng không cần chuẩn bị văn phong; đoạn dưới 30 ký tự sẽ bị bỏ qua
                          khi tách từ file TXT/EPUB).
                        </li>
                        <li>
                          <strong className="text-slate-200">Khuyên dùng:</strong> từ{" "}
                          <strong className="text-slate-200">2 – 3 chương đầu</strong> (tốt nhất
                          3 chương, khoảng{" "}
                          <strong className="text-slate-200">6.000 – 9.000 ký tự</strong> tiếng
                          Trung) để hệ thống tự chạy bước{" "}
                          <strong className="text-slate-200">Chuẩn bị văn phong &amp; từ điển</strong>{" "}
                          khi dịch chương đầu tiên (hoặc bấm chuẩn bị trước để kiểm tra từ điển).
                        </li>
                      </ul>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => setImportModalOpen(true)}
                        className={BTN_PRIMARY}
                      >
                        <FileUp className="h-3.5 w-3.5" />
                        Thêm chương ngay
                      </button>
                    </div>
                  </div>
                </td>
              </tr>
            ) : filteredChapters.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-16 text-center text-sm text-slate-400">
                  <div className="flex flex-col items-center justify-center gap-2.5">
                    <p>Không có chương nào khớp bộ lọc hiện tại.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter("all");
                        setSearch("");
                      }}
                      className={BTN_SECONDARY}
                    >
                      Xóa bộ lọc
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              filteredChapters.map((ch, idx) => {
                const isRowTranslating =
                  translatingId === ch.id || ch.status === "translating";
                const checked = selectedIds.has(ch.id);
                const badge = CHAPTER_TYPE_META[ch.chapter_type] ?? CHAPTER_TYPE_META.main;

                return (
                  <tr
                    key={ch.id}
                    tabIndex={0}
                    aria-selected={checked}
                    draggable={canReorder}
                    onMouseDown={(e) => {
                      if (e.shiftKey) e.preventDefault();
                    }}
                    onClick={(e) => handleRowClick(e, ch, idx)}
                    onDoubleClick={(e) => {
                      const target = e.target as HTMLElement;
                      if (target.closest("button, input, select, a")) return;
                      onOpenChapter(ch.id);
                    }}
                    onKeyDown={(e) => handleRowKeyDown(e, ch, idx)}
                    onDragStart={() => setDragId(ch.id)}
                    onDragOver={(e) => {
                      if (canReorder && dragId !== null) e.preventDefault();
                    }}
                    onDrop={() => handleDropOnChapter(ch.id)}
                    onDragEnd={() => setDragId(null)}
                    className={`cursor-pointer select-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 ${
                      dragId === ch.id
                        ? "opacity-40"
                        : checked
                          ? "bg-sky-950/45 shadow-[inset_3px_0_0_0_#38bdf8]"
                          : "hover:bg-slate-800/40"
                    }`}
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-400">
                      <div className="flex items-center gap-1">
                        {canReorder && (
                          <span
                            title="Kéo-thả để đổi vị trí"
                            className="shrink-0 cursor-grab text-slate-600 hover:text-slate-300"
                          >
                            <GripVertical className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {editingOrderId === ch.id ? (
                          <input
                            type="number"
                            min={1}
                            max={chapters.length}
                            autoFocus
                            value={editingOrderVal}
                            onChange={(e) => setEditingOrderVal(e.target.value)}
                            onBlur={() => {
                              if (cancelOrderEditRef.current) {
                                cancelOrderEditRef.current = false;
                                return;
                              }
                              moveChapterToPosition(ch.id, editingOrderVal);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                cancelOrderEditRef.current = true;
                                moveChapterToPosition(ch.id, editingOrderVal);
                              } else if (e.key === "Escape") {
                                cancelOrderEditRef.current = true;
                                setEditingOrderId(null);
                              }
                            }}
                            className="w-12 rounded border border-sky-500 bg-slate-950 px-1 py-0.5 text-center text-xs text-slate-100 focus:outline-none"
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={!canReorder}
                            onClick={() => {
                              cancelOrderEditRef.current = false;
                              setEditingOrderId(ch.id);
                              setEditingOrderVal(String(ch.chapter_index));
                            }}
                            title={
                              canReorder
                                ? "Bấm để nhập STT đích"
                                : "Tắt bộ lọc/tìm kiếm để đổi thứ tự"
                            }
                            className="min-w-[1.5rem] rounded px-1 py-0.5 text-left hover:bg-slate-800 hover:text-sky-300 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                          >
                            {ch.chapter_index}
                          </button>
                        )}
                        {canReorder && (
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveChapterByOffset(idx, -1)}
                              title="Đưa lên"
                              aria-label="Đưa lên"
                              className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-25"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === chapters.length - 1}
                              onClick={() => moveChapterByOffset(idx, 1)}
                              title="Đưa xuống"
                              aria-label="Đưa xuống"
                              className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-25"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}
                        >
                          {ch.chapter_type === "main" && ch.display_label
                            ? `Ch. ${ch.display_label}`
                            : ch.display_label || badge.shortLabel}
                        </span>
                      </div>
                      {ch.volume_title && (
                        <div className="mt-0.5 max-w-[150px] truncate text-[11px] text-slate-400">
                          {ch.volume_title}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">
                      {ch.title_raw || "(Không tiêu đề)"}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-100">
                      {ch.title_translated || (
                        <span className="text-slate-500">Chưa dịch</span>
                      )}
                      {ch.qa_warnings && (
                        <span
                          title={ch.qa_warnings}
                          className="ml-2 inline-flex items-center gap-1 rounded bg-amber-950/70 px-1.5 py-0.5 text-xs text-amber-300"
                        >
                          <AlertTriangle className="h-3 w-3" /> QA
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {isRowTranslating ? (
                        <span className="inline-flex items-center gap-1 text-xs text-sky-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang dịch
                        </span>
                      ) : ch.status === "done" ? (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Đã dịch
                        </span>
                      ) : ch.status === "pending" ? (
                        <span className="text-xs text-slate-400">Chờ dịch</span>
                      ) : (
                        <span
                          title={ch.error_message}
                          className="inline-flex items-center gap-1 text-xs text-red-400"
                        >
                          <AlertTriangle className="h-3.5 w-3.5" /> Lỗi
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenChapter(ch.id)}
                          className="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-200 transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                        >
                          Mở sửa
                        </button>
                        <button
                          type="button"
                          disabled={isRowTranslating || batchProgress?.running}
                          onClick={() => void handleTranslateOne(ch.id)}
                          className="inline-flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-xs text-sky-300 transition-colors hover:bg-sky-900/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50"
                        >
                          {isRowTranslating ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          {isRowTranslating ? "Đang dịch" : "Dịch"}
                        </button>
                        <button
                          type="button"
                          disabled={deleting || isRowTranslating || batchProgress?.running}
                          onClick={() => setConfirmDeleteIds([ch.id])}
                          title="Xóa chương này"
                          aria-label={`Xóa ${ch.title_raw}`}
                          className="rounded border border-slate-700 p-1 text-slate-400 transition-colors hover:border-red-700 hover:bg-red-950/40 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <ImportPreviewModal
        open={importModalOpen}
        projectId={project.id}
        projectTitle={project.title}
        existingChapterCount={chapters.length}
        onClose={() => setImportModalOpen(false)}
        onImported={async (res) => {
          setNotice(
            `Import hoàn tất: thêm mới ${res.inserted}, cập nhật ${res.updated}, bỏ qua ${res.skipped} chương.`,
          );
          if (res.affected_done_after > 0) {
            setContextWarning(
              `Bạn đã chèn chương mới vào trước ${res.affected_done_after} chương đã dịch. Nếu cần nối lại mạch văn, hãy dịch lại 1–2 chương đứng ngay sau vị trí chèn.`,
            );
          }
          await onRefreshChapters();
        }}
      />

      <ConfirmDialog
        open={confirmDeleteIds !== null}
        title="Xóa chương"
        message={
          confirmDeleteIds
            ? `Xóa ${confirmDeleteIds.length} chương đã chọn? Thao tác này không thể hoàn tác.`
            : ""
        }
        confirmLabel="Xóa"
        cancelLabel="Hủy"
        variant="danger"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setConfirmDeleteIds(null)}
      />

      <SplitMergePreviewModal
        open={previewModalMode !== null}
        mode={previewModalMode ?? "split"}
        projectId={project.id}
        targetChapters={selectedChaptersOrdered}
        onClose={() => setPreviewModalMode(null)}
        onSplitSuccess={async (res) => {
          setSelectedIds(new Set());
          setSelectionAnchorId(null);
          setNotice(
            `Đã tách thành STT ${res.new_chapter_index - 1} và chương mới STT ${res.new_chapter_index}.`,
          );
          const warnings: string[] = [];
          if (res.was_done) {
            warnings.push("Chương gốc đã dịch trước đó có thể cần kiểm tra hoặc dịch lại.");
          }
          if (res.affected_done_after > 0) {
            warnings.push(`Có ${res.affected_done_after} chương đã dịch phía sau.`);
          }
          if (warnings.length > 0) {
            setContextWarning(warnings.join(" "));
          }
          await onRefreshChapters();
        }}
        onMergeSuccess={async (res) => {
          const count = selectedChaptersOrdered.length;
          setSelectedIds(new Set());
          setSelectionAnchorId(null);
          setNotice(
            `Đã gộp ${count} chương thành 1 chương${
              res.status === "pending" ? " (đặt về trạng thái Chờ dịch để dịch đầy đủ)." : "."
            }`,
          );
          await onRefreshChapters();
        }}
      />
    </div>
  );
}
