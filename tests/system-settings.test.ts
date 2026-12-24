import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { calcular } from "@/lib/calculadora/calculator";
import {
  DEFAULT_SYSTEM_SETTINGS,
  resolveSystemSettings,
  SETTING_NAMES,
  SYSTEM_SETTINGS,
  validateSettingInput,
} from "@/lib/config/system-settings";
import { resolverEstoqueMinimo } from "@/lib/estoque-minimo";
import { gerarMensagemWhatsapp, gerarPedidoPDF, normalizarWhatsapp } from "@/lib/pdf/pedidoPDF";
import type { Pedido, Produto } from "@/types/erp";

const MIGRATIONS = path.resolve(import.meta.dir, "../supabase/migrations");

describe("catálogo de predefinições", () => {
  test("padrões do código são iguais aos das migrations", () => {
    const sql = [
      "20260622045204_03dad8e9-c49c-4977-bdda-c87f57768e78",
      "20261224011000_configuracoes_predefinicoes",
    ]
      .map((f) => fs.readFileSync(path.join(MIGRATIONS, `${f}.sql`), "utf8"))
      .join("\n");
    for (const name of SETTING_NAMES) {
      const { chave, padrao } = SYSTEM_SETTINGS[name];
      expect(sql).toContain(`('${chave}', '${JSON.stringify(padrao)}'::jsonb`);
    }
  });

  test("toda chave é legível pelos perfis operacionais", () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS, "20261224011000_configuracoes_predefinicoes.sql"),
      "utf8",
    );
    const policy = sql.slice(sql.indexOf("CREATE POLICY"), sql.indexOf("UPDATE public.produtos"));
    for (const name of SETTING_NAMES) expect(policy).toContain(`'${SYSTEM_SETTINGS[name].chave}'`);
  });

  test("valor ausente ou inválido cai no padrão", () => {
    expect(resolveSystemSettings(null)).toEqual(DEFAULT_SYSTEM_SETTINGS);
    const s = resolveSystemSettings([
      { chave: "estoque.comprimento_barra_cm", valor: 0 },
      { chave: "pagamentos.max_parcelas", valor: "10" },
      { chave: "empresa.nome", valor: "Artenmolduras" },
    ]);
    expect(s.comprimentoBarraCm).toBe(270);
    expect(s.maxParcelas).toBe(10);
    expect(s.empresaNome).toBe("Artenmolduras");
  });

  test("campo numérico vazio é erro, nunca zero", () => {
    expect(validateSettingInput("comprimentoBarraCm", "").ok).toBe(false);
    expect(validateSettingInput("comprimentoBarraCm", "0").ok).toBe(false);
    expect(validateSettingInput("maxParcelas", "13").ok).toBe(false);
    expect(validateSettingInput("maxParcelas", "2.5").ok).toBe(false);
    expect(validateSettingInput("empresaNome", "  ").ok).toBe(false);
    expect(validateSettingInput("perdaCortePercentual", "12,5")).toEqual({ ok: true, value: 12.5 });
    expect(validateSettingInput("empresaCnpj", "")).toEqual({ ok: true, value: "" });
  });
});

test("estoque mínimo: produto → fabricante → padrão", () => {
  expect(resolverEstoqueMinimo({ produto: 5, fabricante: 3, padrao: 2 })).toBe(5);
  expect(resolverEstoqueMinimo({ produto: 0, fabricante: 3, padrao: 2 })).toBe(3);
  expect(resolverEstoqueMinimo({ produto: null, fabricante: undefined, padrao: 2 })).toBe(2);
});

test("WhatsApp recebe DDI 55 somente quando falta", () => {
  expect(normalizarWhatsapp("(11) 98765-4321")).toBe("5511987654321");
  expect(normalizarWhatsapp("(11) 3456-7890")).toBe("551134567890");
  expect(normalizarWhatsapp("011 98765-4321")).toBe("5511987654321");
  expect(normalizarWhatsapp("+55 11 98765-4321")).toBe("5511987654321");
  expect(normalizarWhatsapp(null)).toBe("");
});

test("chapa de passe-partout configurável", () => {
  const base = {
    quantidade: 1,
    largura_interna_cm: 110,
    altura_interna_cm: 70,
    molduras: [],
    passe_partouts: [{ produto: { id: "p", preco_venda: 1 } as Produto, medida_cm: 0 }],
    protecao: null,
    fundo: null,
    impressao: null,
    chassi: null,
    servicos: [],
  };
  expect(calcular(base).passe_partout_excede_chapa).toBe(true);
  expect(calcular({ ...base, chapa_largura_cm: 120 }).passe_partout_excede_chapa).toBe(false);
});

test("PDF e mensagem usam os dados da empresa", async () => {
  const pedido = {
    numero_pedido: 7,
    status: "aprovado",
    valor_total: 10,
    created_at: "2026-12-24",
  } as Pedido;
  const empresa = {
    empresaNome: "Artenmolduras",
    empresaTelefone: "(11) 3456-7890",
    empresaEndereco: "Rua A, 1",
    empresaCnpj: "",
  };
  expect(gerarMensagemWhatsapp({ pedido, cliente: null, itens: [], empresa })).toContain(
    "Artenmolduras",
  );
  const pdf = await gerarPedidoPDF({ pedido, cliente: null, itens: [], empresa }).blob.text();
  expect(pdf).toContain("Artenmolduras");
  expect(pdf).toContain("Rua A, 1");
  expect(pdf).not.toContain("CNPJ:");
});
