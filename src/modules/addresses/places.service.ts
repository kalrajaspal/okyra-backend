import { Types, type Model } from 'mongoose';
import { HttpError } from '../../middleware/error.js';
import { City, District, Pincode, State, type CityDoc, type DistrictDoc, type PincodeDoc, type StateDoc } from '../../models/Places.js';

export type Level = 'state' | 'district' | 'city' | 'pincode';
export const LEVELS: Level[] = ['state', 'district', 'city', 'pincode'];
export type PlaceStatus = 'Active' | 'Inactive';

/** One row of the Address Management table: a single state, district, city or pincode, shown with the names above it. */
export interface PlaceRow {
  id: string; // `${level}:${mongo id}`: what the PATCH / DELETE routes take
  level: Level;
  state: string;
  district: string;
  city: string;
  pincode: string;
  status: PlaceStatus;
  childCount: number; // how many places sit directly under this one
  createdAt?: Date;
  updatedAt?: Date;
}

const CI = { locale: 'en', strength: 2 } as const;
const CHILD_NAME: Record<Level, string> = { state: 'districts', district: 'cities', city: 'pincodes', pincode: '' };
const rowId = (level: Level, id: Types.ObjectId | string) => `${level}:${String(id)}`;

/** `state:65f…` → { level, id } (the route params have already been checked against the pattern). */
export function parseRowId(raw: string): { level: Level; id: string } {
  const [level, id] = raw.split(':') as [Level, string];
  return { level, id };
}
export const ROW_ID_PATTERN = /^(state|district|city|pincode):[0-9a-fA-F]{24}$/;

const isDuplicateKey = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 11000;
const nameOf = (d: StateDoc | DistrictDoc | CityDoc) => d.name;

// ---------------------------------------------------------------------------------------------------------- reading

/** Every place of every level as table rows (small reference data, so it is built in memory). */
export async function loadRows(): Promise<PlaceRow[]> {
  const [states, districts, cities, pincodes] = await Promise.all([
    State.find().lean<StateDoc[]>(),
    District.find().lean<DistrictDoc[]>(),
    City.find().lean<CityDoc[]>(),
    Pincode.find().lean<PincodeDoc[]>(),
  ]);
  const stateName = new Map(states.map((s) => [String(s._id), s.name]));
  const districtName = new Map(districts.map((d) => [String(d._id), d.name]));
  const cityName = new Map(cities.map((c) => [String(c._id), c.name]));
  const count = (list: { [k: string]: unknown }[], key: string) => {
    const map = new Map<string, number>();
    for (const x of list) map.set(String(x[key]), (map.get(String(x[key])) ?? 0) + 1);
    return map;
  };
  const districtsIn = count(districts, 'state');
  const citiesIn = count(cities, 'district');
  const pincodesIn = count(pincodes, 'city');
  const meta = (d: { status?: string | null; createdAt?: Date; updatedAt?: Date }) => ({ status: (d.status === 'Inactive' ? 'Inactive' : 'Active') as PlaceStatus, createdAt: d.createdAt, updatedAt: d.updatedAt });

  return [
    ...states.map((s): PlaceRow => ({ id: rowId('state', s._id), level: 'state', state: s.name, district: '', city: '', pincode: '', childCount: districtsIn.get(String(s._id)) ?? 0, ...meta(s) })),
    ...districts.map((d): PlaceRow => ({ id: rowId('district', d._id), level: 'district', state: stateName.get(String(d.state)) ?? '', district: d.name, city: '', pincode: '', childCount: citiesIn.get(String(d._id)) ?? 0, ...meta(d) })),
    ...cities.map((c): PlaceRow => ({ id: rowId('city', c._id), level: 'city', state: stateName.get(String(c.state)) ?? '', district: districtName.get(String(c.district)) ?? '', city: c.name, pincode: '', childCount: pincodesIn.get(String(c._id)) ?? 0, ...meta(c) })),
    ...pincodes.map((p): PlaceRow => ({ id: rowId('pincode', p._id), level: 'pincode', state: stateName.get(String(p.state)) ?? '', district: districtName.get(String(p.district)) ?? '', city: cityName.get(String(p.city)) ?? '', pincode: p.code, childCount: 0, ...meta(p) })),
  ];
}

