import { Schema, model, type InferSchemaType } from 'mongoose';
import { cleanJson } from './toJson.js';

const zoneSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    cities: { type: [String], default: [] }, // city names registered in Address Management
    address: { type: String, default: '', trim: true },
    latitude: { type: Number, default: null, min: -90, max: 90 },
    longitude: { type: Number, default: null, min: -180, max: 180 },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active', index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

// One zone per name, whatever the letter case.
zoneSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
cleanJson(zoneSchema);

export type ZoneDoc = InferSchemaType<typeof zoneSchema>;
export const Zone = model('Zone', zoneSchema);
