import { useQuery } from "@tanstack/react-query";
import { DEFAULT_SYSTEM_SETTINGS, type SystemSettings } from "@/lib/config/system-settings";
import { configuracoesService } from "@/lib/services/configuracoes.service";

export const SYSTEM_SETTINGS_QUERY_KEY = ["configs"] as const;

/** Predefinições do sistema. Usa os padrões do catálogo até a leitura terminar. */
export function useSystemSettings(): { settings: SystemSettings; isReady: boolean } {
  const { data } = useQuery({
    queryKey: SYSTEM_SETTINGS_QUERY_KEY,
    queryFn: () => configuracoesService.getAll(),
    staleTime: 60_000,
  });
  return { settings: data ?? DEFAULT_SYSTEM_SETTINGS, isReady: data !== undefined };
}