export interface PageQuery {
  level: Level;
  page: number;
  limit: number;
  search?: string;
  state?: string;
  status?: PlaceStatus;
}

const regexOf = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/**
 * One page of one level (states, districts, cities or pincodes), read straight from that level's collection:
 * only the rows of the page are loaded, so it stays fast however many places are registered.
 * A search matches the place itself or the names above it ("Kerala" finds its districts too).
 */
export async function loadPage(q: PageQuery): Promise<{ rows: PlaceRow[]; total: number }> {
  const model = modelOf(q.level) as unknown as Model<Record<string, unknown>>;
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status === 'Active' ? { $ne: 'Inactive' } : 'Inactive';
  if (q.state) {
    const ids = (await State.find({ name: q.state }).collation(CI).select('_id').lean()).map((s) => s._id);
    if (q.level === 'state') filter._id = { $in: ids };
    else filter.state = { $in: ids };
  }
  if (q.search) {
    const rx = regexOf(q.search);
    const own = q.level === 'pincode' ? { code: rx } : { name: rx };
    const or: Record<string, unknown>[] = [own];
    const above = LEVELS.slice(0, LEVELS.indexOf(q.level));
    for (const lvl of above) {
      const ids = (await (modelOf(lvl) as unknown as Model<Record<string, unknown>>).find({ name: rx }).select('_id').lean()).map((d) => d._id);
      if (ids.length) or.push({ [lvl]: { $in: ids } });
    }
    filter.$or = or;
  }
  const sort: Record<string, 1> = q.level === 'pincode' ? { code: 1 } : { name: 1 };
  const [docs, total] = await Promise.all([
    model
      .find(filter)
      .collation(CI)
      .sort({ ...sort, _id: 1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean<Entity[]>(),
    model.countDocuments(filter),
  ]);
  return { rows: await rowsFor(q.level, docs), total };
}

/** Table rows for a page of places: looks up the names above them and counts what sits under them, in a handful of queries. */
async function rowsFor(level: Level, docs: Entity[]): Promise<PlaceRow[]> {
  if (docs.length === 0) return [];
  const ids = docs.map((d) => d._id);
  const ref = (key: 'state' | 'district' | 'city') => [...new Set(docs.map((d) => String((d as unknown as Record<string, Types.ObjectId>)[key])))];
  const namesOf = async (m: AnyModel, list: string[]) => new Map((await m.find({ _id: { $in: list } }).select('name').lean<{ _id: Types.ObjectId; name: string }[]>()).map((x) => [String(x._id), x.name]));
  const childKey = { state: 'state', district: 'district', city: 'city' } as const;
  const [states, districts, cities, counts] = await Promise.all([
    level === 'state' ? new Map<string, string>() : namesOf(State as unknown as AnyModel, ref('state')),
    level === 'state' || level === 'district' ? new Map<string, string>() : namesOf(District as unknown as AnyModel, ref('district')),
    level === 'pincode' ? namesOf(City as unknown as AnyModel, ref('city')) : new Map<string, string>(),
    level === 'pincode'
      ? new Map<string, number>()
      : (async () => {
          const child = { state: District, district: City, city: Pincode }[level] as unknown as Model<Record<string, unknown>>;
          const grouped = await child.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { [childKey[level]]: { $in: ids } } }, { $group: { _id: `$${childKey[level]}`, n: { $sum: 1 } } }]);
          return new Map(grouped.map((g) => [String(g._id), g.n]));
        })(),
  ]);
  return docs.map((d) => {
    const x = d as unknown as { _id: Types.ObjectId; name?: string; code?: string; state?: Types.ObjectId; district?: Types.ObjectId; city?: Types.ObjectId; status?: string; createdAt?: Date; updatedAt?: Date };
    return {
      id: rowId(level, x._id),
      level,
      state: level === 'state' ? (x.name ?? '') : (states.get(String(x.state)) ?? ''),
      district: level === 'district' ? (x.name ?? '') : level === 'city' || level === 'pincode' ? (districts.get(String(x.district)) ?? '') : '',
      city: level === 'city' ? (x.name ?? '') : level === 'pincode' ? (cities.get(String(x.city)) ?? '') : '',
      pincode: level === 'pincode' ? (x.code ?? '') : '',
      status: x.status === 'Inactive' ? 'Inactive' : 'Active',
      childCount: counts.get(String(x._id)) ?? 0,
      createdAt: x.createdAt,
      updatedAt: x.updatedAt,
    } satisfies PlaceRow;
  });
}

