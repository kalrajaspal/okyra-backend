import { z } from 'zod';
import { objectIdSchema } from '../../utils/objectId.js';
import { faceSchema, locationSchema } from '../auth/auth.schemas.js';
import { APPROVAL_STATUSES, ATTENDANCE_STATUSES } from '../../models/Attendance.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD');

/** Only the live check, used by the camera screen before the real submit. */
export const livenessSchema = faceSchema;

export const markSchema = faceSchema.extend(locationSchema.shape).extend({
  patientId: objectIdSchema,
  accuracy: z.number().min(0).max(100_000).optional(),
});

export const listAttendanceQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(), // employee name, patient name or patient ID
  status: z.enum(ATTENDANCE_STATUSES).optional(),
  approval: z.enum(APPROVAL_STATUSES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  employee: objectIdSchema.optional(),
  patient: objectIdSchema.optional(),
});

/** Where is this? (for the camera screen, which shows the address) */
export const addressQuery = z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
});
