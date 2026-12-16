import type { ChapterType } from "../types";

export const CHAPTER_TYPE_META: Record<
  ChapterType,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  prologue: {
    label: "Mở đầu",
    shortLabel: "Mở đầu",
    badgeClass: "border-indigo-700/60 bg-indigo-950/60 text-indigo-300",
  },
  main: {
    label: "Chính văn",
    shortLabel: "Chính văn",
    badgeClass: "border-slate-700 bg-slate-800 text-slate-300",
  },
  extra: {
    label: "Ngoại truyện",
    shortLabel: "Ngoại truyện",
    badgeClass: "border-purple-700/60 bg-purple-950/60 text-purple-300",
  },
  note: {
    label: "Tổng kết / Ghi chú",
    shortLabel: "Tổng kết",
    badgeClass: "border-amber-700/60 bg-amber-950/60 text-amber-300",
  },
};

export const CHAPTER_TYPE_ORDER: ChapterType[] = ["prologue", "main", "extra", "note"];

/** Compute a consistent display_label when switching chapter_type manually. */
export function resolveDisplayLabelForType(nextType: ChapterType, currentLabel: string): string {
  const trimmed = currentLabel.trim();
  if (nextType === "prologue") {
    return trimmed === "0" ? "0" : "Mở đầu";
  }
  if (nextType === "main") {
    return /^\d+$/.test(trimmed) && trimmed !== "0" ? trimmed : "";
  }
  if (nextType === "extra") {
    return "Ngoại truyện";
  }
  return ["Vĩ thanh", "Hậu ký", "Tổng kết"].includes(trimmed) ? trimmed : "Tổng kết";
}
