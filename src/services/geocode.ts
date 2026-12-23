import { logger } from '../logger.js';

/**
 * Street address of a position, from OpenStreetMap's Nominatim (free; its policy asks for a real User-Agent and at most
 * 1 request a second, which is plenty here). Never throws: an empty string means "no address found".
 */
const URL_BASE = 'https://nominatim.openstreetmap.org/reverse';

export async function reverseGeocode(latitude: number, longitude: number): Promise<string> {
  try {
    const url = `${URL_BASE}?format=jsonv2&zoom=18&addressdetails=0&accept-language=en&lat=${latitude}&lon=${longitude}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'OkyraCare/1.0 (attendance)' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Reverse geocoding failed');
      return '';
    }
    const json = (await res.json()) as { display_name?: unknown };
    return typeof json.display_name === 'string' ? json.display_name.slice(0, 300) : '';
  } catch (err) {
    logger.warn({ err }, 'Reverse geocoding failed');
    return '';
  }
}
