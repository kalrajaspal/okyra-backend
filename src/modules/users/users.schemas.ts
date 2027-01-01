import { z } from 'zod';
import { objectIdSchema } from '../../utils/objectId.js';

const text = z.string().trim().max(200);
const isoDate = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')]);
const balance = z
  .number()
  .min(0, 'Cannot be negative')
  .refine((n) => Number.isInteger(n * 2), 'Must be in steps of 0.5')
  .nullable();

const latitude = z.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90').nullable();
const longitude = z.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180').nullable();

export const addressSchema = z.object({
  line: z.string().trim().min(1, 'Address line is required').max(300),
  state: z.string().trim().min(1, 'State is required'),
  district: z.string().trim().min(1, 'District is required'),
  city: z.string().trim().min(1, 'City is required'),
  pincode: z.string().regex(/^[1-9]\d{5}$/, 'Pincode must be 6 digits'),
});

const MAX_DOCUMENT_IMAGE_CHARS = 700_000;

const documentSchema = z.object({
  type: z.string().trim().min(1, 'Document type is required'),
  number: z.string().trim().min(1, 'Unique ID is required').max(60),
  // A small JPEG as a data URL (the web app shrinks it first). Older records hold only a file name.
  front: z.string().max(MAX_DOCUMENT_IMAGE_CHARS, 'The document image is too large').optional().default(''),
  back: z.string().max(MAX_DOCUMENT_IMAGE_CHARS, 'The document image is too large').optional().default(''),
});

// No .default() in here: the same object is reused for PATCH, where an absent field must stay absent.
export const userFields = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(60),
  lastName: z.string().trim().min(1, 'Last name is required').max(60),
  email: z.string().trim().pipe(z.email('Enter a valid email address')).transform((e) => e.toLowerCase()),
  mobile: z.string().regex(/^\d{10}$/, 'Mobile must be 10 digits'),
  alternativeNumber: text,
  referredBy: text,
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: objectIdSchema,
  department: text,
  zone: text.min(1, 'Zone is required'),
  branch: text,
  grade: text,
  level: text,
  reportingTo: z.union([objectIdSchema, z.literal(''), z.null()]).transform((v) => v || null),
  baseLocation: text,
  baseLatitude: latitude,
  baseLongitude: longitude,
  cities: z.array(z.string().trim().min(1)).max(100).transform((a) => [...new Set(a)]),
  profileImage: z.string().max(300),
  joiningDate: isoDate,
  birthDate: isoDate,
  confirmationDate: isoDate,
  leavingDate: isoDate,
  clBalance: balance,
  compOffBalance: balance,
  primaryAddress: addressSchema,
  secondaryAddress: addressSchema.nullable(),
  documents: z.array(documentSchema).max(20),
  status: z.enum(['Active', 'Inactive']),
});

export const leavingAfterJoining = (v: { joiningDate?: string | undefined; leavingDate?: string | undefined }) =>
  !(v.joiningDate && v.leavingDate && v.leavingDate < v.joiningDate);
// The base location's coordinates go together: both set, or both empty.
export const coordinatesTogether = (v: { baseLatitude?: number | null | undefined; baseLongitude?: number | null | undefined }) =>
  (v.baseLatitude === undefined) === (v.baseLongitude === undefined) && (v.baseLatitude === null) === (v.baseLongitude === null);
const coordinatesMessage = { message: 'Enter both latitude and longitude, or leave both empty', path: ['baseLatitude'] };
const datesMessage = { message: 'Leaving date cannot be earlier than the joining date', path: ['leavingDate'] };

const required = userFields.pick({ firstName: true, lastName: true, email: true, mobile: true, password: true, role: true, zone: true, primaryAddress: true });
const optional = userFields.omit({ firstName: true, lastName: true, email: true, mobile: true, password: true, role: true, zone: true, primaryAddress: true }).partial();

export const createUserSchema = required.extend(optional.shape).refine(leavingAfterJoining, datesMessage).refine(coordinatesTogether, coordinatesMessage);
export const updateUserSchema = userFields.partial().refine(leavingAfterJoining, datesMessage).refine(coordinatesTogether, coordinatesMessage);

export const listUsersQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  role: objectIdSchema.optional(),
  status: z.enum(['Active', 'Inactive']).optional(),
});
