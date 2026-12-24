import type { SettingName, SystemSettings } from "@/lib/config/system-settings";
import type { ConfiguracaoSistema } from "@/types/estoque";

export interface ConfiguracoesRepository {
  list(): Promise<ConfiguracaoSistema[]>;
  getAll(): Promise<SystemSettings>;
  save(values: Partial<Record<SettingName, number | string>>): Promise<void>;
}
