import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardPaste, FileUp, Globe, Loader2, X } from "lucide-react";
import { api } from "../api/client";
import type { ChapterType, DuplicateStrategy, ImportPreviewResponse } from "../types";
import {
  CHAPTER_TYPE_META,
  CHAPTER_TYPE_ORDER,
  resolveDisplayLabelForType,
} from "../utils/chapterType";
import { AlertBanner } from "./ui/AlertBanner";
import { BTN_PRIMARY, BTN_SECONDARY, INPUT_SM_CLASS } from "./ui/styles";

interface Props {
  open: boolean;
  projectId: number;
  projectTitle: string;
  existingChapterCount: number;
  onClose: () => void;
  onImported: (result: {
    inserted: number;
    updated: number;
    skipped: number;
    affected_done_after: number;
  }) => Promise<void>;
}

const PATTERN_PRESETS = [
  { id: "default", label: "Mặc định (第...章 / 序章 / 番外...)", pattern: "" },
  {
    id: "dot",
    label: "Số đầu dòng (1. Tiêu đề / 1、Tiêu đề)",
    pattern: "^\\s*\\d+[\\.、]\\s+\\S.*$",
  },
  {
    id: "bracket",
    label: "Ngoặc vuông (【1】Tiêu đề / [1] Tiêu đề)",
    pattern: "^\\s*[\\【\\[]\\s*(?:第?[零一二三四五六七八九十百千万〇0-9]+章?|\\d+)\\s*[\\】\\]].*$",
  },
  { id: "custom", label: "Regex tùy chỉnh...", pattern: "__custom__" },
] as const;

type ItemOverride = {
  title_raw?: string;
  chapter_type?: ChapterType;
  display_label?: string;
};

