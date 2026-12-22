import type { HydratedDocument } from 'mongoose';
import type { RoleDoc } from '../models/Role.js';
import type { UserDoc } from '../models/User.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by requireAuth: the signed-in user and their role. */
    auth?: { user: HydratedDocument<UserDoc>; role: HydratedDocument<RoleDoc> };
  }
}
