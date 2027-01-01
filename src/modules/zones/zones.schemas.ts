import { z } from 'zod';

const lat = z.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90');
const lng = z.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180');

export const zoneFields = z.object({
  name: z.string().trim().min(1, 'Zone name is required').max(100),
  cities: z.array(z.string().trim().min(1).max(100)).max(500).transform((c) => [...new Set(c)]),
  address: z.string().trim().max(500),
  latitude: lat.nullable(),
  longitude: lng.nullable(),
  status: z.enum(['Active', 'Inactive']),
});

const pairCheck = (v: { latitude?: number | null | undefined; longitude?: number | null | undefined }, ctx: z.RefinementCtx) => {
  if (v.latitude !== undefined && v.longitude !== undefined && (v.latitude === null) !== (v.longitude === null)) {
    ctx.addIssue({ code: 'custom', path: [v.latitude === null ? 'latitude' : 'longitude'], message: 'Enter both latitude and longitude, or leave both empty' });
  }
};

export const createZoneSchema = zoneFields
  .partial({ cities: true, address: true, latitude: true, longitude: true, status: true })
  .transform((v) => ({ ...v, cities: v.cities ?? [], address: v.address ?? '', latitude: v.latitude ?? null, longitude: v.longitude ?? null, status: v.status ?? ('Active' as const) }))
  .superRefine(pairCheck);

export const updateZoneSchema = zoneFields.partial().superRefine(pairCheck);

export const listZonesQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(['Active', 'Inactive']).optional(),
});
