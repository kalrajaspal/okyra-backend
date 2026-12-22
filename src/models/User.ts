import { Schema, model, type InferSchemaType } from 'mongoose';
import { cleanJson } from './toJson.js';

export const addressSchema = new Schema(
  {
    line: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    district: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    pincode: { type: String, required: true },
  },
  { _id: false },
);

const documentSchema = new Schema(
  {
    type: { type: String, required: true },
    number: { type: String, required: true, trim: true },
    front: { type: String, default: '' }, // file name only for now (no file upload yet)
    back: { type: String, default: '' },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true }, // full name, kept in step with first + last
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    mobile: { type: String, required: true },
    alternativeNumber: { type: String, default: '' },
    referredBy: { type: String, default: '' },
    passwordHash: { type: String, required: true, select: false },

    role: { type: Schema.Types.ObjectId, ref: 'Role', required: true, index: true },
    department: { type: String, default: '' },
    zone: { type: String, default: '' },
    branch: { type: String, default: '' },
    grade: { type: String, default: '' },
    level: { type: String, default: '' },
    reportingTo: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    baseLocation: { type: String, default: '' },
    baseLatitude: { type: Number, default: null, min: -90, max: 90 }, // where the base location is on the map
    baseLongitude: { type: Number, default: null, min: -180, max: 180 },
    cities: { type: [String], default: [] },
    profileImage: { type: String, default: '' },
    // The reference face, submitted once from the mobile app. Never sent out with the user (select: false); only the date shows.
    faceImage: { type: String, default: '', select: false },
    faceRegisteredAt: { type: Date, default: null },

    // Dates are kept as 'YYYY-MM-DD' text, so there are no time-zone surprises.
    joiningDate: { type: String, default: '' },
    birthDate: { type: String, default: '' },
    confirmationDate: { type: String, default: '' },
    leavingDate: { type: String, default: '' },
    clBalance: { type: Number, default: null },
    compOffBalance: { type: Number, default: null },

    primaryAddress: { type: addressSchema, required: true },
    secondaryAddress: { type: addressSchema, default: null },
    documents: { type: [documentSchema], default: [] },

    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active', index: true },
    // The default Admin user: can never be deleted, deactivated or moved to another role.
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

userSchema.index({ name: 'text' });
cleanJson(userSchema);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model('User', userSchema);
