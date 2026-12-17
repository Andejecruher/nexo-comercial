import { createHash } from 'node:crypto';
import { TENANT_OWNER_PERMISSION_SLUGS } from '../../src/repositories/tenant-membership.repository';
import {
  PERMISSIONS,
  TENANT_WORKSPACE_PERMISSION,
} from './core/permissions.seed';

export const namespace = 'nexo-seed-72';
export function seedId(...parts: (string | number)[]) {
  const hash = createHash('sha256').update(JSON.stringify([namespace, ...parts])).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export const demoDate = new Date('2026-01-15T12:00:00.000Z');
export const day = 86_400_000;

export const tenants = {
  alfa: { name: 'Nexo Demo Alfa', color: '#7C3AED', contacts: 80, threads: 32, tickets: 20, templates: 6, campaigns: 5 },
  beta: { name: 'Nexo Demo Beta', color: '#0F766E', contacts: 70, threads: 30, tickets: 18, templates: 6, campaigns: 5 },
  gamma: { name: 'Nexo Demo Gamma', color: '#A16207', contacts: 30, threads: 10, tickets: 7, templates: 2, campaigns: 1 },
  delta: { name: 'Nexo Demo Delta', color: '#475569', contacts: 20, threads: 8, tickets: 5, templates: 1, campaigns: 1 },
} as const;
export type TenantKey = keyof typeof tenants;
export const liveTenants = ['alfa', 'beta'] as const;
export const scenarioTenants = ['gamma', 'delta'] as const;
export const tenantSlug = (key: TenantKey) => `nexo-demo-${key}`;
export const userEmail = (key: string) => `${key}@demo.example.test`;

const operational = PERMISSIONS.filter(({ module, slug }) =>
  module === 'tenant' && !/\.send$|\.execute$/.test(slug),
);
const modules = (...names: string[]) =>
  operational
    .filter(({ slug }) => names.some((name) => slug.startsWith(`tenant.${name}.`)))
    .map(({ slug }) => slug);
const workspace = TENANT_WORKSPACE_PERMISSION.slug;

export const roles = {
  // Same closed, versioned policy as real provisioning: never derived from
  // every `tenant.*` permission.
  owner: [...TENANT_OWNER_PERMISSION_SLUGS],
  administrator: operational.map(({ slug }) => slug),
  supervisor: [workspace, ...modules('tickets', 'messaging', 'conversations'), 'tenant.crm.read'],
  operator: [workspace, ...modules('tickets', 'messaging', 'conversations')],
  sales: [workspace, ...modules('crm', 'campaigns', 'templates'), 'tenant.catalog.read'],
  inventory: [workspace, ...modules('inventory')],
  catalog: [workspace, ...modules('catalog'), 'tenant.inventory.read'],
  reader: operational.filter(({ slug }) => slug.endsWith('.read')).map(({ slug }) => slug),
  restricted: [workspace],
} as const;

export type RoleKey = keyof typeof roles;
export type DemoMembership = { user: string; role: RoleKey; suspended?: boolean };
export function demoMemberships(key: TenantKey): DemoMembership[] {
  const owner = { user: `owner.${key}`, role: 'owner' } as const;
  if (key === 'beta') return [owner, { user: 'dual', role: 'reader' }];
  if (key !== 'alfa') return [owner];
  return [
    owner,
    ...(['administrator', 'supervisor', 'operator', 'sales', 'inventory', 'catalog', 'reader', 'restricted'] as const)
      .map((role) => ({ user: `${role}.alfa`, role })),
    { user: 'suspended.alfa', role: 'reader', suspended: true },
    { user: 'dual', role: 'sales' },
  ];
}
