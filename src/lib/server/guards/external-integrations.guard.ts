import { getAppEnvironment, isExternalIntegrationsBlocked } from "@/lib/config/app-environment";
import { ForbiddenError } from "@/lib/server/errors/app-error";

export type ExternalIntegrationChannel = "whatsapp" | "email" | "payment_gateway" | "webhook";

const CHANNEL_LABELS: Record<ExternalIntegrationChannel, string> = {
  whatsapp: "WhatsApp externo",
  email: "Envio de e-mail externo",
  payment_gateway: "Gateway de pagamento real",
  webhook: "Disparo de webhook externo",
};

export interface IntegrationGuardResult {
  allowed: boolean;
  blocked: boolean;
  channel: ExternalIntegrationChannel;
  environment: string;
  reason?: string;
}

/**
 * Avalia se uma integração externa pode ser executada no ambiente atual.
 * Em STAGING, todos os canais externos são bloqueados por padrão (fail-closed).
 */
export function checkExternalIntegration(
  channel: ExternalIntegrationChannel,
): IntegrationGuardResult {
  const environment = getAppEnvironment();
  if (isExternalIntegrationsBlocked()) {
    return {
      allowed: false,
      blocked: true,
      channel,
      environment,
      reason: `Integração bloqueada em ${environment.toUpperCase()}: ${CHANNEL_LABELS[channel]} desabilitado no ambiente de testes.`,
    };
  }

  return {
    allowed: true,
    blocked: false,
    channel,
    environment,
  };
}

/**
 * Lança `ForbiddenError` caso o canal externo esteja bloqueado no ambiente atual.
 */
export function assertExternalIntegrationAllowed(channel: ExternalIntegrationChannel): void {
  const check = checkExternalIntegration(channel);
  if (check.blocked) {
    throw new ForbiddenError(
      check.reason ?? "Integração externa bloqueada no ambiente de testes (STAGING).",
    );
  }
}
