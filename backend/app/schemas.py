from typing import Literal, NotRequired, Optional, TypedDict
from pydantic import BaseModel, Field


ProviderType = Literal["gemini", "openai"]
ChapterStatus = Literal["pending", "translating", "done", "error"]
ChapterType = Literal["prologue", "main", "extra", "note"]
DuplicateStrategy = Literal["skip", "update_raw", "append"]


class MergeChaptersResponse(TypedDict):
    merged_into_id: int
    removed_count: int
    status: Literal["done", "pending"]


class SplitChapterResponse(TypedDict):
    original_chapter_id: int
    new_chapter_id: int | None
    new_chapter_index: int
    was_done: bool
    affected_done_after: int


class TranslateChapterResponse(TypedDict):
    chapter_id: int
    chapter_index: int
    status: Literal["done", "error"]
    qa_warnings: NotRequired[str]
    error_message: NotRequired[str]


class TranslateBatchResponse(TypedDict):
    job_id: str
    total: int


class ActiveJobResponse(TypedDict):
    job_id: str
    total: int
    completed: int
    done: bool
    cancelled: bool


class CancelBatchJobResponse(TypedDict):
    job_id: str
    cancelled: bool
    done: bool


class BootstrapStoryBibleResponse(TypedDict):
    style_prompt: str
    entities_found: int


class ProjectCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    style_prompt: str = ""
    api_profile_id: str = ""
    model_provider: ProviderType = "gemini"
    model_name: str = "gemini-3.5-flash-lite"
    convert_trad_to_simp: bool = True


class ProjectUpdate(BaseModel):
    title: Optional[str] = None
    style_prompt: Optional[str] = None
    api_profile_id: Optional[str] = None
    model_provider: Optional[ProviderType] = None
    model_name: Optional[str] = None
    convert_trad_to_simp: Optional[bool] = None


class ProjectOut(BaseModel):
    id: int
    title: str
    style_prompt: str
    api_profile_id: str = ""
    model_provider: str
    model_name: str
    convert_trad_to_simp: bool
    created_at: str
    chapter_count: int = 0
    done_count: int = 0


class ChapterSummaryOut(BaseModel):
    id: int
    project_id: int
    chapter_index: int
    title_raw: str
    title_translated: str
    status: str
    error_message: str
    qa_warnings: str
    volume_title: str = ""
    chapter_type: str = "main"
    display_label: str = ""


class SinoTokenOut(TypedDict):
    raw: str
    hv: str


def _new_sino_lines() -> list[list[SinoTokenOut]]:
    return []


class ChapterDetailOut(ChapterSummaryOut):
    content_raw: str
    content_sino_vietnamese: str
    content_translated: str
    summary: str
    sino_lines: list[list[SinoTokenOut]] = Field(default_factory=_new_sino_lines)


class ChapterUpdate(BaseModel):
    title_raw: Optional[str] = None
    content_raw: Optional[str] = None
    volume_title: Optional[str] = None
    chapter_type: Optional[ChapterType] = None
    display_label: Optional[str] = None
    title_translated: Optional[str] = None
    content_translated: Optional[str] = None
    summary: Optional[str] = None


class TranslateChapterRequest(BaseModel):
    use_rolling_summary: bool = True
    run_polish: Optional[bool] = None


class BatchTranslateRequest(BaseModel):
    start_index: Optional[int] = Field(default=None, ge=1)
    end_index: Optional[int] = Field(default=None, ge=1)
    chapter_ids: Optional[list[int]] = None
    use_rolling_summary: bool = True
    overwrite_done: bool = False
    run_polish: Optional[bool] = None


class BatchDeleteChaptersRequest(BaseModel):
    chapter_ids: list[int] = Field(..., min_length=1)


class ChapterReorderRequest(BaseModel):
    ordered_ids: list[int] = Field(..., min_length=1)


class ChapterMergeRequest(BaseModel):
    chapter_ids: list[int] = Field(..., min_length=2)


class ChapterSplitRequest(BaseModel):
    split_line_index: int = Field(..., ge=0)
    new_title_raw: Optional[str] = None
    use_line_as_title: bool = True


class ImportItemOverride(BaseModel):
    title_raw: Optional[str] = None
    volume_title: Optional[str] = None
    chapter_type: Optional[ChapterType] = None
    display_label: Optional[str] = None


def _new_import_overrides() -> dict[int, ImportItemOverride]:
    return {}


class ImportConfirmRequest(BaseModel):
    preview_id: str = Field(..., min_length=1)
    duplicate_strategy: DuplicateStrategy = "skip"
    selected_temp_ids: Optional[list[int]] = None
    insert_at: Optional[int] = Field(default=None, ge=1)
    items_override: dict[int, ImportItemOverride] = Field(
        default_factory=_new_import_overrides
    )


class UrlImportPreviewRequest(BaseModel):
    urls: list[str] = Field(..., min_length=1, max_length=50)
    custom_pattern: str = ""
    content_selector: str = ""


class ImportPreviewFailedUrlOut(TypedDict):
    url: str
    error: str


