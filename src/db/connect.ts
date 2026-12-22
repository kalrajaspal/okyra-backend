import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { logger } from '../logger.js';

export async function connectDb() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 10_000 });
  logger.info(`MongoDB connected (${mongoose.connection.name})`);
}

export const disconnectDb = () => mongoose.disconnect();
