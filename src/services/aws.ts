import { CompareFacesCommand, CreateFaceLivenessSessionCommand, DetectFacesCommand, GetFaceLivenessSessionResultsCommand, RekognitionClient } from '@aws-sdk/client-rekognition';
import { GetFederationTokenCommand, STSClient } from '@aws-sdk/client-sts';
import { env } from '../config/env.js';
import { HttpError } from '../middleware/error.js';
import { logger } from '../logger.js';
import { NoFaceError, type FaceMatch, type Liveness } from './luxand.js';

/**
 * Face checks with Amazon Rekognition. Same two functions as luxand.ts, photos are raw bytes (JPEG or PNG, up to 5 MB).
 *
 * - compareFaces: Rekognition CompareFaces, the similarity is a percentage (0-100).
 * - checkLiveness: a photo quality gate built on DetectFaces: exactly one clear, front-facing face with open eyes and no
 *   sunglasses. This is NOT anti-spoofing (it cannot tell a live face from a photo of a face).
 * - Face Liveness (createLivenessSession, livenessCredentials, getLivenessResult): the real anti-spoofing check. The server creates a
 *   session, the app streams a short selfie video to AWS (in a WebView, with short-lived credentials that can only do that), and the
 *   server then reads AWS's verdict and a high-quality frame of the person. See attendance.routes.ts.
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

let stsClient: STSClient | undefined;
const sts = () => {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new HttpError(503, 'Face verification is not set up on the server yet');
  stsClient ??= new STSClient({
    region: env.AWS_REGION,
    credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
    maxAttempts: 2,
  });
  return stsClient;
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

export type LivenessCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: string };

/** Starts a Face Liveness session. The app streams its video to AWS against this id. */
export async function createLivenessSession(): Promise<string> {
  try {
    const out = await rekognition().send(new CreateFaceLivenessSessionCommand({ Settings: { AuditImagesLimit: 0 } }));
    if (!out.SessionId) throw new HttpError(502, 'Face verification failed. Try again');
    return out.SessionId;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(err, 'CreateFaceLivenessSession');
  }
}

/**
 * Short-lived credentials (15 minutes) for the WebView. They are limited to starting a liveness video session, so nothing else in
 * the AWS account can be done with them, and the permanent keys never leave the server.
 */
export async function livenessCredentials(): Promise<LivenessCredentials> {
  try {
    const out = await sts().send(
      new GetFederationTokenCommand({
        Name: 'okyra-liveness',
        DurationSeconds: 900,
        Policy: JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'rekognition:StartFaceLivenessSession', Resource: '*' }] }),
      }),
    );
    const c = out.Credentials;
    if (!c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken || !c.Expiration) throw new HttpError(502, 'Face verification failed. Try again');
    return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiration: c.Expiration.toISOString() };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(err, 'GetFederationToken');
  }
}

export type LivenessResult = { status: string; confidence: number; image: Buffer | null };

/** What AWS decided about a finished session: the status, a 0-100 confidence that a real person was in front of the camera, and the best frame. */
export async function getLivenessResult(sessionId: string): Promise<LivenessResult> {
  try {
    const out = await rekognition().send(new GetFaceLivenessSessionResultsCommand({ SessionId: sessionId }));
    const bytes = out.ReferenceImage?.Bytes;
    return { status: out.Status ?? 'FAILED', confidence: out.Confidence ?? 0, image: bytes ? Buffer.from(bytes) : null };
  } catch (err) {
    if ((err as { name?: string }).name === 'SessionNotFoundException') return { status: 'EXPIRED', confidence: 0, image: null };
    fail(err, 'GetFaceLivenessSessionResults');
  }
}
