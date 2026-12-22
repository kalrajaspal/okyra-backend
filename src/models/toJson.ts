import type { Schema } from 'mongoose';

/** JSON output: `id` instead of `_id`, no `__v`, and never the password hash. */
export function cleanJson(schema: Schema) {
  schema.set('toJSON', {
    virtuals: false,
    versionKey: false,
    transform: (_doc, ret: Record<string, unknown>) => {
      ret.id = String(ret._id);
      delete ret._id;
      delete ret.passwordHash;
      return ret;
    },
  });
}
