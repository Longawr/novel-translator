import type {
  ApiProfile,
  ProviderType,
  RuntimeSettings,
  WorkflowConfig,
} from "../types";

export interface ProviderOption {
  id: string;
  label: string;
  provider: ProviderType;
  baseUrl: string;
  needsUrl: boolean;
  requiresKey: boolean;
}

export interface WorkflowEndpointOption {
  key: string;
  label: string;
  provider: ProviderType;
  baseUrl: string;
  readyCount: number;
  isLocal: boolean;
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

export function normalizeEndpointUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

export function resolveEffectiveBaseUrl(
  provider: ProviderType | "",
  baseUrl: string,
): string {
  if (!provider || provider === "gemini") return "";
  return baseUrl.trim() || "https://api.openai.com/v1";
}

export function endpointKey(provider: ProviderType | "", baseUrl: string): string {
  if (!provider) return "";
  if (provider === "gemini") return "gemini";
  return `openai|${normalizeEndpointUrl(resolveEffectiveBaseUrl(provider, baseUrl))}`;
}

export function isProfileReady(
  profile: Pick<ApiProfile, "provider" | "base_url" | "has_key">,
): boolean {
  if (profile.provider === "gemini") return profile.has_key;
  return profile.has_key || isLocalEndpoint(profile.base_url);
}

export function getProfilesForEndpoint(
  profiles: ApiProfile[],
  provider: ProviderType | "",
  baseUrl: string,
): ApiProfile[] {
  const targetKey = endpointKey(provider, baseUrl);
  if (!targetKey) return [];
  return profiles.filter((p) => endpointKey(p.provider, p.base_url) === targetKey);
}

export function getReadyProfilesForEndpoint(
  profiles: ApiProfile[],
  provider: ProviderType | "",
  baseUrl: string,
): ApiProfile[] {
  return getProfilesForEndpoint(profiles, provider, baseUrl).filter((p) =>
    isProfileReady(p),
  );
}

export function isEndpointReady(
  profiles: ApiProfile[],
  provider: ProviderType | "",
  baseUrl: string,
): boolean {
  if (!provider) return false;
  if (provider === "openai" && isLocalEndpoint(baseUrl)) return true;
  return getReadyProfilesForEndpoint(profiles, provider, baseUrl).length > 0;
}

export function buildWorkflowProviderOptions(
  profiles: ApiProfile[],
  workflow?: WorkflowConfig | null,
): WorkflowEndpointOption[] {
  const seen = new Map<string, WorkflowEndpointOption>();

  const register = (provider: ProviderType, rawUrl: string, labelOverride?: string) => {
    const effectiveUrl = resolveEffectiveBaseUrl(provider, rawUrl);
    const key = endpointKey(provider, effectiveUrl);
    if (!key || seen.has(key)) return;
    const readyCount = getReadyProfilesForEndpoint(profiles, provider, effectiveUrl).length;
    seen.set(key, {
      key,
      label: labelOverride || getProviderLabel(provider, effectiveUrl),
      provider,
      baseUrl: effectiveUrl,
      readyCount,
      isLocal: provider === "openai" && isLocalEndpoint(effectiveUrl),
    });
  };

  for (const opt of PROVIDER_OPTIONS) {
    if (opt.id === "custom") continue;
    register(opt.provider, opt.baseUrl, opt.label);
  }
  for (const p of profiles) {
    register(p.provider, p.base_url);
  }
  if (workflow) {
    for (const step of Object.values(workflow)) {
      if (step.provider) {
        register(step.provider, step.base_url);
      }
    }
  }
  return Array.from(seen.values());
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

export function getEndpointModelCacheKey(
  provider: ProviderType,
  baseUrl: string,
): string {
  return `nt_models_ep_v1_${endpointKey(provider, baseUrl)}`;
}

export function loadCachedModelsForEndpoint(
  provider: ProviderType | "",
  baseUrl: string,
): string[] {
  if (!provider) return [];
  try {
    const raw = localStorage.getItem(getEndpointModelCacheKey(provider, baseUrl));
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

export function saveCachedModelsForEndpoint(
  provider: ProviderType,
  baseUrl: string,
  models: string[],
): void {
  try {
    localStorage.setItem(getEndpointModelCacheKey(provider, baseUrl), JSON.stringify(models));
  } catch {
    // ignore storage quota errors
  }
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
