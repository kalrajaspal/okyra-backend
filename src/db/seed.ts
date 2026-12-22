import { env } from '../config/env.js';
import { ADMIN_ROLE_KEY, fullAccess } from '../config/permissions.js';
import { logger } from '../logger.js';
import { Role } from '../models/Role.js';
import { User } from '../models/User.js';
import { hashPassword } from '../utils/password.js';

/** Makes sure the locked Admin role exists, and (when ADMIN_EMAIL + ADMIN_PASSWORD are set) the first Admin user. Safe to run on every start. */
export async function seed() {
  let role = await Role.findOne({ isSystem: true });
  if (!role) {
    role = await Role.create({ name: 'Admin', roleType: 'Administrative employee', permissions: fullAccess(), isSystem: true });
    logger.info(`Created the ${ADMIN_ROLE_KEY} role`);
  }

  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = env;
  if (!email || !password) {
    if ((await User.countDocuments()) === 0) logger.warn('No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in .env to create the first Admin');
    return;
  }
  const existing = await User.findOne({ email: email.toLowerCase() });
  if (existing) {
    // Keep the default Admin protected even if it was created before the flag existed.
    if (!existing.isSystem || String(existing.role) !== String(role._id) || existing.status !== 'Active') {
      await User.updateOne({ _id: existing._id }, { $set: { isSystem: true, role: role._id, status: 'Active' } });
    }
    return;
  }
  await User.create({
    isSystem: true,
    firstName: 'Admin',
    lastName: 'User',
    name: 'Admin User',
    email,
    mobile: '0000000000',
    passwordHash: await hashPassword(password),
    role: role._id,
    primaryAddress: { line: '-', state: '-', district: '-', city: '-', pincode: '000000' },
  });
  logger.info(`Created the first Admin user (${email})`);
}
