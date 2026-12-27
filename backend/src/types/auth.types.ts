/**
 * Tipos TypeScript para el sistema de autenticación y autorización RBAC.
 *
 * Fuente única de autorización: Role.name como string constante.
 * User.isSuperuser está deprecado — NO usar para nuevas rutas.
 */
import { JwtPayload as JwtLibPayload } from 'jsonwebtoken';

// ── Roles del panel administrativo ───────────────────────────────────────────

/** Roles válidos del panel. Agregar aquí si se necesitan más. */
export const PANEL_ROLES = [
  'SUPER_ADMIN',
  'TENANT_ADMIN',
  'COORDINADOR',
  'CAPTURISTA',
  'OPERADOR_CHAT',
  'LIDER',
] as const;

export type PanelRole = (typeof PANEL_ROLES)[number];

// ── JWT Payloads ──────────────────────────────────────────────────────────────

/**
 * Payload del access token.
 * `roles` contiene los nombres de rol del usuario autenticado.
 */
export interface AccessTokenPayload extends JwtLibPayload {
  /** ID del usuario (UUID) */
  sub: string;
  /** Email del usuario */
  email: string;
  /** Nombre completo */
  fullName: string | null;
  /** Roles asignados al usuario */
  roles: PanelRole[];
  /** Tenant activo opcional (claim de contexto multi-tenant) */
  tenantId?: string;
  /** Indica si el usuario es administrador de plataforma (super_admin global) */
  isPlatformAdmin?: boolean;
  /** Tipo de token — para distinguir access vs refresh */
  type: 'access';
}

/**
 * Payload del refresh token.
 * Minimalista por seguridad — solo sub, tipo y device binding.
 */
export interface RefreshTokenPayload extends JwtLibPayload {
  sub: string;
  type: 'refresh';
  /** Jti — ID único del token para invalidación de sesión */
  jti: string;
  /** Identificador del dispositivo que originó la sesión */
  deviceId: string;
}

// ── Scope de autorización RBAC ───────────────────────────────────────────────

export type ScopeKind = 'admin' | 'none';

/**
 * Contexto de alcance resuelto por el servidor a partir del usuario autenticado.
 * NUNCA se construye a partir de parámetros del request.
 */
export type ScopeContext = {
  kind: ScopeKind;
};

// ── Extensión de Express Request ──────────────────────────────────────────────

/** Usuario autenticado inyectado en req.user por auth.middleware */
export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string | null;
  roles: PanelRole[];
  permissions?: string[];
  permissionsByModule?: Record<string, string[]>;
  isActive?: boolean;
  scope?: ScopeContext;
  /** Tenant opcional transportado en el access token (claim) */
  tenantId?: string;
  /** Indica si el usuario es administrador de plataforma (super_admin global) */
  isPlatformAdmin?: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      scope?: ScopeContext;
      /** Tenant resuelto por tenant-context.middleware para la request actual */
      tenantId?: string;
    }
  }
}
