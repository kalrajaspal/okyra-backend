import { Schema, model, type InferSchemaType } from 'mongoose';
import { cleanJson } from './toJson.js';

const s = (extra: object = {}) => ({ type: String, default: '', trim: true, ...extra });

const patientSchema = new Schema(
  {
    patientId: { type: String, required: true, unique: true }, // PAT-0001, PAT-0002 …
    fullName: { type: String, required: true, trim: true },
    dob: s(), // 'YYYY-MM-DD' or ''
    ageYears: { type: Number, required: true, min: 0, max: 120 },
    ageApproximate: { type: Boolean, default: false }, // true when no date of birth was given
    gender: s(),
    mobile: s(),
    alternateContact: s(),

    careLocationType: s({ required: true }),
    addressLine1: s({ required: true }),
    addressLine2: s({ required: true }),
    city: s({ required: true }),
    district: s(),
    state: s({ required: true }),
    pincode: { type: String, required: true },
    latitude: { type: Number, default: null, min: -90, max: 90 }, // where the patient is, on the map
    longitude: { type: Number, default: null, min: -180, max: 180 },
    sameAsPermanent: s(),
    permanentAddress: s(),

    contactName: s({ required: true }),
    contactRelationship: s({ required: true }),
    contactMobile: s({ required: true }),
    contactEmail: s(),

    emergencyName: s(),
    emergencyMobile: s(),
    emergencyRelationship: s(),

    updatesAuthorised: s({ required: true }),
    consentStatus: s({ required: true }),
    status: { type: String, default: 'Enquiry', index: true },

    assignedEmployees: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] }, // medical employees

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

patientSchema.index({ fullName: 1 });
cleanJson(patientSchema);

export type PatientDoc = InferSchemaType<typeof patientSchema>;
export const Patient = model('Patient', patientSchema);
