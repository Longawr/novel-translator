import { useEffect, useMemo, useState } from "react";
import { Loader2, Scissors, X } from "lucide-react";
import { api } from "../api/client";
import type { ChapterDetail } from "../types";
import { AlertBanner } from "./ui/AlertBanner";
import { BTN_PRIMARY, BTN_SECONDARY, INPUT_CLASS } from "./ui/styles";

interface Props {
  open: boolean;
  chapter: ChapterDetail;
  onClose: () => void;
  onSplitSuccess: (res: {
    original_chapter_id: number;
    new_chapter_id: number;
    new_chapter_index: number;
    was_done: boolean;
    affected_done_after: number;
  }) => Promise<void>;
}

const SENTENCE_END_RE = /[。！？…”’….!?]$/;

export function SplitChapterModal({ open, chapter, onClose, onSplitSuccess }: Props) {
  const [selectedLineIdx, setSelectedLineIdx] = useState<number | null>(null);
  const [useLineAsTitle, setUseLineAsTitle] = useState(true);
  const [customTitle, setCustomTitle] = useState("");
  const [shortOnly, setShortOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [splitting, setSplitting] = useState(false);
  const [error, setError] = useState("");

  const rawLines = useMemo(() => (chapter.content_raw || "").split(/\r?\n/), [chapter.content_raw]);

  const selectableLines = useMemo(() => {
    const items: Array<{ idx: number; text: string; isCandidate: boolean }> = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const trimmed = rawLines[i].trim();
      if (!trimmed) continue;
      // Upper half must remain non-empty
      const hasContentAbove = rawLines.slice(0, i).some((ln) => ln.trim().length > 0);
      if (!hasContentAbove) continue;

      const isCandidate = trimmed.length <= 60 && !SENTENCE_END_RE.test(trimmed);
      items.push({ idx: i, text: trimmed, isCandidate });
    }
    return items;
  }, [rawLines]);

  const visibleLines = useMemo(() => {
    return selectableLines.filter((item) => {
      if (shortOnly && !item.isCandidate) return false;
      if (search.trim() && !item.text.toLowerCase().includes(search.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [selectableLines, shortOnly, search]);

  useEffect(() => {
    if (!open) return;
    setSelectedLineIdx(null);
    setUseLineAsTitle(true);
    setCustomTitle("");
    setShortOnly(false);
    setSearch("");
    setError("");
  }, [open, chapter.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !splitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, splitting, onClose]);

  const previewCounts = useMemo(() => {
    if (selectedLineIdx === null) return null;
    const upperText = rawLines.slice(0, selectedLineIdx).join("\n").trim();
    const lowerSlice = useLineAsTitle
      ? rawLines.slice(selectedLineIdx + 1)
      : rawLines.slice(selectedLineIdx);
    const lowerText = lowerSlice.join("\n").trim();
    return {
      upperChars: upperText.length,
      lowerChars: lowerText.length,
      lineText: rawLines[selectedLineIdx]?.trim() ?? "",
    };
  }, [rawLines, selectedLineIdx, useLineAsTitle]);

  const handleConfirm = async () => {
    if (selectedLineIdx === null) return;
    setSplitting(true);
    setError("");
    try {
      const res = await api.splitChapter(chapter.id, {
        split_line_index: selectedLineIdx,
        use_line_as_title: useLineAsTitle,
        ...(customTitle.trim() ? { new_title_raw: customTitle.trim() } : {}),
      });
      await onSplitSuccess(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tách chương.");
    } finally {
      setSplitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !splitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="split-chapter-title"
        className="flex h-[min(86vh,780px)] w-full max-w-3xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 id="split-chapter-title" className="text-base font-semibold text-slate-100">
              Tách chương (STT {chapter.chapter_index}: {chapter.title_raw})
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Chọn dòng bắt đầu của chương thứ hai để cắt đôi chương hiện tại thành 2 chương kề nhau.
            </p>
          </div>
          <button
            type="button"
            disabled={splitting}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="shrink-0 space-y-2.5 border-b border-slate-800 bg-slate-950/50 px-6 py-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm nhanh dòng tiêu đề chương bị dính..."
              className="w-64 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
              <input
                type="checkbox"
                checked={shortOnly}
                onChange={(e) => setShortOnly(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950 text-sky-500"
              />
              Chỉ hiện các dòng ngắn giống tiêu đề
            </label>
          </div>

          {selectedLineIdx !== null && previewCounts && (
            <div className="space-y-2 rounded-lg border border-sky-800/60 bg-sky-950/30 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-slate-200">
                <span>
                  Phần 1 (STT {chapter.chapter_index}):{" "}
                  <strong>{previewCounts.upperChars}</strong> ký tự
                </span>
                <span>
                  Phần 2 (STT {chapter.chapter_index + 1}):{" "}
                  <strong>{previewCounts.lowerChars}</strong> ký tự
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                  <input
                    type="checkbox"
                    checked={useLineAsTitle}
                    onChange={(e) => setUseLineAsTitle(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-sky-500"
                  />
                  Dùng dòng đã chọn làm tiêu đề chương mới
                </label>
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  placeholder={
                    useLineAsTitle
                      ? `Mặc định: ${previewCounts.lineText.slice(0, 40)}`
                      : "Nhập tiêu đề cho chương mới (bắt buộc)..."
                  }
                  className={`${INPUT_CLASS} flex-1 py-1 text-xs`}
                />
              </div>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3 [scrollbar-gutter:stable]">
          <AlertBanner variant="error" message={error} onDismiss={() => setError("")} className="mb-3" />

          {visibleLines.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-xs text-slate-500">
              Không tìm thấy dòng phù hợp để tách.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-slate-950/60">
              {visibleLines.map((item) => {
                const selected = selectedLineIdx === item.idx;
                return (
                  <button
                    key={item.idx}
                    type="button"
                    onClick={() => setSelectedLineIdx(item.idx)}
                    className={`flex w-full items-start justify-between gap-3 px-3 py-2 text-left text-xs transition-colors ${
                      selected
                        ? "bg-sky-600/20 text-sky-200"
                        : "text-slate-300 hover:bg-slate-900"
                    }`}
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span className="w-10 shrink-0 font-mono text-[11px] text-slate-500">
                        D.{item.idx + 1}
                      </span>
                      <span className="break-words">{item.text}</span>
                    </div>
                    {item.isCandidate && (
                      <span className="shrink-0 rounded bg-amber-950/80 px-1.5 py-0.5 text-[10px] text-amber-300">
                        Gợi ý tiêu đề
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-800 px-6 py-3.5">
          <button type="button" disabled={splitting} onClick={onClose} className={BTN_SECONDARY}>
            Hủy
          </button>
          <button
            type="button"
            disabled={
              splitting ||
              selectedLineIdx === null ||
              !previewCounts ||
              previewCounts.lowerChars === 0 ||
              (!useLineAsTitle && !customTitle.trim())
            }
            onClick={() => void handleConfirm()}
            className={BTN_PRIMARY}
          >
            {splitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tách...
              </>
            ) : (
              <>
                <Scissors className="h-3.5 w-3.5" /> Tách thành 2 chương
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
