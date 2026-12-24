/**
 * Re-exporta os utilitários de guarda de permissões e rotas a partir da fonte única
 * (`@/lib/auth/permission.guard`), garantindo comportamento 100% equivalente entre
 * frontend e backend e sem bypass hardcoded por nome de papel.
 *
 * Toda validação definitiva de segurança ocorre no servidor via `authorization.ts`
 * e no banco via `app_user_has_permission(...)` (RLS + RPCs).
 */
export {
  PUBLIC_AUTH_PATHS,
  ROUTE_REQUIRED_PERMISSIONS,
  canAccessModule,
  canAccessPathname,
  canExecute,
  canExecuteAny,
  isPublicAuthPath,
} from "@/lib/auth/permission.guard";
