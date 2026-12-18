import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookPlus,
  BookText,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Edit3,
  FileText,
  Languages,
  Loader2,
  Replace,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type {
  ChapterDetail,
  ChapterSourceLookupResponse,
  ChapterSummary,
  ChapterType,
  GlossaryItem,
  HanVietSupplementEntry,
  MissingHanziSuggestion,
  SinoToken,
} from "../types";
import {
  CHAPTER_TYPE_META,
  CHAPTER_TYPE_ORDER,
  resolveDisplayLabelForType,
} from "../utils/chapterType";
import { AlertBanner } from "./ui/AlertBanner";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { BTN_PRIMARY, BTN_SECONDARY, BTN_SUCCESS, INPUT_CLASS } from "./ui/styles";

interface Props {
  projectId: number;
  chapterId: number;
  chapters: ChapterSummary[];
  dictVersion?: number;
  onSelectChapter: (id: number) => void;
  onBackToList: () => void;
  onChapterUpdated: () => Promise<void>;
  onOpenDictSettings: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

type ViewMode = "trans" | "source";
type QuickPopupTab = "name" | "hanviet";

interface TextBlock {
  text: string;
  start: number;
  end: number;
}

interface RawPair {
  raw: string;
  sino: string;
}

interface DisplayLine extends RawPair {
  paraStart: number;
  paraEnd: number;
}

type HoldLevelKind = "word" | "phrase" | "clause" | "sentence";

interface HoldLevelSpan {
  kind: HoldLevelKind;
  label: string;
  start: number;
  end: number;
  text: string;
}

interface HoldSelectionState {
  paraIdx: number;
  start: number;
  end: number;
  label: string;
  nextLabel: string | null;
  x: number;
  y: number;
}

interface TransLookupState {
  cacheKey: string;
  selectedText: string;
  transParagraph: string;
  rawContext: string;
  instantRawSentence: string;
  instantSinoSentence: string;
  glossaryMatches: GlossaryItem[];
  loadingAi: boolean;
  aiError: string;
  aiResult: ChapterSourceLookupResponse | null;
}

function splitTextBlocks(text: string): TextBlock[] {
  if (!text) return [];
  const blocks: TextBlock[] = [];
  const lineRe = /[^\r\n]+/g;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(text)) !== null) {
    const trimmed = m[0].trimEnd();
    if (trimmed.trim().length > 0) {
      blocks.push({
        text: trimmed,
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }
  return blocks;
}

function buildAlignedRawPairs(rawText: string, sinoText: string): RawPair[] {
  const rawLines = rawText.replace(/\r\n/g, "\n").split("\n");
  const sinoLines = (sinoText || "").replace(/\r\n/g, "\n").split("\n");
  const rows: RawPair[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i].trimEnd();
    if (!rawLine.trim()) continue;
    rows.push({
      raw: rawLine,
      sino: (sinoLines[i] ?? "").trimEnd(),
    });
  }
  return rows;
}

function splitSentencesWithOffsets(text: string, isChinese: boolean): TextBlock[] {
  if (!text.trim()) return [];
  const re = isChinese
    ? /[^。！？!?…\n]+(?:[。！？!?…]+[”」』）"')\]]*)?/g
    : /[^.!?…\n]+(?:[.!?…]+["”»)\]]*)?/g;
  const out: TextBlock[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const trimmed = m[0].trim();
    if (trimmed) {
      out.push({
        text: trimmed,
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }
  return out.length > 0 ? out : [{ text: text.trim(), start: 0, end: text.length }];
}

const CN_PUNCT_MAP: Record<string, string> = {
  "，": ",",
  "。": ".",
  "、": ",",
  "：": ":",
  "；": ";",
  "！": "!",
  "？": "?",
  "（": "(",
  "）": ")",
  "【": "[",
  "】": "]",
  "「": '"',
  "」": '"',
  "『": '"',
  "』": '"',
  "“": '"',
  "”": '"',
  "‘": "'",
  "’": "'",
  "《": "«",
  "》": "»",
  "〈": "«",
  "〉": "»",
  "\u3000": " ",
};
const CLOSING_PUNCT = new Set([",", ".", ":", ";", "!", "?", ")", "]", "»"]);
const OPENING_PUNCT = new Set(["(", "[", "«"]);

function formatHvChunk(chunk: SinoToken[]): string {
  const out: string[] = [];
  let quoteOpen = true;
  for (const tok of chunk) {
    if (tok.hv) {
      const prev = out[out.length - 1] ?? "";
      if (prev && !/[ \t(\[«"']$/.test(prev)) {
        out.push(" ");
      }
      out.push(tok.hv);
      continue;
    }
    const normalized = tok.raw
      .replace(/……/g, "...")
      .replace(/——/g, " — ")
      .replace(/…/g, "...");
    for (const rawCh of normalized) {
      const ch = CN_PUNCT_MAP[rawCh] ?? rawCh;
      if (ch === " " || ch === "\t") {
        const prev = out[out.length - 1] ?? "";
        if (prev && prev !== " " && prev !== "\t") out.push(" ");
      } else if (ch === '"') {
        if (quoteOpen) {
          const prev = out[out.length - 1] ?? "";
          if (prev && !/[ \t(\[«]$/.test(prev)) out.push(" ");
          out.push('"');
        } else {
          while (out.length > 0 && out[out.length - 1] === " ") out.pop();
          out.push('"');
        }
        quoteOpen = !quoteOpen;
      } else if (CLOSING_PUNCT.has(ch)) {
        while (out.length > 0 && out[out.length - 1] === " ") out.pop();
        out.push(ch);
      } else if (OPENING_PUNCT.has(ch)) {
        const prev = out[out.length - 1] ?? "";
        if (prev && !/[ \t(\[«"]$/.test(prev)) out.push(" ");
        out.push(ch);
      } else {
        const prev = out[out.length - 1] ?? "";
        if (!["'", "-", "—"].includes(ch) && [",", ".", ":", ";", "!", "?", "»", ")", "]"].includes(prev)) {
          out.push(" ");
        }
        out.push(ch);
      }
    }
  }
  return out
    .join("")
    .trim()
    .replace(/([,;:!?]|\.(?!\.))([^\s"'”’)\]».,;:!?])/g, "$1 $2");
}

function splitTokenParagraphIntoLines(tokens: SinoToken[]): DisplayLine[] {
  const lines: DisplayLine[] = [];
  let chunk: SinoToken[] = [];
  let charCount = 0;
  let chunkStart = 0;

  const flush = () => {
    if (chunk.length === 0) return;
    const rawCombined = chunk.map((t) => t.raw).join("");
    const leadingTrim = rawCombined.length - rawCombined.trimStart().length;
    const raw = rawCombined.trim();
    if (raw) {
      const paraStart = chunkStart + leadingTrim;
      lines.push({
        raw,
        sino: formatHvChunk(chunk),
        paraStart,
        paraEnd: paraStart + raw.length,
      });
    }
    chunkStart += rawCombined.length;
    chunk = [];
    charCount = 0;
  };

  for (const tok of tokens) {
    chunk.push(tok);
    charCount += tok.raw.length;
    if (!tok.hv) {
      if (/[。！？!?；;]/.test(tok.raw)) {
        flush();
      } else if (charCount >= 26 && /[，、：]/.test(tok.raw)) {
        flush();
      }
    } else if (charCount >= 40) {
      flush();
    }
  }
  flush();
  return lines;
}

function highlightSubstring(text: string, needle: string): { before: string; hit: string; after: string } | null {
  const clean = needle.trim();
  if (!clean) return null;
  const idx = text.indexOf(clean);
  if (idx < 0) return null;
  return {
    before: text.slice(0, idx),
    hit: clean,
    after: text.slice(idx + clean.length),
  };
}

function renderHighlightedTerm(text: string, needle: string) {
  const clean = needle.trim();
  if (!clean || !text.includes(clean)) return text;
  const parts = text.split(clean);
  return parts.map((part, idx) => (
    <span key={idx}>
      {part}
      {idx < parts.length - 1 && (
        <mark className="rounded bg-amber-500/35 px-0.5 text-amber-100 ring-1 ring-amber-400/50">
          {clean}
        </mark>
      )}
    </span>
  ));
}

function renderSourceRawText(
  text: string,
  paraIdx: number,
  lineStart: number,
  lineEnd: number,
  holdSelection: HoldSelectionState | null,
  activeSpan: { paraIdx: number; start: number; end: number } | null,
  activeTerm: string,
) {
  if (holdSelection && holdSelection.paraIdx === paraIdx) {
    const overlapStart = Math.max(lineStart, holdSelection.start);
    const overlapEnd = Math.min(lineEnd, holdSelection.end);
    if (overlapStart < overlapEnd) {
      const relStart = overlapStart - lineStart;
      const relEnd = overlapEnd - lineStart;
      return (
        <>
          {text.slice(0, relStart)}
          <mark
            data-hold-mark="1"
            className="rounded bg-sky-500/35 px-0.5 text-white ring-1 ring-sky-400"
          >
            {text.slice(relStart, relEnd)}
          </mark>
          {text.slice(relEnd)}
        </>
      );
    }
  }
  if (activeSpan && activeSpan.paraIdx === paraIdx) {
    const overlapStart = Math.max(lineStart, activeSpan.start);
    const overlapEnd = Math.min(lineEnd, activeSpan.end);
    if (overlapStart < overlapEnd) {
      const relStart = overlapStart - lineStart;
      const relEnd = overlapEnd - lineStart;
      return (
        <>
          {text.slice(0, relStart)}
          <mark className="rounded bg-amber-500/35 px-0.5 text-amber-100 ring-1 ring-amber-400/50">
            {text.slice(relStart, relEnd)}
          </mark>
          {text.slice(relEnd)}
        </>
      );
    }
  }
  return activeTerm ? renderHighlightedTerm(text, activeTerm) : text;
}

const HANZI_CH_RE = /[\u4e00-\u9fff]/;
const CLAUSE_SEP_RE = /[，,、：:；;。！？!?…—\n\r“”"「」『』（）()【】[\]《》«»]/;
const SENTENCE_SEP_RE = /[。！？!?\n\r]/;
const TRIM_EDGE_PUNCT_RE = /^[\s，,、：:；;。！？!?…—]+|[\s，,、：:；;。！？!?…—]+$/g;

interface ZhWordSegment {
  segment: string;
  index: number;
}

interface ZhSegmenterLike {
  segment(input: string): Iterable<ZhWordSegment>;
}

let cachedZhSegmenter: ZhSegmenterLike | null | undefined;

function getZhWordSegmenter(): ZhSegmenterLike | null {
  if (cachedZhSegmenter !== undefined) return cachedZhSegmenter;
  const intlAny = Intl as unknown as {
    Segmenter?: new (
      locale: string,
      options: { granularity: "word" },
    ) => ZhSegmenterLike;
  };
  cachedZhSegmenter =
    typeof intlAny.Segmenter === "function"
      ? new intlAny.Segmenter("zh-CN", { granularity: "word" })
      : null;
  return cachedZhSegmenter;
}

function getCharOffsetInElement(container: HTMLElement, clientX: number, clientY: number): number | null {
  const range = document.caretRangeFromPoint?.(clientX, clientY);
  if (!range || !container.contains(range.startContainer)) return null;
  if (range.startContainer === container) {
    return range.startOffset;
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node === range.startContainer) {
      return offset + range.startOffset;
    }
    offset += node.textContent?.length ?? 0;
  }
  return null;
}

function trimSpanEdges(paragraph: string, rawStart: number, rawEnd: number): [number, number] | null {
  const raw = paragraph.slice(rawStart, rawEnd);
  const leading = raw.match(/^[\s，,、：:；;。！？!?…—]+/)?.[0].length ?? 0;
  const trailing = raw.match(/[\s，,、：:；;。！？!?…—]+$/)?.[0].length ?? 0;
  const start = rawStart + leading;
  const end = rawEnd - trailing;
  if (start >= end) return null;
  const slice = paragraph.slice(start, end);
  if (!HANZI_CH_RE.test(slice)) return null;
  return [start, end];
}

function computeProgressiveHoldLevels(
  paragraphText: string,
  rawOffset: number,
  glossary: GlossaryItem[],
  tokens?: SinoToken[],
): HoldLevelSpan[] {
  if (!paragraphText) return [];
  let idx = Math.min(Math.max(0, rawOffset), paragraphText.length - 1);
  if (!HANZI_CH_RE.test(paragraphText[idx] ?? "")) {
    if (idx > 0 && HANZI_CH_RE.test(paragraphText[idx - 1] ?? "")) {
      idx -= 1;
    } else {
      return [];
    }
  }

  // 1. Word span: Glossary > multi-char dictionary token > Intl.Segmenter > single Hanzi
  let wStart = idx;
  let wEnd = idx + 1;

  for (const item of glossary) {
    const terms = [
      item.source_term.trim(),
      ...item.aliases.split(/[,，;；]+/).map((a) => a.trim()),
    ].filter(Boolean);
    for (const term of terms) {
      let from = 0;
      while (from <= idx) {
        const hit = paragraphText.indexOf(term, from);
        if (hit < 0 || hit > idx) break;
        const hitEnd = hit + term.length;
        if (hit <= idx && idx < hitEnd && hitEnd - hit > wEnd - wStart) {
          wStart = hit;
          wEnd = hitEnd;
        }
        from = hit + 1;
      }
    }
  }

  if (wEnd - wStart <= 1 && tokens && tokens.length > 0) {
    let cursor = 0;
    for (const tok of tokens) {
      const tokEnd = cursor + tok.raw.length;
      if (cursor <= idx && idx < tokEnd && tok.raw.length > 1 && HANZI_CH_RE.test(tok.raw)) {
        wStart = cursor;
        wEnd = tokEnd;
        break;
      }
      cursor = tokEnd;
    }
  }

  if (wEnd - wStart <= 1) {
    const segmenter = getZhWordSegmenter();
    if (segmenter) {
      for (const seg of segmenter.segment(paragraphText)) {
        const segEnd = seg.index + seg.segment.length;
        if (seg.index <= idx && idx < segEnd && HANZI_CH_RE.test(seg.segment)) {
          wStart = seg.index;
          wEnd = segEnd;
          break;
        }
        if (seg.index > idx) break;
      }
    }
  }

  // 2. Clause (bounded by punctuation)
  let cStart = idx;
  while (cStart > 0 && !CLAUSE_SEP_RE.test(paragraphText[cStart - 1])) {
    cStart -= 1;
  }
  let cEnd = idx + 1;
  while (cEnd < paragraphText.length && !CLAUSE_SEP_RE.test(paragraphText[cEnd])) {
    cEnd += 1;
  }

  // 3. Phrase (short 2-3 word group around word within clause)
  let pStart = wStart;
  let pEnd = wEnd;
  const segmenter = getZhWordSegmenter();
  if (segmenter) {
    const clauseSlice = paragraphText.slice(cStart, cEnd);
    const segs = Array.from(segmenter.segment(clauseSlice))
      .map((s) => ({ start: cStart + s.index, end: cStart + s.index + s.segment.length }))
      .filter((s) => HANZI_CH_RE.test(paragraphText.slice(s.start, s.end)));
    let leftIdx = segs.findIndex((s) => s.end > wStart);
    if (leftIdx < 0) leftIdx = 0;
    let rightIdx = leftIdx;
    while (rightIdx + 1 < segs.length && segs[rightIdx].end < wEnd) {
      rightIdx += 1;
    }
    let expandRight = true;
    while (pEnd - pStart < 10 && (leftIdx > 0 || rightIdx + 1 < segs.length)) {
      const wordsPicked = rightIdx - leftIdx + 1;
      if (wordsPicked >= 3 && pEnd - pStart > wEnd - wStart) break;
      if (expandRight && rightIdx + 1 < segs.length) {
        rightIdx += 1;
        pEnd = segs[rightIdx].end;
      } else if (leftIdx > 0) {
        leftIdx -= 1;
        pStart = segs[leftIdx].start;
      } else if (rightIdx + 1 < segs.length) {
        rightIdx += 1;
        pEnd = segs[rightIdx].end;
      } else {
        break;
      }
      expandRight = !expandRight;
    }
  } else {
    pStart = Math.max(cStart, wStart - 2);
    pEnd = Math.min(cEnd, wEnd + 2);
  }

  // 4. Sentence (bounded by sentence-ending punctuation)
  let sStart = idx;
  while (sStart > 0 && !SENTENCE_SEP_RE.test(paragraphText[sStart - 1])) {
    sStart -= 1;
  }
  let sEnd = idx + 1;
  while (sEnd < paragraphText.length && !SENTENCE_SEP_RE.test(paragraphText[sEnd])) {
    sEnd += 1;
  }

  const candidates: Array<{ kind: HoldLevelKind; label: string; rawStart: number; rawEnd: number }> = [
    { kind: "word", label: "Từ", rawStart: wStart, rawEnd: wEnd },
    { kind: "phrase", label: "Cụm từ", rawStart: pStart, rawEnd: pEnd },
    { kind: "clause", label: "Mệnh đề", rawStart: cStart, rawEnd: cEnd },
    { kind: "sentence", label: "Câu", rawStart: sStart, rawEnd: sEnd },
  ];

  const levels: HoldLevelSpan[] = [];
  for (const cand of candidates) {
    const trimmed = trimSpanEdges(paragraphText, cand.rawStart, cand.rawEnd);
    if (!trimmed) continue;
    const [start, end] = trimmed;
    const prev = levels[levels.length - 1];
    if (prev && prev.start === start && prev.end === end) continue;
    const text = paragraphText.slice(start, end).replace(TRIM_EDGE_PUNCT_RE, "");
    if (!text) continue;
    levels.push({ kind: cand.kind, label: cand.label, start, end, text });
  }
  return levels;
}

function extractSurroundingRawContext(rawText: string, term: string, maxChars = 2500): string {
  const cleanTerm = term.trim();
  if (!rawText || !cleanTerm) return rawText.slice(0, maxChars);
  const paras = rawText
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const hitIdx = paras.findIndex((p) => p.includes(cleanTerm));
  if (hitIdx === -1) return rawText.slice(0, maxChars);
  const start = Math.max(0, hitIdx - 1);
  const end = Math.min(paras.length, hitIdx + 2);
  return paras.slice(start, end).join("\n\n").slice(0, maxChars);
}

export function EditorView({
  projectId,
  chapterId,
  chapters,
  dictVersion = 0,
  onSelectChapter,
  onBackToList,
  onChapterUpdated,
  onOpenDictSettings,
  onDirtyChange,
}: Props) {
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);
  const [glossary, setGlossary] = useState<GlossaryItem[]>([]);
  const [titleRaw, setTitleRaw] = useState("");
  const [contentRaw, setContentRaw] = useState("");
  const [chapterType, setChapterType] = useState<ChapterType>("main");
  const [displayLabel, setDisplayLabel] = useState("");
  const [titleTrans, setTitleTrans] = useState("");
  const [contentTrans, setContentTrans] = useState("");
  const [summary, setSummary] = useState("");

  const [viewMode, setViewMode] = useState<ViewMode>("trans");
  const [editingRaw, setEditingRaw] = useState(false);
  const [showSinoVietnamese, setShowSinoVietnamese] = useState(true);
  const [useRollingSummary, setUseRollingSummary] = useState(true);
  const [fontSizePx, setFontSizePx] = useState<number>(14);
  const [showSummaryBar, setShowSummaryBar] = useState(false);
  const [autoLookupSource, setAutoLookupSource] = useState(true);
  const [lookupState, setLookupState] = useState<TransLookupState | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  // Quick add / edit glossary & AI dictionary supplement
  const [quickPopupOpen, setQuickPopupOpen] = useState(false);
  const [quickTab, setQuickTab] = useState<QuickPopupTab>("name");
  const [selectedSource, setSelectedSource] = useState("");
  const [quickEditingTerm, setQuickEditingTerm] = useState<GlossaryItem | null>(null);
  const [quickTarget, setQuickTarget] = useState("");
  const [quickCategory, setQuickCategory] = useState("character");
  const [quickAliases, setQuickAliases] = useState("");
  const [quickNote, setQuickNote] = useState("");
  const [quickHanViet, setQuickHanViet] = useState("");
  const [quickHvPreview, setQuickHvPreview] = useState("");
  const [quickContext, setQuickContext] = useState("");
  const [quickSelectedTrans, setQuickSelectedTrans] = useState("");
  const [quickMissingHanzi, setQuickMissingHanzi] = useState<MissingHanziSuggestion[]>([]);
  const [quickHasMissingHv, setQuickHasMissingHv] = useState(false);
  const [suggestingHanViet, setSuggestingHanViet] = useState(false);
  const [aiSuggestingTerm, setAiSuggestingTerm] = useState(false);
  const [quickAiReady, setQuickAiReady] = useState(false);
  const [savingHanViet, setSavingHanViet] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [deletingGlossary, setDeletingGlossary] = useState(false);
  const [quickModalError, setQuickModalError] = useState("");
  const [quickModalNotice, setQuickModalNotice] = useState("");
  const [copiedSource, setCopiedSource] = useState(false);
  const [holdSelection, setHoldSelection] = useState<HoldSelectionState | null>(null);
  const [quickScopeLevels, setQuickScopeLevels] = useState<HoldLevelSpan[]>([]);
  const [quickScopeParaIdx, setQuickScopeParaIdx] = useState<number | null>(null);
  const [quickScopeActiveIdx, setQuickScopeActiveIdx] = useState(-1);
  const [popupAnchor, setPopupAnchor] = useState<{
    left: number;
    top: number;
    bottom: number;
  } | null>(null);

  // Find & Replace inside current chapter
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findCursor, setFindCursor] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);

  // Refs for text containers & lookup cancellation/cache
  const rawRef = useRef<HTMLDivElement>(null);
  const rawTextareaRef = useRef<HTMLTextAreaElement>(null);
  const transRef = useRef<HTMLTextAreaElement>(null);
  const quickTargetDirtyRef = useRef(false);
  const quickHvTimerRef = useRef<number | null>(null);
  const quickConvertSeqRef = useRef(0);
  const quickPopupRef = useRef<HTMLFormElement>(null);
  const holdTimersRef = useRef<number[]>([]);
  const holdPendingRef = useRef<{
    startX: number;
    startY: number;
    paraIdx: number;
    levels: HoldLevelSpan[];
    activeIdx: number;
    activated: boolean;
  } | null>(null);
  const lookupCacheRef = useRef<Map<string, ChapterSourceLookupResponse>>(new Map());
  const lookupTimerRef = useRef<number | null>(null);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const lookupSeqRef = useRef(0);

  useEffect(() => {
    if (!statusMsg) return;
    const t = window.setTimeout(() => setStatusMsg(""), 3500);
    return () => window.clearTimeout(t);
  }, [statusMsg]);

  const isDirty = Boolean(
    chapter &&
      (titleRaw !== chapter.title_raw ||
        contentRaw !== chapter.content_raw ||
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

  const findMatches = useMemo(() => {
    if (!findQuery) return [] as { start: number; end: number }[];
    const lowerText = contentTrans.toLowerCase();
    const lowerQuery = findQuery.toLowerCase();
    const matches: { start: number; end: number }[] = [];
    let pos = 0;
    while (pos <= lowerText.length - lowerQuery.length) {
      const idx = lowerText.indexOf(lowerQuery, pos);
      if (idx === -1) break;
      matches.push({ start: idx, end: idx + findQuery.length });
      pos = idx + Math.max(1, findQuery.length);
    }
    return matches;
  }, [contentTrans, findQuery]);

  const loadGlossary = useCallback(async () => {
    try {
      const items = await api.listGlossary(projectId);
      setGlossary(items);
    } catch {
      // keep existing glossary list on passive load failure
    }
  }, [projectId]);

  useEffect(() => {
    void loadGlossary();
  }, [loadGlossary]);

  const rawPairs = useMemo(
    () =>
      chapter
        ? buildAlignedRawPairs(
            contentRaw,
            contentRaw === chapter.content_raw ? chapter.content_sino_vietnamese : "",
          )
        : [],
    [chapter, contentRaw],
  );

  const sourceLineGroups = useMemo(() => {
    if (
      !chapter?.sino_lines ||
      chapter.sino_lines.length === 0 ||
      contentRaw !== chapter.content_raw
    ) {
      return [];
    }
    return chapter.sino_lines.map((tokens) => splitTokenParagraphIntoLines(tokens));
  }, [chapter, contentRaw]);

  const cancelPendingLookup = useCallback(() => {
    if (lookupTimerRef.current !== null) {
      window.clearTimeout(lookupTimerRef.current);
      lookupTimerRef.current = null;
    }
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;
  }, []);

  useEffect(() => {
    return () => cancelPendingLookup();
  }, [cancelPendingLookup]);

  const applyLoadedChapter = useCallback((data: ChapterDetail) => {
    cancelPendingLookup();
    lookupCacheRef.current.clear();
    setLookupState(null);
    setQuickPopupOpen(false);
    setQuickScopeLevels([]);
    setQuickScopeParaIdx(null);
    setQuickScopeActiveIdx(-1);
    setPopupAnchor(null);
    setSelectedSource("");
    setQuickEditingTerm(null);
    setChapter(data);
    setTitleRaw(data.title_raw);
    setContentRaw(data.content_raw);
    setChapterType(data.chapter_type);
    setDisplayLabel(data.display_label);
    setTitleTrans(data.title_translated);
    setContentTrans(data.content_translated);
    setSummary(data.summary);
  }, [cancelPendingLookup]);

  const loadChapter = useCallback(
    async (id: number) => {
      setLoading(true);
      setError("");
      setStatusMsg("");
      try {
        const data = await api.getChapter(id);
        applyLoadedChapter(data);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Lỗi tải chương");
      } finally {
        setLoading(false);
      }
    },
    [applyLoadedChapter],
  );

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
          prev
            ? {
                ...prev,
                content_sino_vietnamese: fresh.content_sino_vietnamese,
                sino_lines: fresh.sino_lines,
              }
            : fresh,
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

  const jumpToRange = useCallback(
    (start: number, end: number) => {
      const focusSelection = () => {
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

      if (viewMode !== "trans") {
        setViewMode("trans");
        window.setTimeout(focusSelection, 0);
        return;
      }
      focusSelection();
    },
    [contentTrans, viewMode],
  );

  const handleSave = useCallback(async () => {
    if (!chapter || saving) return;
    setSaving(true);
    setError("");
    try {
      const updated = await api.updateChapter(chapter.id, {
        title_raw: titleRaw,
        content_raw: contentRaw,
        chapter_type: chapterType,
        display_label: displayLabel,
        title_translated: titleTrans,
        content_translated: contentTrans,
        summary,
      });
      applyLoadedChapter(updated);
      setStatusMsg("Đã lưu thay đổi.");
      await onChapterUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi lưu chương");
    } finally {
      setSaving(false);
    }
  }, [
    applyLoadedChapter,
    chapter,
    chapterType,
    contentRaw,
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
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "h")) {
        e.preventDefault();
        setFindOpen(true);
        window.setTimeout(() => findInputRef.current?.focus(), 0);
      } else if (e.key === "Escape") {
        if (findOpen) setFindOpen(false);
        else if (selectedSource) {
          setSelectedSource("");
          setQuickEditingTerm(null);
        } else if (lookupState) {
          cancelPendingLookup();
          setLookupState(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancelPendingLookup, findOpen, handleSave, lookupState, selectedSource]);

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
      if (titleRaw !== chapter.title_raw || contentRaw !== chapter.content_raw) {
        await api.updateChapter(chapter.id, {
          title_raw: titleRaw,
          content_raw: contentRaw,
        });
      }
      const res = await api.translateChapter(chapter.id, useRollingSummary);
      if (res.status === "error") {
        setError(res.error_message || "Dịch thất bại");
        setStatusMsg("");
      } else {
        setStatusMsg("Đã dịch xong.");
      }
      await loadChapter(chapter.id);
      await loadGlossary();
      await onChapterUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi gọi API dịch");
      setStatusMsg("");
    } finally {
      setTranslating(false);
    }
  };

  const runAiSourceLookup = useCallback(
    async (
      targetChapterId: number,
      cacheKey: string,
      selectedText: string,
      transParagraph: string,
      rawContext: string,
    ) => {
      cancelPendingLookup();
      const seq = lookupSeqRef.current + 1;
      lookupSeqRef.current = seq;
      const controller = new AbortController();
      lookupAbortRef.current = controller;

      setLookupState((prev) =>
        prev
          ? { ...prev, loadingAi: true, aiError: "" }
          : null,
      );

      try {
        const res = await api.lookupChapterSource(
          targetChapterId,
          {
            selected_text: selectedText,
            trans_paragraph: transParagraph,
            raw_context: rawContext,
          },
          controller.signal,
        );
        if (lookupSeqRef.current !== seq || controller.signal.aborted) return;
        lookupCacheRef.current.set(cacheKey, res);
        setLookupState((prev) =>
          prev && prev.selectedText === selectedText
            ? { ...prev, loadingAi: false, aiError: "", aiResult: res }
            : prev,
        );
      } catch (err) {
        if (controller.signal.aborted || lookupSeqRef.current !== seq) return;
        setLookupState((prev) =>
          prev && prev.selectedText === selectedText
            ? {
                ...prev,
                loadingAi: false,
                aiError: err instanceof Error ? err.message : "Không thể tra từ gốc bằng AI.",
              }
            : prev,
        );
      }
    },
    [cancelPendingLookup],
  );

  const handleTransSelection = useCallback(() => {
    const el = transRef.current;
    if (!el || !chapter) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (start === end) return;

    const selectedText = contentTrans.slice(start, end).trim();
    if (!selectedText || selectedText.length > 500) return;

    const transBlocks = splitTextBlocks(contentTrans);
    let paraIdx = transBlocks.findIndex((b) => start >= b.start && start <= b.end);
    if (paraIdx === -1) {
      paraIdx = transBlocks.findIndex((b) => b.end >= start);
    }
    if (paraIdx === -1) {
      paraIdx = Math.max(0, transBlocks.length - 1);
    }

    const transBlock = transBlocks[paraIdx];
    const transParagraph = transBlock?.text ?? contentTrans;

    let mappedRawIdx = paraIdx;
    if (rawPairs.length > 0 && transBlocks.length > 0 && rawPairs.length !== transBlocks.length) {
      mappedRawIdx = Math.min(
        rawPairs.length - 1,
        Math.floor((paraIdx / transBlocks.length) * rawPairs.length),
      );
    } else if (mappedRawIdx >= rawPairs.length) {
      mappedRawIdx = Math.max(0, rawPairs.length - 1);
    }

    const alignedPair = rawPairs[mappedRawIdx];
    const alignedRawPara = alignedPair?.raw ?? "";
    const alignedSinoPara = alignedPair?.sino ?? "";

    let instantRawSentence = alignedRawPara;
    let instantSinoSentence = alignedSinoPara;
    if (transBlock && alignedRawPara) {
      const relOffset = Math.max(0, start - transBlock.start);
      const transSents = splitSentencesWithOffsets(transParagraph, false);
      const sentIdx = transSents.findIndex((s) => relOffset >= s.start && relOffset <= s.end);
      const rawSents = splitSentencesWithOffsets(alignedRawPara, true);
      if (sentIdx >= 0 && rawSents.length === transSents.length && rawSents[sentIdx]) {
        instantRawSentence = rawSents[sentIdx].text;
        const sinoSents = splitSentencesWithOffsets(alignedSinoPara, false);
        if (sinoSents.length === rawSents.length && sinoSents[sentIdx]) {
          instantSinoSentence = sinoSents[sentIdx].text;
        }
      }
    }

    const rawContext =
      rawPairs.length > 0
        ? rawPairs
            .slice(Math.max(0, mappedRawIdx - 1), Math.min(rawPairs.length, mappedRawIdx + 2))
            .map((r) => r.raw)
            .join("\n\n")
        : contentRaw.slice(0, 4000);

    const lowerSel = selectedText.toLowerCase();
    const glossaryMatches =
      selectedText.length >= 2
        ? glossary
            .filter((g) => {
              const tgt = g.target_term.trim().toLowerCase();
              return tgt.length >= 2 && (lowerSel.includes(tgt) || tgt.includes(lowerSel));
            })
            .sort((a, b) => b.target_term.length - a.target_term.length)
            .slice(0, 4)
        : [];

    const cacheKey = `${chapter.id}:${mappedRawIdx}:${selectedText}`;
    const cached = lookupCacheRef.current.get(cacheKey) ?? null;
    const isDirectHanzi = /[\u4e00-\u9fff]/.test(selectedText) && selectedText.length <= 25;

    cancelPendingLookup();
    setLookupState({
      cacheKey,
      selectedText,
      transParagraph,
      rawContext,
      instantRawSentence,
      instantSinoSentence,
      glossaryMatches,
      loadingAi: Boolean(!isDirectHanzi && !cached && autoLookupSource && rawContext.trim()),
      aiError: "",
      aiResult: cached,
    });

    if (!isDirectHanzi && !cached && autoLookupSource && rawContext.trim()) {
      lookupTimerRef.current = window.setTimeout(() => {
        void runAiSourceLookup(chapter.id, cacheKey, selectedText, transParagraph, rawContext);
      }, 350);
    }
  }, [
    autoLookupSource,
    cancelPendingLookup,
    chapter,
    contentRaw,
    contentTrans,
    glossary,
    rawPairs,
    runAiSourceLookup,
  ]);

  const runAiSuggestTerm = useCallback(
    async (source: string, rawCtx: string, selectedTrans: string) => {
      if (!chapter || !source.trim()) return;
      setAiSuggestingTerm(true);
      quickTargetDirtyRef.current = false;
      setQuickModalError("");
      setQuickModalNotice("");
      setCopiedSource(false);
      try {
        const res = await api.suggestChapterTerm(chapter.id, {
          source_term: source.trim(),
          selected_translation: selectedTrans.trim(),
          raw_context: rawCtx.trim(),
        });
        if (res.target_term) setQuickTarget(res.target_term);
        if (res.category) setQuickCategory(res.category);
        setQuickAliases(res.aliases);
        setQuickNote(res.note);
        if (res.sino_vietnamese) {
          setQuickHanViet(res.sino_vietnamese);
          setQuickHvPreview(res.sino_vietnamese);
        }
        setQuickMissingHanzi(res.missing_chars);
        setQuickHasMissingHv(res.has_missing_hanviet);
        setQuickAiReady(true);
      } catch (err) {
        setQuickModalError(err instanceof Error ? err.message : "Lỗi AI bổ sung từ điển");
      } finally {
        setAiSuggestingTerm(false);
      }
    },
    [chapter],
  );

  const applyHanVietPreview = useCallback(
    (hvRaw: string, keepTarget: boolean, autoSwitchToHvTab = false) => {
      const hv = hvRaw.trim();
      const hasMissing = !hv || /[\u4e00-\u9fff]/.test(hv);
      const hasLatin = /[a-zA-ZÀ-ỹ]/.test(hv);
      setQuickHasMissingHv(hasMissing);
      setQuickHvPreview(hv.toLowerCase());
      setQuickHanViet(hasLatin ? hv.toLowerCase() : "");
      if (!keepTarget && !quickTargetDirtyRef.current) {
        setQuickTarget(!hasMissing ? hv : "");
      }
      if (autoSwitchToHvTab && !keepTarget && hasMissing) {
        setQuickTab("hanviet");
      }
    },
    [],
  );

  const openQuickGlossaryForSource = useCallback(
    async (
      source: string,
      existingTerm?: GlossaryItem,
      suggestedTarget?: string,
      rawContextOverride?: string,
      triggerAi = false,
      anchor?: { left: number; top: number; bottom: number } | null,
      scopeMeta?: { paraIdx: number; levels: HoldLevelSpan[]; activeIdx: number } | null,
    ) => {
      const clean = (existingTerm ? existingTerm.source_term : source).trim();
      if (!clean) return;
      const resolvedContext = rawContextOverride?.trim()
        ? rawContextOverride.trim()
        : extractSurroundingRawContext(contentRaw, clean);

      quickTargetDirtyRef.current = false;
      setQuickAiReady(false);
      if (quickHvTimerRef.current !== null) {
        window.clearTimeout(quickHvTimerRef.current);
        quickHvTimerRef.current = null;
      }
      const seq = ++quickConvertSeqRef.current;

      setQuickPopupOpen(true);
      setQuickTab("name");
      setPopupAnchor(anchor ?? null);
      if (scopeMeta && scopeMeta.levels.length > 0) {
        setQuickScopeLevels(scopeMeta.levels);
        setQuickScopeParaIdx(scopeMeta.paraIdx);
        setQuickScopeActiveIdx(scopeMeta.activeIdx);
      } else {
        const hitIdx = resolvedContext.indexOf(clean);
        const derivedLevels =
          hitIdx >= 0 ? computeProgressiveHoldLevels(resolvedContext, hitIdx, glossary) : [];
        const matchedIdx = derivedLevels.findIndex((lvl) => lvl.text === clean);
        setQuickScopeLevels(derivedLevels);
        setQuickScopeParaIdx(null);
        setQuickScopeActiveIdx(matchedIdx);
      }
      setSelectedSource(clean);
      setQuickEditingTerm(existingTerm ?? null);
      setQuickContext(resolvedContext);
      setQuickSelectedTrans(suggestedTarget?.trim() ?? "");
      setQuickMissingHanzi([]);
      setQuickHasMissingHv(false);
      setQuickAliases(existingTerm?.aliases ?? "");
      setQuickNote(existingTerm?.note ?? "");
      setQuickHanViet("");
      setQuickHvPreview("");
      setQuickModalError("");
      setQuickModalNotice("");
      setCopiedSource(false);

      if (existingTerm) {
        setQuickTarget(existingTerm.target_term);
        setQuickCategory(existingTerm.category || "character");
      } else {
        setQuickCategory("character");
        setQuickTarget(suggestedTarget?.trim() ?? "");
      }

      if (triggerAi) {
        await runAiSuggestTerm(clean, resolvedContext, suggestedTarget?.trim() ?? "");
        return;
      }

      setSuggestingHanViet(true);
      try {
        const res = await api.convertHanViet(clean);
        if (quickConvertSeqRef.current !== seq) return;
        applyHanVietPreview(
          res.sino_vietnamese || "",
          Boolean(existingTerm || suggestedTarget?.trim()),
          true,
        );
      } catch {
        // leave empty on suggestion failure
      } finally {
        if (quickConvertSeqRef.current === seq) {
          setSuggestingHanViet(false);
        }
      }
    },
    [applyHanVietPreview, contentRaw, glossary, runAiSuggestTerm],
  );

  const syncQuickMetaForSource = useCallback(
    (nextRaw: string, immediateHv = false) => {
      setSelectedSource(nextRaw);
      setQuickModalError("");
      setQuickModalNotice("");
      setCopiedSource(false);
      const clean = nextRaw.trim();
      if (quickHvTimerRef.current !== null) {
        window.clearTimeout(quickHvTimerRef.current);
        quickHvTimerRef.current = null;
      }
      const seq = ++quickConvertSeqRef.current;
      if (!clean) {
        setQuickEditingTerm(null);
        setQuickHasMissingHv(false);
        setQuickMissingHanzi([]);
        setQuickHvPreview("");
        return;
      }

      setQuickMissingHanzi([]);
      setQuickAiReady(false);
      setQuickContext(extractSurroundingRawContext(contentRaw, clean));
      const matched = glossary.find(
        (g) => g.source_term === clean || g.aliases.split(/[,，;；]+/).some((a) => a.trim() === clean),
      );
      setQuickEditingTerm(matched ?? null);
      if (matched) {
        if (!quickTargetDirtyRef.current) {
          setQuickTarget(matched.target_term);
          setQuickCategory(matched.category || "character");
        }
        setQuickAliases(matched.aliases);
        setQuickNote(matched.note);
      } else {
        setQuickAliases("");
        setQuickNote("");
      }

      const fetchHv = () => {
        void api
          .convertHanViet(clean)
          .then((res) => {
            if (quickConvertSeqRef.current !== seq) return;
            applyHanVietPreview(res.sino_vietnamese || "", Boolean(matched));
          })
          .catch(() => {
            // keep current inputs if suggestion fails
          });
      };

      if (immediateHv) {
        fetchHv();
      } else {
        quickHvTimerRef.current = window.setTimeout(fetchHv, 180);
      }
    },
    [applyHanVietPreview, contentRaw, glossary],
  );

  const handleQuickSourceChange = useCallback(
    (nextRaw: string) => {
      const clean = nextRaw.trim();
      const matchedScopeIdx = quickScopeLevels.findIndex((lvl) => lvl.text === clean);
      setQuickScopeActiveIdx(matchedScopeIdx);
      syncQuickMetaForSource(nextRaw, false);
    },
    [quickScopeLevels, syncQuickMetaForSource],
  );

  const handleSelectQuickScopeLevel = useCallback(
    (lvlIdx: number) => {
      const lvl = quickScopeLevels[lvlIdx];
      if (!lvl) return;
      quickTargetDirtyRef.current = false;
      setQuickScopeActiveIdx(lvlIdx);
      syncQuickMetaForSource(lvl.text, true);
    },
    [quickScopeLevels, syncQuickMetaForSource],
  );

  const closeQuickGlossary = useCallback(() => {
    if (quickHvTimerRef.current !== null) {
      window.clearTimeout(quickHvTimerRef.current);
      quickHvTimerRef.current = null;
    }
    quickConvertSeqRef.current += 1;
    setQuickPopupOpen(false);
    setQuickScopeLevels([]);
    setQuickScopeParaIdx(null);
    setQuickScopeActiveIdx(-1);
    setQuickAiReady(false);
    setSelectedSource("");
    setPopupAnchor(null);
    setQuickEditingTerm(null);
    setQuickTarget("");
    setQuickAliases("");
    setQuickNote("");
    setQuickHanViet("");
    setQuickHvPreview("");
    setQuickContext("");
    setQuickSelectedTrans("");
    setQuickMissingHanzi([]);
    setQuickHasMissingHv(false);
    setQuickModalError("");
    setQuickModalNotice("");
    setCopiedSource(false);
  }, []);

  const clearHoldInteraction = useCallback(() => {
    for (const timerId of holdTimersRef.current) {
      window.clearTimeout(timerId);
    }
    holdTimersRef.current = [];
    holdPendingRef.current = null;
    setHoldSelection(null);
  }, []);

  useEffect(() => {
    if (!quickPopupOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeQuickGlossary();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (quickPopupRef.current && !quickPopupRef.current.contains(e.target as Node)) {
        closeQuickGlossary();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [quickPopupOpen, closeQuickGlossary]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const pending = holdPendingRef.current;
      if (!pending) return;
      const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
      if (!pending.activated) {
        if (dist > 7) {
          clearHoldInteraction();
        }
        return;
      }

      const nextIdx =
        dist < 24
          ? 0
          : Math.min(pending.levels.length - 1, Math.floor((dist - 24) / 42) + 1);
      if (nextIdx !== pending.activeIdx) {
        pending.activeIdx = nextIdx;
        const lvl = pending.levels[nextIdx];
        const nextLevel = pending.levels[nextIdx + 1]?.label ?? null;
        if (lvl) {
          setHoldSelection({
            paraIdx: pending.paraIdx,
            start: lvl.start,
            end: lvl.end,
            label: lvl.label,
            nextLabel: nextLevel,
            x: pending.startX,
            y: pending.startY,
          });
        }
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      const pending = holdPendingRef.current;
      if (!pending) return;
      if (!pending.activated || pending.activeIdx < 0) {
        clearHoldInteraction();
        return;
      }

      const activeIdx = pending.activeIdx;
      const activeLevel = pending.levels[activeIdx];
      const scopeLevels = pending.levels;
      const paraIdx = pending.paraIdx;

      let anchor = {
        left: e.clientX,
        top: Math.max(12, e.clientY - 12),
        bottom: e.clientY + 12,
      };
      const container = rawRef.current;
      if (container) {
        const marks = Array.from(container.querySelectorAll<HTMLElement>("[data-hold-mark='1']"));
        if (marks.length > 0) {
          let minLeft = Infinity;
          let minTop = Infinity;
          let maxRight = -Infinity;
          let maxBottom = -Infinity;
          for (const m of marks) {
            const r = m.getBoundingClientRect();
            minLeft = Math.min(minLeft, r.left);
            minTop = Math.min(minTop, r.top);
            maxRight = Math.max(maxRight, r.right);
            maxBottom = Math.max(maxBottom, r.bottom);
          }
          anchor = {
            left: (minLeft + maxRight) / 2,
            top: minTop,
            bottom: maxBottom,
          };
          const winSel = window.getSelection();
          if (winSel) {
            try {
              const selRange = document.createRange();
              selRange.setStartBefore(marks[0]);
              selRange.setEndAfter(marks[marks.length - 1]);
              winSel.removeAllRanges();
              winSel.addRange(selRange);
            } catch {
              // ignore selection range failure
            }
          }
        }
      }

      clearHoldInteraction();
      if (activeLevel) {
        const existing = glossary.find(
          (g) =>
            g.source_term === activeLevel.text ||
            g.aliases.split(/[,，;；]+/).some((a) => a.trim() === activeLevel.text),
        );
        void openQuickGlossaryForSource(
          activeLevel.text,
          existing,
          undefined,
          rawPairs[paraIdx]?.raw,
          false,
          anchor,
          { paraIdx, levels: scopeLevels, activeIdx },
        );
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [clearHoldInteraction, glossary, openQuickGlossaryForSource, rawPairs]);

  useEffect(() => {
    return () => clearHoldInteraction();
  }, [clearHoldInteraction]);

  const handleRawMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || editingRaw) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const lineEl = target.closest<HTMLElement>("[data-raw-line='1']");
    if (!lineEl) return;

    const paraIdxAttr = lineEl.dataset.paraIdx;
    const lineStartAttr = lineEl.dataset.lineStart;
    if (paraIdxAttr === undefined || lineStartAttr === undefined) return;
    const paraIdx = Number(paraIdxAttr);
    const lineStart = Number(lineStartAttr);
    const paragraphText = rawPairs[paraIdx]?.raw ?? "";
    if (!paragraphText) return;

    const localOffset = getCharOffsetInElement(lineEl, e.clientX, e.clientY);
    if (localOffset === null) return;
    const paraOffset = lineStart + localOffset;
    const tokens = chapter?.sino_lines?.[paraIdx];
    const levels = computeProgressiveHoldLevels(paragraphText, paraOffset, glossary, tokens);
    if (levels.length === 0) return;

    clearHoldInteraction();
    const startX = e.clientX;
    const startY = e.clientY;
    holdPendingRef.current = {
      startX,
      startY,
      paraIdx,
      levels,
      activeIdx: -1,
      activated: false,
    };

    const timerId = window.setTimeout(() => {
      const pending = holdPendingRef.current;
      if (!pending || pending.levels.length === 0) return;
      pending.activated = true;
      pending.activeIdx = 0;
      window.getSelection()?.removeAllRanges();
      const first = pending.levels[0];
      const nextLevel = pending.levels[1]?.label ?? null;
      setHoldSelection({
        paraIdx,
        start: first.start,
        end: first.end,
        label: first.label,
        nextLabel: nextLevel,
        x: startX,
        y: startY,
      });
    }, 340);
    holdTimersRef.current.push(timerId);
  };

  const handleQuickAddGlossary = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSource = selectedSource.trim();
    if (!cleanSource || !quickTarget.trim()) return;
    const nextTarget = quickTarget.trim();
    setSavingName(true);
    setQuickModalError("");
    try {
      await api.upsertGlossary(projectId, {
        source_term: cleanSource,
        target_term: nextTarget,
        category: quickCategory,
        aliases: quickAliases.trim(),
        note: quickNote.trim(),
        is_verified: true,
      });

      await loadGlossary();
      setStatusMsg(`Đã lưu Name: ${cleanSource} → ${nextTarget}`);
      closeQuickGlossary();
    } catch (err) {
      setQuickModalError(err instanceof Error ? err.message : "Lỗi thêm Name");
    } finally {
      setSavingName(false);
    }
  };

  const handleQuickDeleteGlossary = async () => {
    if (!quickEditingTerm) return;
    setDeletingGlossary(true);
    setQuickModalError("");
    try {
      await api.deleteGlossary(quickEditingTerm.id);
      await loadGlossary();
      setStatusMsg(`Đã xóa Name khỏi Glossary: ${quickEditingTerm.source_term}`);
      closeQuickGlossary();
    } catch (err) {
      setQuickModalError(err instanceof Error ? err.message : "Lỗi xóa Name");
    } finally {
      setDeletingGlossary(false);
    }
  };

  const handleSaveHanVietSupplement = async () => {
    if (!selectedSource || !chapter) return;
    const entryMap = new Map<string, string>();
    for (const item of quickMissingHanzi) {
      const ch = item.char.trim();
      const hv = item.sino_vietnamese.trim();
      if (ch && hv) entryMap.set(ch, hv);
    }
    const cleanMainHv = quickHanViet.trim();
    if (cleanMainHv) {
      entryMap.set(selectedSource.trim(), cleanMainHv);
    }
    const entries: HanVietSupplementEntry[] = Array.from(entryMap.entries()).map(
      ([source, reading]) => ({ source, reading }),
    );
    if (entries.length === 0) {
      setQuickModalError("Vui lòng nhập phiên âm Hán-Việt hoặc bấm 'Bổ sung bằng AI' trước khi lưu.");
      return;
    }

    setSavingHanViet(true);
    setQuickModalError("");
    setQuickModalNotice("");
    try {
      const res = await api.supplementHanViet({
        entries,
        chapter_id: chapter.id,
        raw_text: contentRaw,
      });
      setChapter((prev) =>
        prev
          ? {
              ...prev,
              content_sino_vietnamese: res.content_sino_vietnamese,
              sino_lines: res.sino_lines,
            }
          : prev,
      );
      setStatusMsg(
        `Đã lưu Hán-Việt (${res.saved_count} mục vào ${res.filename}): ${entries.map((e) => `${e.source}=${e.reading}`).join(", ")}`,
      );
      closeQuickGlossary();
    } catch (err) {
      setQuickModalError(err instanceof Error ? err.message : "Lỗi lưu từ điển Hán-Việt");
    } finally {
      setSavingHanViet(false);
    }
  };

  const handleStepFind = (delta: 1 | -1) => {
    if (findMatches.length === 0) return;
    const nextIdx = (findCursor + delta + findMatches.length) % findMatches.length;
    setFindCursor(nextIdx);
    const match = findMatches[nextIdx];
    jumpToRange(match.start, match.end);
  };

  const handleReplaceOne = () => {
    if (!findQuery || findMatches.length === 0) return;
    const safeIdx = findCursor % findMatches.length;
    const match = findMatches[safeIdx];
    const nextText =
      contentTrans.slice(0, match.start) + replaceText + contentTrans.slice(match.end);
    setContentTrans(nextText);
    setStatusMsg("Đã thay thế 1 vị trí.");
  };

  const handleReplaceAllInChapter = () => {
    if (!findQuery || findMatches.length === 0) return;
    const count = findMatches.length;
    const regexEscaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nextText = contentTrans.replace(new RegExp(regexEscaped, "gi"), replaceText);
    setContentTrans(nextText);
    setFindCursor(0);
    setStatusMsg(`Đã thay thế ${count} vị trí trong chương.`);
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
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
              <span className="max-w-[140px] truncate font-sans text-[11px] text-slate-400">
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

        <div className="flex flex-wrap items-center gap-2">
          {/* View Mode Switcher: Source vs Translation */}
          <div
            role="group"
            aria-label="Chế độ xem biên tập"
            className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setViewMode("source")}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 transition-colors ${
                viewMode === "source"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Languages className="h-3 w-3" /> Xem nguồn
            </button>
            <button
              type="button"
              onClick={() => setViewMode("trans")}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 transition-colors ${
                viewMode === "trans"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FileText className="h-3 w-3" /> Xem bản dịch
            </button>
          </div>

          {/* Font size control */}
          <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 px-1 text-[11px] text-slate-300">
            <button
              type="button"
              onClick={() => setFontSizePx((s) => Math.max(12, s - 1))}
              title="Thu nhỏ chữ"
              className="px-1.5 py-1 hover:text-white"
            >
              A-
            </button>
            <span className="px-1 font-mono text-[10px] text-slate-500">{fontSizePx}</span>
            <button
              type="button"
              onClick={() => setFontSizePx((s) => Math.min(20, s + 1))}
              title="Phóng to chữ"
              className="px-1.5 py-1 hover:text-white"
            >
              A+
            </button>
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={showSinoVietnamese}
              onChange={(e) => setShowSinoVietnamese(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
            />
            Hán-Việt
          </label>

          <button
            type="button"
            onClick={() => {
              setFindOpen((v) => !v);
              if (!findOpen) window.setTimeout(() => findInputRef.current?.focus(), 0);
            }}
            title="Tìm & Thay thế trong chương (Ctrl+F)"
            className={BTN_SECONDARY}
          >
            <Search className="h-3.5 w-3.5" />
            Tìm / Thay
          </button>

          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={useRollingSummary}
              onChange={(e) => setUseRollingSummary(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
            />
            Nối tóm tắt
          </label>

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

      {/* Find & Replace bar */}
      {findOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-950/90 px-4 py-2 text-xs">
          <div className="flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setFindCursor(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleStepFind(e.shiftKey ? -1 : 1);
                }
              }}
              placeholder="Tìm trong bản dịch..."
              className="w-48 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <span className="min-w-[4.5rem] font-mono text-[11px] text-slate-400">
              {findQuery
                ? `${findMatches.length > 0 ? (findCursor % findMatches.length) + 1 : 0}/${findMatches.length}`
                : "0/0"}
            </span>
            <button
              type="button"
              disabled={findMatches.length === 0}
              onClick={() => handleStepFind(-1)}
              className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              aria-label="Kết quả trước"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={findMatches.length === 0}
              onClick={() => handleStepFind(1)}
              className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              aria-label="Kết quả sau"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <Replace className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              placeholder="Thay bằng..."
              className="w-48 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={!findQuery || findMatches.length === 0}
              onClick={handleReplaceOne}
              className={BTN_SECONDARY}
            >
              Thay 1
            </button>
            <button
              type="button"
              disabled={!findQuery || findMatches.length === 0}
              onClick={handleReplaceAllInChapter}
              className={BTN_SECONDARY}
            >
              Thay tất cả
            </button>
          </div>

          <button
            type="button"
            onClick={() => setFindOpen(false)}
            aria-label="Đóng tìm kiếm"
            className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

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

      {/* Missing dictionary notice (shown once at top instead of repeating per paragraph) */}
      {showSinoVietnamese && !hasSinoVietnamese && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-4 py-1.5 text-xs text-slate-400">
          <span>
            Chưa nạp từ điển Hán-Việt. Tải lên file <code>.txt</code> hoặc <code>.csv</code> để
            hiện phiên âm đối chiếu.
          </span>
          <button type="button" onClick={onOpenDictSettings} className={BTN_SECONDARY}>
            <BookText className="h-3.5 w-3.5 text-sky-400" />
            Mở Từ điển Hán-Việt
          </button>
        </div>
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

      {/* Main Editor Body: Single-pane Translation or Source */}
      {viewMode === "source" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/60 px-4 py-1.5 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">
                Bản gốc tiếng Trung{!editingRaw && showSinoVietnamese && hasSinoVietnamese ? " & Hán-Việt" : ""} (giữ chuột chọn Từ, kéo rộng chọn Cụm từ / Mệnh đề / Câu; kéo nhanh để copy)
              </span>
              {contentRaw !== chapter.content_raw && (
                <span className="rounded bg-amber-950/70 px-2 py-0.5 text-[11px] text-amber-300">
                  Bản gốc đã sửa — bấm Lưu (Ctrl+S) để cập nhật Hán-Việt
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setEditingRaw((v) => !v)}
              className={BTN_SECONDARY}
            >
              {editingRaw ? <BookText className="h-3.5 w-3.5 text-sky-400" /> : <Edit3 className="h-3.5 w-3.5 text-sky-400" />}
              {editingRaw ? "Xem đối chiếu Hán-Việt" : "Sửa bản gốc"}
            </button>
          </div>
          {editingRaw ? (
            <textarea
              ref={rawTextareaRef}
              value={contentRaw}
              onChange={(e) => setContentRaw(e.target.value)}
              placeholder="Nhập hoặc dán nội dung tiếng Trung gốc..."
              style={{ fontSize: `${fontSizePx}px` }}
              className="min-h-0 flex-1 resize-none bg-slate-950 p-5 font-sans leading-7 text-slate-100 focus:outline-none"
            />
          ) : (
            <div
              ref={rawRef}
              onMouseDown={handleRawMouseDown}
              onScroll={() => {
                if (holdPendingRef.current) clearHoldInteraction();
              }}
              style={{ fontSize: `${fontSizePx}px` }}
              className={`flex-1 space-y-4 overflow-y-auto bg-slate-950/60 p-5 leading-7 ${
                holdSelection ? "select-none" : ""
              }`}
            >
              {rawPairs.length === 0 ? (
                <div className="text-sm text-slate-500">Chương chưa có nội dung gốc.</div>
              ) : showSinoVietnamese && sourceLineGroups.length > 0 ? (
                sourceLineGroups.map((lines, pIdx) => (
                  <div key={pIdx} className="space-y-2.5">
                    {lines.map((line, lIdx) => (
                      <div key={lIdx} className="space-y-0.5">
                        <div
                          data-raw-line="1"
                          data-para-idx={pIdx}
                          data-line-start={line.paraStart}
                          className="whitespace-pre-wrap font-sans leading-relaxed text-slate-100 selection:bg-sky-700"
                        >
                          {renderSourceRawText(
                            line.raw,
                            pIdx,
                            line.paraStart,
                            line.paraEnd,
                            holdSelection,
                            quickPopupOpen &&
                              quickScopeParaIdx !== null &&
                              quickScopeActiveIdx >= 0 &&
                              quickScopeLevels[quickScopeActiveIdx]
                              ? {
                                  paraIdx: quickScopeParaIdx,
                                  start: quickScopeLevels[quickScopeActiveIdx].start,
                                  end: quickScopeLevels[quickScopeActiveIdx].end,
                                }
                              : null,
                            quickPopupOpen ? selectedSource.trim() : "",
                          )}
                        </div>
                        {line.sino && (
                          <div
                            style={{ fontSize: `${Math.max(11, fontSizePx - 2)}px` }}
                            className="select-none whitespace-pre-wrap leading-relaxed text-slate-400"
                          >
                            {line.sino}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ))
              ) : (
                rawPairs.map((pair, idx) => (
                  <div
                    key={idx}
                    data-raw-line="1"
                    data-para-idx={idx}
                    data-line-start={0}
                    className="whitespace-pre-wrap font-sans text-slate-100 selection:bg-sky-700"
                  >
                    {renderSourceRawText(
                      pair.raw,
                      idx,
                      0,
                      pair.raw.length,
                      holdSelection,
                      quickPopupOpen &&
                        quickScopeParaIdx !== null &&
                        quickScopeActiveIdx >= 0 &&
                        quickScopeLevels[quickScopeActiveIdx]
                        ? {
                            paraIdx: quickScopeParaIdx,
                            start: quickScopeLevels[quickScopeActiveIdx].start,
                            end: quickScopeLevels[quickScopeActiveIdx].end,
                          }
                        : null,
                      quickPopupOpen ? selectedSource.trim() : "",
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {holdSelection && (
            <div
              style={{
                left: `${Math.max(12, Math.min(window.innerWidth - 260, holdSelection.x - 85))}px`,
                top: `${Math.max(12, holdSelection.y - 42)}px`,
              }}
              className="pointer-events-none fixed z-50 rounded-lg border border-sky-500/70 bg-slate-900/95 px-2.5 py-1 text-[11px] font-medium text-sky-200 shadow-lg"
            >
              Đang chọn: <strong className="text-white">{holdSelection.label}</strong>
              {holdSelection.nextLabel ? ` · kéo rộng → ${holdSelection.nextLabel}` : " · thả để mở"}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/60 px-4 py-1.5 text-xs text-slate-400">
            <span className="font-medium">
              Bản dịch tiếng Việt (bôi đen từ, cụm từ hoặc câu để xem bản gốc tương ứng)
            </span>
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={autoLookupSource}
                onChange={(e) => setAutoLookupSource(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950 text-sky-500 focus-visible:ring-2 focus-visible:ring-sky-500"
              />
              Tự tra cụm từ gốc (AI)
            </label>
          </div>
          <textarea
            ref={transRef}
            value={contentTrans}
            onChange={(e) => setContentTrans(e.target.value)}
            onMouseUp={handleTransSelection}
            onKeyUp={handleTransSelection}
            placeholder="Nhấn 'Dịch AI' ở thanh công cụ để dịch chương này..."
            style={{ fontSize: `${fontSizePx}px` }}
            className="min-h-0 flex-1 resize-none bg-slate-950 p-5 leading-7 text-slate-100 focus:outline-none"
          />

          {/* Selection Source Lookup Panel */}
          {lookupState && (
            <div className="max-h-56 shrink-0 overflow-y-auto border-t border-sky-900/70 bg-slate-900/95 px-4 py-2.5 text-xs">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-medium text-sky-300">Đối chiếu gốc:</span>
                  <span className="max-w-md truncate rounded bg-slate-800 px-2 py-0.5 text-slate-100">
                    “{lookupState.selectedText}”
                  </span>
                  {lookupState.loadingAi && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                      <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                      Đang tìm từ/cụm gốc...
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {(() => {
                    const directHanzi =
                      /[\u4e00-\u9fff]/.test(lookupState.selectedText) &&
                      lookupState.selectedText.length <= 25
                        ? lookupState.selectedText.trim()
                        : "";
                    const aiPhrase =
                      lookupState.aiResult?.source_phrase &&
                      /[\u4e00-\u9fff]/.test(lookupState.aiResult.source_phrase) &&
                      lookupState.aiResult.source_phrase.length <= 25
                        ? lookupState.aiResult.source_phrase.trim()
                        : "";
                    const candidateSource = directHanzi || aiPhrase;
                    if (!candidateSource) return null;
                    const existing = glossary.find(
                      (g) =>
                        g.source_term === candidateSource ||
                        g.aliases.split(/[,，;；]+/).some((a) => a.trim() === candidateSource),
                    );
                    const suggestedTrans = directHanzi ? "" : lookupState.selectedText;
                    return (
                      <button
                        type="button"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          void openQuickGlossaryForSource(
                            candidateSource,
                            existing,
                            suggestedTrans,
                            lookupState.rawContext,
                            false,
                            {
                              left: rect.left + rect.width / 2,
                              top: rect.top,
                              bottom: rect.bottom,
                            },
                          );
                        }}
                        className={BTN_SECONDARY}
                      >
                        <BookPlus className="h-3.5 w-3.5 text-sky-400" />
                        {existing ? "Sửa Name" : "Lưu Name"}
                      </button>
                    );
                  })()}

                  <button
                    type="button"
                    disabled={lookupState.loadingAi || !lookupState.rawContext.trim()}
                    onClick={() => {
                      if (!chapter) return;
                      void runAiSourceLookup(
                        chapter.id,
                        lookupState.cacheKey,
                        lookupState.selectedText,
                        lookupState.transParagraph,
                        lookupState.rawContext,
                      );
                    }}
                    className={BTN_SECONDARY}
                  >
                    <Search className="h-3 w-3" />
                    Tra cụm từ (AI)
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      cancelPendingLookup();
                      setLookupState(null);
                    }}
                    aria-label="Đóng đối chiếu"
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                {lookupState.glossaryMatches.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">Glossary:</span>
                    {lookupState.glossaryMatches.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => void openQuickGlossaryForSource(g.source_term, g)}
                        className="rounded bg-emerald-950/80 px-2 py-0.5 text-[11px] text-emerald-300 ring-1 ring-emerald-700/60 hover:bg-emerald-900/80"
                      >
                        {g.source_term} → {g.target_term}
                      </button>
                    ))}
                  </div>
                )}

                {lookupState.aiResult?.source_phrase && (
                  <div className="flex flex-wrap items-baseline gap-2 rounded bg-slate-950/80 px-2.5 py-1.5">
                    <span className="text-[11px] text-slate-400">Từ / cụm gốc:</span>
                    <span className="text-sm font-semibold text-amber-200">
                      {lookupState.aiResult.source_phrase}
                    </span>
                    {showSinoVietnamese && lookupState.aiResult.source_phrase_hv && (
                      <span className="text-sky-300">
                        ({lookupState.aiResult.source_phrase_hv})
                      </span>
                    )}
                    {lookupState.aiResult.note && (
                      <span className="text-[11px] text-slate-400">
                        · {lookupState.aiResult.note}
                      </span>
                    )}
                  </div>
                )}

                {lookupState.aiError && (
                  <div className="text-[11px] text-amber-300">{lookupState.aiError}</div>
                )}

                {(() => {
                  const displaySentence =
                    lookupState.aiResult?.source_sentence || lookupState.instantRawSentence;
                  const displaySino =
                    lookupState.aiResult?.source_sentence_hv || lookupState.instantSinoSentence;
                  const hit = lookupState.aiResult?.source_phrase
                    ? highlightSubstring(displaySentence, lookupState.aiResult.source_phrase)
                    : null;

                  if (!displaySentence) return null;
                  return (
                    <div className="space-y-1 rounded bg-slate-950/60 px-2.5 py-1.5">
                      <div className="leading-6 text-slate-200">
                        <span className="mr-1.5 text-[11px] text-slate-400">Câu / đoạn gốc:</span>
                        {hit ? (
                          <>
                            {hit.before}
                            <mark className="rounded bg-amber-500/25 px-0.5 text-amber-200">
                              {hit.hit}
                            </mark>
                            {hit.after}
                          </>
                        ) : (
                          displaySentence
                        )}
                      </div>
                      {showSinoVietnamese && displaySino && (
                        <div className="leading-5 text-slate-400">{displaySino}</div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Collapsible Summary Footer */}
      <div className="border-t border-slate-800 bg-slate-900/80 px-4 py-1.5">
        {showSummaryBar ? (
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowSummaryBar(false)}
              className="inline-flex shrink-0 items-center gap-1 font-medium text-slate-300 hover:text-white"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              Tóm tắt ngữ cảnh:
            </button>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="AI tự tạo sau khi dịch hoặc tự ghi chú..."
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowSummaryBar(true)}
            className="flex w-full items-center gap-1.5 text-left text-xs text-slate-400 hover:text-slate-200"
          >
            <ChevronUp className="h-3.5 w-3.5 shrink-0" />
            <span className="font-medium text-slate-300">Tóm tắt ngữ cảnh:</span>
            <span className="truncate text-slate-400">
              {summary || "(Trống — bấm để xem/sửa tóm tắt truyền cho chương sau)"}
            </span>
          </button>
        )}
      </div>

      {/* Anchored Quick-add Glossary & AI Dictionary Supplement Popup */}
      {quickPopupOpen && (() => {
        const popupWidth = Math.min(480, window.innerWidth - 24);
        const left = popupAnchor
          ? Math.max(12, Math.min(window.innerWidth - popupWidth - 12, popupAnchor.left - popupWidth / 2))
          : Math.max(12, (window.innerWidth - popupWidth) / 2);
        const spaceBelow = popupAnchor ? window.innerHeight - popupAnchor.bottom - 16 : 0;
        const spaceAbove = popupAnchor ? popupAnchor.top - 16 : 0;
        const placeBelow = !popupAnchor || spaceBelow >= 340 || spaceBelow >= spaceAbove;
        const posStyle: React.CSSProperties = popupAnchor
          ? placeBelow
            ? {
                width: `${popupWidth}px`,
                left: `${left}px`,
                top: `${Math.min(window.innerHeight - 120, popupAnchor.bottom + 8)}px`,
                maxHeight: `${Math.max(220, Math.min(window.innerHeight - 24, spaceBelow))}px`,
              }
            : {
                width: `${popupWidth}px`,
                left: `${left}px`,
                bottom: `${Math.max(12, window.innerHeight - popupAnchor.top + 8)}px`,
                maxHeight: `${Math.max(220, Math.min(window.innerHeight - 24, spaceAbove))}px`,
              }
          : {
              width: `${popupWidth}px`,
              left: `${left}px`,
              top: "50%",
              transform: "translateY(-50%)",
              maxHeight: "85vh",
            };

        return (
          <form
            ref={quickPopupRef}
            role="dialog"
            aria-modal="false"
            aria-label="Từ điển & Bổ sung từ"
            style={posStyle}
            onSubmit={(e) => {
              if (quickTab === "hanviet") {
                e.preventDefault();
                void handleSaveHanVietSupplement();
                return;
              }
              void handleQuickAddGlossary(e);
            }}
            className="fixed z-50 flex flex-col overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
          >
            {/* Header: Mode Switcher + AI Lookup + Close */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
              <div
                role="tablist"
                aria-label="Loại từ điển"
                className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickTab === "name"}
                  onClick={() => setQuickTab("name")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                    quickTab === "name"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <BookPlus className="h-3.5 w-3.5 text-sky-400" />
                  Name truyện
                  {quickEditingTerm && (
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Đã có trong Glossary" />
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickTab === "hanviet"}
                  onClick={() => setQuickTab("hanviet")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                    quickTab === "hanviet"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Languages className="h-3.5 w-3.5 text-amber-400" />
                  Hán-Việt
                  {quickHasMissingHv && (
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="Thiếu phiên âm Hán-Việt" />
                  )}
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={aiSuggestingTerm || !selectedSource.trim()}
                  onClick={() =>
                    void runAiSuggestTerm(selectedSource, quickContext, quickSelectedTrans)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-600/70 bg-sky-900/50 px-2.5 py-1 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-800/70 disabled:opacity-50"
                >
                  {aiSuggestingTerm ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-sky-300" />
                  )}
                  {aiSuggestingTerm ? "Đang tra AI..." : "Tra AI"}
                </button>
                <button
                  type="button"
                  onClick={closeQuickGlossary}
                  aria-label="Đóng"
                  className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="space-y-3 px-4 py-3.5">
              <AlertBanner
                variant="error"
                message={quickModalError}
                onDismiss={() => setQuickModalError("")}
              />
              <AlertBanner
                variant="success"
                message={quickModalNotice}
                onDismiss={() => setQuickModalNotice("")}
              />

              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-slate-300">Từ gốc</label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {quickScopeLevels.length > 1 && (
                      <div
                        role="group"
                        aria-label="Mức chọn từ gốc"
                        className="flex items-center rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[11px]"
                      >
                        {quickScopeLevels.map((lvl, idx) => (
                          <button
                            key={lvl.kind}
                            type="button"
                            onClick={() => handleSelectQuickScopeLevel(idx)}
                            className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                              quickScopeActiveIdx === idx
                                ? "bg-sky-600/30 text-sky-200"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            {lvl.label}
                          </button>
                        ))}
                      </div>
                    )}
                    {quickSelectedTrans && (
                      <span className="max-w-[180px] truncate text-[11px] text-slate-400">
                        “<span className="text-slate-200">{quickSelectedTrans}</span>”
                      </span>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <input
                    type="text"
                    value={selectedSource}
                    onChange={(e) => handleQuickSourceChange(e.target.value)}
                    placeholder="Nhập hoặc sửa từ gốc..."
                    className={`${INPUT_CLASS} pr-9`}
                  />
                  <button
                    type="button"
                    disabled={!selectedSource.trim()}
                    onClick={() => {
                      const clean = selectedSource.trim();
                      if (!clean) return;
                      void navigator.clipboard.writeText(clean).then(() => {
                        setCopiedSource(true);
                        window.setTimeout(() => setCopiedSource(false), 1500);
                      });
                    }}
                    title="Copy từ gốc"
                    aria-label="Copy từ gốc"
                    className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
                  >
                    {copiedSource ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </div>
                {(quickHvPreview || quickNote) && (
                  <div className="space-y-0.5 pt-0.5 text-[11px] text-slate-400">
                    {quickHvPreview && (
                      <div>
                        Hán-Việt:{" "}
                        <span className={quickHasMissingHv ? "text-amber-300" : "text-slate-200"}>
                          {quickHvPreview}
                        </span>
                      </div>
                    )}
                    {quickNote && (
                      <div>
                        Giải nghĩa: <span className="text-slate-200">{quickNote}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {quickTab === "name" ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-8">
                      <label className="mb-1 block text-xs font-medium text-slate-300">
                        Nghĩa / Name tiếng Việt
                      </label>
                      <input
                        type="text"
                        value={quickTarget}
                        onChange={(e) => {
                          quickTargetDirtyRef.current = true;
                          setQuickTarget(e.target.value);
                        }}
                        placeholder={
                          suggestingHanViet
                            ? "Đang gợi ý..."
                            : "Nhập nghĩa hoặc tên riêng (bấm Tra AI để gợi ý)..."
                        }
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="mb-1 block text-xs font-medium text-slate-300">
                        Phân loại
                      </label>
                      <select
                        value={quickCategory}
                        onChange={(e) => setQuickCategory(e.target.value)}
                        className={INPUT_CLASS}
                      >
                        <option value="character">Nhân vật</option>
                        <option value="location">Địa danh</option>
                        <option value="skill">Công pháp</option>
                        <option value="realm">Cảnh giới</option>
                        <option value="item">Vật phẩm</option>
                      </select>
                    </div>
                  </div>
                  {quickAliases && (
                    <div className="text-[11px] text-slate-400">
                      Biến thể gốc (AI): <span className="text-slate-200">{quickAliases}</span>
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-1.5 text-xs">
                  {quickAiReady ? (
                    <>
                      {quickHanViet && (
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="text-slate-400">Phiên âm AI gợi ý:</span>
                          <span className="text-sm font-medium text-emerald-300">
                            {quickHanViet}
                          </span>
                        </div>
                      )}
                      {quickMissingHanzi.length > 0 && (
                        <div className="text-[11px] text-amber-200">
                          Chữ thiếu sẽ lưu:{" "}
                          {quickMissingHanzi
                            .map((m) => `${m.char}=${m.sino_vietnamese}`)
                            .join(", ")}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className={quickHasMissingHv ? "text-amber-300" : "text-slate-400"}>
                      {quickHasMissingHv
                        ? "Chữ Hán này chưa có phiên âm — bấm Tra AI ở trên để tra."
                        : "Bấm Tra AI ở trên để AI kiểm tra lại phiên âm Hán-Việt."}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5">
              <div>
                {quickTab === "name" && quickEditingTerm && (
                  <button
                    type="button"
                    disabled={deletingGlossary || savingName}
                    onClick={() => void handleQuickDeleteGlossary()}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-900/70 bg-red-950/40 px-2.5 py-1.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-950/80 disabled:opacity-50"
                  >
                    {deletingGlossary ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Xóa
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={closeQuickGlossary} className={BTN_SECONDARY}>
                  Đóng
                </button>
                {quickTab === "name" ? (
                  <button
                    type="submit"
                    disabled={
                      savingName ||
                      deletingGlossary ||
                      !selectedSource.trim() ||
                      !quickTarget.trim()
                    }
                    className={BTN_PRIMARY}
                  >
                    {savingName ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {quickEditingTerm ? "Cập nhật Name" : "Lưu Name"}
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={
                      savingHanViet ||
                      !quickAiReady ||
                      !selectedSource.trim() ||
                      (!quickHanViet.trim() && quickMissingHanzi.length === 0)
                    }
                    className={BTN_PRIMARY}
                  >
                    {savingHanViet ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    Lưu Hán-Việt
                  </button>
                )}
              </div>
            </div>
          </form>
        );
      })()}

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
    </div>
  );
}
