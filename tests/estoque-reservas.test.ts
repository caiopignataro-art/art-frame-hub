/**
 * Regras de reserva, estorno e consumo de molduras, executadas nas funções SQL reais (PGlite).
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { calcular } from "@/lib/calculadora/calculator";
import type { CalcInput } from "@/lib/calculadora/types";
import { buildDraftItem } from "@/lib/services/calculadora.service";
import type { PedidoItemDraft, Produto } from "@/types/erp";
import { applyMigration, createMigratedDb } from "./helpers/pglite-db";

const BARRA = 270;
const PERFIL_ID = "a0000000-0000-4000-8000-000000000001";
const perfil = {
  id: PERFIL_ID,
  codigo: "M1",
  nome: "Perfil",
  largura_cm: 2,
  preco_venda: 10,
} as Produto;

let db: PGlite;

function item(largura: number, altura: number, quantidade = 1): PedidoItemDraft {
  const input: CalcInput = {
    quantidade,
    largura_interna_cm: largura,
    altura_interna_cm: altura,
    molduras: [{ produto: perfil }],
    passe_partouts: [],
    protecao: null,
    fundo: null,
    impressao: null,
    chassi: null,
    servicos: [],
    barra_cm: BARRA,
  };
  return buildDraftItem(input, calcular(input));
}

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await db.query<T>(sql, params)).rows[0];
}

async function setEstoque(barras: number) {
  await db.query("UPDATE produtos SET estoque = $1 WHERE id = $2", [barras, PERFIL_ID]);
}

async function estoque(): Promise<number> {
  return Number(
    (await one<{ v: string }>("SELECT estoque v FROM produtos WHERE id=$1", [PERFIL_ID])).v,
  );
}

async function retalhos(): Promise<number[]> {
  const r = await db.query<{ v: string }>(
    "SELECT comprimento_cm v FROM retalhos WHERE status='disponivel' ORDER BY comprimento_cm",
  );
  return r.rows.map((x) => Number(x.v));
}

async function addItens(pedidoId: string, itens: PedidoItemDraft[]) {
  for (const i of itens) {
    await db.query(
      `INSERT INTO pedido_itens (pedido_id, descricao, quantidade, largura_cm, altura_cm, valor_unitario, valor_total, metadados)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        pedidoId,
        i.descricao,
        i.quantidade,
        i.largura_cm,
        i.altura_cm,
        i.valor_unitario,
        i.valor_total,
        i.metadados,
      ],
    );
  }
}

/** Mesma sequência de `pedidosService.criarPedidoCompleto`: orçamento → itens → pagamento. */
async function criarPedido(itens: PedidoItemDraft[]): Promise<string> {
  const { id } = await one<{ id: string }>(
    "INSERT INTO pedidos (status, forma_pagamento, valor_total) VALUES ('orcamento', 'pix', 100) RETURNING id",
  );
  await addItens(id, itens);
  return id;
}

async function aprovar(id: string) {
  await db.query("DELETE FROM pagamentos WHERE pedido_id=$1", [id]);
  await db.query(
    "INSERT INTO pagamentos (pedido_id, forma_pagamento, status, valor) VALUES ($1,'pix','pago',100)",
    [id],
  );
  await db.query("UPDATE pedidos SET status='aprovado', forma_pagamento='pix' WHERE id=$1", [id]);
}

const setStatus = (id: string, s: string) =>
  db.query("UPDATE pedidos SET status=$2 WHERE id=$1", [id, s]);
const reverter = (id: string) => db.query("SELECT rpc_reverter_aprovacao_pedido_impl($1)", [id]);

beforeAll(async () => {
  db = await createMigratedDb();
  await db.query(
    "INSERT INTO produtos (id, codigo, nome, tipo, largura_cm, estoque) VALUES ($1,'M1','Perfil','perfil_moldura',2,10)",
    [PERFIL_ID],
  );
}, 30_000);

afterAll(() => db.close());

beforeEach(async () => {
  await db.exec("DELETE FROM pedidos; DELETE FROM retalhos; DELETE FROM estoque_movimentacoes;");
  await setEstoque(10);
});

