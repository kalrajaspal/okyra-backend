import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { cleanJson } from './toJson.js';

/**
 * The address hierarchy, one collection per level:  State → District → City → Pincode.
 * A child points to its parent by id (and also to the levels above it, which keeps counting and filtering cheap),
 * so renaming a state renames it everywhere and one state can hold many districts, one district many cities, one city many pincodes.
 * Names are unique under their parent, whatever the letter case.
 */
const CI = { locale: 'en', strength: 2 } as const;
const status = { type: String, enum: ['Active', 'Inactive'], default: 'Active' } as const;
const ref = (to: string) => ({ type: Schema.Types.ObjectId, ref: to, required: true, index: true });
const name = { type: String, required: true, trim: true, maxlength: 100 } as const;

const stateSchema = new Schema({ name, status }, { timestamps: true, collection: 'states' });
stateSchema.index({ name: 1 }, { unique: true, collation: CI });

const districtSchema = new Schema({ state: ref('State'), name, status }, { timestamps: true, collection: 'districts' });
districtSchema.index({ state: 1, name: 1 }, { unique: true, collation: CI });

const citySchema = new Schema({ state: ref('State'), district: ref('District'), name, status }, { timestamps: true, collection: 'cities' });
citySchema.index({ district: 1, name: 1 }, { unique: true, collation: CI });

const pincodeSchema = new Schema(
  { state: ref('State'), district: ref('District'), city: ref('City'), code: { type: String, required: true, match: /^\d{6}$/ }, status },
  { timestamps: true, collection: 'pincodes' },
);
pincodeSchema.index({ city: 1, code: 1 }, { unique: true });

for (const s of [stateSchema, districtSchema, citySchema, pincodeSchema]) cleanJson(s);

export const State = model('State', stateSchema);
export const District = model('District', districtSchema);
export const City = model('City', citySchema);
export const Pincode = model('Pincode', pincodeSchema);

export type StateDoc = InferSchemaType<typeof stateSchema> & { _id: Types.ObjectId };
export type DistrictDoc = InferSchemaType<typeof districtSchema> & { _id: Types.ObjectId };
export type CityDoc = InferSchemaType<typeof citySchema> & { _id: Types.ObjectId };
export type PincodeDoc = InferSchemaType<typeof pincodeSchema> & { _id: Types.ObjectId };
