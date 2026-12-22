import type { RequestHandler } from 'express';
import { HttpError } from './error.js';
import { Role } from '../models/Role.js';
import { User } from '../models/User.js';
import { normalizePermissions, type PermissionAction, type PermissionModule } from '../config/permissions.js';
import { verifyToken } from '../utils/token.js';

/** Requires a valid `Authorization: Bearer <token>`; loads the user and their role fresh, so role changes apply at once. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const userId = token ? verifyToken(token) : null;
  if (!userId) throw new HttpError(401, 'Sign in required');

  const user = await User.findById(userId);
  if (!user) throw new HttpError(401, 'Sign in required');
  if (user.status !== 'Active') throw new HttpError(403, 'This account is inactive');
  const role = await Role.findById(user.role);
  if (!role) throw new HttpError(403, 'This account has no valid role');
  if (role.status === 'Inactive') throw new HttpError(403, 'The role of this account is inactive');

  req.auth = { user, role };
  next();
};

export const can = (role: { isSystem?: boolean | null; permissions?: unknown }, module: PermissionModule, action: PermissionAction) =>
  role.isSystem === true || normalizePermissions(role.permissions)[module].includes(action);

/** Use after requireAuth: lets the request through only when the user's role allows `action` on `module`. */
export const requirePermission =
  (module: PermissionModule, action: PermissionAction): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw new HttpError(401, 'Sign in required');
    if (!can(req.auth.role, module, action)) throw new HttpError(403, `Your role cannot ${action} ${module}`);
    next();
  };
