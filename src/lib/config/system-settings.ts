/**
 * Catálogo único das predefinições do sistema (`configuracoes_sistema`).
 *
 * Fonte única de chave, padrão, limites e rótulo. Os padrões espelham as migrations
 * `20260622045204` e `20261224011000`. Ao criar uma chave que perfis operacionais precisem
 * ler, inclua-a também na policy `configuracoes_sistema_select_policy`.
 */
import { z } from "zod";

export type SettingGroup = "estoque" | "comercial" | "calculadora" | "empresa";

interface BaseSetting {
  chave: string;
  grupo: SettingGroup;
  label: string;
  hint?: string;
}

export interface NumberSetting extends BaseSetting {
  tipo: "number";
  padrao: number;
  min: number;
  max: number;
  inteiro?: boolean;
}

export interface TextSetting extends BaseSetting {
  tipo: "text";
  padrao: string;
  maxLength: number;
  obrigatorio?: boolean;
}

export type SettingDefinition = NumberSetting | TextSetting;

const num = (d: Omit<NumberSetting, "tipo">): NumberSetting => ({ tipo: "number", ...d });
const text = (d: Omit<TextSetting, "tipo">): TextSetting => ({ tipo: "text", ...d });

export const SYSTEM_SETTINGS = {
  comprimentoBarraCm: num({
    chave: "estoque.comprimento_barra_cm",
    grupo: "estoque",
    label: "Comprimento padrão da barra (cm)",
    hint: "Usado no plano de corte da calculadora e na baixa de estoque.",
    padrao: 270,
    min: 1,
    max: 2000,
  }),
  perdaCortePercentual: num({
    chave: "estoque.perda_corte_percentual",
    grupo: "estoque",
    label: "Margem de perda de corte (%)",
    hint: "Somada ao consumo de moldura na baixa de estoque. Não altera o preço.",
    padrao: 15,
    min: 0,
    max: 100,
  }),
  estoqueMinimoBarras: num({
    chave: "estoque.estoque_minimo_barras_default",
    grupo: "estoque",
    label: "Estoque mínimo padrão (barras)",
    hint: "Vale para perfis sem mínimo próprio nem mínimo do fabricante.",
    padrao: 2,
    min: 0,
    max: 10000,
  }),
  retalhoMinimoCm: num({
    chave: "estoque.retalho_minimo_cm",
    grupo: "estoque",
    label: "Menor retalho aproveitável (cm)",
    hint: "Sobras menores que isso não entram no estoque de retalhos.",
    padrao: 1,
    min: 0,
    max: 2000,
  }),
  maxParcelas: num({
    chave: "pagamentos.max_parcelas",
    grupo: "comercial",
    label: "Máximo de parcelas no crédito",
    hint: "Entre 1 e 12.",
    padrao: 6,
    min: 1,
    max: 12,
    inteiro: true,
  }),
  descontoMaximoPercentual: num({
    chave: "pagamentos.desconto_maximo_percentual",
    grupo: "comercial",
    label: "Desconto máximo no pedido (%)",
    hint: "Limite do campo de desconto na tela de pedido.",
    padrao: 100,
    min: 0,
    max: 100,
  }),
  prazoEntregaDias: num({
    chave: "pedidos.prazo_entrega_dias",
    grupo: "comercial",
    label: "Prazo de entrega sugerido (dias)",
    hint: "Preenche a data de entrega em pedidos novos. Domingo vira sábado.",
    padrao: 15,
    min: 1,
    max: 365,
    inteiro: true,
  }),
  chapaLarguraCm: num({
    chave: "calculadora.chapa_largura_cm",
    grupo: "calculadora",
    label: "Chapa de passe-partout: largura (cm)",
    padrao: 100,
    min: 1,
    max: 1000,
  }),
  chapaAlturaCm: num({
    chave: "calculadora.chapa_altura_cm",
    grupo: "calculadora",
    label: "Chapa de passe-partout: altura (cm)",
    hint: "A calculadora avisa quando o quadro não cabe na chapa.",
    padrao: 80,
    min: 1,
    max: 1000,
  }),
  empresaNome: text({
    chave: "empresa.nome",
    grupo: "empresa",
    label: "Nome da empresa",
    padrao: "Molduraria",
    maxLength: 80,
    obrigatorio: true,
  }),
  empresaTelefone: text({
    chave: "empresa.telefone",
    grupo: "empresa",
    label: "Telefone",
    padrao: "",
    maxLength: 40,
  }),
  empresaEndereco: text({
    chave: "empresa.endereco",
    grupo: "empresa",
    label: "Endereço",
    padrao: "",
    maxLength: 160,
  }),
  empresaCnpj: text({
    chave: "empresa.cnpj",
    grupo: "empresa",
    label: "CNPJ",
    hint: "Campos vazios não aparecem no PDF.",
    padrao: "",
    maxLength: 20,
  }),
} as const satisfies Record<string, SettingDefinition>;

export type SettingName = keyof typeof SYSTEM_SETTINGS;

export type SystemSettings = {
  [K in SettingName]: (typeof SYSTEM_SETTINGS)[K] extends NumberSetting ? number : string;
};

export const SETTING_NAMES = Object.keys(SYSTEM_SETTINGS) as SettingName[];

function schemaFor(def: SettingDefinition): z.ZodType<number | string> {
  if (def.tipo === "text") {
    const s = z.string().trim().max(def.maxLength, `Use até ${def.maxLength} caracteres.`);
    return def.obrigatorio ? s.min(1, "Campo obrigatório.") : s;
  }
  const faixa = `Informe um valor entre ${def.min} e ${def.max}.`;
  const n = z.number({ invalid_type_error: faixa }).min(def.min, faixa).max(def.max, faixa);
  return def.inteiro ? n.int("Informe um número inteiro.") : n;
}

export type SettingValidation = { ok: true; value: number | string } | { ok: false; error: string };

/** Valida o texto digitado. Campo numérico vazio é erro, nunca zero. */
export function validateSettingInput(name: SettingName, input: string): SettingValidation {
  const def: SettingDefinition = SYSTEM_SETTINGS[name];
  const raw =
    def.tipo === "text" ? input : input.trim() === "" ? NaN : Number(input.replace(",", "."));
  const r = schemaFor(def).safeParse(raw);
  return r.success
    ? { ok: true, value: r.data }
    : { ok: false, error: r.error.issues[0]?.message ?? "Valor inválido." };
}

/** Converte linhas do banco em valores tipados; ausente ou inválido cai no padrão. */
export function resolveSystemSettings(
  rows: ReadonlyArray<{ chave: string; valor: unknown }> | null | undefined,
): SystemSettings {
  const byKey = new Map((rows ?? []).map((r) => [r.chave, r.valor]));
  const out: Record<string, number | string> = {};
  for (const name of SETTING_NAMES) {
    const def: SettingDefinition = SYSTEM_SETTINGS[name];
    const raw = byKey.get(def.chave);
    const coerced =
      def.tipo === "number" && typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
    const r = schemaFor(def).safeParse(coerced);
    out[name] = r.success ? r.data : def.padrao;
  }
  return out as SystemSettings;
}

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = resolveSystemSettings([]);
