import * as React from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Frame,
  KeyRound,
  Loader2,
  Lock,
} from "lucide-react";
import { toast } from "sonner";
import {
  StagingEnvironmentBadge,
  StagingEnvironmentBanner,
} from "@/components/layout/StagingEnvironmentBanner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import {
  PASSWORD_MIN_LENGTH,
  parseRecoveryParamsFromUrl,
  validatePasswordStrength,
  type RecoveryCredentials,
} from "@/lib/auth/password-recovery";
import { isStagingEnvironment } from "@/lib/config/app-environment";
import { authService } from "@/lib/services/auth.service";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Redefinir Senha — Art Frame Hub (Molduraria ERP)" },
      { name: "description", content: "Redefinição segura de senha do Art Frame Hub." },
    ],
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const navigate = useNavigate();

  const [initializing, setInitializing] = React.useState(true);
  const [credentials, setCredentials] = React.useState<RecoveryCredentials | null>(null);
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [showNewPassword, setShowNewPassword] = React.useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [completed, setCompleted] = React.useState(false);

  // Captura as credenciais da URL apenas em memória (RAM) e remove imediatamente
  // qualquer token/query/fragmento da barra de endereços e do histórico do navegador.
  React.useEffect(() => {
    if (typeof window === "undefined") return;

    const parsed = parseRecoveryParamsFromUrl(window.location.search, window.location.hash);

    if (window.location.search || window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname);
    }

    if (parsed.credentials) {
      setCredentials(parsed.credentials);
      setLinkError(null);
    } else {
      setCredentials(null);
      setLinkError(
        parsed.errorDescription ||
          "Link de recuperação ausente, inválido ou expirado. Solicite um novo link na tela de login.",
      );
    }

    setInitializing(false);
  }, []);

  const passwordValidation = React.useMemo(
    () => validatePasswordStrength(newPassword),
    [newPassword],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!credentials) {
      setErrorMessage(
        "Link de recuperação ausente, inválido ou expirado. Solicite um novo link na tela de login.",
      );
      return;
    }

    if (!passwordValidation.valid) {
      setErrorMessage(passwordValidation.errors[0] ?? "A nova senha não atende aos requisitos.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage("A confirmação de senha não confere com a nova senha.");
      return;
    }

    setSubmitting(true);
    try {
      await authService.completePasswordReset({
        credentials,
        newPassword,
        confirmPassword,
      });

      // Descarta imediatamente as credenciais temporárias de recuperação da memória
      setCredentials(null);
      setNewPassword("");
      setConfirmPassword("");
      setCompleted(true);

      toast.success("Senha redefinida com sucesso! Faça login com sua nova senha.");
      await navigate({
        to: "/login",
        search: { redirect: undefined, expired: undefined, reset: "1" },
        replace: true,
      });
    } catch (err) {
      const msg = (err as Error)?.message || "Não foi possível redefinir a senha.";
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-muted/30">
      <StagingEnvironmentBanner />
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-md space-y-6">
          <div className="flex flex-col items-center text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Frame className="h-5 w-5" />
            </div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-foreground">ART FRAME HUB</h1>
              <StagingEnvironmentBadge />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {isStagingEnvironment()
                ? "Ambiente de Homologação (STAGING) — Redefinição de senha"
                : "Molduraria ERP — Redefinição segura de credenciais"}
            </p>
          </div>

          {initializing ? (
            <Card className="border-border shadow-sm">
              <CardContent className="flex flex-col items-center justify-center gap-3 py-10 text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <p className="text-sm">Validando link de recuperação…</p>
              </CardContent>
            </Card>
          ) : completed ? (
            <Card className="border-emerald-500/40 shadow-sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-5 w-5" />
                  Senha redefinida
                </CardTitle>
                <CardDescription className="text-xs">
                  Sua senha foi atualizada com sucesso. Redirecionando para a tela de login…
                </CardDescription>
              </CardHeader>
              <CardFooter>
                <Button asChild className="w-full">
                  <Link
                    to="/login"
                    search={{ redirect: undefined, expired: undefined, reset: "1" }}
                  >
                    Ir para o login
                  </Link>
                </Button>
              </CardFooter>
            </Card>
          ) : !credentials ? (
            <Card className="border-destructive/40 shadow-sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg text-destructive">
                  <AlertCircle className="h-5 w-5" />
                  Link de recuperação inválido
                </CardTitle>
                <CardDescription className="text-xs">{linkError}</CardDescription>
              </CardHeader>
              <CardFooter>
                <Button asChild variant="outline" className="w-full">
                  <Link
                    to="/login"
                    search={{ redirect: undefined, expired: undefined, reset: undefined }}
                  >
                    Voltar para o login
                  </Link>
                </Button>
              </CardFooter>
            </Card>
          ) : (
            <>
              {errorMessage && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>Não foi possível redefinir a senha</AlertTitle>
                  <AlertDescription className="text-xs">{errorMessage}</AlertDescription>
                </Alert>
              )}

              <Card className="border-border shadow-sm">
                <CardHeader className="space-y-1 pb-4">
                  <CardTitle className="flex items-center gap-2 text-lg font-semibold">
                    <KeyRound className="h-4 w-4 text-primary" />
                    Definir nova senha
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Crie uma nova senha com no mínimo {PASSWORD_MIN_LENGTH} caracteres, contendo
                    pelo menos uma letra e um número.
                  </CardDescription>
                </CardHeader>

                <form onSubmit={handleSubmit}>
                  <CardContent className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="reset-new-password">Nova senha</Label>
                      <div className="relative">
                        <Input
                          id="reset-new-password"
                          type={showNewPassword ? "text" : "password"}
                          autoComplete="new-password"
                          placeholder="••••••••"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          disabled={submitting}
                          className="pr-10"
                          minLength={PASSWORD_MIN_LENGTH}
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((prev) => !prev)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          aria-label={showNewPassword ? "Ocultar senha" : "Mostrar senha"}
                          tabIndex={-1}
                        >
                          {showNewPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="reset-confirm-password">Confirmar nova senha</Label>
                      <div className="relative">
                        <Input
                          id="reset-confirm-password"
                          type={showConfirmPassword ? "text" : "password"}
                          autoComplete="new-password"
                          placeholder="••••••••"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          disabled={submitting}
                          className="pr-10"
                          minLength={PASSWORD_MIN_LENGTH}
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((prev) => !prev)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          aria-label={showConfirmPassword ? "Ocultar confirmação" : "Mostrar confirmação"}
                          tabIndex={-1}
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </CardContent>

                  <CardFooter className="flex flex-col gap-3 pt-2">
                    <Button type="submit" className="w-full" disabled={submitting}>
                      {submitting ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Atualizando senha…
                        </>
                      ) : (
                        <>
                          <Lock className="mr-2 h-4 w-4" />
                          Salvar nova senha
                        </>
                      )}
                    </Button>
                    <Button asChild type="button" variant="ghost" size="sm" className="w-full">
                      <Link
                        to="/login"
                        search={{ redirect: undefined, expired: undefined, reset: undefined }}
                      >
                        Cancelar e voltar ao login
                      </Link>
                    </Button>
                  </CardFooter>
                </form>
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
