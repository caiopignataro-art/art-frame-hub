import { FlaskConical, ShieldAlert } from "lucide-react";
import {
  getEnvironmentDisplayLabel,
  isExternalIntegrationsBlocked,
  isStagingEnvironment,
} from "@/lib/config/app-environment";

/**
 * Banner persistente de identificação visual do ambiente de homologação (STAGING).
 * Não renderiza nada fora do ambiente STAGING, preservando intacto o layout de produção.
 */
export function StagingEnvironmentBanner() {
  if (!isStagingEnvironment()) {
    return null;
  }

  const blocked = isExternalIntegrationsBlocked();

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="staging-environment-banner"
      className="sticky top-0 z-50 flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-amber-600/40 bg-amber-400 px-3 py-1.5 text-center text-[11px] font-semibold tracking-wide text-amber-950 shadow-xs"
    >
      <span className="inline-flex items-center gap-1.5 uppercase">
        <FlaskConical className="h-3.5 w-3.5 shrink-0" />
        {getEnvironmentDisplayLabel()}
      </span>
      <span className="hidden text-amber-950/50 sm:inline">•</span>
      <span className="font-medium text-amber-950/90">Dados fictícios isolados de produção</span>
      {blocked && (
        <>
          <span className="hidden text-amber-950/50 md:inline">•</span>
          <span className="inline-flex items-center gap-1 rounded bg-amber-950/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950">
            <ShieldAlert className="h-3 w-3 shrink-0" />
            Integrações externas bloqueadas
          </span>
        </>
      )}
    </div>
  );
}

/**
 * Selo compacto exibido no cabeçalho/sidebar apenas quando em STAGING.
 */
export function StagingEnvironmentBadge() {
  if (!isStagingEnvironment()) {
    return null;
  }

  return (
    <span
      data-testid="staging-environment-badge"
      className="inline-flex items-center gap-1 rounded border border-amber-500/60 bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300"
    >
      <FlaskConical className="h-2.5 w-2.5" />
      STAGING
    </span>
  );
}
