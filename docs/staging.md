# ART FRAME HUB — Guia do Ambiente de Homologação (STAGING)

## 1. Visão Geral e Garantias de Isolamento

O ambiente **STAGING** do ART FRAME HUB foi projetado para permitir que a equipe teste todos os fluxos reais do ERP com segurança total, **sem qualquer risco para produção**:

- **Banco de dados isolado**: trava fail-closed (`validateStagingDatabaseIsolation`) bloqueia inicialização ou execução de scripts caso `SUPABASE_URL` coincida com o projeto de produção (`dsfsokwrybrihesazyxw`).
- **Sessões e cookies isolados**: em STAGING, os cookies HttpOnly utilizam prefixo exclusivo (`afh_stg_access_token` e `afh_stg_refresh_token`), evitando colisão de sessão com produção.
- **Login próprio do ERP**: usa o fluxo `/login` próprio do ART FRAME HUB com RBAC completo (6 perfis e 63 permissões), sem exigir contas Lovable.
- **Identificação visual permanente**: banner amarelo no topo (`STAGING / AMBIENTE DE TESTES`), selo `STAGING` no cabeçalho/login e título de aba `[STAGING] Art Frame Hub — Ambiente de Testes`.
- **Bloqueio de integrações externas**: WhatsApp real (`wa.me`), envio externo de e-mails (`resetPasswordForEmail` / `inviteUserByEmail`), gateways de pagamento e webhooks são bloqueados automaticamente em STAGING.
- **Compatível com PostgreSQL local**: preserva integralmente a arquitetura `Database Provider` (`DATABASE_PROVIDER=supabase | postgresql`) e disponibiliza scripts SQL puros (`supabase/seed/staging_seed.sql` e `supabase/seed/staging_reset.sql`).

## 2. Configuração do Ambiente STAGING

1. Crie um projeto **Supabase dedicado para STAGING** (ou uma instância PostgreSQL local futura) separado do projeto de produção.
2. Aplique todas as migrations da pasta `supabase/migrations/` em ordem cronológica no projeto de STAGING.
3. Copie `.env.staging.example` para `.env.staging` (ignorado pelo git) e preencha exclusivamente com URL e chaves do projeto **STAGING**:
   ```bash
   cp .env.staging.example .env.staging
   ```
4. Execute o seed de usuários e dados fictícios:
   ```bash
   APP_ENV=staging bun run staging:seed
   ```
5. Inicie a aplicação em modo STAGING:
   ```bash
   APP_ENV=staging npm run dev:staging
   ```
   Ou gere o build de STAGING para publicação em servidor/preview dedicado:
   ```bash
   APP_ENV=staging npm run build:staging
   ```

## 3. Usuários e Perfis de Teste RBAC

A senha padrão (configurável em `STAGING_SEED_DEFAULT_PASSWORD` no `.env.staging`) é `Staging@ArtFrame2026!`.

| E-mail | Perfil RBAC | Status | Escopo de Teste |
| :--- | :--- | :--- | :--- |
| `admin.staging@artframehub.local` | `admin` (Administrador) | `active` | Acesso total (63 permissões), gestão de usuários, perfis e configurações |
| `atendimento.staging@artframehub.local` | `atendimento` (Atendimento) | `active` | Clientes, calculadora, orçamentos, pedidos e registro de sinal |
| `financeiro.staging@artframehub.local` | `financeiro` (Financeiro) | `active` | Gestão completa de pagamentos e consulta comercial |
| `estoque.staging@artframehub.local` | `estoque` (Estoque) | `active` | Estoque de barras, retalhos, movimentações e catálogo de produtos |
| `producao.staging@artframehub.local` | `producao` (Produção) | `active` | Fluxo de produção, Ordens de Produção (OP) e apontamentos |
| `consulta.staging@artframehub.local` | `consulta` (Consulta) | `active` | Somente leitura nos módulos operacionais |
| `inativo.staging@artframehub.local` | `consulta` (Inativo) | `inactive` | Validação de bloqueio de login e revogação de acesso |

## 4. Como Resetar os Dados de STAGING

Para limpar todos os dados operacionais fictícios e restaurar o estado inicial limpo (preservando schema, migrations, perfis e permissões):

```bash
APP_ENV=staging bun run staging:reset -- --confirm-staging-reset
```

No futuro com PostgreSQL local (`DATABASE_PROVIDER=postgresql`), execute diretamente:
```bash
psql "$STAGING_DATABASE_URL" -f supabase/seed/staging_reset.sql
psql "$STAGING_DATABASE_URL" -f supabase/seed/staging_seed.sql
```
