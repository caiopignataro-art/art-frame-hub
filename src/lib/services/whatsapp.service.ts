/**
 * Serviço WhatsApp — arquitetura preparada para integração futura.
 *
 * Atualmente as mensagens são enfileiradas na tabela `notificacoes_whatsapp`
 * (status = "pendente"). Quando o provedor (Cloud API / Z-API / Twilio) for
 * integrado, basta consumir a fila e chamar `marcarEnviado` / `marcarFalha`.
 */
import { supabase } from "@/integrations/supabase/client";
import { isExternalIntegrationsBlocked } from "@/lib/config/app-environment";
import type { NotificacaoWhatsapp, NotificacaoWhatsappInsert, WhatsappEvento } from "@/types/erp";

/**
 * Prepara o payload de inserção em `notificacoes_whatsapp`.
 * Quando integrações externas estão bloqueadas (ex.: STAGING), grava com
 * `status = "cancelado"` (valor permitido na constraint CHECK do banco),
 * motivo explícito em `erro` e flags no `payload`, garantindo que nenhum
 * worker que consuma registros `status = "pendente"` dispare envios reais.
 */
export function buildSafeWhatsappInsert(
  input: NotificacaoWhatsappInsert,
  blocked: boolean = isExternalIntegrationsBlocked(),
): NotificacaoWhatsappInsert {
  if (!blocked) {
    return input;
  }

  const basePayload =
    input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
      ? (input.payload as Record<string, unknown>)
      : {};

  return {
    ...input,
    status: "cancelado",
    erro: "Envio externo bloqueado automaticamente no ambiente STAGING / TESTES.",
    payload: {
      ...basePayload,
      staging_blocked: true,
      external_dispatch_blocked: true,
    } as never,
  };
}

export const whatsappService = {
  async list(opts?: { status?: string; limit?: number }): Promise<NotificacaoWhatsapp[]> {
    let q = supabase
      .from("notificacoes_whatsapp")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(opts?.limit ?? 100);
    if (opts?.status) q = q.eq("status", opts.status);
    const { data, error } = await q;
    if (error) throw error;
    return data ?? [];
  },

  async listByPedido(pedidoId: string): Promise<NotificacaoWhatsapp[]> {
    const { data, error } = await supabase
      .from("notificacoes_whatsapp")
      .select("*")
      .eq("pedido_id", pedidoId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },

  async enfileirar(input: NotificacaoWhatsappInsert) {
    const safeInput = buildSafeWhatsappInsert(input);
    const { data, error } = await supabase
      .from("notificacoes_whatsapp")
      .insert(safeInput)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  },

  async dispararEvento(params: {
    pedidoId?: string | null;
    clienteId?: string | null;
    evento: WhatsappEvento;
    destinatario?: string | null;
    mensagem: string;
    payload?: Record<string, unknown>;
  }) {
    return this.enfileirar({
      pedido_id: params.pedidoId ?? null,
      cliente_id: params.clienteId ?? null,
      evento: params.evento,
      destinatario: params.destinatario ?? null,
      mensagem: params.mensagem,
      payload: (params.payload ?? {}) as never,
    });
  },

  async marcarEnviado(id: string) {
    if (isExternalIntegrationsBlocked()) {
      throw new Error(
        "Envio externo de WhatsApp bloqueado no ambiente STAGING / TESTES (marcarEnviado negado).",
      );
    }
    const { error } = await supabase
      .from("notificacoes_whatsapp")
      .update({ status: "enviado", enviado_em: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
  },

  async marcarFalha(id: string, erro: string) {
    const { error } = await supabase
      .from("notificacoes_whatsapp")
      .update({ status: "falha", erro })
      .eq("id", id);
    if (error) throw error;
  },
};
