import { Schema, model } from 'mongoose';

const counterSchema = new Schema({ _id: { type: String, required: true }, seq: { type: Number, default: 0 } }, { versionKey: false });

export const Counter = model('Counter', counterSchema);

/** Atomic next number for a named sequence (1, 2, 3 …). Safe with several server instances. */
export async function nextSequence(name: string): Promise<number> {
  const doc = await Counter.findByIdAndUpdate(name, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return doc.seq;
}
