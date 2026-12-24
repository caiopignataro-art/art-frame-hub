import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Boxes, Building2, Calculator, CreditCard, Factory, Save } from "lucide-react";
import { useAuth } from "@/components/auth/AuthContextProvider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SYSTEM_SETTINGS_QUERY_KEY, useSystemSettings } from "@/hooks/use-system-settings";
import {
  SETTING_NAMES,
  SYSTEM_SETTINGS,
  validateSettingInput,
  type SettingDefinition,
  type SettingGroup,
  type SettingName,
} from "@/lib/config/system-settings";
import { normalizarFabricante } from "@/lib/estoque-minimo";
import { configuracoesService } from "@/lib/services/configuracoes.service";
import { estoqueService } from "@/lib/services/estoque.service";
import { produtosService } from "@/lib/services/produtos.service";

const GROUPS: { id: SettingGroup; title: string; description: string; icon: typeof Boxes }[] = [
  {
    id: "empresa",
    title: "Dados da empresa",
    description: "Aparecem no PDF do pedido e na mensagem de WhatsApp.",
    icon: Building2,
  },
  {
    id: "comercial",
    title: "Pedidos e pagamentos",
    description: "Limites e sugestões usados na tela de pedido.",
    icon: CreditCard,
  },
  {
    id: "estoque",
    title: "Estoque de molduras",
    description: "Regras de baixa de barras, retalhos e alertas de reposição.",
    icon: Boxes,
  },
  {
    id: "calculadora",
    title: "Calculadora",
    description: "Medidas de referência para os avisos de corte.",
    icon: Calculator,
  },
];

type Draft = Partial<Record<SettingName, string>>;

export function SystemSettingsPanel() {
  const { canAny } = useAuth();
  const canEdit = canAny(["configuracoes.update", "configuracoes.manage"]);
  const { isReady } = useSystemSettings();

  return (
    <div className="grid gap-5 md:grid-cols-2">
      {GROUPS.map((g) => (
        <SettingsGroupCard key={g.id} group={g} disabled={!canEdit || !isReady} canEdit={canEdit} />
      ))}
      <FabricanteMinimosCard />
    </div>
  );
}

