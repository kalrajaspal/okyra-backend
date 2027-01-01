import { Schema, model } from 'mongoose';

/**
 * A Face Liveness session the server created for an employee. It can be used for one attendance only, and only by the employee it
 * was made for, so an old or borrowed session cannot be replayed. Rows remove themselves after an hour.
 */
const livenessSessionSchema = new Schema(
  {
    sessionId: { type: String, required: true, unique: true },
    employee: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    used: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now, expires: 3600 },
  },
  { versionKey: false },
);

export const LivenessSession = model('LivenessSession', livenessSessionSchema);