describe("reserva de molduras", () => {
  test("uso parcial baixa 1 barra inteira e a sobra só vira retalho na conclusão", async () => {
    // 20×20, perfil 2: 4 peças de 24 = 96 cm; com 15% de perda = 110,4 cm
    const id = await criarPedido([item(20, 20)]);
    expect(await estoque()).toBe(10);

    await aprovar(id);
    expect(await estoque()).toBe(9);
    expect(await retalhos()).toEqual([]);

    await setStatus(id, "em_producao");
    expect(await estoque()).toBe(9);

    await setStatus(id, "pronto");
    await setStatus(id, "entregue");
    expect(await estoque()).toBe(9);
    expect(await retalhos()).toEqual([159.6]);
  });

  test("consumo não soma a largura do perfil duas vezes", async () => {
    const id = await criarPedido([item(20, 20)]);
    await aprovar(id);
    const r = await one<{ v: string }>(
      "SELECT comprimento_cm v FROM reservas_estoque WHERE pedido_id=$1",
      [id],
    );
    expect(Number(r.v)).toBe(110.4);
  });

  test("item sem plano de corte usa as medidas externas do item", async () => {
    const id = await criarPedido([
      { ...item(20, 20), metadados: { entrada: { molduras: [{ produto_id: PERFIL_ID }] } } },
    ]);
    await aprovar(id);
    expect(await estoque()).toBe(9);
    await setStatus(id, "pronto");
    expect(await retalhos()).toEqual([159.6]);
  });

  test("vários quadros: barras + sobras fecham com o consumo", async () => {
    const id = await criarPedido([item(60, 80, 3)]);
    await aprovar(id);
    const r = await one<{ consumo: string; barras: string; sobras: number[] }>(
      "SELECT comprimento_cm consumo, quantidade_barras barras, sobras_cm sobras FROM reservas_estoque WHERE pedido_id=$1",
      [id],
    );
    const sobra = r.sobras.reduce((s, x) => s + x, 0);
    expect(Number(r.barras)).toBeGreaterThanOrEqual(Math.ceil(Number(r.consumo) / BARRA));
    expect(10 - (await estoque())).toBe(Number(r.barras));
    expect(sobra).toBeCloseTo(Number(r.barras) * BARRA - Number(r.consumo), 2);
    expect(r.sobras.every((x) => x > 0 && x <= BARRA)).toBe(true);
  });

  test("aprovar → reverter → aprovar baixa uma única vez", async () => {
    const id = await criarPedido([item(20, 20)]);
    await aprovar(id);
    await reverter(id);
    expect(await estoque()).toBe(10);
    await aprovar(id);
    expect(await estoque()).toBe(9);
    const n = await one<{ n: number }>(
      "SELECT count(*)::int n FROM reservas_estoque WHERE pedido_id=$1 AND status='ativa'",
      [id],
    );
    expect(n.n).toBe(1);
    const op = await one<{ status: string }>(
      "SELECT status FROM ordens_producao WHERE pedido_id=$1",
      [id],
    );
    expect(op.status).toBe("aberta");
  });

  test("editar itens de pedido aprovado refaz a reserva", async () => {
    const id = await criarPedido([item(20, 20)]);
    await aprovar(id);
    await db.query("DELETE FROM pedido_itens WHERE pedido_id=$1", [id]);
    expect(await estoque()).toBe(10);
    await addItens(id, [item(20, 20), item(30, 30)]);
    expect(await estoque()).toBe(8);
  });

  test("excluir pedido aprovado devolve as barras", async () => {
    const id = await criarPedido([item(20, 20)]);
    await aprovar(id);
    await db.query("DELETE FROM pedidos WHERE id=$1", [id]);
    expect(await estoque()).toBe(10);
  });

  test("reserva por retalho e estorno não criam retalho extra", async () => {
    await db.query("INSERT INTO retalhos (produto_id, comprimento_cm) VALUES ($1, 150)", [
      PERFIL_ID,
    ]);
    const id = await criarPedido([item(20, 20)]);
    await aprovar(id);
    expect(await estoque()).toBe(10);
    expect(await retalhos()).toEqual([]);
    await reverter(id);
    expect(await retalhos()).toEqual([150]);
    await aprovar(id);
    await setStatus(id, "pronto");
    expect(await retalhos()).toEqual([39.6]);
  });

  test("estoque insuficiente não bloqueia, é registrado e o estorno devolve só o que saiu", async () => {
    await setEstoque(1);
    const id = await criarPedido([item(100, 100)]); // 416 cm + 15% = 2 barras
    await aprovar(id);
    expect(await estoque()).toBe(0);
    const mv = await one<{ observacao: string }>(
      "SELECT observacao FROM estoque_movimentacoes WHERE pedido_id=$1 AND tipo='reserva'",
      [id],
    );
    expect(mv.observacao).toContain("ESTOQUE INSUFICIENTE");
    await reverter(id);
    expect(await estoque()).toBe(1);
  });

  test("retalho abaixo do mínimo configurado é descartado", async () => {
    await db.exec(
      "UPDATE configuracoes_sistema SET valor='200' WHERE chave='estoque.retalho_minimo_cm'",
    );
    try {
      const id = await criarPedido([item(20, 20)]);
      await aprovar(id);
      await setStatus(id, "pronto");
      expect(await retalhos()).toEqual([]);
    } finally {
      await db.exec(
        "UPDATE configuracoes_sistema SET valor='1' WHERE chave='estoque.retalho_minimo_cm'",
      );
    }
  });

  test("falha real no gatilho cancela a operação em vez de sumir", async () => {
    const id = await criarPedido([
      { ...item(20, 20), metadados: { entrada: { molduras: [{ produto_id: "invalido" }] } } },
    ]);
    await expect(aprovar(id)).rejects.toThrow();
    const p = await one<{ status: string }>("SELECT status FROM pedidos WHERE id=$1", [id]);
    expect(p.status).toBe("orcamento");
  });
});

