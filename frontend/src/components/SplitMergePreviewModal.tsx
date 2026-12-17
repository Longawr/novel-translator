import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  FileText,
  GitMerge,
  Loader2,
  Scissors,
  Search,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type { ChapterDetail, ChapterSummary } from "../types";
import { AlertBanner } from "./ui/AlertBanner";
import { BTN_PRIMARY, BTN_SECONDARY, INPUT_SM_CLASS } from "./ui/styles";

export interface SplitSuccessResult {
  original_chapter_id: number;
  new_chapter_id: number;
  new_chapter_index: number;
  was_done: boolean;
  affected_done_after: number;
}

export interface MergeSuccessResult {
  merged_into_id: number;
  removed_count: number;
  status: string;
}

interface Props {
  open: boolean;
  mode: "split" | "merge";
  projectId: number;
  targetChapters: ChapterSummary[];
  onClose: () => void;
  onSplitSuccess?: (res: SplitSuccessResult) => Promise<void>;
  onMergeSuccess?: (res: MergeSuccessResult) => Promise<void>;
}

interface PreviewFileItem {
  key: string;
  badge: string;
  badgeClass: string;
  chapterIndex: number;
  titleRaw: string;
  titleTranslated?: string;
  statusLabel: string;
  statusClass: string;
  contentRaw: string;
  contentTranslated?: string;
}

const SENTENCE_END_RE = /[。！？…”’….!?]$/;

function countNonEmptyLines(text: string): number {
  if (!text.trim()) return 0;
  return text.split(/\r?\n/).length;
}

function getStatusMeta(status: ChapterSummary["status"]): { label: string; className: string } {
  if (status === "done") {
    return {
      label: "Đã dịch",
      className: "border-emerald-800/70 bg-emerald-950/60 text-emerald-300",
    };
  }
  if (status === "error") {
    return {
      label: "Lỗi",
      className: "border-red-800/70 bg-red-950/60 text-red-300",
    };
  }
  if (status === "translating") {
    return {
      label: "Đang dịch",
      className: "border-sky-800/70 bg-sky-950/60 text-sky-300",
    };
  }
  return {
    label: "Chờ dịch",
    className: "border-slate-700 bg-slate-900 text-slate-300",
  };
}

