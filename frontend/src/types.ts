export type ProviderType = "gemini" | "openai";

export interface ApiProfile {
  id: string;
  name: string;
  provider: ProviderType;
  base_url: string;
  has_key: boolean;
  key_masked: string;
  is_default: boolean;
}

export interface Project {
  id: number;
  title: string;
  style_prompt: string;
  convert_trad_to_simp: boolean;
  created_at: string;
  chapter_count: number;
  done_count: number;
}

export type ChapterType = "prologue" | "main" | "extra" | "note";
export type DuplicateStrategy = "skip" | "update_raw" | "append";

export interface ChapterSummary {
  id: number;
  project_id: number;
  chapter_index: number;
  title_raw: string;
  title_translated: string;
  status: "pending" | "translating" | "done" | "error";
  error_message: string;
  qa_warnings: string;
  volume_title: string;
  chapter_type: ChapterType;
  display_label: string;
}

export interface ImportPreviewItem {
  temp_id: number;
  title_raw: string;
  volume_title: string;
  chapter_type: ChapterType;
  display_label: string;
  char_count: number;
  snippet: string;
  duplicate_chapter_id: number | null;
  duplicate_chapter_index: number | null;
  duplicate_in_batch_index: number | null;
  duplicate_reason: "content" | "title" | null;
}

export interface ImportPreviewFailedUrl {
  url: string;
  error: string;
}

export interface ImportPreviewResponse {
  preview_id: string;
  total: number;
  duplicate_count: number;
  batch_duplicate_count: number;
  items: ImportPreviewItem[];
  failed_urls?: ImportPreviewFailedUrl[];
}

export interface SinoToken {
  raw: string;
  hv: string;
}

export interface ChapterDetail extends ChapterSummary {
  content_raw: string;
  content_sino_vietnamese: string;
  content_translated: string;
  summary: string;
  sino_lines?: SinoToken[][];
}

export interface ChapterSourceLookupResponse {
  source_phrase: string;
  source_phrase_hv: string;
  source_sentence: string;
  source_sentence_hv: string;
  note: string;
}

export interface MissingHanziSuggestion {
  char: string;
  sino_vietnamese: string;
}

export interface ChapterTermSuggestResponse {
  source_term: string;
  target_term: string;
  category: string;
  aliases: string;
  note: string;
  sino_vietnamese: string;
  current_hanviet: string;
  has_missing_hanviet: boolean;
  missing_chars: MissingHanziSuggestion[];
}

export interface HanVietSupplementEntry {
  source: string;
  reading: string;
}

export interface HanVietSupplementResponse {
  saved_count: number;
  filename: string;
  content_sino_vietnamese: string;
  sino_lines: SinoToken[][];
  settings: RuntimeSettings;
}

export interface GlossaryItem {
  id: number;
  project_id: number;
  source_term: string;
  target_term: string;
  category: string;
  aliases: string;
  note: string;
  is_verified: boolean;
}

export type WorkflowTaskKey = "bootstrap" | "translate" | "repair" | "polish" | "dictionary";

export interface WorkflowStepConfig {
  enabled: boolean;
  provider: ProviderType | "";
  base_url: string;
  profile_id: string;
  model_name: string;
  temperature: number;
}

export type WorkflowConfig = Record<WorkflowTaskKey, WorkflowStepConfig>;

export interface RuntimeSettings {
  max_concurrency: number;
  loaded_dict_files: string[];
  api_profiles: ApiProfile[];
  workflow: WorkflowConfig;
}

export interface BatchEvent {
  type: "progress" | "chapter_done" | "complete";
  chapter_id?: number;
  chapter_index?: number;
  status?: string;
  error_message?: string;
  qa_warnings?: string;
  completed: number;
  total: number;
  cancelled?: boolean;
}

export interface ActiveJobInfo {
  job_id: string;
  total: number;
  completed: number;
  done: boolean;
  cancelled: boolean;
}
