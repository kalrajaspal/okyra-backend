import { env } from '../config/env.js';
import * as aws from './aws.js';
import * as luxand from './luxand.js';

/**
 * The face service the server uses. Both AWS Rekognition (aws.ts) and Luxand.cloud (luxand.ts) are kept; FACE_PROVIDER chooses.
 * When FACE_PROVIDER is not set, AWS is used if its keys are in the environment, otherwise Luxand.
 */
export type { Liveness, FaceMatch } from './luxand.js';
export { NoFaceError } from './luxand.js';

export const faceProvider: 'aws' | 'luxand' = env.FACE_PROVIDER ?? (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY ? 'aws' : 'luxand');

export const checkLiveness = (photo: Buffer) => (faceProvider === 'aws' ? aws.checkLiveness(photo) : luxand.checkLiveness(photo));
export const compareFaces = (reference: Buffer, candidate: Buffer) =>
  faceProvider === 'aws' ? aws.compareFaces(reference, candidate) : luxand.compareFaces(reference, candidate);