export function SplitMergePreviewModal({
  open,
  mode,
  projectId,
  targetChapters,
  onClose,
  onSplitSuccess,
  onMergeSuccess,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropPressedRef = useRef(false);

  const [loadedChapters, setLoadedChapters] = useState<ChapterDetail[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Split controls
  const [selectedLineIdx, setSelectedLineIdx] = useState<number | null>(null);
  const [useLineAsTitle, setUseLineAsTitle] = useState(true);
  const [customTitle, setCustomTitle] = useState("");
  const [shortOnly, setShortOnly] = useState(false);
  const [lineSearch, setLineSearch] = useState("");

  // Content preview controls
  const [activeFileKey, setActiveFileKey] = useState<string>("");
  const [previewLang, setPreviewLang] = useState<"raw" | "translated">("raw");

  const sortedTargetIdsKey = useMemo(
    () =>
      [...targetChapters]
        .sort((a, b) => a.chapter_index - b.chapter_index || a.id - b.id)
        .map((c) => c.id)
        .join(","),
    [targetChapters],
  );

  // Sync native <dialog> showModal() / close()
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Load full chapter details when opening
  useEffect(() => {
    if (!open) return;

    const sortedTargets = [...targetChapters].sort(
      (a, b) => a.chapter_index - b.chapter_index || a.id - b.id,
    );

    setError("");
    setSelectedLineIdx(null);
    setUseLineAsTitle(true);
    setCustomTitle("");
    setShortOnly(false);
    setLineSearch("");
    setPreviewLang("raw");
    setActiveFileKey(mode === "merge" ? "merged" : "original");

    if (sortedTargets.length === 0) {
      setLoadedChapters([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadedChapters([]);

    void Promise.all(sortedTargets.map((ch) => api.getChapter(ch.id)))
      .then((details) => {
        if (!cancelled) {
          setLoadedChapters(details);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Không thể tải nội dung chương.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
    // sortedTargetIdsKey captures targetChapters identity & ordering cleanly
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, sortedTargetIdsKey]);

  const splitChapter = mode === "split" ? loadedChapters[0] ?? null : null;

  const rawLines = useMemo(
    () => (splitChapter ? (splitChapter.content_raw || "").split(/\r?\n/) : []),
    [splitChapter],
  );

  const selectableLines = useMemo(() => {
    const items: Array<{ idx: number; text: string; isCandidate: boolean }> = [];
    let hasContentAbove = false;
    for (let i = 0; i < rawLines.length; i += 1) {
      const trimmed = rawLines[i].trim();
      if (!trimmed) continue;
      if (!hasContentAbove) {
        hasContentAbove = true;
        continue;
      }
      const isCandidate = trimmed.length <= 60 && !SENTENCE_END_RE.test(trimmed);
      items.push({ idx: i, text: trimmed, isCandidate });
    }
    return items;
  }, [rawLines]);

  const visibleLines = useMemo(() => {
    const q = lineSearch.trim().toLowerCase();
    return selectableLines.filter((item) => {
      if (shortOnly && !item.isCandidate) return false;
      if (q && !item.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [selectableLines, shortOnly, lineSearch]);

  const splitComputed = useMemo(() => {
    if (!splitChapter || selectedLineIdx === null) return null;
    const upperRaw = rawLines.slice(0, selectedLineIdx).join("\n").trim();
    const splitLine = (rawLines[selectedLineIdx] ?? "").trim();
    const newTitleRaw = useLineAsTitle
      ? customTitle.trim() || splitLine
      : customTitle.trim();
    const lowerLines = useLineAsTitle
      ? rawLines.slice(selectedLineIdx + 1)
      : rawLines.slice(selectedLineIdx);
    const lowerRaw = lowerLines.join("\n").trim();
    return {
      upperRaw,
      lowerRaw,
      newTitleRaw,
      lineText: splitLine,
    };
  }, [splitChapter, rawLines, selectedLineIdx, useLineAsTitle, customTitle]);

  const mergeComputed = useMemo(() => {
    if (mode !== "merge" || loadedChapters.length < 2) return null;
    const first = loadedChapters[0];
    const rawParts = [first.content_raw];
    for (const nxt of loadedChapters.slice(1)) {
      const t = (nxt.title_raw || "").trim();
      const body = (nxt.content_raw || "").trim();
      const block = t ? `${t}\n\n${body}`.trim() : body;
      if (block) rawParts.push(block);
    }
    const mergedRaw = rawParts.filter(Boolean).join("\n\n").trim();

    const allDone = loadedChapters.every(
      (r) => r.status === "done" && (r.content_translated || "").trim().length > 0,
    );
    let mergedTrans = first.content_translated || "";
    if (allDone) {
      const transParts = [first.content_translated];
      for (const nxt of loadedChapters.slice(1)) {
        const tt = (nxt.title_translated || "").trim();
        const tb = (nxt.content_translated || "").trim();
        const tblock = tt ? `${tt}\n\n${tb}`.trim() : tb;
        if (tblock) transParts.push(tblock);
      }
      mergedTrans = transParts.filter(Boolean).join("\n\n").trim();
    }

    return {
      first,
      mergedRaw,
      mergedTrans,
      allDone,
      hasAnyDone: loadedChapters.some((r) => r.status === "done"),
    };
  }, [mode, loadedChapters]);

  const previewFiles = useMemo<{
    resultFiles: PreviewFileItem[];
    sourceFiles: PreviewFileItem[];
  }>(() => {
    if (mode === "split" && splitChapter) {
      if (!splitComputed) {
        const meta = getStatusMeta(splitChapter.status);
        return {
          resultFiles: [],
          sourceFiles: [
            {
              key: "original",
              badge: "Chương hiện tại",
              badgeClass: "border-slate-700 bg-slate-800 text-slate-200",
              chapterIndex: splitChapter.chapter_index,
              titleRaw: splitChapter.title_raw || "(Không tiêu đề)",
              titleTranslated: splitChapter.title_translated,
              statusLabel: meta.label,
              statusClass: meta.className,
              contentRaw: splitChapter.content_raw || "",
              contentTranslated: splitChapter.content_translated || "",
            },
          ],
        };
      }

      const part1Status =
        splitChapter.status === "done"
          ? {
              label: "Đã dịch (bản cũ)",
              className: "border-amber-800/70 bg-amber-950/60 text-amber-300",
            }
          : getStatusMeta(splitChapter.status);

      return {
        resultFiles: [
          {
            key: "part1",
            badge: "Phần 1 · Cập nhật",
            badgeClass: "border-sky-700/70 bg-sky-950/70 text-sky-300",
            chapterIndex: splitChapter.chapter_index,
            titleRaw: splitChapter.title_raw || "(Không tiêu đề)",
            titleTranslated: splitChapter.title_translated,
            statusLabel: part1Status.label,
            statusClass: part1Status.className,
            contentRaw: splitComputed.upperRaw,
            contentTranslated: splitChapter.content_translated || "",
          },
          {
            key: "part2",
            badge: "Phần 2 · Chương mới",
            badgeClass: "border-emerald-700/70 bg-emerald-950/70 text-emerald-300",
            chapterIndex: splitChapter.chapter_index + 1,
            titleRaw: splitComputed.newTitleRaw || "(Chưa có tiêu đề)",
            statusLabel: "Chờ dịch",
            statusClass: "border-slate-700 bg-slate-900 text-slate-300",
            contentRaw: splitComputed.lowerRaw,
          },
        ],
        sourceFiles: [],
      };
    }

    if (mode === "merge" && mergeComputed) {
      const mergedFile: PreviewFileItem = {
        key: "merged",
        badge: "Kết quả sau gộp",
        badgeClass: "border-emerald-700/70 bg-emerald-950/70 text-emerald-300",
        chapterIndex: mergeComputed.first.chapter_index,
        titleRaw: mergeComputed.first.title_raw || "(Không tiêu đề)",
        titleTranslated: mergeComputed.allDone ? mergeComputed.first.title_translated : undefined,
        statusLabel: mergeComputed.allDone ? "Đã dịch" : "Chờ dịch",
        statusClass: mergeComputed.allDone
          ? "border-emerald-800/70 bg-emerald-950/60 text-emerald-300"
          : "border-amber-800/70 bg-amber-950/60 text-amber-300",
        contentRaw: mergeComputed.mergedRaw,
        contentTranslated: mergeComputed.mergedTrans,
      };

      const sourceFiles: PreviewFileItem[] = loadedChapters.map((ch) => {
        const meta = getStatusMeta(ch.status);
        return {
          key: `source-${ch.id}`,
          badge: "File nguồn",
          badgeClass: "border-slate-700 bg-slate-800/80 text-slate-300",
          chapterIndex: ch.chapter_index,
          titleRaw: ch.title_raw || "(Không tiêu đề)",
          titleTranslated: ch.title_translated,
          statusLabel: meta.label,
          statusClass: meta.className,
          contentRaw: ch.content_raw || "",
          contentTranslated: ch.content_translated || "",
        };
      });

      return {
        resultFiles: [mergedFile],
        sourceFiles,
      };
    }

    return { resultFiles: [], sourceFiles: [] };
  }, [mode, splitChapter, splitComputed, mergeComputed, loadedChapters]);

  const allPreviewFiles = useMemo(
    () => [...previewFiles.resultFiles, ...previewFiles.sourceFiles],
    [previewFiles],
  );

  const activeFile = useMemo(
    () =>
      allPreviewFiles.find((f) => f.key === activeFileKey) ??
      previewFiles.resultFiles[0] ??
      previewFiles.sourceFiles[0] ??
      null,
    [allPreviewFiles, activeFileKey, previewFiles],
  );

  const hasActiveTranslation = Boolean(activeFile?.contentTranslated?.trim());
  const effectivePreviewLang =
    previewLang === "translated" && hasActiveTranslation ? "translated" : "raw";

  const handleSelectSplitLine = (lineIdx: number) => {
    setSelectedLineIdx(lineIdx);
    setActiveFileKey((prev) => (prev === "part1" ? "part1" : "part2"));
  };

  const handleConfirm = async () => {
    if (submitting || loading) return;

    if (mode === "split") {
      if (!splitChapter || selectedLineIdx === null || !splitComputed) return;
      setSubmitting(true);
      setError("");
      try {
        const res = await api.splitChapter(splitChapter.id, {
          split_line_index: selectedLineIdx,
          use_line_as_title: useLineAsTitle,
          ...(customTitle.trim() ? { new_title_raw: customTitle.trim() } : {}),
        });
        onClose();
        await onSplitSuccess?.(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Lỗi tách chương.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (loadedChapters.length < 2) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await api.mergeChapters(
        projectId,
        loadedChapters.map((c) => c.id),
      );
      onClose();
      await onMergeSuccess?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi gộp chương.");
    } finally {
      setSubmitting(false);
    }
  };

  const canConfirm =
    !loading &&
    !submitting &&
    (mode === "split"
      ? Boolean(
          splitChapter &&
            selectedLineIdx !== null &&
            splitComputed &&
            splitComputed.upperRaw.length > 0 &&
            splitComputed.lowerRaw.length > 0 &&
            (useLineAsTitle || customTitle.trim().length > 0),
        )
      : Boolean(mergeComputed && loadedChapters.length >= 2));

  const isOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  const renderFileCard = (file: PreviewFileItem) => {
    const isSelected = activeFile?.key === file.key;
    const chars = file.contentRaw.length;
    const lines = countNonEmptyLines(file.contentRaw);
    return (
      <button
        key={file.key}
        type="button"
        onClick={() => setActiveFileKey(file.key)}
        className={`w-full rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
          isSelected
            ? "border-sky-500 bg-sky-950/50 shadow-sm"
            : "border-slate-800 bg-slate-950/70 hover:border-slate-700 hover:bg-slate-900"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${file.badgeClass}`}
          >
            <FileText className="h-3 w-3" />
            {file.badge}
          </span>
          <span className="font-mono text-[11px] text-slate-400">STT {file.chapterIndex}</span>
        </div>
        <div className="mt-1.5 truncate text-xs font-semibold text-slate-100">
          {file.titleRaw}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-400">
          <span>
            {chars.toLocaleString()} ký tự · {lines} dòng
          </span>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${file.statusClass}`}>
            {file.statusLabel}
          </span>
        </div>
      </button>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="split-merge-preview-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!submitting) onClose();
      }}
      onPointerDown={(e) => {
        backdropPressedRef.current = e.target === e.currentTarget && isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (
          backdropPressedRef.current &&
          e.target === e.currentTarget &&
          isOutsideDialog(e) &&
          !submitting
        ) {
          onClose();
        }
        backdropPressedRef.current = false;
      }}
      className="m-auto h-[min(90vh,860px)] w-[min(95vw,1200px)] max-w-none overflow-hidden rounded-xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl open:flex open:flex-col"
    >
      {open && (
        <div className="flex h-full min-h-0 flex-col">
          {/* Header */}
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-800 px-6 py-4">
            <div className="min-w-0">
              <h1
                id="split-merge-preview-title"
                className="flex items-center gap-2 truncate text-base font-semibold text-slate-100"
              >
                {mode === "split" ? (
                  <Scissors className="h-4 w-4 shrink-0 text-sky-400" />
                ) : (
                  <GitMerge className="h-4 w-4 shrink-0 text-sky-400" />
                )}
                {mode === "split"
                  ? `Tách chương${
                      splitChapter
                        ? ` · STT ${splitChapter.chapter_index}: ${splitChapter.title_raw || "(Không tiêu đề)"}`
                        : ""
                    }`
                  : `Gộp ${targetChapters.length} chương thành 1 chương`}
              </h1>
              <p className="mt-0.5 text-xs text-slate-400">
                {mode === "split"
                  ? "Chọn dòng bắt đầu của phần 2, sau đó bấm vào từng file kết quả để xem trước nội dung."
                  : "Xem trước kết quả sau khi gộp và bấm vào từng file để kiểm tra nội dung trước khi xác nhận."}
              </p>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              aria-label="Đóng"
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-40"
            >
              <X className="h-5 w-5" />
            </button>
          </header>

          {error && (
            <div className="shrink-0 border-b border-slate-800 px-6 py-2.5">
              <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />
            </div>
          )}

          {/* Body */}
          {loading ? (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-sky-400" />
              Đang tải nội dung chương để xem trước...
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(220px,44%)_1fr] divide-y divide-slate-800 lg:grid-cols-[400px_1fr] lg:grid-rows-1 lg:divide-x lg:divide-y-0">
              {/* Left Column */}
              <div className="flex min-h-0 flex-col bg-slate-950/40">
                {mode === "split" && splitChapter ? (
                  <>
                    <div className="shrink-0 space-y-2.5 border-b border-slate-800 p-4 text-xs">
                      <div className="font-medium text-slate-200">
                        1. Chọn dòng bắt đầu của chương mới
                      </div>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                        <input
                          type="text"
                          value={lineSearch}
                          onChange={(e) => setLineSearch(e.target.value)}
                          placeholder="Tìm dòng tiêu đề bị dính..."
                          aria-label="Tìm dòng để tách"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
                        />
                      </div>
                      <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={shortOnly}
                          onChange={(e) => setShortOnly(e.target.checked)}
                          className="rounded border-slate-600 bg-slate-950 text-sky-500"
                        />
                        Chỉ hiện các dòng ngắn giống tiêu đề
                      </label>

                      {selectedLineIdx !== null && splitComputed && (
                        <div className="space-y-2 rounded-lg border border-sky-800/60 bg-sky-950/30 p-2.5">
                          <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
                            <input
                              type="checkbox"
                              checked={useLineAsTitle}
                              onChange={(e) => setUseLineAsTitle(e.target.checked)}
                              className="rounded border-slate-600 bg-slate-950 text-sky-500"
                            />
                            Dùng dòng đã chọn làm tiêu đề Phần 2
                          </label>
                          <input
                            type="text"
                            value={customTitle}
                            onChange={(e) => setCustomTitle(e.target.value)}
                            aria-label="Tiêu đề chương mới"
                            placeholder={
                              useLineAsTitle
                                ? `Mặc định: ${splitComputed.lineText.slice(0, 40)}`
                                : "Nhập tiêu đề cho Phần 2 (bắt buộc)..."
                            }
                            className={INPUT_SM_CLASS}
                          />
                        </div>
                      )}
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto p-3 [scrollbar-gutter:stable]">
                      {visibleLines.length === 0 ? (
                        <div className="flex h-32 items-center justify-center text-xs text-slate-500">
                          Không tìm thấy dòng phù hợp để tách.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-800/70 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70">
                          {visibleLines.map((item) => {
                            const selected = selectedLineIdx === item.idx;
                            return (
                              <button
                                key={item.idx}
                                type="button"
                                onClick={() => handleSelectSplitLine(item.idx)}
                                className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 ${
                                  selected
                                    ? "bg-sky-600/25 text-sky-100"
                                    : "text-slate-300 hover:bg-slate-900"
                                }`}
                              >
                                <div className="flex min-w-0 items-start gap-2">
                                  <span className="w-9 shrink-0 font-mono text-[11px] text-slate-500">
                                    D.{item.idx + 1}
                                  </span>
                                  <span className="break-words">{item.text}</span>
                                </div>
                                {item.isCandidate && (
                                  <span className="shrink-0 rounded bg-amber-950/80 px-1.5 py-0.5 text-[10px] text-amber-300">
                                    Gợi ý
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                ) : mode === "merge" && mergeComputed ? (
                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 [scrollbar-gutter:stable]">
                    <div className="space-y-2">
                      <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                        Kết quả sau khi gộp (1 file)
                      </div>
                      {previewFiles.resultFiles.map(renderFileCard)}
                    </div>

                    {!mergeComputed.allDone && mergeComputed.hasAnyDone && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-800/60 bg-amber-950/30 p-2.5 text-xs text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span>
                          Trong các chương đã chọn có chương chưa dịch. Sau khi gộp, trạng thái sẽ
                          đặt về <strong>Chờ dịch</strong> để dịch đầy đủ toàn bộ nội dung.
                        </span>
                      </div>
                    )}

                    <div className="space-y-2">
                      <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Các file nguồn ({previewFiles.sourceFiles.length} chương theo thứ tự)
                      </div>
                      <div className="space-y-2">{previewFiles.sourceFiles.map(renderFileCard)}</div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-1 items-center justify-center p-4 text-xs text-slate-500">
                    Không có dữ liệu chương để hiển thị.
                  </div>
                )}
              </div>

              {/* Right Column: Result Files Selector (Split) + Content Preview */}
              <div className="flex min-h-0 flex-col bg-slate-950/60">
                {mode === "split" && (
                  <div className="shrink-0 border-b border-slate-800 bg-slate-900/60 p-4">
                    <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold uppercase tracking-wider text-slate-300">
                        2. Kết quả sau khi tách (chọn 1 file để xem trước nội dung)
                      </span>
                      {splitChapter?.status === "done" && (
                        <span className="text-[11px] text-amber-300">
                          Chương gốc đã dịch — nên kiểm tra lại Phần 1 sau khi tách
                        </span>
                      )}
                    </div>
                    {previewFiles.resultFiles.length > 0 ? (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {previewFiles.resultFiles.map(renderFileCard)}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/50 px-3 py-2.5 text-xs text-slate-400">
                        Chọn 1 dòng ở cột bên trái để tách thành 2 file và xem trước nội dung từng
                        file tại đây.
                      </div>
                    )}
                  </div>
                )}

                {activeFile ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/40 px-5 py-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${activeFile.badgeClass}`}
                          >
                            {activeFile.badge}
                          </span>
                          <span className="font-mono text-xs text-slate-400">
                            STT {activeFile.chapterIndex}
                          </span>
                          <span className="text-xs text-slate-500">·</span>
                          <span className="text-xs text-slate-400">
                            {activeFile.contentRaw.length.toLocaleString()} ký tự ·{" "}
                            {countNonEmptyLines(activeFile.contentRaw)} dòng
                          </span>
                        </div>
                        <h2 className="mt-1 truncate text-sm font-semibold text-slate-100">
                          {activeFile.titleRaw}
                        </h2>
                        {activeFile.titleTranslated && (
                          <div className="truncate text-xs text-sky-300">
                            {activeFile.titleTranslated}
                          </div>
                        )}
                      </div>

                      {hasActiveTranslation && (
                        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setPreviewLang("raw")}
                            className={`rounded-md px-2.5 py-1 transition-colors ${
                              effectivePreviewLang === "raw"
                                ? "bg-slate-800 text-white"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Bản gốc
                          </button>
                          <button
                            type="button"
                            onClick={() => setPreviewLang("translated")}
                            className={`rounded-md px-2.5 py-1 transition-colors ${
                              effectivePreviewLang === "translated"
                                ? "bg-slate-800 text-white"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Bản dịch
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 [scrollbar-gutter:stable]">
                      {effectivePreviewLang === "translated" ? (
                        <div className="whitespace-pre-wrap text-sm leading-7 text-slate-200">
                          {activeFile.contentTranslated}
                        </div>
                      ) : activeFile.contentRaw.trim() ? (
                        <div className="whitespace-pre-wrap text-sm leading-7 text-slate-200">
                          {activeFile.contentRaw}
                        </div>
                      ) : (
                        <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-amber-300">
                          File này hiện chưa có nội dung. Vui lòng chọn vị trí tách khác.
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-500">
                    Chọn một file để xem trước nội dung.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Footer */}
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-slate-900 px-6 py-3.5 text-xs">
            <div className="text-slate-400">
              {mode === "split"
                ? splitComputed
                  ? `Sẽ tách thành STT ${splitChapter?.chapter_index} (${splitComputed.upperRaw.length.toLocaleString()} ký tự) và STT ${(splitChapter?.chapter_index ?? 0) + 1} (${splitComputed.lowerRaw.length.toLocaleString()} ký tự)`
                  : "Chưa chọn vị trí tách"
                : mergeComputed
                  ? `Sẽ gộp ${loadedChapters.length} chương thành 1 chương tại STT ${mergeComputed.first.chapter_index} (xóa ${loadedChapters.length - 1} chương sau)`
                  : ""}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className={BTN_SECONDARY}
              >
                Quay lại
              </button>
              <button
                type="button"
                disabled={!canConfirm}
                onClick={() => void handleConfirm()}
                className={BTN_PRIMARY}
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {mode === "split" ? "Đang tách..." : "Đang gộp..."}
                  </>
                ) : mode === "split" ? (
                  <>
                    <Scissors className="h-3.5 w-3.5" /> Xác nhận tách thành 2 chương
                  </>
                ) : (
                  <>
                    <GitMerge className="h-3.5 w-3.5" /> Xác nhận gộp thành 1 chương
                  </>
                )}
              </button>
            </div>
          </footer>
        </div>
      )}
    </dialog>
  );
}
