import { env } from '../config/env.js';
import { HttpError } from '../middleware/error.js';
import { logger } from '../logger.js';

/**
 * Face liveness and comparison with Luxand.cloud. Kept behind these two functions so tests can replace them.
 * Photos are passed as raw bytes (JPEG or PNG).
 */
const API = 'https://api.luxand.cloud';

export type Liveness = { live: boolean; score: number | null };
export type FaceMatch = { similarity: number }; // percent, 0-100

export class NoFaceError extends Error {
  constructor() {
    super('No face found in the photo');
  }
}

const blobOf = (bytes: Buffer) => new Blob([new Uint8Array(bytes)], { type: bytes[0] === 0x89 ? 'image/png' : 'image/jpeg' });

async function post(path: string, form: FormData): Promise<Record<string, unknown>> {
  if (!env.LUXAND_CLOUD_API_TOKEN) throw new HttpError(503, 'Face verification is not set up on the server yet');
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { method: 'POST', headers: { token: env.LUXAND_CLOUD_API_TOKEN }, body: form, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    logger.error({ err, path }, 'Luxand request failed (network)');
    throw new HttpError(502, 'Face verification service is not reachable. Try again');
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || json.status === 'failure') {
    const message = String(json.message ?? '');
    if (/no face/i.test(message)) throw new NoFaceError();
    logger.error({ path, httpStatus: res.status, luxand: json }, 'Luxand rejected the request'); // the token is never logged
    // The account itself is the problem (trial over, bad token, no credits): retrying will not help, the admin must fix it.
    if (res.status === 401 || res.status === 402 || res.status === 403) {
      throw new HttpError(503, 'Face verification is unavailable right now (service account problem). Please contact your administrator');
    }
    throw new HttpError(502, 'Face verification failed. Try again');
  }
  return json;
}

export async function checkLiveness(photo: Buffer): Promise<Liveness> {
  const form = new FormData();
  form.append('photo', blobOf(photo), 'photo.jpg');
  const json = await post('/photo/liveness', form);
  const result = String(json.result ?? json.liveness ?? '').toLowerCase();
  const score = typeof json.score === 'number' ? json.score : null;
  const passed = (result === 'real' || result === 'live') && (score === null || score >= env.ATTENDANCE_MIN_LIVENESS);
  return { live: passed, score };
}

export async function compareFaces(reference: Buffer, candidate: Buffer): Promise<FaceMatch> {
  const form = new FormData();
  form.append('face1', blobOf(reference), 'reference.jpg');
  form.append('face2', blobOf(candidate), 'candidate.jpg');
  form.append('threshold', String(env.ATTENDANCE_MIN_MATCH / 100));
  const json = await post('/photo/similarity', form);
  let score = Number(json.score ?? json.similarity ?? 0);
  if (score <= 1) score *= 100; // Luxand answers 0-1
  return { similarity: Math.round(score * 100) / 100 };
}
