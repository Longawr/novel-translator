import type { ApiProfile, ProviderType, RuntimeSettings } from "../types";

export interface ProviderOption {
  id: string;
  label: string;
  provider: ProviderType;
  baseUrl: string;
  needsUrl: boolean;
  requiresKey: boolean;
}

export const PROVIDER_OPTIONS: ProviderOption[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    provider: "gemini",
    baseUrl: "",
    needsUrl: false,
    requiresKey: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    provider: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    needsUrl: true,
    requiresKey: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    needsUrl: true,
    requiresKey: true,
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    provider: "openai",
    baseUrl: "http://localhost:11434/v1",
    needsUrl: true,
    requiresKey: false,
  },
  {
    id: "lmstudio",
    label: "LM Studio (Local)",
    provider: "openai",
    baseUrl: "http://localhost:1234/v1",
    needsUrl: true,
    requiresKey: false,
  },
  {
    id: "custom",
    label: "OpenAI-Compatible khác (OpenRouter, vLLM, Groq...)",
    provider: "openai",
    baseUrl: "",
    needsUrl: true,
    requiresKey: true,
  },
];

export function isLocalEndpoint(url: string): boolean {
  const normalized = url.toLowerCase();
  return normalized.includes("localhost") || normalized.includes("127.0.0.1");
}

export function isProfileReady(
  profile: Pick<ApiProfile, "provider" | "base_url" | "has_key">,
): boolean {
  if (profile.provider === "gemini") return profile.has_key;
  return profile.has_key || isLocalEndpoint(profile.base_url);
}

export function getActiveProfile(settings: RuntimeSettings | null): ApiProfile | null {
  const profiles = settings?.api_profiles ?? [];
  return profiles.find((p) => p.is_default) ?? profiles[0] ?? null;
}

export function getProviderLabel(provider: ProviderType, baseUrl: string): string {
  if (provider === "gemini") return "Google Gemini";
  const lower = baseUrl.toLowerCase();
  if (lower.includes("deepseek")) return "DeepSeek";
  if (lower.includes("11434")) return "Ollama (Local)";
  if (lower.includes("1234")) return "LM Studio (Local)";
  if (lower.includes("openai.com")) return "OpenAI";
  return baseUrl.trim() || "OpenAI-Compatible";
}

export function getModelSuggestions(provider: ProviderType, baseUrl: string): string[] {
  if (provider === "gemini") return ["gemini-3.5-flash-lite"];
  const lower = baseUrl.toLowerCase();
  if (lower.includes("deepseek")) return ["deepseek-chat", "deepseek-reasoner"];
  if (lower.includes("11434")) return ["qwen2.5:14b", "qwen2.5:7b"];
  if (lower.includes("1234")) return ["local-model"];
  return ["gpt-4o-mini", "gpt-4o"];
}

export function getModelCacheKey(profile: Pick<ApiProfile, "id" | "provider" | "base_url">): string {
  return `nt_models_v2_${profile.id}_${profile.provider}_${profile.base_url}`;
}

export function loadCachedModels(
  profile: Pick<ApiProfile, "id" | "provider" | "base_url"> | null,
): string[] {
  if (!profile) return [];
  try {
    const raw = localStorage.getItem(getModelCacheKey(profile));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // ignore storage parse error
  }
  return [];
}
