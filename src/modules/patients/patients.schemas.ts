import { z } from 'zod';
import { objectIdSchema } from '../../utils/objectId.js';

// Dropdown values — keep in step with patientOptions.js in the web app.
export const GENDERS = ['Male', 'Female', 'Other', 'Prefer not to say'] as const;
export const CARE_LOCATION_TYPES = ['Home', 'Hospital', 'Other'] as const;
export const SAME_AS_PERMANENT = ['Yes', 'No', 'Not supplied'] as const;
export const CONTACT_RELATIONSHIPS = ['Self', 'Spouse', 'Son', 'Daughter', 'Parent', 'Sibling', 'Other'] as const;
export const EMERGENCY_RELATIONSHIPS = ['Spouse', 'Son', 'Daughter', 'Parent', 'Relative', 'Neighbour', 'Other'] as const;
export const UPDATE_AUTHORISATION = ['Yes', 'No', 'Pending confirmation'] as const;
export const CONSENT_STATUSES = ['Patient confirmed', 'Representative confirmed', 'Pending', 'Not applicable yet'] as const;
export const PATIENT_STATUSES = ['Enquiry', 'Active', 'Inactive', 'Archived'] as const;

const todayIso = () => new Date().toISOString().slice(0, 10);

/** Whole years between an ISO date and today. */
export const ageFromDob = (dob: string, now = new Date()) => {
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return age;
};

const name = (msg: string) => z.string().trim().min(1, msg).max(200);
const optionalText = z.string().trim().max(300);
// 10 digits, or + followed by 8–15 digits.
const phoneRx = /^(\d{10}|\+\d{8,15})$/;
const phone = z.string().trim().regex(phoneRx, 'Enter a 10-digit mobile or an international number (+countrycode…)');
const optionalPhone = z.union([z.literal(''), phone]);
const oneOf = <T extends readonly [string, ...string[]]>(list: T, msg: string) => z.enum(list, { error: msg });
const optionalOneOf = <T extends readonly [string, ...string[]]>(list: T) => z.union([z.literal(''), z.enum(list)]);

const validDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'Not a real date')
  .refine((s) => s <= todayIso(), 'Date of birth cannot be in the future');

// No .default() here: this object is reused for PATCH, where an absent field must stay absent.
export const patientFields = z.object({
  fullName: name('Patient full name is required'),
  dob: z.union([z.literal(''), validDate]),
  approxAge: z.coerce.number().int('Age must be a whole number').min(0).max(120),
  gender: optionalOneOf(GENDERS),
  mobile: optionalPhone,
  alternateContact: optionalPhone,

  careLocationType: oneOf(CARE_LOCATION_TYPES, 'Select where care will be provided'),
  addressLine1: name('House / Flat / Building is required'),
  addressLine2: name('Street / Locality / Landmark is required'),
  city: name('City / Town is required'),
  district: optionalText,
  state: name('State is required'),
  pincode: z.string().regex(/^\d{6}$/, 'PIN code must be 6 digits'),
  latitude: z.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90').nullable(),
  longitude: z.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180').nullable(),
  sameAsPermanent: optionalOneOf(SAME_AS_PERMANENT),
  permanentAddress: optionalText,

  contactName: name('Primary contact name is required'),
  contactRelationship: oneOf(CONTACT_RELATIONSHIPS, 'Select the relationship to the patient'),
  contactMobile: phone,
  contactEmail: z.union([z.literal(''), z.string().trim().pipe(z.email('Enter a valid email address'))]),

  emergencyName: optionalText,
  emergencyMobile: optionalPhone,
  emergencyRelationship: optionalOneOf(EMERGENCY_RELATIONSHIPS),

  updatesAuthorised: oneOf(UPDATE_AUTHORISATION, 'Select whether updates may be shared'),
  consentStatus: oneOf(CONSENT_STATUSES, 'Select the consent status'),
  status: oneOf(PATIENT_STATUSES, 'Select the patient status'),

  // Medical employees looking after the patient (user ids); the server checks that each one is an active medical employee.
  assignedEmployees: z.array(objectIdSchema).max(50, 'Assign at most 50 employees').transform((ids) => [...new Set(ids)]),
});

const requiredKeys = {
  fullName: true, careLocationType: true, addressLine1: true, addressLine2: true, city: true, state: true, pincode: true,
  contactName: true, contactRelationship: true, contactMobile: true, updatesAuthorised: true, consentStatus: true,
} as const;

const optionalShape = patientFields.omit({ ...requiredKeys, dob: true, approxAge: true }).partial().shape;

// The coordinates go together: both set, or both empty.
const coordinatesTogether = (v: { latitude?: number | null | undefined; longitude?: number | null | undefined }) => (v.latitude === undefined) === (v.longitude === undefined) && (v.latitude === null) === (v.longitude === null);
const coordinatesMessage = { message: 'Enter both latitude and longitude, or leave both empty', path: ['latitude'] };

/** Either a date of birth or an approximate age is needed. */
export const createPatientSchema = patientFields
  .pick(requiredKeys)
  .extend(optionalShape)
  .extend({ dob: patientFields.shape.dob.optional(), approxAge: patientFields.shape.approxAge.optional() })
  .refine((v) => Boolean(v.dob) || v.approxAge !== undefined, { message: 'Enter the date of birth or the approximate age', path: ['approxAge'] })
  .refine(coordinatesTogether, coordinatesMessage);

export const updatePatientSchema = patientFields.partial().refine(coordinatesTogether, coordinatesMessage);

export const listPatientsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(PATIENT_STATUSES).optional(),
});
