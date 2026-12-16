import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookPlus,
  BookText,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Save,
  Scissors,
  Sparkles,
} from "lucide-react";
import { api } from "../api/client";
import type { ChapterDetail, ChapterSummary, ChapterType } from "../types";
import {
  CHAPTER_TYPE_META,
  CHAPTER_TYPE_ORDER,
  resolveDisplayLabelForType,
} from "../utils/chapterType";
import { SplitChapterModal } from "./SplitChapterModal";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { BTN_PRIMARY, BTN_SECONDARY, BTN_SUCCESS } from "./ui/styles";

interface Props {
  projectId: number;
  chapterId: number;
  chapters: ChapterSummary[];
  defaultRunPolish?: boolean;
  dictVersion?: number;
  onSelectChapter: (id: number) => void;
  onBackToList: () => void;
  onChapterUpdated: () => Promise<void>;
  onOpenDictSettings: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function EditorView({
  projectId,
  chapterId,
  chapters,
  defaultRunPolish = false,
  dictVersion = 0,
  onSelectChapter,
  onBackToList,
  onChapterUpdated,
  onOpenDictSettings,
  onDirtyChange,
}: Props) {
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);
  const [titleRaw, setTitleRaw] = useState("");
  const [chapterType, setChapterType] = useState<ChapterType>("main");
  const [displayLabel, setDisplayLabel] = useState("");
  const [titleTrans, setTitleTrans] = useState("");
  const [contentTrans, setContentTrans] = useState("");
  const [summary, setSummary] = useState("");
  const [showSinoVietnamese, setShowSinoVietnamese] = useState(true);
  const [useRollingSummary, setUseRollingSummary] = useState(true);
  const [runPolish, setRunPolish] = useState(defaultRunPolish);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [splitModalOpen, setSplitModalOpen] = useState(false);

  // Quick add glossary from raw text selection
  const [selectedSource, setSelectedSource] = useState("");
  const [quickTarget, setQuickTarget] = useState("");
  const [quickCategory, setQuickCategory] = useState("character");

