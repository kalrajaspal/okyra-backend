import { Schema, model, type InferSchemaType } from 'mongoose';
import { ROLE_TYPES } from '../config/permissions.js';
import { cleanJson } from './toJson.js';

const roleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    roleType: { type: String, enum: ROLE_TYPES, required: true },
    // { users: ['view','create'], roles: [], … } — see config/permissions.ts
    permissions: { type: Schema.Types.Mixed, default: {} },
    // An inactive role cannot be given to users, and users who already have it cannot sign in.
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
    // The built-in Admin role: full access, cannot be edited or deleted.
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// Role names are unique regardless of upper/lower case.
roleSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
cleanJson(roleSchema);

export type RoleDoc = InferSchemaType<typeof roleSchema>;
export const Role = model('Role', roleSchema);