function SettingsGroupCard({
  group,
  disabled,
  canEdit,
}: {
  group: (typeof GROUPS)[number];
  disabled: boolean;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const { settings } = useSystemSettings();
  const [draft, setDraft] = useState<Draft>({});

  const names = SETTING_NAMES.filter((n) => SYSTEM_SETTINGS[n].grupo === group.id);
  const changed = names.filter((n) => draft[n] !== undefined && draft[n] !== String(settings[n]));
  const results = changed.map((n) => [n, validateSettingInput(n, draft[n]!)] as const);
  const errors = new Map(results.flatMap(([n, r]) => (r.ok ? [] : [[n, r.error] as const])));

  const salvar = useMutation({
    mutationFn: () =>
      configuracoesService.save(
        Object.fromEntries(results.flatMap(([n, r]) => (r.ok ? [[n, r.value]] : []))),
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SYSTEM_SETTINGS_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ["estoque"] });
      setDraft({});
      toast.success("Configurações salvas");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const Icon = group.icon;
  return (
    <Card className="flex flex-col justify-between">
      <div>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Icon className="h-4 w-4 text-primary" />
            {group.title}
          </CardTitle>
          <CardDescription>{group.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {names.map((name) => {
            const def: SettingDefinition = SYSTEM_SETTINGS[name];
            const error = errors.get(name);
            const helpId = `${def.chave}-ajuda`;
            return (
              <div key={name} className="space-y-1.5">
                <Label htmlFor={def.chave} className="text-xs font-medium text-foreground">
                  {def.label}
                </Label>
                <Input
                  id={def.chave}
                  type={def.tipo === "number" ? "number" : "text"}
                  step={def.tipo === "number" ? (def.inteiro ? 1 : "any") : undefined}
                  min={def.tipo === "number" ? def.min : undefined}
                  max={def.tipo === "number" ? def.max : undefined}
                  maxLength={def.tipo === "text" ? def.maxLength : undefined}
                  value={draft[name] ?? String(settings[name])}
                  onChange={(e) => setDraft((d) => ({ ...d, [name]: e.target.value }))}
                  disabled={disabled}
                  aria-invalid={!!error}
                  aria-describedby={error || def.hint ? helpId : undefined}
                  className={def.tipo === "number" ? "font-mono text-sm" : "text-sm"}
                />
                {(error || def.hint) && (
                  <p
                    id={helpId}
                    className={
                      error ? "text-[11px] text-destructive" : "text-[11px] text-muted-foreground"
                    }
                  >
                    {error ?? def.hint}
                  </p>
                )}
              </div>
            );
          })}
        </CardContent>
      </div>
      {canEdit && (
        <CardFooter className="border-t border-border/60 pt-4">
          <Button
            size="sm"
            onClick={() => salvar.mutate()}
            disabled={disabled || salvar.isPending || changed.length === 0 || errors.size > 0}
          >
            <Save className="h-3.5 w-3.5" />
            {salvar.isPending ? "Salvando…" : "Salvar"}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

function FabricanteMinimosCard() {
  const qc = useQueryClient();
  const { can, canAny } = useAuth();
  const canView = canAny(["estoque.view", "estoque.manage_minimum"]) && can("produtos.view");
  const canEdit = canAny(["estoque.manage_minimum", "estoque.update"]);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const { data: produtos } = useQuery({
    queryKey: ["produtos"],
    queryFn: () => produtosService.list(),
    enabled: canView,
  });
  const { data: minimos } = useQuery({
    queryKey: ["estoque", "minimos-fabricante"],
    queryFn: () => estoqueService.listarFabricanteMinimos(),
    enabled: canView,
  });

  const linhas = useMemo(() => {
    // O nome já gravado prevalece, para o upsert atualizar a linha existente
    const map = new Map<string, { fabricante: string; minimo: number }>();
    for (const m of minimos ?? []) {
      map.set(normalizarFabricante(m.fabricante), {
        fabricante: m.fabricante,
        minimo: Number(m.estoque_minimo_barras),
      });
    }
    for (const p of produtos ?? []) {
      const key = normalizarFabricante(p.fabricante);
      if (p.tipo === "perfil_moldura" && key && !map.has(key)) {
        map.set(key, { fabricante: p.fabricante!.trim(), minimo: 0 });
      }
    }
    return [...map.values()].sort((a, b) => a.fabricante.localeCompare(b.fabricante, "pt-BR"));
  }, [produtos, minimos]);

  const alteradas = linhas.filter(
    (l) => draft[l.fabricante] !== undefined && draft[l.fabricante] !== String(l.minimo),
  );
  const invalida = alteradas.some((l) => {
    const n = Number(draft[l.fabricante]);
    return !Number.isFinite(n) || n < 0;
  });

  const salvar = useMutation({
    mutationFn: async () => {
      for (const l of alteradas) {
        await estoqueService.setMinimoFabricante(l.fabricante, Number(draft[l.fabricante]));
      }
    },
    onSuccess: () => {
      setDraft({});
      toast.success("Mínimos por fabricante salvos");
    },
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["estoque"] }),
  });

  if (!canView) return null;

  return (
    <Card className="flex flex-col justify-between md:col-span-2">
      <div>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Factory className="h-4 w-4 text-primary" />
            Estoque mínimo por fabricante (barras)
          </CardTitle>
          <CardDescription>
            Vale para perfis sem mínimo próprio. Use 0 para seguir o padrão geral.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {linhas.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Nenhum fabricante encontrado nos perfis de moldura.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {linhas.map((l) => (
                <div key={l.fabricante} className="flex items-center justify-between gap-3">
                  <Label htmlFor={`fab-${l.fabricante}`} className="truncate text-xs">
                    {l.fabricante}
                  </Label>
                  <Input
                    id={`fab-${l.fabricante}`}
                    type="number"
                    min={0}
                    step="any"
                    value={draft[l.fabricante] ?? String(l.minimo)}
                    onChange={(e) => setDraft((d) => ({ ...d, [l.fabricante]: e.target.value }))}
                    disabled={!canEdit}
                    className="w-24 font-mono text-sm"
                  />
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </div>
      {canEdit && linhas.length > 0 && (
        <CardFooter className="border-t border-border/60 pt-4">
          <Button
            size="sm"
            onClick={() => salvar.mutate()}
            disabled={salvar.isPending || alteradas.length === 0 || invalida}
          >
            <Save className="h-3.5 w-3.5" />
            {salvar.isPending ? "Salvando…" : "Salvar"}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
