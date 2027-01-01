import { Router } from 'express';
import type { HydratedDocument } from 'mongoose';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { Role } from '../../models/Role.js';
import { User, type UserDoc } from '../../models/User.js';
import { idParams } from '../../utils/objectId.js';
import { escapeRegex, pageResult } from '../../utils/pagination.js';
import { hashPassword } from '../../utils/password.js';
import { faceSchema } from '../auth/auth.schemas.js';
import { createUserSchema, listUsersQuery, updateUserSchema, leavingAfterJoining } from './users.schemas.js';

export const usersRouter = Router();
usersRouter.use(requireAuth);

type UserWithRole = HydratedDocument<UserDoc>;

/**
 * JSON for the apps: role as an id plus its name.
 * Document images are large, so they are left out unless `withImages` is set (only the single-user read asks for them).
 */
async function present(users: UserWithRole[], withImages = false) {
  const roles = await Role.find({ _id: { $in: users.map((u) => u.role) } }).select('name isSystem');
  const byId = new Map(roles.map((r) => [r.id, r]));
  return users.map((u) => {
    const role = byId.get(String(u.role));
    const json = u.toJSON() as Record<string, unknown> & { documents?: { type: string; number: string; front?: string; back?: string }[] };
    const documents = (json.documents ?? []).map((d) => (withImages ? d : { type: d.type, number: d.number }));
    return { ...json, documents, role: String(u.role), roleName: role?.name ?? '', isAdmin: role?.isSystem === true };
  });
}

/** The role must exist and be active before a user can be given it. */
async function assertRoleUsable(roleId: unknown) {
  const role = await Role.findById(roleId).select('status');
  if (!role) throw new HttpError(400, 'Selected role does not exist');
  if (role.status === 'Inactive') throw new HttpError(400, 'This role is inactive. Activate it first');
}

const isAdminRole = async (roleId: unknown) => (await Role.findById(roleId).select('isSystem'))?.isSystem === true;

/** There must always be at least one active Admin, or nobody could manage roles any more. */
async function assertAnotherAdminRemains(user: UserWithRole) {
  const adminRole = await Role.findOne({ isSystem: true }).select('_id');
  if (!adminRole || String(user.role) !== String(adminRole._id)) return;
  const others = await User.countDocuments({ role: adminRole._id, status: 'Active', _id: { $ne: user._id } });
  if (others === 0) throw new HttpError(400, 'This is the last active Admin. Make another user an Admin first');
}

usersRouter.get('/', requirePermission('users', 'view'), async (req, res) => {
  const { page, limit, search, role, status } = listUsersQuery.parse(req.query);
  const filter: Record<string, unknown> = {};
  if (role) filter.role = role;
  if (status) filter.status = status;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }];
  }
  const [rows, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);
  res.json(pageResult(await present(rows), total, page, limit));
});

usersRouter.get('/:id', requirePermission('users', 'view'), async (req, res) => {
  const user = await User.findById(idParams.parse(req.params).id);
  if (!user) throw new HttpError(404, 'User not found');
  res.json((await present([user], true))[0]);
});

// ---- The face photo registered from the mobile app: shown here, and replaced or removed by someone who can edit users. ----

const toDataUrl = (base64: string) => `data:image/${base64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${base64}`;

async function faceOf(id: string) {
  const user = await User.findById(id).select('+faceImage');
  if (!user) throw new HttpError(404, 'User not found');
  return user;
}

const facePayload = (user: { faceImage?: string | null; faceRegisteredAt?: Date | null }) => ({
  registered: Boolean(user.faceRegisteredAt && user.faceImage),
  registeredAt: user.faceRegisteredAt ?? null,
  image: user.faceImage ? toDataUrl(user.faceImage) : '',
});

usersRouter.get('/:id/face', requirePermission('users', 'view'), async (req, res) => {
  res.json(facePayload(await faceOf(idParams.parse(req.params).id)));
});

usersRouter.put('/:id/face', requirePermission('users', 'edit'), async (req, res) => {
  const user = await faceOf(idParams.parse(req.params).id);
  const { image } = faceSchema.parse(req.body);
  user.faceImage = image;
  user.faceRegisteredAt = new Date();
  await user.save();
  res.json(facePayload(user));
});

