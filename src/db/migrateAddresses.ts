import mongoose from 'mongoose';
import { logger } from '../logger.js';
import { changePlace, parseRowId, registerPlace } from '../modules/addresses/places.service.js';
import { City, District, Pincode, State } from '../models/Places.js';

/**
 * Older versions kept every address as one flat row in the `addresses` collection.
 * On start, if that collection is still there, its rows are moved into the four collections
 * (states / districts / cities / pincodes) and it is renamed to `addresses_legacy` so nothing is lost.
 * Safe to run on every start: with no `addresses` collection it does nothing.
 */
export async function migrateLegacyAddresses(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) return;
  if ((await db.listCollections({ name: 'addresses' }).toArray()).length === 0) return;

  const legacy = db.collection('addresses');
  const rows = await legacy.find().toArray();
  // Make sure the new collections and their unique indexes exist before filling them.
  await Promise.all([State.init(), District.init(), City.init(), Pincode.init()]);

  let moved = 0;
  for (const row of rows) {
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const place = { state: str(row.state), district: str(row.district), city: str(row.city), pincode: str(row.pincode) };
    if (!place.state) continue;
    // keep the hierarchy valid: a lower level without the one above it is dropped
    if (!place.district) Object.assign(place, { city: '', pincode: '' });
    if (!place.city) place.pincode = '';
    try {
      const made = await registerPlace(place);
      moved += 1;
      if (row.status === 'Inactive') {
        const { level, id } = parseRowId(made.id);
        await changePlace(level, id, { status: 'Inactive' });
      }
    } catch (e) {
      // 409 = this place (or the same one in another letter case) was already moved: fine
      if ((e as { status?: number }).status !== 409) throw e;
    }
  }
  await legacy.rename(`addresses_legacy_${Date.now()}`);
  logger.info(`Moved ${moved} address(es) into the states / districts / cities / pincodes collections`);
}
