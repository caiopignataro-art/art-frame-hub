import type { SystemRoleCode } from "@/types/permissions";

export interface StagingUserFixture {
  id: string;
  name: string;
  email: string;
  roleCode: SystemRoleCode;
  status: "active" | "inactive";
  description: string;
}

export interface StagingClienteFixture {
  id: string;
  nome: string;
  cpf_cnpj: string;
  email: string;
  telefone: string;
  whatsapp: string;
  endereco: string;
  observacoes: string;
}

export interface StagingProdutoFixture {
  id: string;
  codigo: string;
  nome: string;
  tipo: "perfil_moldura" | "protecao_frontal" | "passe_partout" | "fundo" | "acessorio" | "servico";
  unidade: string;
  unidade_venda: string;
  unidade_estoque: string;
  fabricante: string;
  fornecedor: string;
  acabamento: string;
  perfil: string | null;
  largura_cm: number | null;
  altura_cm: number | null;
  preco_custo: number;
  preco_venda: number;
  estoque: number;
  estoque_minimo: number;
  estoque_minimo_barras: number;
  estoque_ideal: number;
  ativo: boolean;
}

export interface StagingPedidoFixture {
  id: string;
  numero_pedido: number;
  cliente_id: string;
  status: "orcamento" | "aprovado" | "em_producao" | "pronto" | "entregue";
  forma_pagamento: "pix" | "cartao_credito" | "cartao_debito" | "dinheiro" | "transferencia";
  valor_total: number;
  observacoes: string;
  ordem_producao_id: string | null;
}

export interface StagingPedidoItemFixture {
  id: string;
  pedido_id: string;
  produto_id: string;
  descricao: string;
  largura_cm: number;
  altura_cm: number;
  quantidade: number;
  valor_unitario: number;
  valor_total: number;
  metadados: Record<string, unknown>;
}

export interface StagingPagamentoFixture {
  id: string;
  pedido_id: string;
  forma_pagamento: "pix" | "cartao_credito" | "cartao_debito" | "dinheiro" | "transferencia";
  status: "pago" | "parcial" | "pendente";
  valor: number;
  observacoes: string;
}

export interface StagingRetalhoFixture {
  id: string;
  produto_id: string;
  comprimento_cm: number;
  status: "disponivel";
  observacao: string;
}

export interface StagingOrdemProducaoFixture {
  id: string;
  numero: number;
  status: "aberta" | "concluida";
  observacoes: string;
}

export interface StagingOrdemProducaoItemFixture {
  id: string;
  ordem_producao_id: string;
  pedido_id: string;
  item_pedido_id: string;
  preparado: boolean;
  possui_problema: boolean;
}

/**
 * Usuários fictícios de STAGING mapeados 1:1 aos 6 perfis RBAC oficiais do ERP
 * + 1 usuário inativo para testes de bloqueio de acesso.
 * Todos utilizam domínio fictício `.staging.local` (sem e-mails reais).
 */
export const STAGING_USERS: readonly StagingUserFixture[] = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    name: "Admin Staging (Teste)",
    email: "admin.staging@artframehub.local",
    roleCode: "admin",
    status: "active",
    description: "Acesso administrativo total (63 permissões), gestão de usuários e perfis.",
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    name: "Atendimento Staging (Teste)",
    email: "atendimento.staging@artframehub.local",
    roleCode: "atendimento",
    status: "active",
    description: "Comercial: clientes, calculadora, orçamentos, pedidos e sinal financeiro.",
  },
  {
    id: "10000000-0000-4000-8000-000000000003",
    name: "Financeiro Staging (Teste)",
    email: "financeiro.staging@artframehub.local",
    roleCode: "financeiro",
    status: "active",
    description: "Gestão completa de pagamentos, recebimentos e consulta comercial.",
  },
  {
    id: "10000000-0000-4000-8000-000000000004",
    name: "Estoque Staging (Teste)",
    email: "estoque.staging@artframehub.local",
    roleCode: "estoque",
    status: "active",
    description: "Gestão de estoque, retalhos, movimentações e catálogo de produtos.",
  },
  {
    id: "10000000-0000-4000-8000-000000000005",
    name: "Produção Staging (Teste)",
    email: "producao.staging@artframehub.local",
    roleCode: "producao",
    status: "active",
    description: "Gestão de Ordens de Produção (OP), preparação de itens e apontamentos.",
  },
  {
    id: "10000000-0000-4000-8000-000000000006",
    name: "Consulta Staging (Teste)",
    email: "consulta.staging@artframehub.local",
    roleCode: "consulta",
    status: "active",
    description: "Acesso exclusivo de leitura aos módulos operacionais do ERP.",
  },
  {
    id: "10000000-0000-4000-8000-000000000007",
    name: "Usuário Inativo Staging (Teste)",
    email: "inativo.staging@artframehub.local",
    roleCode: "consulta",
    status: "inactive",
    description: "Conta desativada para validar bloqueio de login e revogação de sessão.",
  },
];