/**
 * Names for the cascading dropdowns of the address forms: every state, the districts of one state, the cities of one district,
 * or the pincodes of one city. `activeOnly` leaves out places that are switched off (and everything under them).
 */
export async function loadNames(q: { level: Level; state?: string; district?: string; city?: string; activeOnly?: boolean }): Promise<string[]> {
  const sortNames = (list: string[]) => [...new Set(list)].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }));
  const on = q.activeOnly ? { status: { $ne: 'Inactive' as const } } : {};
  const idsOf = async (model: AnyModel, where: Record<string, unknown>) => (await model.find({ ...where, ...on }).collation(CI).select('_id').lean<{ _id: Types.ObjectId }[]>()).map((d) => d._id);

  if (q.level === 'state') return sortNames((await State.find(on).select('name').lean<StateDoc[]>()).map((s) => s.name));
  const stateIds = q.state ? await idsOf(State as unknown as AnyModel, { name: q.state }) : [];
  if (q.level === 'district') return sortNames((await District.find({ state: { $in: stateIds }, ...on }).select('name').lean<DistrictDoc[]>()).map((d) => d.name));
  const districtIds = q.district ? await idsOf(District as unknown as AnyModel, { state: { $in: stateIds }, name: q.district }) : [];
  if (q.level === 'city') return sortNames((await City.find({ district: { $in: districtIds }, ...on }).select('name').lean<CityDoc[]>()).map((c) => c.name));
  const cityIds = q.city ? await idsOf(City as unknown as AnyModel, { district: { $in: districtIds }, name: q.city }) : [];
  return sortNames((await Pincode.find({ city: { $in: cityIds }, ...on }).select('code').lean<PincodeDoc[]>()).map((p) => p.code));
}

/** Sorts rows so every place comes right before the places under it: state, its districts, their cities, their pincodes. */
export function sortRows(rows: PlaceRow[]): PlaceRow[] {
  const cmp = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });
  return rows.sort((a, b) => cmp(a.state, b.state) || cmp(a.district, b.district) || cmp(a.city, b.city) || cmp(a.pincode, b.pincode));
}

/** One place as a table row, looked up by its id. */
export async function loadRow(level: Level, id: string): Promise<PlaceRow> {
  const found = await loadEntity(level, id);
  if (!found) throw new HttpError(404, 'Address not found');
  return toRow(level, found);
}

type Entity = StateDoc | DistrictDoc | CityDoc | PincodeDoc;
type Chain = { state: StateDoc; district?: DistrictDoc; city?: CityDoc; entity: Entity };

async function loadEntity(level: Level, id: string): Promise<Chain | null> {
  const entity = await modelOf(level).findById(id).lean<Entity>();
  if (!entity) return null;
  const e = entity as Partial<PincodeDoc>;
  const [state, district, city] = await Promise.all([
    level === 'state' ? Promise.resolve(entity as StateDoc) : State.findById(e.state).lean<StateDoc>(),
    level === 'state' ? null : level === 'district' ? Promise.resolve(entity as DistrictDoc) : District.findById(e.district).lean<DistrictDoc>(),
    level === 'city' ? Promise.resolve(entity as CityDoc) : level === 'pincode' ? City.findById(e.city).lean<CityDoc>() : null,
  ]);
  if (!state) return null;
  return { state, district: district ?? undefined, city: city ?? undefined, entity };
}