  const rawRef = useRef<HTMLDivElement>(null);
  const sinoRef = useRef<HTMLDivElement>(null);
  const transRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setRunPolish(defaultRunPolish);
  }, [defaultRunPolish]);

  useEffect(() => {
    if (!statusMsg) return;
    const t = window.setTimeout(() => setStatusMsg(""), 3500);
    return () => window.clearTimeout(t);
  }, [statusMsg]);

  const isDirty = Boolean(
    chapter &&
      (titleRaw !== chapter.title_raw ||
        chapterType !== chapter.chapter_type ||
        displayLabel !== chapter.display_label ||
        titleTrans !== chapter.title_translated ||
        contentTrans !== chapter.content_translated ||
        summary !== chapter.summary),
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const liveHanziMatches = useMemo(() => {
    const matches: { term: string; start: number; end: number }[] = [];
    const re = /[\u4e00-\u9fff\u3400-\u4dbf]+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(contentTrans)) !== null && matches.length < 15) {
      matches.push({ term: m[0], start: m.index, end: m.index + m[0].length });
    }
    return matches;
  }, [contentTrans]);

  const jumpToRange = (start: number, end: number) => {
    const el = transRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, end);
    const ratio = contentTrans.length > 0 ? start / contentTrans.length : 0;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll > 0) {
      el.scrollTop = Math.max(0, ratio * maxScroll - el.clientHeight * 0.25);
    }
  };

  const loadChapter = useCallback(async (id: number) => {
    setLoading(true);
    setError("");
    setStatusMsg("");
    try {
      const data = await api.getChapter(id);
      setChapter(data);
      setTitleRaw(data.title_raw);
      setChapterType(data.chapter_type);
      setDisplayLabel(data.display_label);
      setTitleTrans(data.title_translated);
      setContentTrans(data.content_translated);
      setSummary(data.summary);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi tải chương");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChapter(chapterId);
  }, [chapterId, loadChapter]);

  // Refresh only Sino-Vietnamese reference column when dictionary changes
  useEffect(() => {
    if (dictVersion === 0) return;
    void api
      .getChapter(chapterId)
      .then((fresh) => {
        setChapter((prev) =>
          prev ? { ...prev, content_sino_vietnamese: fresh.content_sino_vietnamese } : fresh,
        );
      })
      .catch(() => {
        // ignore passive refresh error
      });
  }, [dictVersion, chapterId]);

  const currentIdx = chapters.findIndex((c) => c.id === chapterId);
  const prevChapter = currentIdx > 0 ? chapters[currentIdx - 1] : null;
  const nextChapter =
    currentIdx >= 0 && currentIdx < chapters.length - 1 ? chapters[currentIdx + 1] : null;

  const handleSave = useCallback(async () => {
    if (!chapter || saving) return;
    setSaving(true);
    setError("");
    try {
      const updated = await api.updateChapter(chapter.id, {
        title_raw: titleRaw,
        chapter_type: chapterType,
        display_label: displayLabel,
        title_translated: titleTrans,
        content_translated: contentTrans,
        summary,
      });
      setChapter(updated);
      setTitleRaw(updated.title_raw);
      setChapterType(updated.chapter_type);
      setDisplayLabel(updated.display_label);
      setTitleTrans(updated.title_translated);
      setContentTrans(updated.content_translated);
      setSummary(updated.summary);
      setStatusMsg("Đã lưu thay đổi.");
      await onChapterUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi lưu chương");
    } finally {
      setSaving(false);
    }
  }, [
    chapter,
    chapterType,
    contentTrans,
    displayLabel,
    onChapterUpdated,
    saving,
    summary,
    titleRaw,
    titleTrans,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  const guardNavigate = (action: () => void) => {
    if (isDirty) {
      setPendingAction(() => action);
    } else {
      action();
    }
  };

  const handleTranslate = async () => {
    if (!chapter) return;
    setTranslating(true);
    setError("");
    setStatusMsg("Đang dịch chương...");
    try {
      const res = await api.translateChapter(chapter.id, useRollingSummary, runPolish);
      if (res.status === "error") {
        setError(res.error_message || "Dịch thất bại");
        setStatusMsg("");
      } else {
        setStatusMsg("Đã dịch xong.");
      }
      await loadChapter(chapter.id);
      await onChapterUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi gọi API dịch");
      setStatusMsg("");
    } finally {
      setTranslating(false);
    }
  };

  const handleRawMouseUp = () => {
    const sel = window.getSelection()?.toString().trim() || "";
    if (sel && sel.length <= 25 && /[\u4e00-\u9fff]/.test(sel)) {
      setSelectedSource(sel);
      setQuickTarget("");
    }
  };

  const handleQuickAddGlossary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSource || !quickTarget.trim()) return;
    try {
      await api.upsertGlossary(projectId, {
        source_term: selectedSource,
        target_term: quickTarget.trim(),
        category: quickCategory,
        is_verified: true,
      });
      setStatusMsg(`Đã thêm Name: ${selectedSource} -> ${quickTarget.trim()}`);
      setSelectedSource("");
      setQuickTarget("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi thêm Name");
    }
  };

  const syncScrollRatio = (sourceEl: HTMLElement) => {
    const maxScroll = sourceEl.scrollHeight - sourceEl.clientHeight;
    if (maxScroll <= 0) return;
    const ratio = sourceEl.scrollTop / maxScroll;
    for (const target of [rawRef.current, sinoRef.current, transRef.current]) {
      if (target && target !== sourceEl) {
        const targetMax = target.scrollHeight - target.clientHeight;
        if (targetMax > 0) target.scrollTop = ratio * targetMax;
      }
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Đang tải nội dung chương...
      </div>
    );
  }

  if (!chapter) {
    return (
      <div className="p-6 text-sm text-red-400">{error || "Không tìm thấy chương."}</div>
    );
  }

  const hasSinoVietnamese = Boolean(chapter.content_sino_vietnamese);

  return (
    <div className="flex h-full flex-col">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => guardNavigate(onBackToList)}
            className={BTN_SECONDARY}
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Danh sách
          </button>
          <div className="flex items-center gap-1.5 font-mono text-xs text-slate-400">
            <span>STT {chapter.chapter_index}</span>
            <select
              value={chapterType}
              aria-label="Phân loại chương"
              onChange={(e) => {
                const nextType = e.target.value as ChapterType;
                setChapterType(nextType);
                setDisplayLabel((prev) => resolveDisplayLabelForType(nextType, prev));
              }}
              className={`rounded border px-1.5 py-0.5 font-sans text-[11px] focus:outline-none ${
                (CHAPTER_TYPE_META[chapterType] ?? CHAPTER_TYPE_META.main).badgeClass
              }`}
            >
              {CHAPTER_TYPE_ORDER.map((t) => (
                <option key={t} value={t} className="bg-slate-900 text-slate-200">
                  {CHAPTER_TYPE_META[t].label}
                </option>
              ))}
            </select>
            {chapter.volume_title && (
              <span className="max-w-[160px] truncate font-sans text-[11px] text-slate-400">
                · {chapter.volume_title}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!prevChapter}
              onClick={() =>
                prevChapter && guardNavigate(() => onSelectChapter(prevChapter.id))
              }
              className="rounded border border-slate-700 p-1 text-slate-300 transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-30"
              title="Chương trước"
              aria-label="Chương trước"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!nextChapter}
              onClick={() =>
                nextChapter && guardNavigate(() => onSelectChapter(nextChapter.id))
              }
              className="rounded border border-slate-700 p-1 text-slate-300 transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-30"
              title="Chương sau"
              aria-label="Chương sau"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          {statusMsg && (
            <span className="rounded bg-emerald-950/60 px-2 py-0.5 text-xs text-emerald-300">
              {statusMsg}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={showSinoVietnamese}
              onChange={(e) => setShowSinoVietnamese(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
            />
            Cột Hán-Việt
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={useRollingSummary}
              onChange={(e) => setUseRollingSummary(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
            />
            Nối tóm tắt
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={runPolish}
              onChange={(e) => setRunPolish(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
            />
            Pass 3
          </label>
          <button
            type="button"
            disabled={translating || saving || isDirty}
            onClick={() => setSplitModalOpen(true)}
            title={
              isDirty
                ? "Hãy lưu thay đổi trước khi tách chương"
                : "Tách chương này thành 2 chương nếu bị dính liền"
            }
            className={BTN_SECONDARY}
          >
            <Scissors className="h-3.5 w-3.5" /> Tách chương
          </button>
          <button
            type="button"
            disabled={translating}
            onClick={() => void handleTranslate()}
            className={BTN_PRIMARY}
          >
            {translating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {chapter.status === "done" ? "Dịch lại" : "Dịch AI"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            title="Lưu thay đổi (Ctrl+S)"
            className={BTN_SUCCESS}
          >
            <Save className="h-3.5 w-3.5" /> {saving ? "Đang lưu..." : isDirty ? "Lưu *" : "Lưu"}
          </button>
        </div>
      </div>

      {/* Warnings & Errors */}
      {(error ||
        chapter.error_message ||
        chapter.qa_warnings ||
        liveHanziMatches.length > 0) && (
        <div className="space-y-1.5 border-b border-slate-800 bg-slate-950 px-4 py-2 text-xs">
          {(error || chapter.error_message) && (
            <div className="flex items-center gap-1.5 text-red-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{error || chapter.error_message}</span>
            </div>
          )}
          {(chapter.qa_warnings || liveHanziMatches.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {chapter.qa_warnings && <span>QA: {chapter.qa_warnings}</span>}
              {liveHanziMatches.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-slate-400">Nhảy tới chữ Hán:</span>
                  {liveHanziMatches.map((m, idx) => (
                    <button
                      key={`${m.start}-${idx}`}
                      type="button"
                      onClick={() => jumpToRange(m.start, m.end)}
                      className="rounded border border-amber-700/60 bg-amber-950/60 px-1.5 py-0.5 text-amber-200 hover:bg-amber-800/70"
                    >
                      {m.term}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick-add Glossary Bar when user highlights Hanzi */}
      {selectedSource && (
        <form
          onSubmit={handleQuickAddGlossary}
          className="flex flex-wrap items-center gap-2 border-b border-sky-900/60 bg-sky-950/40 px-4 py-2 text-xs"
        >
          <BookPlus className="h-4 w-4 text-sky-400" />
          <span className="text-slate-300">
            Thêm Name: <strong className="text-white">{selectedSource}</strong>
          </span>
          <input
            type="text"
            autoFocus
            value={quickTarget}
            onChange={(e) => setQuickTarget(e.target.value)}
            placeholder="Nhập nghĩa tiếng Việt (VD: Hàn Lập)"
            className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-100 focus:border-sky-500 focus:outline-none"
          />
          <select
            value={quickCategory}
            onChange={(e) => setQuickCategory(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
          >
            <option value="character">Nhân vật</option>
            <option value="location">Địa danh</option>
            <option value="skill">Công pháp</option>
            <option value="realm">Cảnh giới</option>
            <option value="item">Vật phẩm</option>
          </select>
          <button
            type="submit"
            className="rounded bg-sky-600 px-2.5 py-1 font-medium text-white hover:bg-sky-500"
          >
            Lưu Name
          </button>
          <button
            type="button"
            onClick={() => setSelectedSource("")}
            className="rounded border border-slate-700 px-2 py-1 text-slate-400 hover:text-slate-200"
          >
            Đóng
          </button>
        </form>
      )}

      {/* Title row */}
      <div className="grid grid-cols-1 gap-3 border-b border-slate-800 bg-slate-900/40 px-4 py-2 md:grid-cols-2">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-xs text-slate-400">Tiêu đề gốc:</span>
          <input
            type="text"
            value={titleRaw}
            onChange={(e) => setTitleRaw(e.target.value)}
            placeholder="Nhập tiêu đề gốc..."
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-sm text-slate-200 focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-xs text-slate-400">Tiêu đề dịch:</span>
          <input
            type="text"
            value={titleTrans}
            onChange={(e) => setTitleTrans(e.target.value)}
            placeholder="Nhập hoặc dịch để tạo tiêu đề..."
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Main parallel editor columns */}
      <div
        className={`grid min-h-0 flex-1 divide-x divide-slate-800 ${
          showSinoVietnamese ? "grid-cols-1 md:grid-cols-3" : "grid-cols-1 md:grid-cols-2"
        }`}
      >
        {/* Raw Chinese */}
        <div className="flex min-h-0 flex-col">
          <div className="border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-400">
            Bản gốc tiếng Trung (Bôi đen từ để thêm nhanh vào Name)
          </div>
          <div
            ref={rawRef}
            onScroll={(e) => syncScrollRatio(e.currentTarget)}
            onMouseUp={handleRawMouseUp}
            className="flex-1 overflow-y-auto whitespace-pre-wrap p-4 font-sans text-sm leading-7 text-slate-200 selection:bg-sky-700"
          >
            {chapter.content_raw}
          </div>
        </div>

        {/* Sino-Vietnamese reference */}
        {showSinoVietnamese && (
          <div className="flex min-h-0 flex-col">
            <div className="border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-400">
              Hán-Việt đối chiếu
            </div>
            <div
              ref={sinoRef}
              onScroll={(e) => syncScrollRatio(e.currentTarget)}
              className="flex-1 overflow-y-auto whitespace-pre-wrap p-4 text-sm leading-7 text-slate-300"
            >
              {hasSinoVietnamese ? (
                chapter.content_sino_vietnamese
              ) : (
                <div className="space-y-3 text-xs text-slate-400">
                  <p>
                    Chưa có file từ điển Hán-Việt. Tải lên file từ điển (<code>.txt</code> hoặc{" "}
                    <code>.csv</code>) trong mục <strong>Cài đặt hệ thống → Từ điển Hán-Việt</strong>.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenDictSettings}
                    className={BTN_SECONDARY}
                  >
                    <BookText className="h-3.5 w-3.5 text-sky-400" />
                    Mở Từ điển Hán-Việt
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Vietnamese editable translation */}
        <div className="flex min-h-0 flex-col">
          <div className="border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-400">
            Bản dịch tiếng Việt
          </div>
          <textarea
            ref={transRef}
            onScroll={(e) => syncScrollRatio(e.currentTarget)}
            value={contentTrans}
            onChange={(e) => setContentTrans(e.target.value)}
            placeholder="Nhấn 'Dịch AI' ở thanh công cụ để dịch chương này..."
            className="flex-1 resize-none bg-slate-950 p-4 text-sm leading-7 text-slate-100 focus:outline-none"
          />
        </div>
      </div>

      {/* Summary footer */}
      <div className="border-t border-slate-800 bg-slate-900/80 px-4 py-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="shrink-0 font-medium text-slate-400">
            Tóm tắt ngữ cảnh (truyền cho chương sau):
          </span>
          <input
            type="text"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="AI tự tạo sau khi dịch hoặc tự ghi chú..."
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
          />
        </div>
      </div>

      <ConfirmDialog
        open={pendingAction !== null}
        title="Chưa lưu nội dung chương"
        message="Bạn có thay đổi chưa lưu trong chương này. Nếu tiếp tục, các chỉnh sửa chưa lưu sẽ bị mất."
        confirmLabel="Bỏ thay đổi"
        cancelLabel="Ở lại"
        variant="danger"
        onConfirm={() => {
          const action = pendingAction;
          setPendingAction(null);
          onDirtyChange?.(false);
          action?.();
        }}
        onCancel={() => setPendingAction(null)}
      />

      <SplitChapterModal
        open={splitModalOpen}
        chapter={chapter}
        onClose={() => setSplitModalOpen(false)}
        onSplitSuccess={async (res) => {
          await loadChapter(chapter.id);
          await onChapterUpdated();
          const notes = [
            `Đã tách thành STT ${chapter.chapter_index} và chương mới STT ${res.new_chapter_index}.`,
          ];
          if (res.was_done) {
            notes.push("Chương gốc đã dịch trước đó có thể cần dịch lại.");
          }
          if (res.affected_done_after > 0) {
            notes.push(`Có ${res.affected_done_after} chương đã dịch phía sau.`);
          }
          setStatusMsg(notes.join(" "));
        }}
      />
    </div>
  );
}
