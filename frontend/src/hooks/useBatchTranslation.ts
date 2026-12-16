import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { BatchEvent } from "../types";

export interface BatchProgressState {
  projectId: number;
  jobId: string | null;
  running: boolean;
  cancelling: boolean;
  completed: number;
  total: number;
  message: string;
}

interface UseBatchTranslationOptions {
  selectedProjectId: number | null;
  onChaptersChanged: (projectId: number) => Promise<void>;
}

export function useBatchTranslation({
  selectedProjectId,
  onChaptersChanged,
}: UseBatchTranslationOptions) {
  const [batchProgress, setBatchProgress] = useState<BatchProgressState | null>(null);
  const [batchError, setBatchError] = useState("");
  const sseCleanupRef = useRef<(() => void) | null>(null);

  const stopStream = useCallback(() => {
    sseCleanupRef.current?.();
    sseCleanupRef.current = null;
  }, []);

  useEffect(() => {
    return () => stopStream();
  }, [stopStream]);

  const attachStream = useCallback(
    (projectId: number, jobId: string, initialTotal: number, initialCompleted = 0) => {
      stopStream();
      setBatchProgress({
        projectId,
        jobId,
        running: true,
        cancelling: false,
        completed: initialCompleted,
        total: initialTotal,
        message: `Đang dịch ${initialTotal} chương...`,
      });

      sseCleanupRef.current = api.subscribeJob(
        jobId,
        (ev: BatchEvent) => {
          if (ev.type === "progress") {
            setBatchProgress((prev) => ({
              projectId,
              jobId,
              running: true,
              cancelling: prev?.cancelling ?? false,
              completed: ev.completed,
              total: ev.total,
              message: ev.chapter_index
                ? `Đang dịch chương ${ev.chapter_index}...`
                : `Đang dịch (${ev.completed}/${ev.total})...`,
            }));
          } else if (ev.type === "chapter_done") {
            setBatchProgress((prev) => ({
              projectId,
              jobId,
              running: true,
              cancelling: prev?.cancelling ?? false,
              completed: ev.completed,
              total: ev.total,
              message:
                ev.status === "error"
                  ? `Chương ${ev.chapter_index} lỗi: ${ev.error_message}`
                  : `Hoàn tất chương ${ev.chapter_index}`,
            }));
            void onChaptersChanged(projectId);
          } else if (ev.type === "complete") {
            stopStream();
            setBatchProgress({
              projectId,
              jobId: null,
              running: false,
              cancelling: false,
              completed: ev.completed,
              total: ev.total,
              message: ev.cancelled
                ? `Đã dừng dịch (${ev.completed}/${ev.total} chương hoàn tất).`
                : `Đã xử lý xong ${ev.completed}/${ev.total} chương.`,
            });
            void onChaptersChanged(projectId);
          }
        },
        () => {
          stopStream();
          setBatchProgress((prev) =>
            prev
              ? {
                  ...prev,
                  running: false,
                  cancelling: false,
                  message: "Mất kết nối luồng tiến độ.",
                }
              : null,
          );
        },
      );
    },
    [onChaptersChanged, stopStream],
  );

  // Re-attach to an active backend job when switching to a project or reloading page
  useEffect(() => {
    stopStream();
    setBatchError("");
    if (!selectedProjectId) {
      setBatchProgress(null);
      return;
    }

    let cancelled = false;
    setBatchProgress((prev) => (prev?.projectId === selectedProjectId ? prev : null));

    void api
      .getActiveJob(selectedProjectId)
      .then((job) => {
        if (cancelled || !job || job.done) return;
        attachStream(selectedProjectId, job.job_id, job.total, job.completed);
      })
      .catch(() => {
        // ignore passive active-job check error
      });

    return () => {
      cancelled = true;
    };
  }, [selectedProjectId, attachStream, stopStream]);

  const startBatch = useCallback(
    async (
      projectId: number,
      payload: {
        start_index?: number;
        end_index?: number;
        chapter_ids?: number[];
        use_rolling_summary: boolean;
        overwrite_done: boolean;
        run_polish?: boolean;
      },
    ) => {
      setBatchError("");
      try {
        const res = await api.startBatchTranslate(projectId, payload);
        if (res.total === 0) {
          setBatchProgress({
            projectId,
            jobId: null,
            running: false,
            cancelling: false,
            completed: 0,
            total: 0,
            message: "Không có chương nào phù hợp điều kiện cần dịch.",
          });
          return;
        }
        attachStream(projectId, res.job_id, res.total, 0);
      } catch (err) {
        setBatchError(err instanceof Error ? err.message : "Không thể bắt đầu dịch hàng loạt");
      }
    },
    [attachStream],
  );

  const cancelBatch = useCallback(async () => {
    if (!batchProgress?.jobId || !batchProgress.running) return;
    setBatchError("");
    setBatchProgress((prev) => (prev ? { ...prev, cancelling: true, message: "Đang dừng sau chương hiện tại..." } : null));
    try {
      await api.cancelJob(batchProgress.jobId);
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : "Không thể dừng tiến trình dịch");
      setBatchProgress((prev) => (prev ? { ...prev, cancelling: false } : null));
    }
  }, [batchProgress]);

  const dismissBatchStatus = useCallback(() => {
    if (batchProgress?.running) return;
    setBatchProgress(null);
    setBatchError("");
  }, [batchProgress?.running]);

  return {
    batchProgress:
      batchProgress && batchProgress.projectId === selectedProjectId ? batchProgress : null,
    batchError,
    setBatchError,
    startBatch,
    cancelBatch,
    dismissBatchStatus,
  };
}