async function toRow(level: Level, chain: Chain): Promise<PlaceRow> {
  const { state, district, city, entity } = chain;
  const childCount = await countChildren(level, entity._id);
  return {
    id: rowId(level, entity._id),
    level,
    state: state.name,
    district: district?.name ?? '',
    city: city?.name ?? '',
    pincode: level === 'pincode' ? (entity as PincodeDoc).code : '',
    status: entity.status === 'Inactive' ? 'Inactive' : 'Active',
    childCount,
    createdAt: (entity as { createdAt?: Date }).createdAt,
    updatedAt: (entity as { updatedAt?: Date }).updatedAt,
  };
}

// Mongoose model types differ per level, so the rest of the code works through this one loose view of them.
type AnyModel = Model<{ status?: string | null }>;
function modelOf(level: Level): AnyModel {
  return { state: State, district: District, city: City, pincode: Pincode }[level] as unknown as AnyModel;
}

async function countChildren(level: Level, id: Types.ObjectId): Promise<number> {
  if (level === 'state') return District.countDocuments({ state: id });
  if (level === 'district') return City.countDocuments({ district: id });
  if (level === 'city') return Pincode.countDocuments({ city: id });
  return 0;
}

// ---------------------------------------------------------------------------------------------------------- writing

export interface PlaceInput {
  state: string;
  district: string;
  city: string;
  pincode: string;
}

/** The deepest level the input fills in: a state alone, state + district, … */
export const deepestLevel = (p: PlaceInput): Level => (p.pincode ? 'pincode' : p.city ? 'city' : p.district ? 'district' : 'state');

async function findOrCreate<T extends { _id: Types.ObjectId }>(level: Level, where: Record<string, unknown>, doc: Record<string, unknown>): Promise<{ doc: T; created: boolean }> {
  const model = modelOf(level);
  const found = await model.findOne(where).collation(CI).lean<T>();
  if (found) return { doc: found, created: false };
  try {
    const made = await model.create(doc);
    return { doc: made.toObject() as unknown as T, created: true };
  } catch (e) {
    if (!isDuplicateKey(e)) throw e;
    // someone else registered it a moment ago
    const again = await model.findOne(where).collation(CI).lean<T>();
    if (!again) throw e;
    return { doc: again, created: false };
  }
}

/**
 * Registers a place and whatever is missing above it: "Kerala › Ernakulam" creates Kerala too when it is new.
 * A state, district or city that already exists is simply reused. Only the deepest place asked for must be new,
 * otherwise it is a duplicate (409).
 */
export async function registerPlace(input: PlaceInput): Promise<PlaceRow> {
  const level = deepestLevel(input);
  const state = await findOrCreate<StateDoc>('state', { name: input.state }, { name: input.state });
  let created = state.created;
  let chain: Chain = { state: state.doc, entity: state.doc };

  if (input.district) {
    const district = await findOrCreate<DistrictDoc>('district', { state: state.doc._id, name: input.district }, { state: state.doc._id, name: input.district });
    created = district.created;
    chain = { state: state.doc, district: district.doc, entity: district.doc };
    if (input.city) {
      const city = await findOrCreate<CityDoc>('city', { district: district.doc._id, name: input.city }, { state: state.doc._id, district: district.doc._id, name: input.city });
      created = city.created;
      chain = { state: state.doc, district: district.doc, city: city.doc, entity: city.doc };
      if (input.pincode) {
        const pin = await findOrCreate<PincodeDoc>('pincode', { city: city.doc._id, code: input.pincode }, { state: state.doc._id, district: district.doc._id, city: city.doc._id, code: input.pincode });
        created = pin.created;
        chain = { state: state.doc, district: district.doc, city: city.doc, entity: pin.doc };
      }
    }
  }
  if (!created) throw new HttpError(409, `This ${level} is already registered${level === 'state' ? '' : ' under ' + pathText(chain, level)}`);
  return toRow(level, chain);
}

