import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export const signToken = (userId: string) =>
  jwt.sign({ sub: userId }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] });

/** Returns the user id inside a valid token, or null for a bad / expired one. */
export const verifyToken = (token: string): string | null => {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET);
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
};
