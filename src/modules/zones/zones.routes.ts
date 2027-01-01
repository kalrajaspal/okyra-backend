import { Router } from 'express';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { Zone } from '../../models/Zone.js';
import { idParams } from '../../utils/objectId.js';
import { escapeRegex, pageResult } from '../../utils/pagination.js';
import { createZoneSchema, listZonesQuery, updateZoneSchema } from './zones.schemas.js';

/** Zone Management: a zone has a name, the cities it covers, an address and a point on the map. */
export const zonesRouter = Router();
zonesRouter.use(requireAuth);

const COLLATION = { locale: 'en', strength: 2 } as const;
const taken = async (name: string, exceptId?: string) =>
  Zone.exists({ name, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).collation(COLLATION);

/** Names of the active zones, for the Zone dropdown in other forms. Any signed-in user may read them. */
zonesRouter.get('/options', async (_req, res) => {
  const zones = await Zone.find({ status: 'Active' }).select('name').sort({ name: 1 }).collation(COLLATION);
  res.json({ names: zones.map((z) => z.name) });
});

zonesRouter.get('/', requirePermission('zones', 'view'), async (req, res) => {
  const { page, limit, search, status } = listZonesQuery.parse(req.query);
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { cities: rx }, { address: rx }];
  }
  const [items, total] = await Promise.all([
    Zone.find(filter)
      .sort({ name: 1 })
      .collation(COLLATION)
      .skip((page - 1) * limit)
      .limit(limit),
    Zone.countDocuments(filter),
  ]);
  res.json(pageResult(items.map((z) => z.toJSON()), total, page, limit));
});

zonesRouter.get('/:id', requirePermission('zones', 'view'), async (req, res) => {
  const zone = await Zone.findById(idParams.parse(req.params).id);
  if (!zone) throw new HttpError(404, 'Zone not found');
  res.json(zone.toJSON());
});

zonesRouter.post('/', requirePermission('zones', 'create'), async (req, res) => {
  const body = createZoneSchema.parse(req.body);
  if (await taken(body.name)) throw new HttpError(409, 'A zone with this name already exists');
  const zone = await Zone.create({ ...body, createdBy: req.auth!.user._id });
  res.status(201).json(zone.toJSON());
});

zonesRouter.patch('/:id', requirePermission('zones', 'edit'), async (req, res) => {
  const { id } = idParams.parse(req.params);
  const changes = updateZoneSchema.parse(req.body);
  const zone = await Zone.findById(id);
  if (!zone) throw new HttpError(404, 'Zone not found');
  if (changes.name !== undefined && (await taken(changes.name, id))) throw new HttpError(409, 'A zone with this name already exists');
  zone.set(changes);
  await zone.save();
  res.json(zone.toJSON());
});

zonesRouter.delete('/:id', requirePermission('zones', 'delete'), async (req, res) => {
  const zone = await Zone.findById(idParams.parse(req.params).id);
  if (!zone) throw new HttpError(404, 'Zone not found');
  await zone.deleteOne();
  res.status(204).end();
});