function pathText(chain: Chain, level: Level): string {
  const parts = [chain.state && nameOf(chain.state), level !== 'district' ? chain.district && nameOf(chain.district) : undefined, level === 'pincode' ? chain.city && nameOf(chain.city) : undefined].filter(Boolean);
  return parts.reverse().join(', ');
}

export interface PlaceChanges {
  name?: string; // the new name (or pincode) of the place itself
  status?: PlaceStatus;
}

/** Renames a place and/or switches its status. Its parents cannot be changed here; children follow a rename automatically. */
export async function changePlace(level: Level, id: string, changes: PlaceChanges): Promise<PlaceRow> {
  const chain = await loadEntity(level, id);
  if (!chain) throw new HttpError(404, 'Address not found');
  const set: Record<string, unknown> = {};
  if (changes.name !== undefined) set[level === 'pincode' ? 'code' : 'name'] = changes.name;
  if (changes.status) set.status = changes.status;
  try {
    const updated = await modelOf(level).findByIdAndUpdate(id, { $set: set }, { new: true, collation: CI, runValidators: true }).lean<Entity>();
    if (!updated) throw new HttpError(404, 'Address not found');
    return toRow(level, { ...chain, entity: updated, ...(level === 'state' ? { state: updated as StateDoc } : level === 'district' ? { district: updated as DistrictDoc } : level === 'city' ? { city: updated as CityDoc } : {}) });
  } catch (e) {
    if (isDuplicateKey(e)) throw new HttpError(409, `This ${level} is already registered here`);
    throw e;
  }
}

/** Deletes one place; refused while places sit under it. */
export async function deletePlace(level: Level, id: string): Promise<void> {
  const entity = await modelOf(level).findById(id).select('_id');
  if (!entity) throw new HttpError(404, 'Address not found');
  const children = await countChildren(level, entity._id as Types.ObjectId);
  if (children > 0) throw new HttpError(409, `This ${level} still has ${children} ${CHILD_NAME[level]}. Delete those first`);
  await entity.deleteOne();
}

// ---------------------------------------------------------------------------------------------------------- dropdown data

/** The state and city names other forms can offer: places that are switched on, under parents that are switched on. */
export async function loadOptions(): Promise<{ states: string[]; cities: string[] }> {
  const on = { status: { $ne: 'Inactive' as const } };
  const [states, districts, cities] = await Promise.all([State.find(on).lean<StateDoc[]>(), District.find(on).lean<DistrictDoc[]>(), City.find(on).lean<CityDoc[]>()]);
  const liveStates = new Set(states.map((s) => String(s._id)));
  const liveDistricts = new Set(districts.filter((d) => liveStates.has(String(d.state))).map((d) => String(d._id)));
  const unique = (list: string[]) => [...new Set(list)].sort((a, b) => a.localeCompare(b));
  return {
    states: unique(states.map((s) => s.name)),
    cities: unique(cities.filter((c) => liveDistricts.has(String(c.district)) && liveStates.has(String(c.state))).map((c) => c.name)),
  };
}

// ---------------------------------------------------------------------------------------------------------- bulk import

export interface ImportRow extends PlaceInput {
  row: number; // the row number in the file the user uploaded, so a problem can be pointed out
}
export interface ImportResult {
  total: number;
  created: number; // rows that registered something new
  skipped: number; // rows whose place was already registered
  failed: { row: number; message: string }[];
}

/**
 * Registers many places at once. The existing states / districts / cities (and the pincodes with the same codes) are read in a few queries,
 * every row is worked out in memory, and what is new is written with one bulk insert per level: a few database calls for the whole batch.
 * A row whose place already exists is skipped; a bad row is reported and the rest carry on.
 */
