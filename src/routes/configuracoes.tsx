import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Database, KeyRound, Lock, Sliders, Users } from "lucide-react";
import { AuthAuditLogPanel } from "@/components/admin/AuthAuditLogPanel";
import { PermissionsMatrixPanel } from "@/components/admin/PermissionsMatrixPanel";
import { RolesManagementPanel } from "@/components/admin/RolesManagementPanel";
import { SystemSettingsPanel } from "@/components/admin/SystemSettingsPanel";
import { UsersManagementPanel } from "@/components/admin/UsersManagementPanel";
import { useAuth } from "@/components/auth/AuthContextProvider";
import { PageHeader } from "@/components/erp/PageHeader";
import { AppShell } from "@/components/layout/AppShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/configuracoes")({
  head: () => ({ meta: [{ title: "Configurações e Acessos — Art Frame Hub" }] }),
  component: ConfiguracoesPage,
});

function ConfiguracoesPage() {
  const { canAny } = useAuth();

  const canManageConfigs = canAny([
    "configuracoes.view",
    "configuracoes.manage",
    "configuracoes.update",
  ]);
  const canManageUsers = canAny(["usuarios.view", "usuarios.create", "usuarios.update"]);
  const canManageRoles = canAny(["perfis.view", "roles.manage", "permissions.manage"]);

  const [activeTab, setActiveTab] = useState<string>("parametros");
  const [selectedRoleForMatrix, setSelectedRoleForMatrix] = useState<string | null>(null);

  return (
    <AppShell title="Configurações">
      <PageHeader
        title="Configurações e Governança de Acessos"
        description="Parâmetros operacionais do ERP, administração de usuários corporativos, perfis RBAC e trilha de auditoria."
      />

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-5">
        <TabsList className="flex h-auto flex-wrap justify-start gap-1 bg-muted/50 p-1">
          {canManageConfigs && (
            <TabsTrigger value="parametros" className="gap-1.5 text-xs sm:text-sm">
              <Sliders className="h-3.5 w-3.5" />
              Parâmetros do Sistema
            </TabsTrigger>
          )}
          {canManageUsers && (
            <TabsTrigger value="usuarios" className="gap-1.5 text-xs sm:text-sm">
              <Users className="h-3.5 w-3.5" />
              Usuários
            </TabsTrigger>
          )}
          {canManageRoles && (
            <TabsTrigger value="perfis" className="gap-1.5 text-xs sm:text-sm">
              <Lock className="h-3.5 w-3.5" />
              Perfis de Acesso
            </TabsTrigger>
          )}
          {canManageRoles && (
            <TabsTrigger value="permissoes" className="gap-1.5 text-xs sm:text-sm">
              <KeyRound className="h-3.5 w-3.5" />
              Matriz de Permissões
            </TabsTrigger>
          )}
          {canManageUsers && (
            <TabsTrigger value="auditoria" className="gap-1.5 text-xs sm:text-sm">
              <Database className="h-3.5 w-3.5" />
              Auditoria & Arquitetura
            </TabsTrigger>
          )}
        </TabsList>

        {canManageConfigs && (
          <TabsContent value="parametros">
            <SystemSettingsPanel />
          </TabsContent>
        )}

        {canManageUsers && (
          <TabsContent value="usuarios">
            <UsersManagementPanel />
          </TabsContent>
        )}

        {canManageRoles && (
          <TabsContent value="perfis">
            <RolesManagementPanel
              onSelectRoleForPermissions={(roleId) => {
                setSelectedRoleForMatrix(roleId);
                setActiveTab("permissoes");
              }}
            />
          </TabsContent>
        )}

        {canManageRoles && (
          <TabsContent value="permissoes">
            <PermissionsMatrixPanel
              selectedRoleId={selectedRoleForMatrix}
              onSelectRoleId={setSelectedRoleForMatrix}
            />
          </TabsContent>
        )}

        {canManageUsers && (
          <TabsContent value="auditoria">
            <AuthAuditLogPanel />
          </TabsContent>
        )}
      </Tabs>
    </AppShell>
  );
}
