import { Schema, model, type InferSchemaType } from 'mongoose';
import { cleanJson } from './toJson.js';

export const ATTENDANCE_STATUSES = ['Present', 'Rejected'] as const;

const attendanceSchema = new Schema(
  {
    employee: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    patient: { type: Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    date: { type: String, required: true, index: true }, // 'YYYY-MM-DD' in the business time zone
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true, index: true },
    reason: { type: String, default: '' }, // why it was rejected

    // Where the employee was, and how far that is from the patient.
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    accuracy: { type: Number, default: null }, // metres, as reported by the phone
    distanceMeters: { type: Number, required: true },

    // Face checks (null when the check was not reached).
    similarity: { type: Number, default: null }, // percent
    livenessScore: { type: Number, default: null }, // 0-1
    live: { type: Boolean, default: null },

    selfie: { type: String, default: '', select: false }, // base64 photo taken for this check
  },
  { timestamps: true },
);

// One accepted attendance per employee, patient and day; rejected tries are only kept as a record.
attendanceSchema.index({ employee: 1, patient: 1, date: 1 }, { unique: true, partialFilterExpression: { status: 'Present' } });
attendanceSchema.index({ createdAt: -1 });
cleanJson(attendanceSchema);

export type AttendanceDoc = InferSchemaType<typeof attendanceSchema>;
export const Attendance = model('Attendance', attendanceSchema);