export async function importPlaces(rows: ImportRow[], check: (r: PlaceInput) => string | null): Promise<ImportResult> {
  const result: ImportResult = { total: rows.length, created: 0, skipped: 0, failed: [] };
  const good: ImportRow[] = [];
  for (const r of rows) {
    const problem = check(r);
    if (problem) result.failed.push({ row: r.row, message: problem });
    else good.push(r);
  }
  if (good.length === 0) return result;

  const low = (s: string) => s.toLowerCase();
  const stateIds = new Map<string, Types.ObjectId>(); // name → id
  const districtIds = new Map<string, Types.ObjectId>(); // stateId|name → id
  const cityIds = new Map<string, Types.ObjectId>(); // districtId|name → id
  const pinKeys = new Set<string>(); // cityId|code

  // 1. what is already registered
  const wanted = new Set(good.map((r) => low(r.state)));
  const states = (await State.find().lean<StateDoc[]>()).filter((s) => wanted.has(low(s.name)));
  for (const s of states) stateIds.set(low(s.name), s._id);
  const inStates = { state: { $in: states.map((s) => s._id) } };
  const [districts, cities, pins] = await Promise.all([
    District.find(inStates).lean<DistrictDoc[]>(),
    City.find(inStates).lean<CityDoc[]>(),
    Pincode.find({ ...inStates, code: { $in: [...new Set(good.map((r) => r.pincode).filter(Boolean))] } }).lean<PincodeDoc[]>(),
  ]);
  for (const d of districts) districtIds.set(`${d.state}|${low(d.name)}`, d._id);
  for (const c of cities) cityIds.set(`${c.district}|${low(c.name)}`, c._id);
  for (const p of pins) pinKeys.add(`${p.city}|${p.code}`);

  // 2. work out what is new
  const newStates: { _id: Types.ObjectId; name: string }[] = [];
  const newDistricts: { _id: Types.ObjectId; state: Types.ObjectId; name: string }[] = [];
  const newCities: { _id: Types.ObjectId; state: Types.ObjectId; district: Types.ObjectId; name: string }[] = [];
  const newPincodes: { state: Types.ObjectId; district: Types.ObjectId; city: Types.ObjectId; code: string }[] = [];

  for (const r of good) {
    let isNew = false;
    let state = stateIds.get(low(r.state));
    if (!state) {
      state = new Types.ObjectId();
      stateIds.set(low(r.state), state);
      newStates.push({ _id: state, name: r.state });
      isNew = true;
    }
    if (r.district) {
      const dKey = `${state}|${low(r.district)}`;
      let district = districtIds.get(dKey);
      isNew = false;
      if (!district) {
        district = new Types.ObjectId();
        districtIds.set(dKey, district);
        newDistricts.push({ _id: district, state, name: r.district });
        isNew = true;
      }
      if (r.city) {
        const cKey = `${district}|${low(r.city)}`;
        let city = cityIds.get(cKey);
        isNew = false;
        if (!city) {
          city = new Types.ObjectId();
          cityIds.set(cKey, city);
          newCities.push({ _id: city, state, district, name: r.city });
          isNew = true;
        }
        if (r.pincode) {
          const pKey = `${city}|${r.pincode}`;
          isNew = !pinKeys.has(pKey);
          if (isNew) {
            pinKeys.add(pKey);
            newPincodes.push({ state, district, city, code: r.pincode });
          }
        }
      }
    }
    if (isNew) result.created += 1;
    else result.skipped += 1;
  }

  // 3. write it, parents first
  if (newStates.length) await State.insertMany(newStates);
  if (newDistricts.length) await District.insertMany(newDistricts);
  if (newCities.length) await City.insertMany(newCities);
  if (newPincodes.length) await Pincode.insertMany(newPincodes);
  return result;
}