export const STAGING_CLIENTES: readonly StagingClienteFixture[] = [
  {
    id: "20000000-0000-4000-8000-000000000001",
    nome: "Galeria Horizonte Arte (STAGING)",
    cpf_cnpj: "11.222.333/0001-81",
    email: "contato@galeriahorizonte.staging.local",
    telefone: "(11) 90000-0001",
    whatsapp: "5511900000001",
    endereco: "Av. das Artes Fictícias, 100 — São Paulo/SP",
    observacoes: "Cliente fictício de homologação (galeria parceira).",
  },
  {
    id: "20000000-0000-4000-8000-000000000002",
    nome: "Studio Veredas Arquitetura (STAGING)",
    cpf_cnpj: "22.333.444/0001-92",
    email: "projetos@studioveredas.staging.local",
    telefone: "(11) 90000-0002",
    whatsapp: "5511900000002",
    endereco: "Rua Modelo, 240 — Campinas/SP",
    observacoes: "Cliente fictício para testes de pedidos recorrentes.",
  },
  {
    id: "20000000-0000-4000-8000-000000000003",
    nome: "Marina Costa Fotografia (STAGING)",
    cpf_cnpj: "123.456.789-00",
    email: "marina.costa@staging.local",
    telefone: "(11) 90000-0003",
    whatsapp: "5511900000003",
    endereco: "Rua das Molduras Teste, 55 — Curitiba/PR",
    observacoes: "Pedidos de fotografia fine art com passe-partout.",
  },
  {
    id: "20000000-0000-4000-8000-000000000004",
    nome: "Atelier Luz & Forma (STAGING)",
    cpf_cnpj: "33.444.555/0001-03",
    email: "atelier@luzeforma.staging.local",
    telefone: "(11) 90000-0004",
    whatsapp: "5511900000004",
    endereco: "Alameda Homologação, 88 — Belo Horizonte/MG",
    observacoes: "Cliente fictício para validação de produção e entrega.",
  },
  {
    id: "20000000-0000-4000-8000-000000000005",
    nome: "Carlos Eduardo Mendes (STAGING)",
    cpf_cnpj: "987.654.321-11",
    email: "carlos.mendes@staging.local",
    telefone: "(11) 90000-0005",
    whatsapp: "5511900000005",
    endereco: "Rua Teste Unitário, 12 — Porto Alegre/RS",
    observacoes: "Cliente pessoa física fictício.",
  },
  {
    id: "20000000-0000-4000-8000-000000000006",
    nome: "Escritório Nobre Interiores (STAGING)",
    cpf_cnpj: "44.555.666/0001-14",
    email: "compras@nobreinteriores.staging.local",
    telefone: "(11) 90000-0006",
    whatsapp: "5511900000006",
    endereco: "Av. Sandbox, 500 — Rio de Janeiro/RJ",
    observacoes: "Cliente fictício para testes financeiros e parcelamento.",
  },
];

