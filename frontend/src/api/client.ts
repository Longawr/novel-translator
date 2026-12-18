import type {
  ActiveJobInfo,
  BatchEvent,
  ChapterDetail,
  ChapterSourceLookupResponse,
  ChapterSummary,
  ChapterTermSuggestResponse,
  ChapterType,
  DuplicateStrategy,
  GlossaryItem,
  HanVietSupplementEntry,
  HanVietSupplementResponse,
  ImportPreviewResponse,
  Project,
  RuntimeSettings,
} from "../types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...init?.headers,
    },
    ...init,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      message = data.detail || message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getSettings: () => request<RuntimeSettings>("/settings"),
  updateSettings: (payload: Record<string, unknown>) =>
    request<RuntimeSettings>("/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  reloadDicts: () => request<RuntimeSettings>("/settings/reload-dicts", { method: "POST" }),
  convertHanViet: (text: string) =>
    request<{ sino_vietnamese: string }>("/settings/hanviet", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  uploadDict: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<RuntimeSettings>("/settings/dicts/upload", {
      method: "POST",
      body: formData,
    });
  },
  deleteDict: (filename: string) =>
    request<RuntimeSettings>(`/settings/dicts/${encodeURIComponent(filename)}`, {
      method: "DELETE",
    }),
  fetchModels: (payload: {
    profile_id?: string;
    provider?: "gemini" | "openai";
    base_url?: string;
    api_key?: string;
  }) =>
    request<{ models: string[] }>("/settings/models", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  testApiConnection: (payload: {
    profile_id?: string;
    provider?: "gemini" | "openai";
    base_url?: string;
    api_key?: string;
    model_name?: string;
  }) =>
    request<{ ok: boolean; message: string }>("/settings/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  verifyAndAddApiKey: (payload: {
    provider: "gemini" | "openai";
    base_url: string;
    api_key: string;
    name?: string;
    is_default?: boolean;
  }) =>
    request<{
      ok: boolean;
      message: string;
      models: string[];
      settings: RuntimeSettings | null;
    }>("/settings/api-keys/verify-and-add", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listProjects: () => request<Project[]>("/projects"),
  createProject: (payload: Partial<Project>) =>
    request<Project>("/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateProject: (id: number, payload: Partial<Project>) =>
    request<Project>(`/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteProject: (id: number) =>
    request<{ status: string }>(`/projects/${id}`, { method: "DELETE" }),

  importNovel: (projectId: number, file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<{ imported_chapters: number }>(`/projects/${projectId}/import`, {
      method: "POST",
      body: formData,
    });
  },
  previewImport: (projectId: number, files: File[], customPattern = "") => {
    const formData = new FormData();
    for (const file of files) {
      formData.append("files", file);
    }
    if (customPattern.trim()) {
      formData.append("custom_pattern", customPattern.trim());
    }
    return request<ImportPreviewResponse>(`/projects/${projectId}/import/preview`, {
      method: "POST",
      body: formData,
    });
  },
  previewImportFromUrls: (
    projectId: number,
    payload: {
      urls: string[];
      custom_pattern?: string;
      content_selector?: string;
    },
  ) =>
    request<ImportPreviewResponse>(`/projects/${projectId}/import/preview-url`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  confirmImport: (
    projectId: number,
    payload: {
      preview_id: string;
      duplicate_strategy: DuplicateStrategy;
      selected_temp_ids: number[];
      insert_at?: number;
      items_override?: Record<
        number,
        {
          title_raw?: string;
          volume_title?: string;
          chapter_type?: ChapterType;
          display_label?: string;
        }
      >;
    },
  ) =>
    request<{
      inserted: number;
      updated: number;
      skipped: number;
      affected_done_after: number;
    }>(`/projects/${projectId}/import/confirm`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteChaptersBatch: (projectId: number, chapterIds: number[]) =>
    request<{ deleted: number }>(`/projects/${projectId}/chapters/delete-batch`, {
      method: "POST",
      body: JSON.stringify({ chapter_ids: chapterIds }),
    }),
  reorderChapters: (projectId: number, orderedIds: number[]) =>
    request<{ reordered: number; affected_done: number }>(
      `/projects/${projectId}/chapters/reorder`,
      {
        method: "POST",
        body: JSON.stringify({ ordered_ids: orderedIds }),
      },
    ),
  mergeChapters: (projectId: number, chapterIds: number[]) =>
    request<{ merged_into_id: number; removed_count: number; status: string }>(
      `/projects/${projectId}/chapters/merge`,
      {
        method: "POST",
        body: JSON.stringify({ chapter_ids: chapterIds }),
      },
    ),
  splitChapter: (
    chapterId: number,
    payload: {
      split_line_index: number;
      new_title_raw?: string;
      use_line_as_title: boolean;
    },
  ) =>
    request<{
      original_chapter_id: number;
      new_chapter_id: number;
      new_chapter_index: number;
      was_done: boolean;
      affected_done_after: number;
    }>(`/chapters/${chapterId}/split`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  downloadExport: async (
    projectId: number,
    format: "txt" | "epub",
    fallbackTitle = "novel",
  ): Promise<void> => {
    const res = await fetch(`/api/projects/${projectId}/export?format=${format}`);
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const data = await res.json();
        message = data.detail || message;
      } catch {
        // ignore parse errors
      }
      throw new Error(message);
    }

    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
    const filename = utf8Match
      ? decodeURIComponent(utf8Match[1])
      : plainMatch
        ? plainMatch[1]
        : `${fallbackTitle}.${format}`;

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },

  listChapters: (projectId: number) =>
    request<ChapterSummary[]>(`/projects/${projectId}/chapters`),
  getChapter: (chapterId: number) =>
    request<ChapterDetail>(`/chapters/${chapterId}`),
  updateChapter: (
    chapterId: number,
    payload: {
      title_raw?: string;
      content_raw?: string;
      volume_title?: string;
      chapter_type?: ChapterType;
      display_label?: string;
      title_translated?: string;
      content_translated?: string;
      summary?: string;
    },
  ) =>
    request<ChapterDetail>(`/chapters/${chapterId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  translateChapter: (chapterId: number, useRollingSummary = true, runPolish?: boolean) =>
    request<{ status: string; error_message?: string; qa_warnings?: string }>(
      `/chapters/${chapterId}/translate`,
      {
        method: "POST",
        body: JSON.stringify({
          use_rolling_summary: useRollingSummary,
          ...(runPolish === undefined ? {} : { run_polish: runPolish }),
        }),
      },
    ),
  lookupChapterSource: (
    chapterId: number,
    payload: {
      selected_text: string;
      trans_paragraph: string;
      raw_context: string;
    },
    signal?: AbortSignal,
  ) =>
    request<ChapterSourceLookupResponse>(`/chapters/${chapterId}/lookup-source`, {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    }),
  suggestChapterTerm: (
    chapterId: number,
    payload: {
      source_term: string;
      selected_translation?: string;
      raw_context?: string;
    },
  ) =>
    request<ChapterTermSuggestResponse>(`/chapters/${chapterId}/suggest-term`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  supplementHanViet: (payload: {
    entries: HanVietSupplementEntry[];
    chapter_id?: number;
    raw_text?: string;
  }) =>
    request<HanVietSupplementResponse>("/settings/hanviet/supplement", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  startBatchTranslate: (
    projectId: number,
    payload: {
      start_index?: number;
      end_index?: number;
      chapter_ids?: number[];
      use_rolling_summary: boolean;
      overwrite_done: boolean;
      run_polish?: boolean;
    },
  ) =>
    request<{ job_id: string; total: number }>(`/projects/${projectId}/translate-batch`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getActiveJob: (projectId: number) =>
    request<ActiveJobInfo | null>(`/projects/${projectId}/active-job`),
  cancelJob: (jobId: string) =>
    request<{ job_id: string; cancelled: boolean; done: boolean }>(`/jobs/${jobId}/cancel`, {
      method: "POST",
    }),

  subscribeJob: (
    jobId: string,
    onEvent: (ev: BatchEvent) => void,
    onError: (err: Event) => void,
  ) => {
    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    es.onmessage = (msg) => {
      const parsed = JSON.parse(msg.data) as BatchEvent;
      onEvent(parsed);
      if (parsed.type === "complete") {
        es.close();
      }
    };
    es.onerror = (err) => {
      onError(err);
      es.close();
    };
    return () => es.close();
  },

  listGlossary: (projectId: number) =>
    request<GlossaryItem[]>(`/projects/${projectId}/glossary`),
  upsertGlossary: (
    projectId: number,
    payload: {
      source_term: string;
      target_term: string;
      category: string;
      aliases?: string;
      note?: string;
      is_verified?: boolean;
    },
  ) =>
    request<GlossaryItem>(`/projects/${projectId}/glossary`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  bulkImportGlossary: (projectId: number, rawLines: string) =>
    request<{ imported: number }>(`/projects/${projectId}/glossary/bulk`, {
      method: "POST",
      body: JSON.stringify({ raw_lines: rawLines }),
    }),
  updateGlossary: (termId: number, payload: Partial<GlossaryItem>) =>
    request<GlossaryItem>(`/glossary/${termId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteGlossary: (termId: number) =>
    request<{ status: string }>(`/glossary/${termId}`, { method: "DELETE" }),

  bootstrapStoryBible: (
    projectId: number,
    payload: { sample_chapters: number; overwrite_style: boolean },
  ) =>
    request<{ style_prompt: string; entities_found: number }>(
      `/projects/${projectId}/bootstrap`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  globalReplace: (projectId: number, payload: { old_text: string; new_text: string }) =>
    request<{ updated_chapters: number }>(`/projects/${projectId}/global-replace`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
