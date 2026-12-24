-- ============================================================================
-- ART FRAME HUB — Seed SQL do Ambiente STAGING (Supabase & PostgreSQL Local)
-- ============================================================================
-- ATENÇÃO: Execute EXCLUSIVAMENTE no banco de dados de STAGING/HOMOLOGAÇÃO.
-- NUNCA execute este script em produção.
-- Idempotente: utiliza ON CONFLICT DO UPDATE / DO NOTHING.
-- ============================================================================

BEGIN;

-- 1. Usuários internos de teste RBAC (6 perfis oficiais + 1 inativo)
INSERT INTO public.app_users (id, name, email, status)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'Admin Staging (Teste)', 'admin.staging@artframehub.local', 'active'),
  ('10000000-0000-4000-8000-000000000002', 'Atendimento Staging (Teste)', 'atendimento.staging@artframehub.local', 'active'),
  ('10000000-0000-4000-8000-000000000003', 'Financeiro Staging (Teste)', 'financeiro.staging@artframehub.local', 'active'),
  ('10000000-0000-4000-8000-000000000004', 'Estoque Staging (Teste)', 'estoque.staging@artframehub.local', 'active'),
  ('10000000-0000-4000-8000-000000000005', 'Produção Staging (Teste)', 'producao.staging@artframehub.local', 'active'),
  ('10000000-0000-4000-8000-000000000006', 'Consulta Staging (Teste)', 'consulta.staging@artframehub.local', 'active'),
  ('10000000-0000-4000-8000-000000000007', 'Usuário Inativo Staging (Teste)', 'inativo.staging@artframehub.local', 'inactive')
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  email = EXCLUDED.email,
  status = EXCLUDED.status;

-- Vínculo dos usuários de teste aos perfis RBAC existentes em public.roles
INSERT INTO public.user_roles (user_id, role_id)
SELECT u.user_id, r.id
FROM (
  VALUES
    ('10000000-0000-4000-8000-000000000001'::uuid, 'admin'),
    ('10000000-0000-4000-8000-000000000002'::uuid, 'atendimento'),
    ('10000000-0000-4000-8000-000000000003'::uuid, 'financeiro'),
    ('10000000-0000-4000-8000-000000000004'::uuid, 'estoque'),
    ('10000000-0000-4000-8000-000000000005'::uuid, 'producao'),
    ('10000000-0000-4000-8000-000000000006'::uuid, 'consulta'),
    ('10000000-0000-4000-8000-000000000007'::uuid, 'consulta')
) AS u(user_id, role_code)
JOIN public.roles r ON r.code = u.role_code
ON CONFLICT (user_id, role_id) DO NOTHING;

-- 2. Clientes fictícios
INSERT INTO public.clientes (id, nome, cpf_cnpj, email, telefone, whatsapp, endereco, observacoes)
VALUES
  ('20000000-0000-4000-8000-000000000001', 'Galeria Horizonte Arte (STAGING)', '11.222.333/0001-81', 'contato@galeriahorizonte.staging.local', '(11) 90000-0001', '5511900000001', 'Av. das Artes Fictícias, 100 — São Paulo/SP', 'Cliente fictício de homologação.'),
  ('20000000-0000-4000-8000-000000000002', 'Studio Veredas Arquitetura (STAGING)', '22.333.444/0001-92', 'projetos@studioveredas.staging.local', '(11) 90000-0002', '5511900000002', 'Rua Modelo, 240 — Campinas/SP', 'Cliente fictício para testes de pedidos recorrentes.'),
  ('20000000-0000-4000-8000-000000000003', 'Marina Costa Fotografia (STAGING)', '123.456.789-00', 'marina.costa@staging.local', '(11) 90000-0003', '5511900000003', 'Rua das Molduras Teste, 55 — Curitiba/PR', 'Pedidos de fotografia fine art com passe-partout.'),
  ('20000000-0000-4000-8000-000000000004', 'Atelier Luz & Forma (STAGING)', '33.444.555/0001-03', 'atelier@luzeforma.staging.local', '(11) 90000-0004', '5511900000004', 'Alameda Homologação, 88 — Belo Horizonte/MG', 'Cliente fictício para validação de produção.'),
  ('20000000-0000-4000-8000-000000000005', 'Carlos Eduardo Mendes (STAGING)', '987.654.321-11', 'carlos.mendes@staging.local', '(11) 90000-0005', '5511900000005', 'Rua Teste Unitário, 12 — Porto Alegre/RS', 'Cliente pessoa física fictício.'),
  ('20000000-0000-4000-8000-000000000006', 'Escritório Nobre Interiores (STAGING)', '44.555.666/0001-14', 'compras@nobreinteriores.staging.local', '(11) 90000-0006', '5511900000006', 'Av. Sandbox, 500 — Rio de Janeiro/RJ', 'Cliente fictício para testes financeiros.')
