import { Schema, model, type InferSchemaType } from 'mongoose';
import { cleanJson } from './toJson.js';

const addressBookSchema = new Schema(
  {
    state: { type: String, required: true, trim: true },
    // Only the state is always there. A place can be registered down to the district, the city or the pincode; the rest stay ''.
    district: { type: String, default: '', trim: true },
    city: { type: String, default: '', trim: true },
    pincode: { type: String, default: '' }, // 6 digits, kept as text
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true, collection: 'addresses' },
);

// The same state + district + city + pincode (blank parts included) can be registered only once, whatever the letter case.
addressBookSchema.index({ state: 1, district: 1, city: 1, pincode: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
cleanJson(addressBookSchema);

export type AddressDoc = InferSchemaType<typeof addressBookSchema>;
export const Address = model('Address', addressBookSchema);
