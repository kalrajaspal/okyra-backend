import { beforeEach, describe, expect, it, vi } from 'vitest';

// AWS Rekognition is replaced by a fake client, so these run without a network or keys.
const send = vi.hoisted(() => vi.fn());
vi.mock('@aws-sdk/client-rekognition', () => ({
  RekognitionClient: class {
    send = send;
  },
  DetectFacesCommand: class {
    constructor(public input: unknown) {}
  },
  CompareFacesCommand: class {
    constructor(public input: unknown) {}
  },
  CreateFaceLivenessSessionCommand: class {
    constructor(public input: unknown) {}
  },
  GetFaceLivenessSessionResultsCommand: class {
    constructor(public input: unknown) {}
  },
}));
const stsSend = vi.hoisted(() => vi.fn());
vi.mock('@aws-sdk/client-sts', () => ({
  STSClient: class {
    send = stsSend;
  },
  GetFederationTokenCommand: class {
    constructor(public input: unknown) {}
  },
}));

process.env.AWS_ACCESS_KEY_ID = 'test-key';
process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
const { checkLiveness, compareFaces, createLivenessSession, getLivenessResult, livenessCredentials } = await import('../src/services/aws.js');
const { NoFaceError } = await import('../src/services/luxand.js');
const { faceProvider } = await import('../src/services/faces.js');

const photo = Buffer.from([0xff, 0xd8, 0xff]);
const goodFace = {
  Confidence: 99.5,
  EyesOpen: { Value: true },
  Sunglasses: { Value: false },
  FaceOccluded: { Value: false },
  Quality: { Brightness: 70, Sharpness: 80 },
  Pose: { Yaw: 3, Pitch: -4, Roll: 0 },
};

describe('face provider choice', () => {
  it('uses AWS when its keys are present', () => expect(faceProvider).toBe('aws'));
});

describe('aws checkLiveness (photo quality gate)', () => {
  beforeEach(() => send.mockReset());

  it('accepts one clear, front-facing face', async () => {
    send.mockResolvedValueOnce({ FaceDetails: [goodFace] });
    expect(await checkLiveness(photo)).toEqual({ live: true, score: 1 });
  });
  it('says no face when none is found', async () => {
    send.mockResolvedValueOnce({ FaceDetails: [] });
    await expect(checkLiveness(photo)).rejects.toBeInstanceOf(NoFaceError);
  });
  it.each([
    ['closed eyes', { ...goodFace, EyesOpen: { Value: false } }],
    ['sunglasses', { ...goodFace, Sunglasses: { Value: true } }],
    ['a covered face', { ...goodFace, FaceOccluded: { Value: true } }],
    ['a dark photo', { ...goodFace, Quality: { Brightness: 5, Sharpness: 80 } }],
    ['a blurry photo', { ...goodFace, Quality: { Brightness: 70, Sharpness: 3 } }],
    ['a turned head', { ...goodFace, Pose: { Yaw: 55, Pitch: 0, Roll: 0 } }],
    ['low confidence', { ...goodFace, Confidence: 70 }],
  ])('rejects %s', async (_name, face) => {
    send.mockResolvedValueOnce({ FaceDetails: [face] });
    expect((await checkLiveness(photo)).live).toBe(false);
  });
  it('rejects a photo with two faces', async () => {
    send.mockResolvedValueOnce({ FaceDetails: [goodFace, goodFace] });
    expect((await checkLiveness(photo)).live).toBe(false);
  });
  it('turns a key problem into a 503 for the admin', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('bad'), { name: 'UnrecognizedClientException' }));
    await expect(checkLiveness(photo)).rejects.toMatchObject({ status: 503 });
  });
});

describe('aws compareFaces', () => {
  beforeEach(() => send.mockReset());

  it('returns the best similarity', async () => {
    send.mockResolvedValueOnce({ SourceImageFace: {}, FaceMatches: [{ Similarity: 99.123 }, { Similarity: 80 }] });
    expect(await compareFaces(photo, photo)).toEqual({ similarity: 99.12 });
  });
  it('answers 0 when the faces do not match', async () => {
    send.mockResolvedValueOnce({ SourceImageFace: {}, FaceMatches: [], UnmatchedFaces: [{}] });
    expect(await compareFaces(photo, photo)).toEqual({ similarity: 0 });
  });
  it('maps "no faces in the image" to NoFaceError', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('There are no faces in the image.'), { name: 'InvalidParameterException' }));
    await expect(compareFaces(photo, photo)).rejects.toBeInstanceOf(NoFaceError);
  });
  it('answers 502 for other AWS failures', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('boom'), { name: 'InternalServerError' }));
    await expect(compareFaces(photo, photo)).rejects.toMatchObject({ status: 502 });
  });
});

describe('aws Face Liveness session', () => {
  beforeEach(() => {
    send.mockReset();
    stsSend.mockReset();
  });

  it('creates a session and returns its id', async () => {
    send.mockResolvedValueOnce({ SessionId: 'sess-1' });
    expect(await createLivenessSession()).toBe('sess-1');
  });
  it('gives short-lived credentials limited to the liveness stream', async () => {
    const expiration = new Date('2027-01-01T10:15:00Z');
    stsSend.mockResolvedValueOnce({ Credentials: { AccessKeyId: 'AK', SecretAccessKey: 'SK', SessionToken: 'TK', Expiration: expiration } });
    expect(await livenessCredentials()).toEqual({ accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'TK', expiration: expiration.toISOString() });
    const input = (stsSend.mock.calls[0]![0] as { input: { DurationSeconds: number; Policy: string } }).input;
    expect(input.DurationSeconds).toBe(900);
    expect(JSON.parse(input.Policy).Statement[0].Action).toBe('rekognition:StartFaceLivenessSession');
  });
  it('reads the verdict and the reference frame', async () => {
    send.mockResolvedValueOnce({ Status: 'SUCCEEDED', Confidence: 97.4, ReferenceImage: { Bytes: new Uint8Array([1, 2, 3]) } });
    expect(await getLivenessResult('sess-1')).toEqual({ status: 'SUCCEEDED', confidence: 97.4, image: Buffer.from([1, 2, 3]) });
  });
  it('treats an unknown session as expired', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('nope'), { name: 'SessionNotFoundException' }));
    expect(await getLivenessResult('gone')).toEqual({ status: 'EXPIRED', confidence: 0, image: null });
  });
  it('answers 503 when the account may not use Face Liveness', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }));
    await expect(createLivenessSession()).rejects.toMatchObject({ status: 503 });
  });
});