export function ImportPreviewModal({
  open,
  projectId,
  projectTitle,
  existingChapterCount,
  onClose,
  onImported,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sourceMode, setSourceMode] = useState<"file" | "url" | "paste">("file");
  const [files, setFiles] = useState<File[]>([]);
  const [urlInput, setUrlInput] = useState("");
  const [contentSelector, setContentSelector] = useState("");
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [patternPreset, setPatternPreset] = useState<string>("default");
  const [customPattern, setCustomPattern] = useState("");
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [overrides, setOverrides] = useState<Record<number, ItemOverride>>({});
  const [duplicateStrategy, setDuplicateStrategy] = useState<DuplicateStrategy>("skip");
  const [insertMode, setInsertMode] = useState<"end" | "at">("end");
  const [insertAt, setInsertAt] = useState<number>(1);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSourceMode("file");
    setFiles([]);
    setUrlInput("");
    setContentSelector("");
    setPasteTitle("");
    setPasteText("");
    setPatternPreset("default");
    setCustomPattern("");
    setPreview(null);
    setSelectedIds(new Set());
    setOverrides({});
    setDuplicateStrategy("skip");
    setInsertMode("end");
    setInsertAt(1);
    setError("");
  }, [open, projectId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirming) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, confirming, onClose]);

  const effectivePattern =
    patternPreset === "custom"
      ? customPattern
      : PATTERN_PRESETS.find((p) => p.id === patternPreset)?.pattern ?? "";

  const parsedUrls = useMemo(
    () =>
      urlInput
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    [urlInput],
  );

  const applyPreviewResult = (res: ImportPreviewResponse) => {
    setPreview(res);
    setOverrides({});
    setSelectedIds(
      new Set(
        res.items
          .filter((item) => item.duplicate_in_batch_index == null)
          .map((item) => item.temp_id),
      ),
    );
  };

  const runPreview = async (nextFiles: File[], nextPattern: string) => {
    if (nextFiles.length === 0) return;
    setLoadingPreview(true);
    setError("");
    try {
      const res = await api.previewImport(projectId, nextFiles, nextPattern);
      applyPreviewResult(res);
    } catch (err) {
      setPreview(null);
      setOverrides({});
      setError(err instanceof Error ? err.message : "Không thể phân tích file.");
    } finally {
      setLoadingPreview(false);
    }
  };

  const runUrlPreview = async (nextPattern: string) => {
    if (parsedUrls.length === 0) {
      setError("Vui lòng nhập ít nhất một URL hợp lệ.");
      return;
    }
    if (parsedUrls.length > 50) {
      setError("Tối đa 50 URL mỗi lần tải.");
      return;
    }
    setLoadingPreview(true);
    setError("");
    try {
      const res = await api.previewImportFromUrls(projectId, {
        urls: parsedUrls,
        ...(nextPattern.trim() ? { custom_pattern: nextPattern.trim() } : {}),
        ...(contentSelector.trim() ? { content_selector: contentSelector.trim() } : {}),
      });
      applyPreviewResult(res);
    } catch (err) {
      setPreview(null);
      setOverrides({});
      setError(err instanceof Error ? err.message : "Không thể tải nội dung từ URL.");
    } finally {
      setLoadingPreview(false);
    }
  };

  const buildPastedFile = (): File => {
    const body = pasteText.trim();
    const title = pasteTitle.trim();
    const firstLine = body.split(/\r?\n/, 1)[0]?.trim() ?? "";
    const combined = title && firstLine !== title ? `${title}\n${body}` : body;
    const safeFileName = title.replace(/[\\/]+/g, "_") || "pasted";
    return new File([combined], `${safeFileName}.txt`, { type: "text/plain" });
  };

  const runPastePreview = async (nextPattern: string) => {
    if (!pasteText.trim()) {
      setError("Vui lòng dán nội dung chương trước khi phân tích.");
      return;
    }
    await runPreview([buildPastedFile()], nextPattern);
  };

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;
    setFiles(picked);
    void runPreview(picked, effectivePattern);
  };

  const handlePresetChange = (nextPresetId: string) => {
    setPatternPreset(nextPresetId);
    const nextPat =
      nextPresetId === "custom"
        ? customPattern
        : PATTERN_PRESETS.find((p) => p.id === nextPresetId)?.pattern ?? "";
    if (nextPresetId === "custom") return;
    if (sourceMode === "file" && files.length > 0) {
      void runPreview(files, nextPat);
    } else if (sourceMode === "url" && parsedUrls.length > 0 && preview) {
      void runUrlPreview(nextPat);
    } else if (sourceMode === "paste" && pasteText.trim() && preview) {
      void runPastePreview(nextPat);
    }
  };

  const items = preview?.items ?? [];

  const getEffective = (item: (typeof items)[number]) => {
    const ov = overrides[item.temp_id];
    return {
      title_raw: ov?.title_raw ?? item.title_raw,
      chapter_type: ov?.chapter_type ?? item.chapter_type,
      display_label: ov?.display_label ?? item.display_label,
    };
  };

  const summary = useMemo(() => {
    if (!preview) return { selectedCount: 0, effectiveCount: 0, noteCount: 0 };
    let selectedCount = 0;
    let effectiveCount = 0;
    let noteCount = 0;
    for (const item of items) {
      const ctype = overrides[item.temp_id]?.chapter_type ?? item.chapter_type;
      if (ctype === "note") noteCount += 1;
      if (!selectedIds.has(item.temp_id)) continue;
      selectedCount += 1;
      if (item.duplicate_chapter_id && duplicateStrategy === "skip") continue;
      effectiveCount += 1;
    }
    return { selectedCount, effectiveCount, noteCount };
  }, [preview, items, overrides, selectedIds, duplicateStrategy]);

  const handleToggleItem = (tempId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tempId)) next.delete(tempId);
      else next.add(tempId);
      return next;
    });
  };

  const handleToggleAll = () => {
    if (!preview) return;
    if (selectedIds.size === items.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((i) => i.temp_id)));
    }
  };

  const handleUncheckNotes = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        const ctype = overrides[item.temp_id]?.chapter_type ?? item.chapter_type;
        if (ctype === "note") next.delete(item.temp_id);
      }
      return next;
    });
  };

  const handleConfirm = async () => {
    if (!preview) return;
    setConfirming(true);
    setError("");
    try {
      const filteredOverrides: Record<number, ItemOverride> = {};
      for (const [k, ov] of Object.entries(overrides)) {
        const tid = Number(k);
        if (selectedIds.has(tid) && (ov.title_raw !== undefined || ov.chapter_type !== undefined)) {
          filteredOverrides[tid] = ov;
        }
      }

      const res = await api.confirmImport(projectId, {
        preview_id: preview.preview_id,
        duplicate_strategy: duplicateStrategy,
        selected_temp_ids: Array.from(selectedIds),
        ...(Object.keys(filteredOverrides).length > 0
          ? { items_override: filteredOverrides }
          : {}),
        ...(insertMode === "at" && existingChapterCount > 0
          ? { insert_at: Math.max(1, Math.min(existingChapterCount + 1, insertAt)) }
          : {}),
      });
      await onImported(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu chương đã import.");
    } finally {
      setConfirming(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !confirming) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-preview-title"
        className="flex h-[min(88vh,820px)] w-full max-w-4xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 id="import-preview-title" className="text-lg font-semibold text-slate-100">
              Import chương vào &quot;{projectTitle}&quot;
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Hỗ trợ nạp từ file `.epub` / `.txt` hoặc tải trực tiếp từ URL trang truyện / file
              trực tuyến.
            </p>
          </div>
          <button
            type="button"
            disabled={confirming}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Source Mode, File/URL Picker, Pattern & Insert Position */}
        <div className="shrink-0 space-y-2.5 border-b border-slate-800 bg-slate-950/50 px-6 py-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5">
              <button
                type="button"
                disabled={loadingPreview || confirming}
                onClick={() => {
                  if (sourceMode === "file") return;
                  setSourceMode("file");
                  setPreview(null);
                  setError("");
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  sourceMode === "file"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <FileUp className="h-3.5 w-3.5" />
                Từ file (.TXT / .EPUB)
              </button>
              <button
                type="button"
                disabled={loadingPreview || confirming}
                onClick={() => {
                  if (sourceMode === "url") return;
                  setSourceMode("url");
                  setPreview(null);
                  setError("");
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  sourceMode === "url"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                Từ URL
              </button>
              <button
                type="button"
                disabled={loadingPreview || confirming}
                onClick={() => {
                  if (sourceMode === "paste") return;
                  setSourceMode("paste");
                  setPreview(null);
                  setError("");
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  sourceMode === "paste"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                Dán nội dung
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-slate-300">
              <span className="text-slate-400">Mẫu tách tiêu đề (.txt):</span>
              <select
                value={patternPreset}
                disabled={loadingPreview || confirming}
                onChange={(e) => handlePresetChange(e.target.value)}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                {PATTERN_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {existingChapterCount === 0 && !preview && (
            <p className="text-[11px] text-slate-400">
              Tối thiểu <strong className="text-slate-200">1 chương</strong> (&gt;30 ký tự) để
              dịch thẳng. Khuyên nhập từ <strong className="text-slate-200">2–3 chương đầu</strong>{" "}
              (~6.000–9.000 ký tự) để hệ thống tự{" "}
              <strong className="text-slate-200">Chuẩn bị văn phong &amp; từ điển</strong> trước khi
              dịch chương đầu tiên.
            </p>
          )}

          {sourceMode === "file" ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.epub"
                multiple
                onChange={handleFilesSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={loadingPreview || confirming}
                onClick={() => fileInputRef.current?.click()}
                className={BTN_PRIMARY}
              >
                {loadingPreview ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileUp className="h-3.5 w-3.5" />
                )}
                {files.length > 0 ? "Chọn lại file" : "Chọn file (.TXT / .EPUB)"}
              </button>
              <span className="text-slate-400">
                {files.length === 0
                  ? "Chưa chọn file nào"
                  : files.length === 1
                    ? files[0].name
                    : `Đã chọn ${files.length} file`}
              </span>
            </div>
          ) : sourceMode === "url" ? (
            <div className="space-y-2">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <textarea
                  rows={2}
                  value={urlInput}
                  disabled={loadingPreview || confirming}
                  onChange={(e) => setUrlInput(e.target.value)}
                  aria-label="Danh sách URL chương"
                  placeholder={
                    "Nhập 1 hoặc nhiều URL (mỗi dòng 1 URL), VD:\nhttps://example.com/truyen/chuong-1.html"
                  }
                  className={`${INPUT_SM_CLASS} min-h-[58px] flex-1 font-mono`}
                />
                <button
                  type="button"
                  disabled={loadingPreview || confirming || parsedUrls.length === 0}
                  onClick={() => void runUrlPreview(effectivePattern)}
                  className={`${BTN_PRIMARY} shrink-0 sm:self-stretch`}
                >
                  {loadingPreview ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Đang tải...
                    </>
                  ) : (
                    <>
                      <Globe className="h-3.5 w-3.5" />
                      Tải &amp; Xem trước {parsedUrls.length > 0 ? `(${parsedUrls.length})` : ""}
                    </>
                  )}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="url-content-selector" className="shrink-0 text-slate-400">
                  CSS selector nội dung (tùy chọn):
                </label>
                <input
                  id="url-content-selector"
                  type="text"
                  value={contentSelector}
                  disabled={loadingPreview || confirming}
                  onChange={(e) => setContentSelector(e.target.value)}
                  placeholder="Để trống để tự nhận diện (VD: #content, .chapter-content)"
                  className="min-w-[220px] flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="paste-chapter-title" className="shrink-0 text-slate-400">
                  Tiêu đề chương (tùy chọn):
                </label>
                <input
                  id="paste-chapter-title"
                  type="text"
                  value={pasteTitle}
                  disabled={loadingPreview || confirming}
                  onChange={(e) => setPasteTitle(e.target.value)}
                  placeholder="Để trống nếu văn bản đã có sẵn dòng tiêu đề (VD: 第1章 ...)"
                  className="min-w-[220px] flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <textarea
                  rows={3}
                  value={pasteText}
                  disabled={loadingPreview || confirming}
                  onChange={(e) => setPasteText(e.target.value)}
                  aria-label="Nội dung chương dán trực tiếp"
                  placeholder="Dán nội dung 1 chương hoặc nhiều chương (tự động tách theo tiêu đề chương)..."
                  className={`${INPUT_SM_CLASS} min-h-[76px] flex-1`}
                />
                <button
                  type="button"
                  disabled={loadingPreview || confirming || !pasteText.trim()}
                  onClick={() => void runPastePreview(effectivePattern)}
                  className={`${BTN_PRIMARY} shrink-0 sm:self-stretch`}
                >
                  {loadingPreview ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Đang xử lý...
                    </>
                  ) : (
                    <>
                      <ClipboardPaste className="h-3.5 w-3.5" />
                      Phân tích &amp; Xem trước
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {patternPreset === "custom" && (
            <div className="flex flex-wrap items-center gap-2 text-slate-300">
              <input
                type="text"
                value={customPattern}
                onChange={(e) => setCustomPattern(e.target.value)}
                placeholder="VD: ^\\s*===\\s*第\\d+章.*$"
                className="min-w-[220px] flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={
                  loadingPreview ||
                  (sourceMode === "file"
                    ? files.length === 0
                    : sourceMode === "url"
                      ? parsedUrls.length === 0
                      : !pasteText.trim())
                }
                onClick={() => {
                  if (sourceMode === "file") void runPreview(files, customPattern);
                  else if (sourceMode === "url") void runUrlPreview(customPattern);
                  else void runPastePreview(customPattern);
                }}
                className={BTN_SECONDARY}
              >
                Tách lại
              </button>
            </div>
          )}

          {preview && existingChapterCount > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-slate-300">
              <span className="text-slate-400">Vị trí thêm chương mới:</span>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name="insert-mode"
                  checked={insertMode === "end"}
                  onChange={() => setInsertMode("end")}
                  className="text-sky-500"
                />
                <span>Cuối danh sách (sau STT {existingChapterCount})</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name="insert-mode"
                  checked={insertMode === "at"}
                  onChange={() => setInsertMode("at")}
                  className="text-sky-500"
                />
                <span>Chèn tại STT</span>
              </label>
              {insertMode === "at" && (
                <input
                  type="number"
                  min={1}
                  max={existingChapterCount + 1}
                  value={insertAt}
                  onChange={(e) =>
                    setInsertAt(
                      Math.max(1, Math.min(existingChapterCount + 1, Number(e.target.value) || 1)),
                    )
                  }
                  className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-center text-slate-100"
                />
              )}
            </div>
          )}

          {preview && preview.failed_urls && preview.failed_urls.length > 0 && (
            <div className="rounded-lg border border-red-800/60 bg-red-950/30 px-3 py-2 text-red-200">
              <div className="font-medium">
                Có {preview.failed_urls.length} URL không tải được:
              </div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-red-300">
                {preview.failed_urls.map((item) => (
                  <li key={item.url} className="break-all">
                    <span className="font-mono">{item.url}</span>: {item.error}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preview && preview.batch_duplicate_count > 0 && (
            <div className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-1.5 text-amber-200">
              Phát hiện <strong>{preview.batch_duplicate_count}</strong> mục có nội dung trùng lặp
              ngay trong đợt tải lên này (đã tự động bỏ chọn).
            </div>
          )}

          {preview && preview.duplicate_count > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-800/60 bg-amber-950/40 px-3 py-2 text-amber-200">
              <span>
                Phát hiện <strong>{preview.duplicate_count}</strong> chương trùng với dữ liệu đang
                có trong truyện:
              </span>
              <div className="flex flex-wrap items-center gap-3">
                {(
                  [
                    ["skip", "Bỏ qua chương trùng"],
                    ["update_raw", "Cập nhật bản gốc"],
                    ["append", "Chèn nối tiếp vào cuối"],
                  ] as const
                ).map(([val, label]) => (
                  <label key={val} className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="duplicate-strategy"
                      checked={duplicateStrategy === val}
                      onChange={() => setDuplicateStrategy(val)}
                      className="text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 [scrollbar-gutter:stable]">
          <AlertBanner
            variant="error"
            message={error}
            onDismiss={() => setError("")}
            className="mb-3"
          />

          {loadingPreview ? (
            <div className="flex h-48 items-center justify-center text-sm text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-sky-400" />
              Đang đọc và phân tích cấu trúc chương...
            </div>
          ) : !preview ? (
            <div className="flex h-56 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 px-4 text-center text-sm text-slate-400">
              {sourceMode === "file" ? (
                <>
                  <FileUp className="h-8 w-8 text-slate-600" />
                  <p>
                    Chọn 1 file tổng (.TXT / .EPUB) hoặc nhiều file .TXT lẻ để xem trước trước khi
                    nạp.
                  </p>
                </>
              ) : sourceMode === "url" ? (
                <>
                  <Globe className="h-8 w-8 text-slate-600" />
                  <p>
                    Dán 1 hoặc nhiều URL chương (mỗi dòng 1 link) rồi nhấn{" "}
                    <strong>Tải &amp; Xem trước</strong> để trích xuất và kiểm tra trước khi nạp.
                  </p>
                </>
              ) : (
                <>
                  <ClipboardPaste className="h-8 w-8 text-slate-600" />
                  <p>
                    Copy trực tiếp nội dung từ trình duyệt (hữu ích với trang chặn tải tự động như
                    Cloudflare) rồi nhấn <strong>Phân tích &amp; Xem trước</strong>.
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                <span>
                  Tổng tách được: <strong>{items.length}</strong> chương
                </span>
                {summary.noteCount > 0 && (
                  <button
                    type="button"
                    onClick={handleUncheckNotes}
                    className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-amber-300 hover:border-amber-600"
                  >
                    Bỏ chọn Tổng kết / Lời tác giả ({summary.noteCount})
                  </button>
                )}
              </div>

              <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/50">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="w-10 px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={items.length > 0 && selectedIds.size === items.length}
                          onChange={handleToggleAll}
                          aria-label="Chọn tất cả"
                          className="rounded border-slate-600 bg-slate-950 text-sky-500"
                        />
                      </th>
                      <th className="w-12 px-2 py-2.5">#</th>
                      <th className="w-40 px-3 py-2.5">Quyển / Phân loại</th>
                      <th className="px-3 py-2.5">Tiêu đề & Đoạn mở đầu</th>
                      <th className="w-24 px-3 py-2.5 text-right">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {items.map((item, idx) => {
                      const checked = selectedIds.has(item.temp_id);
                      const eff = getEffective(item);
                      const meta = CHAPTER_TYPE_META[eff.chapter_type] ?? CHAPTER_TYPE_META.main;
                      const willSkip =
                        Boolean(item.duplicate_chapter_id) && duplicateStrategy === "skip";
                      const isTooShort = item.char_count < 200;
                      const isTooLong = item.char_count > 15000;

                      return (
                        <tr
                          key={item.temp_id}
                          className={`${
                            !checked || willSkip ? "opacity-50" : "hover:bg-slate-900/60"
                          }`}
                        >
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleItem(item.temp_id)}
                              className="rounded border-slate-600 bg-slate-950 text-sky-500"
                            />
                          </td>
                          <td className="px-2 py-2 font-mono text-slate-400">{idx + 1}</td>
                          <td className="px-3 py-2">
                            <select
                              value={eff.chapter_type}
                              aria-label={`Phân loại mục ${idx + 1}`}
                              onChange={(e) => {
                                const nextType = e.target.value as ChapterType;
                                const nextLabel = resolveDisplayLabelForType(
                                  nextType,
                                  eff.display_label,
                                );
                                setOverrides((prev) => ({
                                  ...prev,
                                  [item.temp_id]: {
                                    ...prev[item.temp_id],
                                    chapter_type: nextType,
                                    display_label: nextLabel,
                                  },
                                }));
                              }}
                              className={`w-full rounded border px-1.5 py-0.5 text-[11px] focus:outline-none ${meta.badgeClass}`}
                            >
                              {CHAPTER_TYPE_ORDER.map((t) => (
                                <option key={t} value={t} className="bg-slate-900 text-slate-200">
                                  {CHAPTER_TYPE_META[t].label}
                                </option>
                              ))}
                            </select>
                            {item.volume_title && (
                              <div className="mt-1 truncate text-[11px] text-slate-400">
                                {item.volume_title}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={eff.title_raw}
                                aria-label={`Tiêu đề mục ${idx + 1}`}
                                onChange={(e) =>
                                  setOverrides((prev) => ({
                                    ...prev,
                                    [item.temp_id]: {
                                      ...prev[item.temp_id],
                                      title_raw: e.target.value,
                                    },
                                  }))
                                }
                                className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 font-medium text-slate-100 hover:border-slate-700 focus:border-sky-500 focus:bg-slate-950 focus:outline-none"
                              />
                              {isTooShort && (
                                <span
                                  title="Đoạn quá ngắn (< 200 ký tự), có thể bị tách nhầm từ chương trên"
                                  className="shrink-0 rounded bg-amber-950/80 px-1.5 py-0.5 text-[10px] text-amber-300"
                                >
                                  Ngắn
                                </span>
                              )}
                              {isTooLong && (
                                <span
                                  title="Chương rất dài (> 15.000 ký tự), có thể bị dính nhiều chương chưa tách"
                                  className="shrink-0 rounded bg-orange-950/80 px-1.5 py-0.5 text-[10px] text-orange-300"
                                >
                                  Dài
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 line-clamp-1 px-1.5 text-[11px] text-slate-500">
                              {item.snippet} ({item.char_count} ký tự)
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {item.duplicate_chapter_id ? (
                              <span className="inline-block rounded bg-amber-950/70 px-1.5 py-0.5 text-[11px] text-amber-300">
                                Trùng #{item.duplicate_chapter_index}
                              </span>
                            ) : item.duplicate_in_batch_index != null ? (
                              <span className="inline-block rounded bg-amber-950/70 px-1.5 py-0.5 text-[11px] text-amber-300">
                                Trùng mục #{item.duplicate_in_batch_index}
                              </span>
                            ) : (
                              <span className="inline-block rounded bg-emerald-950/60 px-1.5 py-0.5 text-[11px] text-emerald-300">
                                Mới
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-slate-800 px-6 py-3.5 text-xs">
          <span className="text-slate-400">
            {preview
              ? `Đã chọn ${summary.selectedCount}/${items.length} mục · Sẽ áp dụng ${summary.effectiveCount} chương`
              : ""}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={confirming}
              onClick={onClose}
              className={BTN_SECONDARY}
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={!preview || summary.effectiveCount === 0 || confirming}
              onClick={() => void handleConfirm()}
              className={BTN_PRIMARY}
            >
              {confirming ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang nạp...
                </>
              ) : (
                `Xác nhận Import (${summary.effectiveCount} chương)`
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