export const STAGING_PRODUTOS: readonly StagingProdutoFixture[] = [
  {
    id: "30000000-0000-4000-8000-000000000001",
    codigo: "STG-M01",
    nome: "Moldura Caixa Preta Fosca 2x3 cm (STAGING)",
    tipo: "perfil_moldura",
    unidade: "m",
    unidade_venda: "m",
    unidade_estoque: "barras",
    fabricante: "Moldurarte Teste",
    fornecedor: "Fornecedor Staging A",
    acabamento: "Preto Fosco",
    perfil: "20x30mm",
    largura_cm: 2,
    altura_cm: 3,
    preco_custo: 22.5,
    preco_venda: 68.0,
    estoque: 18,
    estoque_minimo: 5,
    estoque_minimo_barras: 5,
    estoque_ideal: 20,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000002",
    codigo: "STG-M02",
    nome: "Moldura Freijó Natural 3x2 cm (STAGING)",
    tipo: "perfil_moldura",
    unidade: "m",
    unidade_venda: "m",
    unidade_estoque: "barras",
    fabricante: "Moldurarte Teste",
    fornecedor: "Fornecedor Staging A",
    acabamento: "Freijó Natural",
    perfil: "30x20mm",
    largura_cm: 3,
    altura_cm: 2,
    preco_custo: 28.0,
    preco_venda: 84.0,
    estoque: 14,
    estoque_minimo: 4,
    estoque_minimo_barras: 4,
    estoque_ideal: 16,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000003",
    codigo: "STG-M03",
    nome: "Moldura Dourada Clássica 4x2,5 cm (STAGING)",
    tipo: "perfil_moldura",
    unidade: "m",
    unidade_venda: "m",
    unidade_estoque: "barras",
    fabricante: "Linha Clássica Teste",
    fornecedor: "Fornecedor Staging B",
    acabamento: "Dourado Envelhecido",
    perfil: "40x25mm",
    largura_cm: 4,
    altura_cm: 2.5,
    preco_custo: 35.0,
    preco_venda: 112.0,
    estoque: 3,
    estoque_minimo: 5,
    estoque_minimo_barras: 5,
    estoque_ideal: 12,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000004",
    codigo: "STG-V01",
    nome: "Vidro Comum Incolor 2mm (STAGING)",
    tipo: "protecao_frontal",
    unidade: "m2",
    unidade_venda: "m2",
    unidade_estoque: "m2",
    fabricante: "Vidraçaria Staging",
    fornecedor: "Fornecedor Staging B",
    acabamento: "Incolor 2mm",
    perfil: null,
    largura_cm: null,
    altura_cm: null,
    preco_custo: 42.0,
    preco_venda: 120.0,
    estoque: 25,
    estoque_minimo: 6,
    estoque_minimo_barras: 0,
    estoque_ideal: 30,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000005",
    codigo: "STG-V02",
    nome: "Vidro Antirreflexo 2mm (STAGING)",
    tipo: "protecao_frontal",
    unidade: "m2",
    unidade_venda: "m2",
    unidade_estoque: "m2",
    fabricante: "Vidraçaria Staging",
    fornecedor: "Fornecedor Staging B",
    acabamento: "Antirreflexo",
    perfil: null,
    largura_cm: null,
    altura_cm: null,
    preco_custo: 85.0,
    preco_venda: 230.0,
    estoque: 12,
    estoque_minimo: 4,
    estoque_minimo_barras: 0,
    estoque_ideal: 15,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000006",
    codigo: "STG-PP01",
    nome: "Passe-Partout Branco Neve Acid-Free (STAGING)",
    tipo: "passe_partout",
    unidade: "m2",
    unidade_venda: "m2",
    unidade_estoque: "chapa",
    fabricante: "Papéis Teste",
    fornecedor: "Fornecedor Staging C",
    acabamento: "Branco Neve",
    perfil: null,
    largura_cm: null,
    altura_cm: null,
    preco_custo: 38.0,
    preco_venda: 115.0,
    estoque: 15,
    estoque_minimo: 5,
    estoque_minimo_barras: 0,
    estoque_ideal: 20,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000007",
    codigo: "STG-FD01",
    nome: "Fundo Eucatex 3mm (STAGING)",
    tipo: "fundo",
    unidade: "m2",
    unidade_venda: "m2",
    unidade_estoque: "m2",
    fabricante: "Chapas Staging",
    fornecedor: "Fornecedor Staging C",
    acabamento: "Natural 3mm",
    perfil: null,
    largura_cm: null,
    altura_cm: null,
    preco_custo: 18.0,
    preco_venda: 58.0,
    estoque: 30,
    estoque_minimo: 8,
    estoque_minimo_barras: 0,
    estoque_ideal: 40,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000008",
    codigo: "STG-AC01",
    nome: "Kit Pendurador Triângulo + Cabo de Aço (STAGING)",
    tipo: "acessorio",
    unidade: "un",
    unidade_venda: "un",
    unidade_estoque: "un",
    fabricante: "Ferragens Teste",
    fornecedor: "Fornecedor Staging C",
    acabamento: "Zincado",
    perfil: null,
    largura_cm: null,
    altura_cm: null,
    preco_custo: 4.5,
    preco_venda: 18.0,
    estoque: 80,
    estoque_minimo: 20,
    estoque_minimo_barras: 0,
    estoque_ideal: 100,
    ativo: true,
  },
  {
    id: "30000000-0000-4000-8000-000000000009",
    codigo: "STG-SV01",
    nome: "Montagem e Acabamento de Quadro (STAGING)",
    tipo: "servico",
    unidade: "un",
    unidade_venda: "un",
    unidade_estoque: "un",
    fabricante: "Interno",
    fornecedor: "Interno",
    acabamento: "Padrão",
    perfil: null,
    largura_cm: null,
    altura_cm: null,
    preco_custo: 15.0,
    preco_venda: 45.0,
    estoque: 999,
    estoque_minimo: 0,
    estoque_minimo_barras: 0,
    estoque_ideal: 999,
    ativo: true,
  },
];