ON CONFLICT (id) DO NOTHING;

-- 3. Produtos fictícios
INSERT INTO public.produtos (
  id, codigo, nome, tipo, unidade, unidade_venda, unidade_estoque,
  fabricante, fornecedor, acabamento, perfil, largura_cm, altura_cm,
  preco_custo, preco_venda, estoque, estoque_minimo, estoque_minimo_barras, estoque_ideal, ativo
)
VALUES
  ('30000000-0000-4000-8000-000000000001', 'STG-M01', 'Moldura Caixa Preta Fosca 2x3 cm (STAGING)', 'perfil_moldura', 'm', 'm', 'barras', 'Moldurarte Teste', 'Fornecedor Staging A', 'Preto Fosco', '20x30mm', 2, 3, 22.50, 68.00, 18, 5, 5, 20, true),
  ('30000000-0000-4000-8000-000000000002', 'STG-M02', 'Moldura Freijó Natural 3x2 cm (STAGING)', 'perfil_moldura', 'm', 'm', 'barras', 'Moldurarte Teste', 'Fornecedor Staging A', 'Freijó Natural', '30x20mm', 3, 2, 28.00, 84.00, 14, 4, 4, 16, true),
  ('30000000-0000-4000-8000-000000000003', 'STG-M03', 'Moldura Dourada Clássica 4x2,5 cm (STAGING)', 'perfil_moldura', 'm', 'm', 'barras', 'Linha Clássica Teste', 'Fornecedor Staging B', 'Dourado Envelhecido', '40x25mm', 4, 2.5, 35.00, 112.00, 3, 5, 5, 12, true),
  ('30000000-0000-4000-8000-000000000004', 'STG-V01', 'Vidro Comum Incolor 2mm (STAGING)', 'protecao_frontal', 'm2', 'm2', 'm2', 'Vidraçaria Staging', 'Fornecedor Staging B', 'Incolor 2mm', NULL, NULL, NULL, 42.00, 120.00, 25, 6, 0, 30, true),
  ('30000000-0000-4000-8000-000000000005', 'STG-V02', 'Vidro Antirreflexo 2mm (STAGING)', 'protecao_frontal', 'm2', 'm2', 'm2', 'Vidraçaria Staging', 'Fornecedor Staging B', 'Antirreflexo', NULL, NULL, NULL, 85.00, 230.00, 12, 4, 0, 15, true),
  ('30000000-0000-4000-8000-000000000006', 'STG-PP01', 'Passe-Partout Branco Neve Acid-Free (STAGING)', 'passe_partout', 'm2', 'm2', 'chapa', 'Papéis Teste', 'Fornecedor Staging C', 'Branco Neve', NULL, NULL, NULL, 38.00, 115.00, 15, 5, 0, 20, true),
  ('30000000-0000-4000-8000-000000000007', 'STG-FD01', 'Fundo Eucatex 3mm (STAGING)', 'fundo', 'm2', 'm2', 'm2', 'Chapas Staging', 'Fornecedor Staging C', 'Natural 3mm', NULL, NULL, NULL, 18.00, 58.00, 30, 8, 0, 40, true),
  ('30000000-0000-4000-8000-000000000008', 'STG-AC01', 'Kit Pendurador Triângulo + Cabo de Aço (STAGING)', 'acessorio', 'un', 'un', 'un', 'Ferragens Teste', 'Fornecedor Staging C', 'Zincado', NULL, NULL, NULL, 4.50, 18.00, 80, 20, 0, 100, true),
  ('30000000-0000-4000-8000-000000000009', 'STG-SV01', 'Montagem e Acabamento de Quadro (STAGING)', 'servico', 'un', 'un', 'un', 'Interno', 'Interno', 'Padrão', NULL, NULL, NULL, 15.00, 45.00, 999, 0, 0, 999, true)
ON CONFLICT (id) DO NOTHING;

