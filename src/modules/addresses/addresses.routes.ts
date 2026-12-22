import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { escapeRegex, pageResult } from '../../utils/pagination.js';
import { ROW_ID_PATTERN, changePlace, deletePlace, loadOptions, loadRow, loadRows, parseRowId, registerPlace, sortRows, importPlaces, loadPage, loadNames } from './places.service.js';

/**
 * Address Management. The data lives in four collections (states, districts, cities, pincodes: see models/Places.ts);
 * this API shows them as one flat list where every row is one place, with its level and the names above it.
 * Row ids look like `district:65f…`.
 */
export const addressesRouter = Router();
addressesRouter.use(requireAuth);

const statusSchema = z.enum(['Active', 'Inactive']);
const rowIdParams = z.object({ id: z.string().regex(ROW_ID_PATTERN, 'Invalid id') });

/**
 * Only the state is required. The rest depend on each other, from the top down:
 * a city needs a district, and a pincode needs a district and a city (the state is always there).
 */
const placeSchema = z
  .object({
    state: z.string().trim().min(1, 'Select a state').max(100),
    district: z.string().trim().max(100).default(''),
    city: z.string().trim().max(100).default(''),
    pincode: z.string().trim().default(''),
  })
  .superRefine((v, ctx) => {
    if (v.city && !v.district) ctx.addIssue({ code: 'custom', path: ['district'], message: 'District is required to add a city' });
    if (v.pincode && !/^\d{6}$/.test(v.pincode)) ctx.addIssue({ code: 'custom', path: ['pincode'], message: 'Pincode must be 6 digits' });
    if (v.pincode && !v.district) ctx.addIssue({ code: 'custom', path: ['district'], message: 'District is required to add a pincode' });
    if (v.pincode && !v.city) ctx.addIssue({ code: 'custom', path: ['city'], message: 'City is required to add a pincode' });
  });

// An edit sends the form's fields; only the one that belongs to the row's own level (and the status) can change.
const changeSchema = z.object({
  state: z.string().trim().max(100).optional(),
  district: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  pincode: z.string().trim().optional(),
  status: statusSchema.optional(),
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  level: z.enum(['state', 'district', 'city', 'pincode']).optional(),
  status: statusSchema.optional(),
});

/**
 * The states and cities that can be picked in other forms (patient address, user address, assigned cities).
 * Any signed-in user may read these: they are reference data, not the Address Management screen itself.
 * Only places that are switched on (and whose parents are switched on) are offered.
 */
addressesRouter.get('/options', async (_req, res) => {
  res.json(await loadOptions());
});

/** Names for the cascading dropdowns of the address form: ?level=state | district&state= | city&state=&district= | pincode&state=&district=&city= (add activeOnly=true to leave out switched-off places) */
const namesQuery = z.object({
  level: z.enum(['state', 'district', 'city', 'pincode']),
  state: z.string().trim().max(100).optional(),
  district: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  activeOnly: z.enum(['true', 'false']).optional(),
})
addressesRouter.get('/names', async (req, res) => {
  const { activeOnly, ...q } = namesQuery.parse(req.query)
  res.json({ names: await loadNames({ ...q, activeOnly: activeOnly === 'true' }) })
})

/** Everything for the Export button: one row per place down to its deepest level (a state or district that has places under it is covered by them). */
addressesRouter.get('/export', requirePermission('addresses', 'view'), async (_req, res) => {
  const rows = sortRows(await loadRows()).filter((r) => r.childCount === 0)
  res.json({ rows: rows.map(({ state, district, city, pincode }) => ({ state, district, city, pincode })) })
})

addressesRouter.get('/', requirePermission('addresses', 'view'), async (req, res) => {
  const { page, limit, search, state, level, status } = listQuery.parse(req.query);
  if (level) {
    // one level at a time, read page by page from its own collection
    const { rows, total } = await loadPage({ level, page, limit, search, state, status });
    return void res.json(pageResult(rows, total, page, limit));
  }
  const rx = search ? new RegExp(escapeRegex(search), 'i') : null;
  const rows = sortRows(await loadRows()).filter(
    (r) =>
      (!state || r.state.toLowerCase() === state.toLowerCase()) &&
      (!level || r.level === level) &&
      (!status || r.status === status) &&
      (!rx || rx.test(`${r.state} ${r.district} ${r.city} ${r.pincode}`)),
  );
  res.json(pageResult(rows.slice((page - 1) * limit, page * limit), rows.length, page, limit));
});

addressesRouter.get('/:id', requirePermission('addresses', 'view'), async (req, res) => {
  const { level, id } = parseRowId(rowIdParams.parse(req.params).id);
  res.json(await loadRow(level, id));
});

addressesRouter.post('/', requirePermission('addresses', 'create'), async (req, res) => {
  res.status(201).json(await registerPlace(placeSchema.parse(req.body)));
});

addressesRouter.patch('/:id', requirePermission('addresses', 'edit'), async (req, res) => {
  const { level, id } = parseRowId(rowIdParams.parse(req.params).id);
  const { status, ...fields } = changeSchema.parse(req.body);
  const name = fields[level];
  if (name !== undefined) {
    if (!name) return void res.status(400).json({ error: 'Validation failed', issues: [{ path: [level], message: `${level === 'pincode' ? 'Pincode' : level[0]!.toUpperCase() + level.slice(1)} is required` }] });
    if (level === 'pincode' && !/^\d{6}$/.test(name)) return void res.status(400).json({ error: 'Validation failed', issues: [{ path: ['pincode'], message: 'Pincode must be 6 digits' }] });
  }
  res.json(await changePlace(level, id, { name, status }));
});

/**
 * Bulk import: the web app reads the Excel / CSV file and sends its rows here.
 * Each row is a place (state, and optionally district, city, pincode); missing parents are created, existing places are skipped.
 */
const MAX_IMPORT_ROWS = 5000;
const importSchema = z.object({
  rows: z
    .array(z.object({ row: z.number().int().min(1), state: z.string().default(''), district: z.string().default(''), city: z.string().default(''), pincode: z.string().default('') }))
    .min(1, 'The file has no rows')
    .max(MAX_IMPORT_ROWS, `Import at most ${MAX_IMPORT_ROWS} rows at a time`),
})
addressesRouter.post('/import', requirePermission('addresses', 'create'), async (req, res) => {
  const { rows } = importSchema.parse(req.body)
  const clean = rows.map((r) => ({ row: r.row, state: r.state.trim(), district: r.district.trim(), city: r.city.trim(), pincode: r.pincode.trim() }))
  const check = (p: { state: string; district: string; city: string; pincode: string }) => {
    const parsed = placeSchema.safeParse(p)
    return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid row')
  }
  res.json(await importPlaces(clean, check))
})

addressesRouter.delete('/:id', requirePermission('addresses', 'delete'), async (req, res) => {
  const { level, id } = parseRowId(rowIdParams.parse(req.params).id);
  await deletePlace(level, id);
  res.status(204).end();
});
