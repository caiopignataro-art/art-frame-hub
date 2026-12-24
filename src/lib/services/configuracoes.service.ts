/**
 * Serviço de configurações do sistema (chave/valor JSONB).
 * Chaves, padrões e limites ficam em `@/lib/config/system-settings`.
 */
import { supabase } from "@/integrations/supabase/client";
import {
  resolveSystemSettings,
  SYSTEM_SETTINGS,
  type SettingName,
  type SystemSettings,
} from "@/lib/config/system-settings";
import type { ConfiguracaoSistema } from "@/types/estoque";

export const configuracoesService = {
  async list(): Promise<ConfiguracaoSistema[]> {
    const { data, error } = await supabase.from("configuracoes_sistema").select("*").order("chave");
    if (error) throw error;
    return data ?? [];
  },

  async getAll(): Promise<SystemSettings> {
    return resolveSystemSettings(await this.list());
  },

  /** Grava em uma única operação os valores já validados por `validateSettingInput`. */
  async save(values: Partial<Record<SettingName, number | string>>): Promise<void> {
    const rows = (Object.entries(values) as [SettingName, number | string][]).map(
      ([name, valor]) => ({
        chave: SYSTEM_SETTINGS[name].chave,
        valor,
        descricao: SYSTEM_SETTINGS[name].label,
      }),
    );
    if (rows.length === 0) return;
    const { error } = await supabase
      .from("configuracoes_sistema")
      .upsert(rows, { onConflict: "chave" });
    if (error) throw error;
  },
};
