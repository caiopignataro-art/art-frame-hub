import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContextProvider";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Calendar, Search, X } from "lucide-react";
import { PageHeader } from "@/components/erp/PageHeader";
import { PageToolbar } from "@/components/erp/PageToolbar";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { pedidosService } from "@/lib/services/pedidos.service";
import { ordemProducaoService } from "@/lib/services/ordem-producao.service";
import { PedidoDetailDialog } from "@/components/erp/PedidoDetailDialog";
import { formatBRL, formatDate } from "@/lib/format";
import type { PedidoStatus } from "@/types/erp";
import { cn } from "@/lib/utils";
import { productionKeys, productionCache } from "@/lib/services/production-cache";
import { ProductionErrorAlert } from "@/components/production/ProductionErrorAlert";

export const Route = createFileRoute("/producao/")({
  component: ProducaoIndexPage,
});

const COLUMNS: {
  status: PedidoStatus;
  label: string;
  dotClass: string;
  headerBg: string;
}[] = [
  {
    status: "orcamento",
    label: "Orçamento",
    dotClass: "bg-slate-400",
    headerBg: "border-t-2 border-t-slate-400/70",
  },
  {
    status: "aprovado",
    label: "Aprovado",
    dotClass: "bg-blue-500",
    headerBg: "border-t-2 border-t-blue-500/80",
  },
  {
    status: "em_producao",
    label: "Em Produção",
    dotClass: "bg-amber-500",
    headerBg: "border-t-2 border-t-amber-500/80",
  },
  {
    status: "pronto",
    label: "Pronto",
    dotClass: "bg-emerald-500",
    headerBg: "border-t-2 border-t-emerald-500/80",
  },
];

interface ActionDefinition {
  label: string;
  variant?: "default" | "outline" | "destructive" | "ghost";
  minSelection: number;
  maxSelection?: number;
  actionKey: "aprovar" | "arquivar" | "produzir" | "voltar" | "pronto" | "entregue";
}

const KANBAN_ACTIONS_CONFIG: Record<PedidoStatus, ActionDefinition[]> = {
  orcamento: [
    {
      label: "Aprovar",
      variant: "default",
      minSelection: 1,
      maxSelection: 1,
      actionKey: "aprovar",
    },
    {
      label: "Arquivar selecionados",
      variant: "destructive",
      minSelection: 1,
      actionKey: "arquivar",
    },
  ],
  aprovado: [
    { label: "Iniciar produção", variant: "default", minSelection: 1, actionKey: "produzir" },
    { label: "Voltar para Orçamento", variant: "outline", minSelection: 1, actionKey: "voltar" },
  ],
  em_producao: [
    { label: "Finalizar produção", variant: "default", minSelection: 1, actionKey: "pronto" },
    { label: "Voltar para Aprovado", variant: "outline", minSelection: 1, actionKey: "voltar" },
  ],
  pronto: [],
  entregue: [],
};

type SelecaoPorColuna = Partial<Record<PedidoStatus, Set<string>>>;

function ProducaoIndexPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: productionKeys.pedidos,
    queryFn: () => pedidosService.list(),
    staleTime: 15000,
  });
  const [busca, setBusca] = useState("");
  const [selecionado, setSelecionado] = useState<string | null>(null);
  const [selecao, setSelecao] = useState<SelecaoPorColuna>({});
  const [activeSelectionStatus, setActiveSelectionStatus] = useState<PedidoStatus | null>(null);
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [confirmDialogConfig, setConfirmDialogConfig] = useState<{
    title: string;
    description: string;
    actionLabel: string;
    actionVariant?: "default" | "destructive";
    onConfirm: () => void;
  } | null>(null);

  const pedidos = useMemo(() => {
    const raw = data ?? [];
    const q = busca.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter(
      (p) =>
        String(p.numero_pedido).includes(q) || (p.cliente?.nome ?? "").toLowerCase().includes(q),
    );
  }, [data, busca]);

  const statusPorId = useMemo(() => {
    const m = new Map<string, PedidoStatus>();
    for (const p of data ?? []) m.set(p.id, p.status);
    return m;
  }, [data]);

  useEffect(() => {
    setSelecao((prev) => {
      let mudou = false;
      const proximo: SelecaoPorColuna = {};
      for (const [status, ids] of Object.entries(prev) as [PedidoStatus, Set<string>][]) {
        if (!ids || ids.size === 0) continue;
        const filtrado = new Set<string>();
        for (const id of ids) {
          if (statusPorId.get(id) === status) filtrado.add(id);
          else mudou = true;
        }
        if (filtrado.size > 0) proximo[status] = filtrado;
      }
      return mudou ? proximo : prev;
    });
  }, [statusPorId]);

  const toggleSelecao = (status: PedidoStatus, id: string) => {
    setSelecao((prev) => {
      const db = new Set(prev[status] ?? []);
      if (db.has(id)) db.delete(id);
      else db.add(id);
      const proximo: SelecaoPorColuna = { ...prev };
      if (db.size === 0) delete proximo[status];
      else proximo[status] = db;
      return proximo;
    });
  };

  const limparSelecaoColuna = (status: PedidoStatus) => {
    setSelecao((prev) => {
      if (!prev[status]) return prev;
      const proximo = { ...prev };
      delete proximo[status];
      return proximo;
    });
  };

  const { can, canAny } = useAuth();
  const canArchivePedidos = can("pedidos.archive");
  const canCompleteOrder = canAny(["producao.complete_order", "pedidos.update"]);
  const canReopenPedidos = can("pedidos.reopen");
  const canCreateOrder = canAny(["producao.create_order", "producao.create"]);
  const canCancelPedidos = can("pedidos.cancel");

  const canRunColumnAction = (actionKey: string): boolean => {
    if (actionKey === "arquivar") return canArchivePedidos;
    if (actionKey === "finalizar") return canCompleteOrder;
    if (actionKey === "voltar_aprovado") return canReopenPedidos;
    if (actionKey === "produzir") return canCreateOrder;
    if (actionKey === "voltar_orcamento") return canCancelPedidos;
    return false;
  };

  const arquivarLote = useMutation({
    mutationFn: async (ids: string[]) => {
      if (!canArchivePedidos) {
        throw new Error("Você não possui permissão para arquivar pedidos.");
      }
      const validos = ids.filter((id) => statusPorId.get(id) === "orcamento");
      const descartados = ids.length - validos.length;
      if (descartados > 0) {
        toast.info(`${descartados} pedido(s) foram alterados por outro usuário e descartados.`);
      }
      if (validos.length === 0) {
        throw new Error("Nenhum pedido válido restante para arquivar.");
      }
      return pedidosService.arquivarEmLote(validos);
    },
    onSuccess: () => {
      toast.success("Pedidos arquivados com sucesso");
      limparSelecaoColuna("orcamento");
      productionCache.invalidateAfterPedidoStatusChanged(qc);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const finalizarLote = useMutation({
    mutationFn: async (ids: string[]) => {
      if (!canCompleteOrder) {
        throw new Error("Você não possui permissão para finalizar produção de pedidos.");
      }
      const validos = ids.filter((id) => statusPorId.get(id) === "em_producao");
      const descartados = ids.length - validos.length;
      if (descartados > 0) {
        toast.info(
          `${descartados} pedido(s) não estão mais no status Em Produção e foram ignorados.`,
        );
      }
      if (validos.length === 0) {
        throw new Error("Nenhum pedido válido restante para finalizar.");
      }
      return pedidosService.finalizarProducaoEmLote(validos);
    },
    onSuccess: () => {
      toast.success("Produção finalizada com sucesso");
      limparSelecaoColuna("em_producao");
      productionCache.invalidateAfterPedidoStatusChanged(qc);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const voltarParaAprovado = useMutation({
    mutationFn: async (ids: string[]) => {
      if (!canReopenPedidos) {
        throw new Error("Você não possui permissão para retornar pedidos para Aprovado.");
      }
      const validos = ids.filter((id) => statusPorId.get(id) === "em_producao");
      const descartados = ids.length - validos.length;
      if (descartados > 0) {
        toast.info(
          `${descartados} pedido(s) não estão mais no status Em Produção e foram ignorados.`,
        );
      }
      if (validos.length === 0) {
        throw new Error("Nenhum pedido válido restante para retornar.");
      }
      return pedidosService.voltarParaAprovadoEmLote(validos);
    },
    onSuccess: () => {
      toast.success("Pedidos retornados para Aprovado");
      limparSelecaoColuna("em_producao");
      productionCache.invalidateAfterPedidoStatusChanged(qc);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const produzirLote = useMutation({
    mutationFn: async (ids: string[]) => {
      if (!canCreateOrder) {
        throw new Error("Você não possui permissão para criar Ordens de Produção.");
      }
      const validos = ids.filter((id) => statusPorId.get(id) === "aprovado");
      const descartados = ids.length - validos.length;
      if (descartados > 0) {
        toast.info(
          `${descartados} pedido(s) não estão mais com status Aprovado e foram ignorados.`,
        );
      }
      if (validos.length === 0) {
        throw new Error("Nenhum pedido válido restante para produzir.");
      }
      return ordemProducaoService.create({ pedidosIds: validos });
    },
    onSuccess: (opId: string) => {
      toast.success("Ordem de Produção criada com sucesso!");
      limparSelecaoColuna("aprovado");
      productionCache.invalidateAfterOPCreated(qc);
      void navigate({ to: "/producao/ordens/$id", params: { id: opId } });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const voltarLote = useMutation({
    mutationFn: async (ids: string[]) => {
      if (!canCancelPedidos) {
        throw new Error("Você não possui permissão para reverter aprovação de pedidos.");
      }
      const validos = ids.filter((id) => statusPorId.get(id) === "aprovado");
      const descartados = ids.length - validos.length;
      if (descartados > 0) {
        toast.info(
          `${descartados} pedido(s) não estão mais com status Aprovado e foram ignorados.`,
        );
      }
      if (validos.length === 0) {
        throw new Error("Nenhum pedido válido restante para retornar.");
      }

      await Promise.all(validos.map((id) => pedidosService.reverterAprovacao(id)));
    },
    onSuccess: () => {
      toast.success("Pedidos retornados para orçamento");
      limparSelecaoColuna("aprovado");
      productionCache.invalidateAfterPedidoStatusChanged(qc);
      qc.invalidateQueries({ queryKey: ["pagamentos"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const handleActionClick = (
    action: ActionDefinition,
    status: PedidoStatus,
    selecionados: Set<string>,
  ) => {
    const ids = Array.from(selecionados);
    if (action.actionKey === "aprovar") {
      if (ids.length === 1) {
        setSelecionado(ids[0]!);
      }
    } else if (action.actionKey === "arquivar") {
      setConfirmDialogConfig({
        title: "Arquivar pedidos?",
        description: `Deseja arquivar os ${ids.length} pedidos selecionados? Eles serão retirados do fluxo operacional ativo do Kanban.`,
        actionLabel: "Arquivar",
        actionVariant: "destructive",
        onConfirm: () => arquivarLote.mutate(ids),
      });
      setConfirmDialogOpen(true);
    } else if (action.actionKey === "produzir") {
      setConfirmDialogConfig({
        title: "Iniciar produção?",
        description: `Deseja iniciar a produção de ${ids.length} pedido(s) selecionados?`,
        actionLabel: "Confirmar",
        actionVariant: "default",
        onConfirm: () => produzirLote.mutate(ids),
      });
      setConfirmDialogOpen(true);
    } else if (action.actionKey === "voltar") {
      if (status === "aprovado") {
        setConfirmDialogConfig({
          title: "Retornar pedidos para Orçamento?",
          description: `Você está prestes a retornar ${ids.length} pedido(s) selecionados para o status "Orçamento". ATENÇÃO: Todos os registros de pagamentos e sinal associados a estes pedidos serão removidos fisicamente de forma irreversível do Financeiro.`,
          actionLabel: "Confirmar Retorno",
          actionVariant: "destructive",
          onConfirm: () => voltarLote.mutate(ids),
        });
        setConfirmDialogOpen(true);
      } else if (status === "em_producao") {
        setConfirmDialogConfig({
          title: "Retornar pedidos para Aprovado?",
          description: `Confirma o retorno dos ${ids.length} pedidos selecionados para o status Aprovado.`,
          actionLabel: "Confirmar Retorno",
          actionVariant: "default",
          onConfirm: () => voltarParaAprovado.mutate(ids),
        });
        setConfirmDialogOpen(true);
      }
    } else if (action.actionKey === "pronto") {
      setConfirmDialogConfig({
        title: "Finalizar produção?",
        description: `Confirma a conclusão da produção dos ${ids.length} pedidos selecionados e sua movimentação para o status Pronto.`,
        actionLabel: "Finalizar Produção",
        actionVariant: "default",
        onConfirm: () => finalizarLote.mutate(ids),
      });
      setConfirmDialogOpen(true);
    }
  };

  useEffect(() => {
    const statusComSelecao =
      (Object.keys(selecao) as PedidoStatus[]).find((s) => (selecao[s]?.size ?? 0) > 0) ?? null;
    setActiveSelectionStatus((prev) => {
      if (statusComSelecao === null) return null;
      if (prev !== null && (selecao[prev]?.size ?? 0) > 0) return prev;
      return statusComSelecao;
    });
  }, [selecao]);

  const statusAtivo = activeSelectionStatus;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Fluxo de Produção (Kanban)"
        description="Gerencie o avanço operacional dos pedidos, gere lotes de Ordens de Produção e acompanhe prazos de entrega."
      />

      <PageToolbar
        search={busca}
        onSearchChange={setBusca}
        searchPlaceholder="Filtrar cartões por nº do pedido ou cliente…"
        meta={
          statusAtivo ? (
            <span className="text-primary font-medium">
              Seleção ativa na coluna{" "}
              <strong>{COLUMNS.find((c) => c.status === statusAtivo)?.label ?? statusAtivo}</strong>
            </span>
          ) : (
            <span>Selecione um ou mais pedidos de uma coluna para ações em lote</span>
          )
        }
      />

      {isError ? (
        <div className="mx-auto max-w-md py-12">
          <ProductionErrorAlert
            title="Não foi possível carregar o Kanban"
            description="Ocorreu um erro ao carregar os pedidos de produção. Verifique sua conexão e tente novamente."
            onRetry={refetch}
          />
        </div>
      ) : isLoading ? (
        <div
          className="grid gap-4 md:grid-cols-2 xl:grid-cols-4 animate-pulse"
          role="status"
          aria-busy="true"
          aria-label="Carregando fluxo de produção"
        >
          {COLUMNS.map((col) => (
            <Card key={col.status} className="border-border">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center justify-between text-sm">
                  <span>{col.label}</span>
                  <Skeleton className="h-5 w-8 rounded-full" />
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="rounded-md border border-border bg-card p-3 space-y-3">
                    <div className="flex items-start gap-2">
                      <Skeleton className="mt-0.5 h-4 w-4 rounded" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-3 w-16" />
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-1/2" />
                      </div>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4 items-start">
          {COLUMNS.map((col) => {
            const items = pedidos.filter((p) => p.status === col.status);
            const selecionados = selecao[col.status] ?? new Set<string>();
            const qtdSelecionados = selecionados.size;
            const bloqueado = statusAtivo !== null && statusAtivo !== col.status;
            const configActions = KANBAN_ACTIONS_CONFIG[col.status] ?? [];

            return (
              <Card
                key={col.status}
                className={cn(
                  "flex flex-col bg-muted/25 border-border/80",
                  col.headerBg,
                  bloqueado && "opacity-60",
                )}
              >
                <CardHeader className="px-3.5 py-3 border-b border-border/60 bg-card/60">
                  <CardTitle className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-foreground">
                    <span className="inline-flex items-center gap-2">
                      <span className={cn("h-2 w-2 rounded-full", col.dotClass)} />
                      {col.label}
                    </span>
                    <Badge
                      variant="secondary"
                      className="px-1.5 py-0 font-mono text-[11px] tabular-nums"
                    >
                      {items.length}
                    </Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 p-2.5">
                  {qtdSelecionados > 0 && (
                    <div
                      className="flex flex-col gap-2 rounded-md border border-primary/35 bg-primary/5 p-2.5 text-xs"
                      role="toolbar"
                      aria-label={`Ações para ${col.label}`}
                    >
                      <div className="flex items-center justify-between font-medium text-foreground">
                        <span>
                          {qtdSelecionados} selecionado{qtdSelecionados > 1 ? "s" : ""}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 w-6 p-0"
                          onClick={() => limparSelecaoColuna(col.status)}
                          aria-label="Cancelar seleção"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>

                      {configActions.filter((act) => canRunColumnAction(act.actionKey)).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 border-t border-primary/20 pt-2">
                          {configActions
                            .filter((act) => canRunColumnAction(act.actionKey))
                            .map((act) => {
                            const disableBtn =
                              qtdSelecionados < act.minSelection ||
                              (act.maxSelection !== undefined &&
                                qtdSelecionados > act.maxSelection);
                            return (
                              <Button
                                key={act.actionKey}
                                size="sm"
                                variant={act.variant ?? "default"}
                                className="h-7 px-2.5 py-0 text-[11px]"
                                disabled={disableBtn || arquivarLote.isPending}
                                onClick={() => handleActionClick(act, col.status, selecionados)}
                              >
                                {act.label}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {items.length === 0 && (
                    <div className="rounded-md border border-dashed border-border/70 bg-background/40 py-8 text-center text-xs text-muted-foreground">
                      Nenhum pedido neste estágio.
                    </div>
                  )}

                  {items.map((p) => {
                    const checked = selecionados.has(p.id);
                    return (
                      <div
                        key={p.id}
                        className={cn(
                          "group rounded-md border bg-card p-3 text-sm transition-all hover:border-ring/50",
                          checked
                            ? "border-primary bg-primary/[0.03] ring-1 ring-primary/20"
                            : "border-border/80",
                        )}
                        data-selected={checked || undefined}
                      >
                        <div className="flex items-start gap-2.5">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleSelecao(col.status, p.id)}
                            aria-label={`Selecionar pedido ${p.numero_pedido}`}
                            className="mt-0.5"
                            disabled={bloqueado && !checked}
                            aria-disabled={bloqueado && !checked}
                            title={
                              bloqueado && !checked
                                ? "Só é possível selecionar pedidos da mesma coluna"
                                : undefined
                            }
                          />
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => setSelecionado(p.id)}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-xs font-semibold text-primary">
                                #{p.numero_pedido}
                              </span>
                              <span className="font-mono text-xs font-medium tabular-nums text-muted-foreground">
                                {formatBRL(p.valor_total)}
                              </span>
                            </div>
                            <div className="mt-1 truncate font-medium text-foreground">
                              {p.cliente?.nome ?? "—"}
                            </div>
                            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Calendar className="h-3 w-3 shrink-0" />
                              <span>Entrega: {formatDate(p.data_entrega_prevista)}</span>
                            </div>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <PedidoDetailDialog pedidoId={selecionado} onOpenChange={(o) => !o && setSelecionado(null)} />

      <AlertDialog open={confirmDialogOpen} onOpenChange={setConfirmDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDialogConfig?.title}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">
              {confirmDialogConfig?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setConfirmDialogConfig(null)}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              className={
                confirmDialogConfig?.actionVariant === "destructive"
                  ? "bg-destructive hover:bg-destructive/95"
                  : undefined
              }
              onClick={() => {
                confirmDialogConfig?.onConfirm();
                setConfirmDialogOpen(false);
              }}
            >
              {confirmDialogConfig?.actionLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
