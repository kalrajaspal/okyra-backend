import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, can } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { User } from '../../models/User.js';
import { Role } from '../../models/Role.js';
import { PERMISSION_MODULES, fullAccess, normalizePermissions } from '../../config/permissions.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import { signToken } from '../../utils/token.js';
import { faceSchema, locationSchema } from './auth.schemas.js';

export const authRouter = Router();

const loginSchema = z.object({ email: z.string().trim().pipe(z.email()).transform((e) => e.toLowerCase()), password: z.string().min(1) });

// Compared when the email is unknown, so "no such user" and "wrong password" take about the same time.
const dummyHash = hashPassword('not-a-real-password');

/** What the apps need to know about the signed-in user (also used by GET /auth/me). */
export function sessionPayload(user: { id: string; name: string; email: string; faceRegisteredAt?: Date | null; baseLatitude?: number | null; baseLongitude?: number | null }, role: { id: string; name: string; isSystem?: boolean | null; permissions?: unknown }) {
  const permissions = role.isSystem ? fullAccess() : normalizePermissions(role.permissions);
  // What the mobile app still has to ask for after sign-in (each can be submitted only once, from the app).
  const faceRegistered = Boolean(user.faceRegisteredAt);
  const locationRegistered = user.baseLatitude != null && user.baseLongitude != null;
  return { user: { id: user.id, name: user.name, email: user.email, faceRegistered, locationRegistered, role: role.id, roleName: role.name, isAdmin: role.isSystem === true, permissions } };
}

authRouter.post('/login', async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await User.findOne({ email }).select('+passwordHash');
  const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password');
  if (user.status !== 'Active') throw new HttpError(403, 'This account is inactive');
  const role = await Role.findById(user.role);
  if (!role) throw new HttpError(403, 'This account has no valid role');
  if (role.status === 'Inactive') throw new HttpError(403, 'The role of this account is inactive');
  res.json({ token: signToken(user.id), ...sessionPayload(user, role) });
});

authRouter.get('/me', requireAuth, (req, res) => {
  const { user, role } = req.auth!;
  res.json(sessionPayload(user, role));
});

// Handy for the apps: which modules this user may open at all (any action).
authRouter.get('/access', requireAuth, (req, res) => {
  const { role } = req.auth!;
  res.json({ modules: PERMISSION_MODULES.filter((m) => can(role, m, 'view')) });
});

// ---- First-time setup from the mobile app: each can be done once; later changes are made by an admin in the web app. ----

authRouter.post('/face', requireAuth, async (req, res) => {
  const { image } = faceSchema.parse(req.body);
  // One atomic update: it only matches while no face has been registered, so two requests cannot both win.
  const done = await User.updateOne({ _id: req.auth!.user._id, faceRegisteredAt: null }, { $set: { faceImage: image, faceRegisteredAt: new Date() } });
  if (done.modifiedCount === 0) throw new HttpError(409, 'Your face photo is already registered');
  res.status(201).json({ faceRegistered: true });
});

authRouter.post('/location', requireAuth, async (req, res) => {
  const { latitude, longitude } = locationSchema.parse(req.body);
  const done = await User.updateOne(
    { _id: req.auth!.user._id, baseLatitude: null, baseLongitude: null },
    { $set: { baseLatitude: latitude, baseLongitude: longitude } },
  );
  if (done.modifiedCount === 0) throw new HttpError(409, 'Your base location is already saved');
  res.status(201).json({ locationRegistered: true, baseLatitude: latitude, baseLongitude: longitude });
});
