import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { Role } from '../../models/Role.js';
import { User } from '../../models/User.js';
import { PERMISSION_ACTIONS, PERMISSION_MODULES, ROLE_TYPES, noAccess, normalizePermissions, permissionsSchema } from '../../config/permissions.js';
import { idParams } from '../../utils/objectId.js';

export const rolesRouter = Router();
rolesRouter.use(requireAuth);

const createSchema = z.object({
  name: z.string().trim().min(1, 'Role name is required').max(60),
  roleType: z.enum(ROLE_TYPES, { error: 'Select a role type' }),
  permissions: permissionsSchema.optional(), // none by default; edit later via /permissions
});
const updateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  roleType: z.enum(ROLE_TYPES).optional(),
  permissions: permissionsSchema.optional(), // replaces the whole matrix for this role
  status: z.enum(['Active', 'Inactive']).optional(),
});

const asJson = (role: InstanceType<typeof Role>, userCount = 0) => ({ ...role.toJSON(), permissions: normalizePermissions(role.permissions), userCount });

/** How many users each role has: { roleId: count }. */
async function userCounts() {
  const rows = await User.aggregate<{ _id: unknown; n: number }>([{ $group: { _id: '$role', n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

rolesRouter.get('/', requirePermission('roles', 'view'), async (_req, res) => {
  const roles = await Role.find().sort({ isSystem: -1, name: 1 });
  const counts = await userCounts();
  res.json({ items: roles.map((r) => asJson(r, counts.get(r.id) ?? 0)) });
});

// The modules and actions that can be ticked (to draw the permission matrix on the role page).
rolesRouter.get('/modules', requirePermission('roles', 'view'), (_req, res) => {
  res.json({ modules: PERMISSION_MODULES, actions: PERMISSION_ACTIONS, roleTypes: ROLE_TYPES });
});

rolesRouter.get('/:id', requirePermission('roles', 'view'), async (req, res) => {
  const role = await Role.findById(idParams.parse(req.params).id);
  if (!role) throw new HttpError(404, 'Role not found');
  res.json(asJson(role, await User.countDocuments({ role: role._id })));
});

rolesRouter.post('/', requirePermission('roles', 'create'), async (req, res) => {
  const body = createSchema.parse(req.body);
  const role = await Role.create({ name: body.name, roleType: body.roleType, permissions: body.permissions ?? noAccess() });
  res.status(201).json(asJson(role));
});

rolesRouter.patch('/:id', requirePermission('roles', 'edit'), async (req, res) => {
  const { id } = idParams.parse(req.params);
  const body = updateSchema.parse(req.body);
  const role = await Role.findById(id);
  if (!role) throw new HttpError(404, 'Role not found');
  if (role.isSystem) throw new HttpError(400, 'The Admin role cannot be changed');
  if (body.name !== undefined) role.name = body.name;
  if (body.roleType !== undefined) role.roleType = body.roleType;
  if (body.status !== undefined) role.status = body.status;
  if (body.permissions !== undefined) {
    role.permissions = body.permissions;
    role.markModified('permissions');
  }
  await role.save();
  res.json(asJson(role, await User.countDocuments({ role: role._id })));
});

rolesRouter.delete('/:id', requirePermission('roles', 'delete'), async (req, res) => {
  const { id } = idParams.parse(req.params);
  const role = await Role.findById(id);
  if (!role) throw new HttpError(404, 'Role not found');
  if (role.isSystem) throw new HttpError(400, 'The Admin role cannot be deleted');
  const inUse = await User.countDocuments({ role: role._id });
  if (inUse > 0) throw new HttpError(409, `${inUse} user(s) still have this role. Move them to another role first`);
  await role.deleteOne();
  res.status(204).end();
});
