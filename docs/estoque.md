# Módulo: Estoque Inteligente de Molduras

## Objetivo
Controlar automaticamente o estoque de molduras (perfis) a partir dos pedidos,
priorizando o uso de retalhos antes de barras novas e gerando ordens de
produção com todas as medidas necessárias.

Os perfis são alimentados exclusivamente pela importação XLSX
(módulo Produtos → Importação). O campo `Quantidade` da planilha
representa **número de barras disponíveis**.

## Configurações (`configuracoes_sistema`)

| Chave | Padrão | Significado |
|---|---|---|
| `estoque.comprimento_barra_cm` | 270 | Comprimento de cada barra de moldura |
| `estoque.perda_corte_percentual` | 15 | % somado ao consumo para cobrir perdas no corte |
| `estoque.estoque_minimo_barras_default` | 2 | Mínimo para perfis sem valor próprio nem do fabricante |
| `estoque.retalho_minimo_cm` | 1 | Menor sobra que vira retalho |

Tudo editável em `/configuracoes`. O catálogo completo, com limites e padrões, fica em
`src/lib/config/system-settings.ts`.

**Estoque mínimo:** produto (`estoque_minimo_barras`) → fabricante → padrão geral. Zero significa
"não definido".

## Regra de consumo da moldura

```
perimetro_cm = (peça horizontal + peça vertical) * 2 * quantidade
consumo_cm   = perimetro_cm * (1 + perda_corte/100)
barras       = maior entre o plano de corte da calculadora e CEIL(consumo / comprimento da barra)
```

As peças **já incluem** a largura do perfil (`largura_final_cm` da calculadora também).

### Exemplo
Arte 20×20, perfil de 2 cm, perda 15%: peças de 24 cm, perímetro 96 cm, consumo **110,4 cm**.
Baixa **1 barra**; na conclusão entra um retalho de 159,6 cm.

## Fluxo de estoque (triggers no banco)

| Evento | Ação automática |
|---|---|
| Pedido sai de `orcamento` | `processar_reserva_pedido` |
| Pedido volta para `orcamento` | `estornar_reservas_pedido` |
| Item incluído em pedido `aprovado`/`em_producao` | Reserva o item |
| Item ou pedido excluído | Estorna antes da exclusão |
| `status → pronto`/`entregue` | `consumir_reservas_pedido` (gera retalhos) |

Falhas nesses gatilhos **cancelam a operação** e aparecem na tela.

### `processar_reserva_pedido(pedido_id)`
Idempotente por item. Para cada moldura:
1. Procura o **menor retalho** disponível que atenda ao consumo inteiro.
2. Sem retalho, baixa **barras inteiras** e grava `quantidade_barras` e `sobras_cm` na reserva.
3. Se faltar estoque, não bloqueia: baixa o que houver e registra `ESTOQUE INSUFICIENTE` na movimentação.
4. Cria a ficha de consumo em `ordens_producao`.

### `consumir_reservas_pedido(pedido_id)`
Marca a reserva como `consumida` e transforma `sobras_cm` em retalhos.

### `estornar_reservas_pedido(pedido_id)`
Devolve exatamente as barras baixadas ou reativa o retalho usado.

> Reservas anteriores a 24/12/2026 não têm `quantidade_barras` e seguem a regra antiga no estorno.
> Saldos antigos não foram recalculados; faça uma contagem física após aplicar a migration.

## Tabelas

- `configuracoes_sistema` — chave/valor JSONB
- `estoque_movimentacoes` — auditoria (tipo, qtd_cm, qtd_barras, saldo antes/depois, usuario)
- `retalhos` — sobras (`disponivel`, `usado`, `descartado`)
- `reservas_estoque` — vínculo pedido↔produto com `retalho_id` quando aplicável
- `ordens_producao` — OP por item, com medidas externas e consumos
- `fabricante_estoque_minimo` — mínimo por fabricante

## Métricas (`/estoque`)
- Barras disponíveis · retalhos · perfis abaixo do mínimo
- Valor financeiro do estoque e dos retalhos
- Consumo do mês

## APIs (cliente)
Em `src/lib/services/estoque.service.ts`:
- `listarPerfis()` / `resumo()`
- `listarRetalhos()` / `descartarRetalho()`
- `listarMovimentacoes()` / `listarReservas()` / `listarOrdensProducao()`
- `ajustarEstoque(produtoId, deltaBarras, obs)`
- `setMinimoProduto()` / `setMinimoFabricante()`

Em `src/lib/services/configuracoes.service.ts`:
- `list()` / `getAll()` / `save()`

## Auditoria
Toda movimentação registra em `estoque_movimentacoes`: produto, pedido,
reserva/retalho relacionados, tipo, quantidade (cm e barras),
saldo anterior e posterior, usuário (JWT email ou "sistema") e observação.

## Fluxograma
```
Pedido aprovado
  └── processar_reserva_pedido
        ├── retalho serve? → retalho fica "usado"
        └── senão         → baixa barras inteiras

Pedido volta para Orçamento, ou é excluído
  └── estornar_reservas_pedido → barras/retalhos voltam

Pedido pronto/entregue
  └── consumir_reservas_pedido → reserva vira consumo + sobras viram retalhos
```
