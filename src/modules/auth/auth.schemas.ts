import { z } from 'zod';

// A JPEG or PNG photo as base64 (a "data:image/…;base64," prefix is allowed and removed). Up to about 4.5 MB of image data (6M base64 characters), which covers a full-quality phone selfie.
const MAX_IMAGE_CHARS = 6_000_000;
const JPEG_START = '/9j/'; // base64 of the JPEG signature (FF D8 FF)
const PNG_START = 'iVBOR'; // base64 of the PNG signature

export const faceSchema = z.object({
  image: z
    .string()
    .trim()
    .transform((v) => v.replace(/^data:image\/(?:jpeg|jpg|png);base64,/i, ''))
    .pipe(
      z
        .string()
        .min(1, 'Photo is required')
        .max(MAX_IMAGE_CHARS, 'The photo is too large')
        .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The photo is not valid')
        .refine((v) => v.startsWith(JPEG_START) || v.startsWith(PNG_START), 'The photo must be a JPEG or PNG image'),
    ),
});

export const locationSchema = z.object({
  latitude: z.number({ error: 'Latitude is required' }).min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90'),
  longitude: z.number({ error: 'Longitude is required' }).min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180'),
});