class ImportPreviewItemOut(TypedDict):
    temp_id: int
    title_raw: str
    volume_title: str
    chapter_type: str
    display_label: str
    char_count: int
    snippet: str
    duplicate_chapter_id: int | None
    duplicate_chapter_index: int | None
    duplicate_in_batch_index: int | None
    duplicate_reason: str | None


class ImportPreviewOut(TypedDict):
    preview_id: str
    total: int
    duplicate_count: int
    batch_duplicate_count: int
    items: list[ImportPreviewItemOut]
    failed_urls: list[ImportPreviewFailedUrlOut]


class GlossaryCreate(BaseModel):
    source_term: str = Field(..., min_length=1)
    target_term: str = Field(..., min_length=1)
    category: str = "character"
    aliases: str = ""
    note: str = ""
    is_verified: bool = True


class GlossaryUpdate(BaseModel):
    target_term: Optional[str] = None
    category: Optional[str] = None
    aliases: Optional[str] = None
    note: Optional[str] = None
    is_verified: Optional[bool] = None


class GlossaryOut(BaseModel):
    id: int
    project_id: int
    source_term: str
    target_term: str
    category: str
    aliases: str
    note: str
    is_verified: bool


class GlossaryBulkImport(BaseModel):
    raw_lines: str


class BootstrapRequest(BaseModel):
    sample_chapters: int = Field(default=3, ge=1, le=10)
    overwrite_style: bool = True


class GlobalReplaceRequest(BaseModel):
    old_text: str = Field(..., min_length=1)
    new_text: str = Field(..., min_length=1)


class ApiProfileIn(BaseModel):
    id: str = Field(..., min_length=1, max_length=100)
    name: str = Field(..., min_length=1, max_length=120)
    provider: ProviderType
    base_url: str = ""
    api_key: Optional[str] = None
    clear_key: bool = False
    is_default: bool = False


class WorkflowStepConfig(BaseModel):
    enabled: bool = True
    provider: Literal["", "gemini", "openai"] = ""
    base_url: str = ""
    profile_id: str = ""
    model_name: str = ""
    temperature: float = Field(default=0.3, ge=0.0, le=1.5)


def _default_dictionary_step() -> WorkflowStepConfig:
    return WorkflowStepConfig(enabled=False, temperature=0.1)


class WorkflowConfig(BaseModel):
    bootstrap: WorkflowStepConfig = Field(
        default_factory=lambda: WorkflowStepConfig(enabled=True, temperature=0.2)
    )
    translate: WorkflowStepConfig = Field(
        default_factory=lambda: WorkflowStepConfig(enabled=True, temperature=0.3)
    )
    repair: WorkflowStepConfig = Field(
        default_factory=lambda: WorkflowStepConfig(enabled=True, temperature=0.1)
    )
    polish: WorkflowStepConfig = Field(
        default_factory=lambda: WorkflowStepConfig(enabled=False, temperature=0.3)
    )
    dictionary: WorkflowStepConfig = Field(
        default_factory=_default_dictionary_step
    )


class SettingsUpdate(BaseModel):
    max_concurrency: Optional[int] = Field(default=None, ge=1, le=10)
    api_profiles: Optional[list[ApiProfileIn]] = None
    workflow: Optional[WorkflowConfig] = None


class ApiModelsRequest(BaseModel):
    profile_id: Optional[str] = None
    provider: Optional[ProviderType] = None
    base_url: str = ""
    api_key: str = ""


class ApiTestRequest(ApiModelsRequest):
    model_name: Optional[str] = None


class ApiKeyVerifyAddRequest(BaseModel):
    provider: ProviderType
    base_url: str = ""
    api_key: str = ""
    name: str = ""
    is_default: bool = False


class HanVietConvertRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=200)


class HanVietSupplementEntry(BaseModel):
    source: str = Field(..., min_length=1, max_length=80)
    reading: str = Field(..., min_length=1, max_length=200)


class HanVietSupplementRequest(BaseModel):
    entries: list[HanVietSupplementEntry] = Field(..., min_length=1, max_length=50)
    chapter_id: Optional[int] = None
    raw_text: Optional[str] = Field(default=None, max_length=150000)


class MissingHanziSuggestion(TypedDict):
    char: str
    sino_vietnamese: str


class ChapterTermSuggestRequest(BaseModel):
    source_term: str = Field(..., min_length=1, max_length=400)
    selected_translation: str = Field(default="", max_length=300)
    raw_context: str = Field(default="", max_length=8000)


class ChapterTermSuggestResponse(TypedDict):
    source_term: str
    target_term: str
    category: str
    aliases: str
    note: str
    sino_vietnamese: str
    current_hanviet: str
    has_missing_hanviet: bool
    missing_chars: list[MissingHanziSuggestion]


class ChapterSourceLookupRequest(BaseModel):
    selected_text: str = Field(..., min_length=1, max_length=500)
    trans_paragraph: str = Field(default="", max_length=8000)
    raw_context: str = Field(default="", max_length=8000)


class ChapterSourceLookupResponse(TypedDict):
    source_phrase: str
    source_phrase_hv: str
    source_sentence: str
    source_sentence_hv: str
    note: str