// Removing it makes the mobile app ask this person for a new face photo at the next sign-in.
usersRouter.delete('/:id/face', requirePermission('users', 'edit'), async (req, res) => {
  const user = await faceOf(idParams.parse(req.params).id);
  user.faceImage = '';
  user.faceRegisteredAt = null;
  await user.save();
  res.json(facePayload(user));
});

usersRouter.post('/', requirePermission('users', 'create'), async (req, res) => {
  const { password, ...body } = createUserSchema.parse(req.body);
  await assertRoleUsable(body.role);
  // Only an Admin may create another Admin (otherwise "create users" would be a way to become Admin).
  if ((await isAdminRole(body.role)) && !req.auth!.role.isSystem) throw new HttpError(403, 'Only an Admin can create an Admin user');
  if (body.reportingTo && !(await User.exists({ _id: body.reportingTo }))) throw new HttpError(400, 'Reporting-to user does not exist');

  const user = await User.create({ ...body, name: `${body.firstName} ${body.lastName}`.trim(), passwordHash: await hashPassword(password) });
  res.status(201).json((await present([user]))[0]);
});

usersRouter.patch('/:id', requirePermission('users', 'edit'), async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { password, ...changes } = updateUserSchema.parse(req.body);
  const user = await User.findById(id);
  if (!user) throw new HttpError(404, 'User not found');

  const actorIsAdmin = req.auth!.role.isSystem === true;
  const isSelf = user.id === req.auth!.user.id;
  const targetIsAdmin = await isAdminRole(user.role);
  if (user.isSystem && ((changes.role !== undefined && changes.role !== String(user.role)) || (changes.status !== undefined && changes.status !== 'Active') || (changes.email !== undefined && changes.email !== user.email))) {
    throw new HttpError(400, 'The default Admin user keeps its email, Admin role and Active status');
  }
  if (targetIsAdmin && !actorIsAdmin) throw new HttpError(403, 'Only an Admin can change an Admin user');

  if (changes.role !== undefined && changes.role !== String(user.role)) {
    if (isSelf) throw new HttpError(400, 'You cannot change your own role');
    await assertRoleUsable(changes.role);
    if ((await isAdminRole(changes.role)) && !actorIsAdmin) throw new HttpError(403, 'Only an Admin can make someone an Admin');
    await assertAnotherAdminRemains(user);
  }
  if (changes.status === 'Inactive' && user.status === 'Active') {
    if (isSelf) throw new HttpError(400, 'You cannot deactivate your own account');
    await assertAnotherAdminRemains(user);
  }
  if (changes.reportingTo) {
    if (changes.reportingTo === user.id) throw new HttpError(400, 'A user cannot report to themselves');
    if (!(await User.exists({ _id: changes.reportingTo }))) throw new HttpError(400, 'Reporting-to user does not exist');
  }

  user.set(changes);
  if (!leavingAfterJoining(user)) throw new HttpError(400, 'Leaving date cannot be earlier than the joining date');
  if (changes.firstName !== undefined || changes.lastName !== undefined) user.name = `${user.firstName} ${user.lastName}`.trim();
  if (password) user.passwordHash = await hashPassword(password);
  await user.save();
  res.json((await present([user]))[0]);
});

usersRouter.delete('/:id', requirePermission('users', 'delete'), async (req, res) => {
  const user = await User.findById(idParams.parse(req.params).id);
  if (!user) throw new HttpError(404, 'User not found');
  if ((await isAdminRole(user.role)) && !req.auth!.role.isSystem) throw new HttpError(403, 'Only an Admin can delete an Admin user');
  if (user.isSystem) throw new HttpError(400, 'The default Admin user cannot be deleted');
  if (user.id === req.auth!.user.id) throw new HttpError(400, 'You cannot delete your own account');
  await assertAnotherAdminRemains(user);
  await user.deleteOne();
  await User.updateMany({ reportingTo: user._id }, { $set: { reportingTo: null } }); // nobody keeps a dangling manager
  res.status(204).end();
});
