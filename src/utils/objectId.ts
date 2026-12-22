import { z } from 'zod';
import mongoose from 'mongoose';

export const objectIdSchema = z.string().refine((v) => mongoose.isValidObjectId(v) && String(v).length === 24, 'Invalid id');
export const idParams = z.object({ id: objectIdSchema });
