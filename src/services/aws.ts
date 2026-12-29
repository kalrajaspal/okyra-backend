import { CompareFacesCommand, DetectFacesCommand, RekognitionClient } from '@aws-sdk/client-rekognition';
import { env } from '../config/env.js';
import { HttpError } from '../middleware/error.js';
import { logger } from '../logger.js';
import { NoFaceError, type FaceMatch, type Liveness } from './luxand.js';

/**
 * Face checks with Amazon Rekognition. Same two functions as luxand.ts, photos are raw bytes (JPEG or PNG, up to 5 MB).
 *
 * - compareFaces: Rekognition CompareFaces, the similarity is a percentage (0-100).
 * - checkLiveness: a photo quality gate built on DetectFaces: exactly one clear, front-facing face with open eyes and no
 *   sunglasses. This is NOT anti-spoofing (it cannot tell a live face from a photo of a face); real liveness needs Rekognition
 *   Face Liveness, which is a video session started from the app.
 */
let client: RekognitionClient | undefined;
const rekognition = () => {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new HttpError(503, 'Face verification is not set up on the server yet');
  client ??= new RekognitionClient({
    region: env.AWS_REGION,
    credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
    maxAttempts: 2,
  });
  return client;
};

const ACCOUNT_PROBLEMS = new Set([
  'AccessDeniedException',
  'UnrecognizedClientException',
  'InvalidSignatureException',
  'ExpiredTokenException',
  'SubscriptionRequiredException',
  'InvalidClientTokenId',
]);

/** Turns an AWS failure into the right answer. The keys are never logged. */
function fail(err: unknown, op: string): never {
  const name = (err as { name?: string }).name ?? '';
  const message = (err as { message?: string }).message ?? '';
  if (name === 'InvalidParameterException' && /no faces/i.test(message)) throw new NoFaceError();
  logger.error({ op, awsError: name, awsMessage: message }, 'AWS Rekognition request failed');
  // The account or keys are the problem: retrying will not help, the admin must fix it.
  if (ACCOUNT_PROBLEMS.has(name)) throw new HttpError(503, 'Face verification is unavailable right now (service account problem). Please contact your administrator');
  if (name === 'InvalidImageFormatException' || name === 'ImageTooLargeException') throw new HttpError(400, 'The photo could not be used. Take it again');
  if (name === 'ThrottlingException' || name === 'ProvisionedThroughputExceededException') throw new HttpError(503, 'Face verification is busy. Try again in a moment');
  throw new HttpError(502, 'Face verification failed. Try again');
}

const THRESHOLDS = { faceConfidence: 90, brightness: 25, sharpness: 25, maxAngle: 30 };

export async function checkLiveness(photo: Buffer): Promise<Liveness> {
  const faces = await rekognition()
    .send(new DetectFacesCommand({ Image: { Bytes: photo }, Attributes: ['ALL'] }))
    .then((out) => out.FaceDetails)
    .catch((err: unknown) => (err instanceof HttpError ? Promise.reject(err) : fail(err, 'DetectFaces')));
  if (!faces?.length) throw new NoFaceError();
  const face = faces[0]!;
  const confidence = face.Confidence ?? 0;
  const score = Math.round(confidence) / 100;
  const pose = face.Pose ?? {};
  const live =
    faces.length === 1 &&
    confidence >= Math.max(THRESHOLDS.faceConfidence, env.ATTENDANCE_MIN_LIVENESS * 100) &&
    face.EyesOpen?.Value !== false &&
    !face.Sunglasses?.Value &&
    face.FaceOccluded?.Value !== true &&
    (face.Quality?.Brightness ?? 100) >= THRESHOLDS.brightness &&
    (face.Quality?.Sharpness ?? 100) >= THRESHOLDS.sharpness &&
    Math.abs(pose.Yaw ?? 0) <= THRESHOLDS.maxAngle &&
    Math.abs(pose.Pitch ?? 0) <= THRESHOLDS.maxAngle;
  return { live, score };
}

export async function compareFaces(reference: Buffer, candidate: Buffer): Promise<FaceMatch> {
  try {
    const out = await rekognition().send(
      new CompareFacesCommand({
        SourceImage: { Bytes: candidate },
        TargetImage: { Bytes: reference },
        SimilarityThreshold: 1,
        QualityFilter: 'NONE',
      }),
    );
    if (!out.SourceImageFace) throw new NoFaceError();
    const best = Math.max(0, ...(out.FaceMatches ?? []).map((m) => m.Similarity ?? 0));
    return { similarity: Math.round(best * 100) / 100 }; // no match at all answers 0
  } catch (err) {
    if (err instanceof HttpError || err instanceof NoFaceError) throw err;
    fail(err, 'CompareFaces');
  }
}
