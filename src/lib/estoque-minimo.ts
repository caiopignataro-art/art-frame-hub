/**
 * Estoque mínimo de um perfil, em barras: produto → fabricante → padrão geral.
 * Zero ou vazio significa "não definido" e passa para o próximo nível.
 */
export function normalizarFabricante(fabricante: string | null | undefined): string {
  return (fabricante ?? "").trim().toLowerCase();
}

export function resolverEstoqueMinimo(opts: {
  produto: number | null | undefined;
  fabricante: number | null | undefined;
  padrao: number;
}): number {
  const produto = Number(opts.produto ?? 0);
  if (produto > 0) return produto;
  const fabricante = Number(opts.fabricante ?? 0);
  if (fabricante > 0) return fabricante;
  return opts.padrao;
}
