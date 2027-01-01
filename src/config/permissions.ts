import { z } from 'zod';

/** Modules that can be protected. Keep in step with PERMISSION_MODULES in the web app. */
export const PERMISSION_MODULES = ['users', 'roles', 'patients', 'addresses', 'zones', 'attendance'] as const;
export const PERMISSION_ACTIONS = ['view', 'create', 'edit', 'delete'] as const;

export type PermissionModule = (typeof PERMISSION_MODULES)[number];
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];
export type Permissions = Record<PermissionModule, PermissionAction[]>;

/** Every role is one of these two types (keep in step with ROLE_TYPES in the web app). */
export const ROLE_TYPES = ['Administrative employee', 'Medical employee'] as const;
export type RoleType = (typeof ROLE_TYPES)[number];

/** The built-in Admin role is locked: always full access, cannot be edited or deleted. */
export const ADMIN_ROLE_KEY = 'admin';

export const noAccess = (): Permissions =>
  Object.fromEntries(PERMISSION_MODULES.map((m) => [m, []])) as unknown as Permissions;

export const fullAccess = (): Permissions =>
  Object.fromEntries(PERMISSION_MODULES.map((m) => [m, [...PERMISSION_ACTIONS]])) as unknown as Permissions;

const actionList = z.array(z.enum(PERMISSION_ACTIONS)).transform((a) => [...new Set(a)]);

/** Accepts a partial matrix ({ users: ['view'] }); missing modules become "no access". Unknown modules are rejected. */
export const permissionsSchema = z
  .strictObject(Object.fromEntries(PERMISSION_MODULES.map((m) => [m, actionList.optional()])))
  .transform((p) => ({ ...noAccess(), ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) }) as Permissions);

/** Fills in any module a stored role does not have yet (e.g. after a new module is added). */
export const normalizePermissions = (stored: unknown): Permissions => {
  const base = noAccess();
  if (stored && typeof stored === 'object') {
    for (const m of PERMISSION_MODULES) {
      const v = (stored as Record<string, unknown>)[m];
      if (Array.isArray(v)) base[m] = v.filter((a): a is PermissionAction => (PERMISSION_ACTIONS as readonly string[]).includes(a));
    }
  }
  return base;
};