export const STAGING_ORDENS_PRODUCAO: readonly StagingOrdemProducaoFixture[] = [
  {
    id: "60000000-0000-4000-8000-000000000001",
    numero: 9001,
    status: "aberta",
    observacoes: "OP fictícia em andamento para testes de preparação de componentes.",
  },
  {
    id: "60000000-0000-4000-8000-000000000002",
    numero: 9002,
    status: "concluida",
    observacoes: "OP fictícia concluída para validação de histórico e arquivamento.",
  },
];

export const STAGING_PEDIDOS: readonly StagingPedidoFixture[] = [
  {
    id: "40000000-0000-4000-8000-000000000001",
    numero_pedido: 90001,
    cliente_id: STAGING_CLIENTES[0]!.id,
    status: "orcamento",
    forma_pagamento: "pix",
    valor_total: 420.0,
    observacoes: "Orçamento fictício aguardando aprovação comercial (STAGING).",
    ordem_producao_id: null,
  },
  {
    id: "40000000-0000-4000-8000-000000000002",
    numero_pedido: 90002,
    cliente_id: STAGING_CLIENTES[1]!.id,
    status: "aprovado",
    forma_pagamento: "cartao_credito",
    valor_total: 680.0,
    observacoes: "Pedido aprovado pronto para entrar em Ordem de Produção (STAGING).",
    ordem_producao_id: null,
  },
  {
    id: "40000000-0000-4000-8000-000000000003",
    numero_pedido: 90003,
    cliente_id: STAGING_CLIENTES[2]!.id,
    status: "em_producao",
    forma_pagamento: "pix",
    valor_total: 540.0,
    observacoes: "Pedido vinculado à OP #9001 em produção (STAGING).",
    ordem_producao_id: STAGING_ORDENS_PRODUCAO[0]!.id,
  },
  {
    id: "40000000-0000-4000-8000-000000000004",
    numero_pedido: 90004,
    cliente_id: STAGING_CLIENTES[3]!.id,
    status: "pronto",
    forma_pagamento: "cartao_debito",
    valor_total: 390.0,
    observacoes: "Pedido pronto aguardando retirada pelo cliente (STAGING).",
    ordem_producao_id: STAGING_ORDENS_PRODUCAO[1]!.id,
  },
  {
    id: "40000000-0000-4000-8000-000000000005",
    numero_pedido: 90005,
    cliente_id: STAGING_CLIENTES[4]!.id,
    status: "entregue",
    forma_pagamento: "dinheiro",
    valor_total: 295.0,
    observacoes: "Pedido entregue e quitado para validação de faturamento (STAGING).",
    ordem_producao_id: STAGING_ORDENS_PRODUCAO[1]!.id,
  },
];

