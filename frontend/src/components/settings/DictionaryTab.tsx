import { useRef, useState } from "react";
import { FileUp, Loader2, RefreshCw, X } from "lucide-react";
import { api } from "../../api/client";
import type { RuntimeSettings } from "../../types";
import { AlertBanner } from "../ui/AlertBanner";
import { BTN_SECONDARY } from "../ui/styles";

interface Props {
  settings: RuntimeSettings | null;
  onSettingsUpdated: (updated: RuntimeSettings) => void;
  onDictionaryChanged?: () => void;
}

export function DictionaryTab({ settings, onSettingsUpdated, onDictionaryChanged }: Props) {
  const dictInputRef = useRef<HTMLInputElement>(null);
  const [reloadingDicts, setReloadingDicts] = useState(false);
  const [uploadingDict, setUploadingDict] = useState(false);
  const [deletingDict, setDeletingDict] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const handleReloadDicts = async () => {
    setReloadingDicts(true);
    setError("");
    setNotice("");
    try {
      const updated = await api.reloadDicts();
      onSettingsUpdated(updated);
      onDictionaryChanged?.();
      setNotice(
        updated.loaded_dict_files.length > 0
          ? `Đã nạp ${updated.loaded_dict_files.length} file từ điển.`
          : "Đã kiểm tra thư mục, hiện chưa có file từ điển.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tải lại từ điển");
    } finally {
      setReloadingDicts(false);
    }
  };

  const handleUploadDicts = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    setUploadingDict(true);
    setError("");
    setNotice("");
    try {
      let latest: RuntimeSettings | null = null;
      for (const file of files) {
        latest = await api.uploadDict(file);
      }
      if (latest) {
        onSettingsUpdated(latest);
        onDictionaryChanged?.();
        setNotice(`Đã tải lên ${files.length} file từ điển.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tải lên file từ điển");
    } finally {
      setUploadingDict(false);
      e.target.value = "";
    }
  };

  const handleDeleteDict = async (filename: string) => {
    setDeletingDict(filename);
    setError("");
    setNotice("");
    try {
      const updated = await api.deleteDict(filename);
      onSettingsUpdated(updated);
      onDictionaryChanged?.();
      setNotice(`Đã xóa file từ điển "${filename}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi xóa file từ điển");
    } finally {
      setDeletingDict(null);
    }
  };

  return (
    <div className="space-y-4">
      <AlertBanner variant="error" message={error} onDismiss={() => setError("")} />
      <AlertBanner variant="success" message={notice} onDismiss={() => setNotice("")} />

      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-slate-200">Từ điển Hán-Việt</div>
            <div className="mt-0.5 text-xs text-slate-400">
              Hỗ trợ <code>.txt</code> (<code>chữ=âm</code> / tab) hoặc <code>.csv</code> (
              <code>hanviet.csv</code>). Thay đổi sẽ tự làm mới cột đối chiếu Hán-Việt.
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              ref={dictInputRef}
              type="file"
              accept=".txt,.csv"
              multiple
              onChange={(e) => void handleUploadDicts(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploadingDict}
              onClick={() => dictInputRef.current?.click()}
              className={BTN_SECONDARY}
            >
              {uploadingDict ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileUp className="h-3.5 w-3.5" />
              )}
              {uploadingDict ? "Đang tải..." : "Tải file từ điển"}
            </button>
            <button
              type="button"
              disabled={reloadingDicts}
              onClick={() => void handleReloadDicts()}
              className={BTN_SECONDARY}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reloadingDicts ? "animate-spin" : ""}`} />
              Nạp lại
            </button>
          </div>
        </div>

        {settings?.loaded_dict_files.length ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {settings.loaded_dict_files.map((fname) => (
              <span
                key={fname}
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-800/60 bg-emerald-950/50 px-2 py-0.5 text-xs text-emerald-300"
              >
                <span>{fname}</span>
                <button
                  type="button"
                  disabled={deletingDict === fname}
                  onClick={() => void handleDeleteDict(fname)}
                  aria-label={`Xóa file ${fname}`}
                  title={`Xóa ${fname}`}
                  className="rounded p-0.5 text-emerald-300/80 transition-colors hover:bg-red-950/60 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
                >
                  {deletingDict === fname ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <X className="h-3 w-3" />
                  )}
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-slate-400">
            Chưa có file từ điển nào. Bấm <code>Tải file từ điển</code> để thêm.
          </p>
        )}
      </div>
    </div>
  );
}
