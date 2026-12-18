import { useCallback, useState } from "react";
import { api } from "../api/client";
import type { ApiProfile, ProviderType } from "../types";
import {
  getEndpointModelCacheKey,
  getModelCacheKey,
  getModelSuggestions,
  loadCachedModels,
  loadCachedModelsForEndpoint,
  saveCachedModelsForEndpoint,
} from "../utils/provider";

export function useModelCatalog() {
  const [modelsByCacheKey, setModelsByCacheKey] = useState<Record<string, string[]>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  const getModelsForProfile = useCallback(
    (profile: ApiProfile | null): string[] => {
      if (!profile) return [];
      const cacheKey = getModelCacheKey(profile);
      const cached = modelsByCacheKey[cacheKey] ?? loadCachedModels(profile);
      if (cached.length > 0) return cached;
      return getModelSuggestions(profile.provider, profile.base_url);
    },
    [modelsByCacheKey],
  );

  const refreshModelsForProfile = useCallback(async (profile: ApiProfile): Promise<string[]> => {
    const cacheKey = getModelCacheKey(profile);
    setLoadingKey(cacheKey);
    try {
      const res = await api.fetchModels({
        profile_id: profile.id,
        provider: profile.provider,
        base_url: profile.base_url,
      });
      setModelsByCacheKey((prev) => ({ ...prev, [cacheKey]: res.models }));
      try {
        localStorage.setItem(cacheKey, JSON.stringify(res.models));
      } catch {
        // ignore storage quota errors
      }
      return res.models;
    } finally {
      setLoadingKey((curr) => (curr === cacheKey ? null : curr));
    }
  }, []);

  const isRefreshingProfile = useCallback(
    (profile: ApiProfile | null): boolean => {
      if (!profile) return false;
      return loadingKey === getModelCacheKey(profile);
    },
    [loadingKey],
  );

  const getModelsForEndpoint = useCallback(
    (provider: ProviderType | "", baseUrl: string): string[] => {
      if (!provider) return [];
      const cacheKey = getEndpointModelCacheKey(provider, baseUrl);
      const cached = modelsByCacheKey[cacheKey] ?? loadCachedModelsForEndpoint(provider, baseUrl);
      if (cached.length > 0) return cached;
      return getModelSuggestions(provider, baseUrl);
    },
    [modelsByCacheKey],
  );

  const refreshModelsForEndpoint = useCallback(
    async (provider: ProviderType, baseUrl: string): Promise<string[]> => {
      const cacheKey = getEndpointModelCacheKey(provider, baseUrl);
      setLoadingKey(cacheKey);
      try {
        const res = await api.fetchModels({
          provider,
          base_url: baseUrl,
        });
        setModelsByCacheKey((prev) => ({ ...prev, [cacheKey]: res.models }));
        saveCachedModelsForEndpoint(provider, baseUrl, res.models);
        return res.models;
      } finally {
        setLoadingKey((curr) => (curr === cacheKey ? null : curr));
      }
    },
    [],
  );

  const isRefreshingEndpoint = useCallback(
    (provider: ProviderType | "", baseUrl: string): boolean => {
      if (!provider) return false;
      return loadingKey === getEndpointModelCacheKey(provider, baseUrl);
    },
    [loadingKey],
  );

  return {
    getModelsForProfile,
    refreshModelsForProfile,
    isRefreshingProfile,
    getModelsForEndpoint,
    refreshModelsForEndpoint,
    isRefreshingEndpoint,
  };
}
