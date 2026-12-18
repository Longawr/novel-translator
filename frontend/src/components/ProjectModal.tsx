import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api/client";
import type { Project } from "../types";
import { AlertBanner } from "./ui/AlertBanner";
import { BTN_PRIMARY, BTN_SECONDARY, INPUT_CLASS } from "./ui/styles";

interface Props {
  open: boolean;
  editingProject?: Project | null;
  onClose: () => void;
  onSaved: (project: Project) => void;
}

export function ProjectModal({ open, editingProject, onClose, onSaved }: Props) {
  const [title, setTitle] = useState("");
  const [stylePrompt, setStylePrompt] = useState("");
  const [convertT2S, setConvertT2S] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    if (editingProject) {
      setTitle(editingProject.title);
      setStylePrompt(editingProject.style_prompt);
      setConvertT2S(editingProject.convert_trad_to_simp);
    } else {
      setTitle("");
      setStylePrompt("");
      setConvertT2S(true);
    }
    setError("");
  }, [open, editingProject]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Vui lòng nhập tên truyện.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payload = {
        title: title.trim(),
        style_prompt: stylePrompt.trim(),
        convert_trad_to_simp: convertT2S,
      };
      const saved = editingProject
        ? await api.updateProject(editingProject.id, payload)
        : await api.createProject(payload);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu truyện");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-modal-title"
        className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-6 py-4">
          <h2 id="project-modal-title" className="text-lg font-semibold text-slate-100">
            {editingProject ? "Cấu hình bộ truyện" : "Tạo bộ truyện mới"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4 text-sm">
          <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />

          <div>
            <label htmlFor="project-title" className="mb-1 block font-medium text-slate-300">
              Tên truyện
            </label>
            <input
              id="project-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ví dụ: Phàm Nhân Tu Tiên"
              className={INPUT_CLASS}
            />
          </div>

          <div>
            <label htmlFor="project-style" className="mb-1 block font-medium text-slate-300">
              Hướng dẫn văn phong (tùy chọn)
            </label>
            <textarea
              id="project-style"
              rows={3}
              value={stylePrompt}
              onChange={(e) => setStylePrompt(e.target.value)}
              placeholder="Để trống hoặc chạy 'Chuẩn bị văn phong & từ điển' trước khi dịch chương đầu..."
              className={INPUT_CLASS}
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={convertT2S}
              onChange={(e) => setConvertT2S(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
            />
            Tự động chuyển Phồn thể sang Giản thể khi import (OpenCC)
          </label>
        </div>

        <div className="flex shrink-0 justify-end gap-2 border-t border-slate-800 px-6 py-4">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Hủy
          </button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>
            {saving ? "Đang lưu..." : editingProject ? "Cập nhật" : "Tạo truyện"}
          </button>
        </div>
      </form>
    </div>
  );
}
