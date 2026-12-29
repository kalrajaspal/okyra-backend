import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { logger } from '../logger.js';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound: RequestHandler = (req, _res, next) => {
  next(new HttpError(404, `Not found: ${req.method} ${req.path}`));
};

const isDuplicateKey = (err: unknown): err is { code: number; keyPattern?: Record<string, unknown> } =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: 'Validation failed', issues: err.issues });
    return;
  }
  if (isDuplicateKey(err)) {
    const field = Object.keys(err.keyPattern ?? {})[0] ?? 'value';
    res.status(409).json({ error: `A record with this ${field} already exists` });
    return;
  }
  if (err instanceof mongoose.Error.CastError || err instanceof mongoose.Error.ValidationError) {
    res.status(400).json({ error: 'Invalid data' });
    return;
  }
  // body-parser errors (malformed JSON, body too large) carry their own 4xx status
  const bodyStatus = typeof err?.status === 'number' && err.status >= 400 && err.status < 500 ? (err.status as number) : undefined;
  const status = err instanceof HttpError ? err.status : (bodyStatus ?? 500);
  if (status >= 500) logger.error({ err }, 'Unhandled error');
  if (bodyStatus === 413 && !(err instanceof HttpError)) {
    res.status(413).json({ error: 'The request is too large. Send fewer rows at a time' });
    return;
  }
  // An HttpError message is written for the user (for example "Face verification is unavailable right now"), so it is shown even for 5xx.
  // Any other 5xx is an unexpected failure: its details stay in the log only.
  const message =
    err instanceof HttpError ? err.message : status >= 500 ? 'Internal server error' : bodyStatus ? 'Invalid request body' : err.message;
  res.status(status).json({ error: message });
};
