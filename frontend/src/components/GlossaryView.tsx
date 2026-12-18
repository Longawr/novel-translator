import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  Loader2,
  Plus,
  Replace,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "../api/client";
import type { GlossaryItem, Project } from "../types";
import { AlertBanner } from "./ui/AlertBanner";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { BTN_PRIMARY, BTN_SECONDARY, BTN_SUCCESS, INPUT_CLASS } from "./ui/styles";

interface Props {
  project: Project;
  chapterCount: number;
  onProjectUpdated: () => Promise<void>;
  onGoToChapters?: () => void;
}

export function GlossaryView({ project, chapterCount, onProjectUpdated, onGoToChapters }: Props) {
  const [terms, setTerms] = useState<GlossaryItem[]>([]);
  const [loadingTerms, setLoadingTerms] = useState(true);
  const [filter, setFilter] = useState<"all" | "pending" | "verified">("all");
  const [search, setSearch] = useState("");

  // Style prompt & bootstrap
  const [stylePrompt, setStylePrompt] = useState(project.style_prompt);
  const [sampleChapters, setSampleChapters] = useState(3);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);
  const [styleMsg, setStyleMsg] = useState("");

  // Add term form
  const [sourceTerm, setSourceTerm] = useState("");
  const [targetTerm, setTargetTerm] = useState("");
  const [category, setCategory] = useState("character");
  const [aliases, setAliases] = useState("");
  const [note, setNote] = useState("");

  // Bulk import
  const [showBulk, setShowBulk] = useState(false);
  const [bulkText, setBulkText] = useState("");

  // Global replace across translated chapters
  const [oldReplace, setOldReplace] = useState("");
  const [newReplace, setNewReplace] = useState("");
  const [replaceStatus, setReplaceStatus] = useState("");
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);

  const [error, setError] = useState("");

  const loadAll = useCallback(async () => {
    setLoadingTerms(true);
    try {
      const g = await api.listGlossary(project.id);
      setTerms(g);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi tải từ điển");
    } finally {
      setLoadingTerms(false);
    }
  }, [project.id]);

  useEffect(() => {
    setStylePrompt(project.style_prompt);
    setStyleMsg("");
    setReplaceStatus("");
    setError("");
    void loadAll();
  }, [project.id, project.style_prompt, loadAll]);

  const filteredTerms = useMemo(() => {
    return terms.filter((t) => {
      if (filter === "pending" && t.is_verified) return false;
      if (filter === "verified" && !t.is_verified) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          t.source_term.toLowerCase().includes(q) ||
          t.target_term.toLowerCase().includes(q) ||
          t.aliases.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [terms, filter, search]);

  const handleAddTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceTerm.trim() || !targetTerm.trim()) return;
    setError("");
    try {
      await api.upsertGlossary(project.id, {
        source_term: sourceTerm.trim(),
        target_term: targetTerm.trim(),
        category,
        aliases: aliases.trim(),
        note: note.trim(),
        is_verified: true,
      });
      setSourceTerm("");
      setTargetTerm("");
      setAliases("");
      setNote("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi thêm thuật ngữ");
    }
  };

  const handleBulkImport = async () => {
    if (!bulkText.trim()) return;
    setError("");
    try {
      await api.bulkImportGlossary(project.id, bulkText);
      setBulkText("");
      setShowBulk(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi import hàng loạt");
    }
  };

  const handleVerify = async (id: number) => {
    setError("");
    try {
      await api.updateGlossary(id, { is_verified: true });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi duyệt thuật ngữ");
    }
  };

  const handleDeleteTerm = async (id: number) => {
    setError("");
    try {
      await api.deleteGlossary(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa thuật ngữ");
    }
  };

  const handleBootstrap = async () => {
    setBootstrapping(true);
    setError("");
    setStyleMsg("");
    try {
      const res = await api.bootstrapStoryBible(project.id, {
        sample_chapters: sampleChapters,
        overwrite_style: true,
      });
      setStylePrompt(res.style_prompt);
      if (res.entities_found > 0) {
        setFilter("pending");
      }
      setStyleMsg(
        `Đã tạo xong hướng dẫn văn phong và nạp ${res.entities_found} thực thể vào danh sách chờ duyệt.`,
      );
      await Promise.all([loadAll(), onProjectUpdated()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi phân tích mẫu");
    } finally {
      setBootstrapping(false);
    }
  };

  const handleSaveStyle = async () => {
    setSavingStyle(true);
    setError("");
    setStyleMsg("");
    try {
      await api.updateProject(project.id, { style_prompt: stylePrompt });
      setStyleMsg("Đã lưu hướng dẫn văn phong.");
      await onProjectUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu hướng dẫn văn phong");
    } finally {
      setSavingStyle(false);
    }
  };

  const handleGlobalReplaceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldReplace || !newReplace) return;
    setConfirmReplaceOpen(true);
  };

  const executeGlobalReplace = async () => {
    setConfirmReplaceOpen(false);
    setError("");
    setReplaceStatus("");
    try {
      const res = await api.globalReplace(project.id, {
        old_text: oldReplace,
        new_text: newReplace,
      });
      setReplaceStatus(`Đã cập nhật ${res.updated_chapters} chương đã dịch.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi thay thế hàng loạt");
    }
  };

  return (
    <div className="flex h-full flex-col gap-5 overflow-auto p-4 md:p-6">
      <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />
      <AlertBanner variant="success" message={styleMsg} onDismiss={() => setStyleMsg("")} />
      <AlertBanner
        variant="success"
        message={replaceStatus}
        onDismiss={() => setReplaceStatus("")}
      />

      {/* Style Prompt & Bootstrap */}
      <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              Hướng dẫn văn phong bộ truyện
            </h3>
            <p className="text-xs text-slate-400">
              Bước chuẩn bị nên chạy trước khi dịch chương đầu tiên (tùy chọn): có thể tự nhập hoặc
              bấm <strong className="text-slate-200">Chuẩn bị văn phong &amp; từ điển</strong> để
              AI đọc các chương đầu, tạo hướng dẫn giọng văn/xưng hô và nạp sẵn nhân vật, địa danh,
              thuật ngữ vào Từ điển. Khuyên dùng ít nhất{" "}
              <strong className="text-slate-200">3 chương đầu</strong> (~6.000–9.000 ký tự; tối đa
              3.000 ký tự/chương, tổng mẫu tối đa 9.000 ký tự).
            </p>
            {chapterCount === 1 && (
              <p className="mt-1 text-[11px] text-amber-300/90">
                Hiện mới có 1 chương; có thể dịch thẳng mà không cần chuẩn bị văn phong, hoặc thêm
                từ 2–3 chương đầu để hệ thống tự chuẩn bị trước khi dịch.
              </p>
            )}
            {chapterCount === 2 && (
              <p className="mt-1 text-[11px] text-amber-300/90">
                Hiện có 2 chương; hệ thống sẽ tự chạy chuẩn bị khi dịch chương 1 (hoặc bấm chạy
                ngay tại đây). Khuyên dùng 3 chương đầu để nhận diện đầy đủ hơn.
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">Đọc mẫu</span>
            <input
              type="number"
              min={1}
              max={10}
              value={sampleChapters}
              onChange={(e) => setSampleChapters(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
              className="w-14 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-center text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
            />
            <span className="text-slate-400">chương đầu</span>
            <button
              type="button"
              disabled={bootstrapping || chapterCount === 0}
              onClick={() => void handleBootstrap()}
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
        </div>

        <textarea
          rows={4}
          value={stylePrompt}
          onChange={(e) => setStylePrompt(e.target.value)}
          placeholder="Nhập hướng dẫn văn phong hoặc bấm 'Chuẩn bị văn phong & từ điển' trước khi dịch..."
          className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm leading-6 text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onGoToChapters && (
            <button
              type="button"
              onClick={onGoToChapters}
              className={BTN_SECONDARY}
            >
              Sang tab Chương để dịch
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={savingStyle}
            onClick={() => void handleSaveStyle()}
            className={BTN_SUCCESS}
          >
            <Save className="h-3.5 w-3.5" />
            {savingStyle ? "Đang lưu..." : "Lưu văn phong"}
          </button>
        </div>
      </section>

      {/* Global Rename / Replace across translated chapters */}
      <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex items-center gap-2">
          <Replace className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Đồng bộ tên / thuật ngữ trên toàn bộ các chương đã dịch
          </h3>
        </div>
        <form onSubmit={handleGlobalReplaceSubmit} className="grid grid-cols-1 gap-2 md:grid-cols-3">
          <input
            type="text"
            value={oldReplace}
            onChange={(e) => setOldReplace(e.target.value)}
            placeholder="Tên cũ trong bản dịch (VD: Lâm Phong)"
            className={INPUT_CLASS}
          />
          <input
            type="text"
            value={newReplace}
            onChange={(e) => setNewReplace(e.target.value)}
            placeholder="Tên mới thay thế (VD: Lâm Phàm)"
            className={INPUT_CLASS}
          />
          <button type="submit" className={BTN_SUCCESS}>
            <Replace className="h-3.5 w-3.5" /> Thay thế toàn truyện
          </button>
        </form>
      </section>

      {/* Glossary Section */}
      <section className="flex min-h-[340px] flex-1 flex-col space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-slate-100">
            Từ điển Name & Thuật ngữ ({terms.length})
          </h3>
          <button
            type="button"
            onClick={() => setShowBulk(!showBulk)}
            className={BTN_SECONDARY}
          >
            <Upload className="h-3.5 w-3.5" /> Import Names (Trung=Việt)
          </button>
        </div>

        {showBulk && (
          <div className="space-y-2 rounded-lg border border-slate-700 bg-slate-950 p-3">
            <p className="text-xs text-slate-400">
              Dán danh sách theo định dạng QuickTranslator (<code>TiếngTrung=TiếngViệt</code> hoặc{" "}
              <code>Chính|TênKhác1,TênKhác2=TiếngViệt</code>):
            </p>
            <textarea
              rows={5}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={"韩立=Hàn Lập\n青云门=Thanh Vân Môn"}
              className="w-full rounded border border-slate-800 bg-slate-900 p-2 font-mono text-xs text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBulk(false)}
                className={BTN_SECONDARY}
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={() => void handleBulkImport()}
                className={BTN_PRIMARY}
              >
                Nạp vào từ điển
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleAddTerm} className="grid grid-cols-1 gap-2 md:grid-cols-6">
          <input
            type="text"
            value={sourceTerm}
            onChange={(e) => setSourceTerm(e.target.value)}
            placeholder="Tiếng Trung (VD: 韩立)"
            className={INPUT_CLASS}
          />
          <input
            type="text"
            value={targetTerm}
            onChange={(e) => setTargetTerm(e.target.value)}
            placeholder="Tiếng Việt (VD: Hàn Lập)"
            className={INPUT_CLASS}
          />
          <input
            type="text"
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
            placeholder="Tên khác/tắt (VD: 韩老魔, 小韩)"
            className={INPUT_CLASS}
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className={INPUT_CLASS}
          >
            <option value="character">Nhân vật</option>
            <option value="location">Địa danh</option>
            <option value="skill">Công pháp</option>
            <option value="realm">Cảnh giới</option>
            <option value="item">Vật phẩm</option>
          </select>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Ghi chú (Vai trò / Mô tả)"
            className={INPUT_CLASS}
          />
          <button type="submit" className={BTN_PRIMARY}>
            <Plus className="h-3.5 w-3.5" /> Thêm Name
          </button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1.5 text-xs">
            {(
              [
                ["all", `Tất cả (${terms.length})`],
                ["pending", `AI đề xuất (${terms.filter((t) => !t.is_verified).length})`],
                ["verified", `Đã khóa (${terms.filter((t) => t.is_verified).length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-lg px-2.5 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  filter === key
                    ? "bg-sky-600 text-white"
                    : "border border-slate-700 text-slate-300 hover:bg-slate-800"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm từ khóa..."
            className="w-56 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1 text-xs text-slate-100 focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
          />
        </div>

        <div className="min-h-[220px] flex-1 overflow-auto rounded-lg border border-slate-800">
          {loadingTerms ? (
            <div className="flex h-40 items-center justify-center text-xs text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Đang tải từ điển...
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-900 text-xs text-slate-400">
                <tr>
                  <th className="px-3 py-2">Gốc</th>
                  <th className="px-3 py-2">Dịch</th>
                  <th className="px-3 py-2">Loại</th>
                  <th className="px-3 py-2">Ghi chú</th>
                  <th className="px-3 py-2">Trạng thái</th>
                  <th className="px-3 py-2 text-right">Xóa / Duyệt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredTerms.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2 font-medium text-slate-200">
                      <div>{item.source_term}</div>
                      {item.aliases && (
                        <div className="text-xs font-normal text-slate-400">
                          Alias: {item.aliases}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-sky-300">{item.target_term}</td>
                    <td className="px-3 py-2 text-xs text-slate-400">{item.category}</td>
                    <td className="px-3 py-2 text-xs text-slate-400">{item.note}</td>
                    <td className="px-3 py-2 text-xs">
                      {item.is_verified ? (
                        <span className="text-emerald-400">Đã khóa</span>
                      ) : (
                        <span className="text-amber-300">AI gợi ý</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        {!item.is_verified && (
                          <button
                            type="button"
                            onClick={() => void handleVerify(item.id)}
                            title="Duyệt và khóa"
                            className="rounded bg-emerald-700/80 p-1 text-white hover:bg-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteTerm(item.id)}
                          title="Xóa"
                          className="rounded bg-slate-800 p-1 text-red-400 hover:bg-red-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {filteredTerms.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-xs text-slate-500">
                      Chưa có thuật ngữ nào phù hợp.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={confirmReplaceOpen}
        title="Thay thế toàn bộ các chương đã dịch"
        message={`Thay thế tất cả "${oldReplace}" thành "${newReplace}" trên toàn bộ các chương đã dịch của truyện "${project.title}"?`}
        confirmLabel="Thay thế"
        cancelLabel="Hủy"
        onConfirm={() => void executeGlobalReplace()}
        onCancel={() => setConfirmReplaceOpen(false)}
      />
    </div>
  );
}