export const STAGING_PEDIDO_ITENS: readonly StagingPedidoItemFixture[] = [
  {
    id: "41000000-0000-4000-8000-000000000001",
    pedido_id: STAGING_PEDIDOS[0]!.id,
    produto_id: STAGING_PRODUTOS[0]!.id,
    descricao: "Quadro Fine Art 50x70 — Moldura Caixa Preta + Vidro Comum",
    largura_cm: 50,
    altura_cm: 70,
    quantidade: 1,
    valor_unitario: 420.0,
    valor_total: 420.0,
    metadados: {
      staging_fixture: true,
      perfil_produto_id: STAGING_PRODUTOS[0]!.id,
      protecao_produto_id: STAGING_PRODUTOS[3]!.id,
      fundo_produto_id: STAGING_PRODUTOS[6]!.id,
    },
  },
  {
    id: "41000000-0000-4000-8000-000000000002",
    pedido_id: STAGING_PEDIDOS[1]!.id,
    produto_id: STAGING_PRODUTOS[1]!.id,
    descricao: "Conjunto 2 Quadros 40x60 — Moldura Freijó + Antirreflexo",
    largura_cm: 40,
    altura_cm: 60,
    quantidade: 2,
    valor_unitario: 340.0,
    valor_total: 680.0,
    metadados: {
      staging_fixture: true,
      perfil_produto_id: STAGING_PRODUTOS[1]!.id,
      protecao_produto_id: STAGING_PRODUTOS[4]!.id,
      fundo_produto_id: STAGING_PRODUTOS[6]!.id,
    },
  },
  {
    id: "41000000-0000-4000-8000-000000000003",
    pedido_id: STAGING_PEDIDOS[2]!.id,
    produto_id: STAGING_PRODUTOS[0]!.id,
    descricao: "Fotografia 60x80 com Passe-Partout Branco + Caixa Preta",
    largura_cm: 60,
    altura_cm: 80,
    quantidade: 1,
    valor_unitario: 540.0,
    valor_total: 540.0,
    metadados: {
      staging_fixture: true,
      perfil_produto_id: STAGING_PRODUTOS[0]!.id,
      protecao_produto_id: STAGING_PRODUTOS[4]!.id,
      passe_partout_produto_id: STAGING_PRODUTOS[5]!.id,
      fundo_produto_id: STAGING_PRODUTOS[6]!.id,
    },
  },
  {
    id: "41000000-0000-4000-8000-000000000004",
    pedido_id: STAGING_PEDIDOS[3]!.id,
    produto_id: STAGING_PRODUTOS[2]!.id,
    descricao: "Tela 45x60 — Moldura Dourada Clássica",
    largura_cm: 45,
    altura_cm: 60,
    quantidade: 1,
    valor_unitario: 390.0,
    valor_total: 390.0,
    metadados: {
      staging_fixture: true,
      perfil_produto_id: STAGING_PRODUTOS[2]!.id,
      fundo_produto_id: STAGING_PRODUTOS[6]!.id,
    },
  },
  {
    id: "41000000-0000-4000-8000-000000000005",
    pedido_id: STAGING_PEDIDOS[4]!.id,
    produto_id: STAGING_PRODUTOS[1]!.id,
    descricao: "Gravura 30x40 — Moldura Freijó + Vidro Incolor",
    largura_cm: 30,
    altura_cm: 40,
    quantidade: 1,
    valor_unitario: 295.0,
    valor_total: 295.0,
    metadados: {
      staging_fixture: true,
      perfil_produto_id: STAGING_PRODUTOS[1]!.id,
      protecao_produto_id: STAGING_PRODUTOS[3]!.id,
      fundo_produto_id: STAGING_PRODUTOS[6]!.id,
    },
  },
];

export const STAGING_ORDEM_PRODUCAO_ITENS: readonly StagingOrdemProducaoItemFixture[] = [
  {
    id: "61000000-0000-4000-8000-000000000001",
    ordem_producao_id: STAGING_ORDENS_PRODUCAO[0]!.id,
    pedido_id: STAGING_PEDIDOS[2]!.id,
    item_pedido_id: STAGING_PEDIDO_ITENS[2]!.id,
    preparado: false,
    possui_problema: false,
  },
  {
    id: "61000000-0000-4000-8000-000000000002",
    ordem_producao_id: STAGING_ORDENS_PRODUCAO[1]!.id,
    pedido_id: STAGING_PEDIDOS[3]!.id,
    item_pedido_id: STAGING_PEDIDO_ITENS[3]!.id,
    preparado: true,
    possui_problema: false,
  },
];

export const STAGING_PAGAMENTOS: readonly StagingPagamentoFixture[] = [
  {
    id: "50000000-0000-4000-8000-000000000001",
    pedido_id: STAGING_PEDIDOS[1]!.id,
    forma_pagamento: "cartao_credito",
    status: "parcial",
    valor: 340.0,
    observacoes: "Sinal 50% registrado em ambiente STAGING.",
  },
  {
    id: "50000000-0000-4000-8000-000000000002",
    pedido_id: STAGING_PEDIDOS[2]!.id,
    forma_pagamento: "pix",
    status: "pago",
    valor: 540.0,
    observacoes: "Pagamento integral fictício (PIX STAGING).",
  },
  {
    id: "50000000-0000-4000-8000-000000000003",
    pedido_id: STAGING_PEDIDOS[3]!.id,
    forma_pagamento: "cartao_debito",
    status: "pendente",
    valor: 390.0,
    observacoes: "Saldo pendente na retirada (STAGING).",
  },
  {
    id: "50000000-0000-4000-8000-000000000004",
    pedido_id: STAGING_PEDIDOS[4]!.id,
    forma_pagamento: "dinheiro",
    status: "pago",
    valor: 295.0,
    observacoes: "Quitação integral fictícia (STAGING).",
  },
];

export const STAGING_RETALHOS: readonly StagingRetalhoFixture[] = [
  {
    id: "70000000-0000-4000-8000-000000000001",
    produto_id: STAGING_PRODUTOS[0]!.id,
    comprimento_cm: 115,
    status: "disponivel",
    observacao: "Retalho fictício disponível para aproveitamento (STAGING).",
  },
  {
    id: "70000000-0000-4000-8000-000000000002",
    produto_id: STAGING_PRODUTOS[1]!.id,
    comprimento_cm: 92,
    status: "disponivel",
    observacao: "Retalho Freijó fictício (STAGING).",
  },
];