describe("compatibilidade", () => {
  test("reserva criada antes da correção continua sendo estornada", async () => {
    const old = db;
    db = await createMigratedDb({ until: "20261224" });
    try {
      await db.query(
        "INSERT INTO produtos (id, codigo, nome, tipo, largura_cm, estoque) VALUES ($1,'M1','Perfil','perfil_moldura',2,10)",
        [PERFIL_ID],
      );
      const id = await criarPedido([item(60, 80)]);
      await aprovar(id);
      const antes = await estoque();
      expect(antes).toBeLessThan(10);
      await applyMigration(db, "20261224010000_fix_estoque_reservas.sql");
      await reverter(id);
      expect(await estoque()).toBe(10);
    } finally {
      await db.close();
      db = old;
    }
  }, 30_000);

  test("seed de staging roda sobre o schema corrigido", async () => {
    const old = db;
    db = await createMigratedDb();
    try {
      const seed = path.resolve(import.meta.dir, "../supabase/seed/staging_seed.sql");
      const resumo = () =>
        one<{ pedidos: number; aprovados: number; reservas: number; estoque: number }>(
          `SELECT (SELECT count(*)::int FROM pedidos) pedidos,
                  (SELECT count(*)::int FROM pedidos WHERE status = 'aprovado') aprovados,
                  (SELECT count(*)::int FROM reservas_estoque) reservas,
                  (SELECT sum(estoque)::float FROM produtos) estoque`,
        );
      await db.exec(fs.readFileSync(seed, "utf8"));
      const primeira = await resumo();
      expect(primeira).toMatchObject({ pedidos: 5, aprovados: 1 });

      // Idempotente: repetir o seed não baixa estoque de novo
      await db.exec(fs.readFileSync(seed, "utf8"));
      expect(await resumo()).toEqual(primeira);
    } finally {
      await db.close();
      db = old;
    }
  }, 30_000);
});

describe("leitura de predefinições por perfil (RLS)", () => {
  const ATENDIMENTO = "b0000000-0000-4000-8000-000000000001";

  async function comoAtendimento<T>(sql: string): Promise<T[]> {
    return db.transaction(async (tx) => {
      await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: ATENDIMENTO, role: "authenticated", email: "at@teste.local" }),
      ]);
      await tx.exec("SET LOCAL ROLE authenticated");
      return (await tx.query<T>(sql)).rows;
    });
  }

  beforeAll(async () => {
    await db.exec(`
      INSERT INTO app_users (id, name, email, status) VALUES ('${ATENDIMENTO}', 'At', 'at@teste.local', 'active');
      INSERT INTO auth_identities (app_user_id, provider, provider_subject) VALUES ('${ATENDIMENTO}', 'supabase', '${ATENDIMENTO}');
      INSERT INTO user_roles (user_id, role_id) SELECT '${ATENDIMENTO}', id FROM roles WHERE code = 'atendimento';
    `);
  });

  test("Atendimento lê parcelas e dados da empresa, mas não altera", async () => {
    const rows = await comoAtendimento<{ chave: string }>(
      "SELECT chave FROM configuracoes_sistema",
    );
    const chaves = rows.map((r) => r.chave);
    expect(chaves).toContain("pagamentos.max_parcelas");
    expect(chaves).toContain("empresa.nome");
    const alteradas = await comoAtendimento(
      "UPDATE configuracoes_sistema SET valor='12' WHERE chave='pagamentos.max_parcelas' RETURNING chave",
    );
    expect(alteradas).toEqual([]);
  });

  test("Atendimento aprova pedido e a reserva é feita", async () => {
    const id = await criarPedido([item(20, 20)]);
    await db.query(
      "INSERT INTO pagamentos (pedido_id, forma_pagamento, status, valor) VALUES ($1,'pix','pago',100)",
      [id],
    );
    await comoAtendimento(`UPDATE pedidos SET status='aprovado' WHERE id='${id}'`);
    expect(await estoque()).toBe(9);
    const mv = await one<{ usuario: string }>(
      "SELECT usuario FROM estoque_movimentacoes WHERE pedido_id=$1",
      [id],
    );
    expect(mv.usuario).toBe("at@teste.local");
  });

  test("rotinas internas não são executáveis pelo navegador", async () => {
    await expect(
      comoAtendimento("SELECT processar_reserva_pedido_impl(gen_random_uuid())"),
    ).rejects.toThrow(/permission denied/);
  });
});