-- 4. Retalhos fictícios
INSERT INTO public.retalhos (id, produto_id, comprimento_cm, status, observacao)
VALUES
  ('70000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 115, 'disponivel', 'Retalho fictício disponível (STAGING).'),
  ('70000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', 92, 'disponivel', 'Retalho Freijó fictício (STAGING).')
ON CONFLICT (id) DO NOTHING;

-- 5. Ordens de Produção fictícias
INSERT INTO public.ordem_producao (id, numero, status, observacoes)
VALUES
  ('60000000-0000-4000-8000-000000000001', 9001, 'aberta', 'OP fictícia em andamento para testes (STAGING).'),
  ('60000000-0000-4000-8000-000000000002', 9002, 'concluida', 'OP fictícia concluída para testes (STAGING).')
ON CONFLICT (id) DO NOTHING;

-- 6. Pedidos fictícios em todos os status do fluxo
-- O pedido 90002 entra como orçamento e é aprovado no passo 10: `tg_validar_status_pedido` só
-- aceita pedido aprovado que já tenha pagamento registrado.
INSERT INTO public.pedidos (id, numero_pedido, cliente_id, status, forma_pagamento, valor_total, observacoes, ordem_producao_id)
VALUES
  ('40000000-0000-4000-8000-000000000001', 90001, '20000000-0000-4000-8000-000000000001', 'orcamento', 'pix', 420.00, 'Orçamento fictício aguardando aprovação (STAGING).', NULL),
  ('40000000-0000-4000-8000-000000000002', 90002, '20000000-0000-4000-8000-000000000002', 'orcamento', 'cartao_credito', 680.00, 'Pedido aprovado pronto para OP (STAGING).', NULL),
  ('40000000-0000-4000-8000-000000000003', 90003, '20000000-0000-4000-8000-000000000003', 'em_producao', 'pix', 540.00, 'Pedido vinculado à OP #9001 (STAGING).', '60000000-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000004', 90004, '20000000-0000-4000-8000-000000000004', 'pronto', 'cartao_debito', 390.00, 'Pedido pronto para retirada (STAGING).', '60000000-0000-4000-8000-000000000002'),
  ('40000000-0000-4000-8000-000000000005', 90005, '20000000-0000-4000-8000-000000000005', 'entregue', 'dinheiro', 295.00, 'Pedido entregue e quitado (STAGING).', '60000000-0000-4000-8000-000000000002')
ON CONFLICT (id) DO NOTHING;

-- 7. Itens de Pedido fictícios
INSERT INTO public.pedido_itens (id, pedido_id, produto_id, descricao, largura_cm, altura_cm, quantidade, valor_unitario, valor_total, metadados)
VALUES
  ('41000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'Quadro Fine Art 50x70 — Moldura Caixa Preta + Vidro Comum', 50, 70, 1, 420.00, 420.00, '{"staging_fixture": true}'::jsonb),
  ('41000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', 'Conjunto 2 Quadros 40x60 — Moldura Freijó + Antirreflexo', 40, 60, 2, 340.00, 680.00, '{"staging_fixture": true}'::jsonb),
  ('41000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000001', 'Fotografia 60x80 com Passe-Partout Branco + Caixa Preta', 60, 80, 1, 540.00, 540.00, '{"staging_fixture": true}'::jsonb),
  ('41000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000003', 'Tela 45x60 — Moldura Dourada Clássica', 45, 60, 1, 390.00, 390.00, '{"staging_fixture": true}'::jsonb),
  ('41000000-0000-4000-8000-000000000005', '40000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000002', 'Gravura 30x40 — Moldura Freijó + Vidro Incolor', 30, 40, 1, 295.00, 295.00, '{"staging_fixture": true}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- 8. Itens de Ordem de Produção fictícios
INSERT INTO public.ordem_producao_itens (id, ordem_producao_id, pedido_id, item_pedido_id, preparado, possui_problema)
VALUES
  ('61000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', '41000000-0000-4000-8000-000000000003', false, false),
  ('61000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000004', '41000000-0000-4000-8000-000000000004', true, false)
ON CONFLICT (id) DO NOTHING;

-- 9. Pagamentos fictícios
INSERT INTO public.pagamentos (id, pedido_id, forma_pagamento, status, valor, observacoes)
VALUES
  ('50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'cartao_credito', 'parcial', 340.00, 'Sinal 50% (STAGING).'),
  ('50000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', 'pix', 'pago', 540.00, 'Pagamento integral fictício (STAGING).'),
  ('50000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004', 'cartao_debito', 'pendente', 390.00, 'Saldo pendente na retirada (STAGING).'),
  ('50000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000005', 'dinheiro', 'pago', 295.00, 'Quitação integral fictícia (STAGING).')
ON CONFLICT (id) DO NOTHING;

-- 10. Aprovação do pedido 90002, agora com sinal registrado
UPDATE public.pedidos
SET status = 'aprovado'
WHERE id = '40000000-0000-4000-8000-000000000002' AND status = 'orcamento';

COMMIT;
