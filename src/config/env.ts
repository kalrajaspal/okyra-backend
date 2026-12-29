import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGIN: z.string().default('*'),

  MONGO_URI: z.string().min(1, 'MONGO_URI is required'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),

  // Optional: when both are set, the first start creates this Admin user (see src/db/seed.ts).
  ADMIN_EMAIL: z.email().optional(),
  ADMIN_PASSWORD: z.string().min(8).optional(),

  // Attendance: faces are checked on the server with AWS Rekognition or Luxand.cloud (keys never go into the mobile app).
  // FACE_PROVIDER picks one. If it is not set, AWS is used when the AWS keys are present, otherwise Luxand.
  FACE_PROVIDER: z.enum(['aws', 'luxand']).optional(),
  AWS_REGION: z.string().min(1).default('ap-south-1'),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  LUXAND_CLOUD_API_TOKEN: z.string().optional(),
  ATTENDANCE_MIN_MATCH: z.coerce.number().min(50).max(100).default(98), // face match, percent
  ATTENDANCE_MIN_LIVENESS: z.coerce.number().min(0).max(1).default(0.9), // liveness score, 0-1
  ATTENDANCE_RADIUS_METERS: z.coerce.number().positive().default(50), // metres from the patient's location that still counts
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:', z.treeifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
