/**
 * AMap (高德) Web Service provider for mainland-China place search.
 *
 * Enabled by configuring a Web 服务 key from console.amap.com — either the
 * `AMAP_API_KEY` env var (instance-wide, wins like UNSPLASH_ACCESS_KEY) or the
 * encrypted per-user `amap_api_key` column edited in the admin panel's API
 * Keys section. Every call is server-side, so the key never reaches the
 * browser and no CSP change is needed.
 *
 * Nominatim's mainland-China POI data is effectively unusable for Chinese
 * queries and Google is unreachable from servers inside China, so when the key
 * is configured, Chinese-looking queries (CJK text, or a location bias inside
 * China) are answered by AMap first; anything else — and any AMap failure —
 * falls through to the existing Google/Nominatim path in mapsService.
 *
 * AMap speaks GCJ-02. Coordinates are converted to WGS-84 on the way out and
 * to GCJ-02 on the way in (regeo), so the rest of TREK never sees a GCJ
 * coordinate. AMap place ids travel through the details flow as `amap:<id>`,
 * mirroring the `<osmType>:<osmId>` convention.
 */
import { db } from '../db/database';
import { decrypt_api_key } from './apiKeyCrypto';

// ── GCJ-02 ↔ WGS-84 ──────────────────────────────────────────────────────────
// ponytail: duplicated from client/src/utils/gcj02.ts — a frozen public-domain
// algorithm (eviltransform); a shared-package export isn't worth the plumbing.

const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

/** Rough mainland-China bbox; GCJ-02 is identity outside it. */
export function inChinaBbox(lat: number, lng: number): boolean {
  return lng >= 72.004 && lng <= 137.8347 && lat >= 0.8293 && lat <= 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  ret += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
  ret += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
  return ret;
}

function transformLng(x: number, y: number): number {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  ret += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
  ret += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
  return ret;
}

export function wgs2gcj(lat: number, lng: number): [number, number] {
  if (!inChinaBbox(lat, lng)) return [lat, lng];
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return [lat + dLat, lng + dLng];
}

export function gcj2wgs(lat: number, lng: number): [number, number] {
  if (!inChinaBbox(lat, lng)) return [lat, lng];
  let wlat = lat;
  let wlng = lng;
  for (let i = 0; i < 3; i++) {
    const [glat, glng] = wgs2gcj(wlat, wlng);
    wlat += lat - glat;
    wlng += lng - glng;
  }
  return [wlat, wlng];
}

// ── Provider plumbing ────────────────────────────────────────────────────────

export const AMAP_ID_PREFIX = 'amap:';

/**
 * Key resolution mirrors getMapsKey plus the env var: AMAP_API_KEY wins
 * (instance-wide, matches the Unsplash precedent), then the caller's own key,
 * then any admin's key. Callers without a user context (reverse geocoding)
 * simply skip the per-user step.
 */
export function getAmapKey(userId?: number): string | null {
  if (process.env.AMAP_API_KEY) return process.env.AMAP_API_KEY;
  if (userId !== undefined) {
    const user = db.prepare('SELECT amap_api_key FROM users WHERE id = ?').get(userId) as
      | { amap_api_key: string | null }
      | undefined;
    const userKey = decrypt_api_key(user?.amap_api_key);
    if (userKey) return userKey;
  }
  const admin = db
    .prepare(
      "SELECT amap_api_key FROM users WHERE role = 'admin' AND amap_api_key IS NOT NULL AND amap_api_key != '' LIMIT 1",
    )
    .get() as { amap_api_key: string } | undefined;
  return decrypt_api_key(admin?.amap_api_key) || null;
}

export function amapKeyConfigured(userId?: number): boolean {
  return Boolean(getAmapKey(userId));
}

const CJK_RE = /[㐀-鿿]/;

/** Route to AMap when the query is CJK text or the caller is biased into China. */
export function isChinaContext(query: string, biasLat?: number, biasLng?: number): boolean {
  if (CJK_RE.test(query)) return true;
  if (biasLat !== undefined && biasLng !== undefined) return inChinaBbox(biasLat, biasLng);
  return false;
}

// AMap encodes "no value" as an empty array instead of omitting the field.
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

interface AmapPoi {
  id?: unknown;
  name?: unknown;
  location?: unknown; // "lng,lat"
  pname?: unknown;
  cityname?: unknown;
  adname?: unknown;
  address?: unknown;
  tel?: unknown;
  website?: unknown;
  biz_ext?: { rating?: unknown };
}

function parseLocation(location: unknown): { lat: number; lng: number } | null {
  const m = str(location).match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const [wlat, wlng] = gcj2wgs(parseFloat(m[2]), parseFloat(m[1]));
  return { lat: wlat, lng: wlng };
}

function fullAddress(poi: AmapPoi): string {
  // Province / city / district prefix + street address, deduplicated
  // (直辖市 report the same string for pname and cityname).
  const parts = [str(poi.pname), str(poi.cityname), str(poi.adname), str(poi.address)];
  return parts.filter((p, i) => p && parts.indexOf(p) === i).join('');
}

async function amapFetch(
  path: string,
  params: Record<string, string>,
  userId?: number,
): Promise<Record<string, unknown>> {
  const key = getAmapKey(userId);
  if (!key) throw Object.assign(new Error('AMap API key not configured'), { status: 400 });
  const qs = new URLSearchParams({ ...params, key, output: 'json' });
  const response = await fetch(`https://restapi.amap.com/${path}?${qs}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`AMap API error: ${response.status}`), { status: 502 });
  }
  const data = (await response.json()) as Record<string, unknown> & { status?: string; info?: string };
  if (data.status !== '1') {
    throw Object.assign(new Error(`AMap API error: ${data.info || 'unknown'}`), { status: 502 });
  }
  return data;
}

function toPlace(poi: AmapPoi) {
  const loc = parseLocation(poi.location);
  return {
    google_place_id: null,
    google_ftid: null,
    amap_id: str(poi.id) || null,
    name: str(poi.name),
    address: fullAddress(poi),
    lat: loc?.lat ?? null,
    lng: loc?.lng ?? null,
    rating: parseFloat(str(poi.biz_ext?.rating)) || null,
    website: str(poi.website) || null,
    phone: str(poi.tel).split(';')[0] || null,
    source: 'amap',
  };
}

// ── Search / autocomplete / details / reverse ────────────────────────────────

export async function searchAmap(
  query: string,
  locationBias?: { lat: number; lng: number },
  userId?: number,
): Promise<{ places: Record<string, unknown>[]; source: string }> {
  const params: Record<string, string> = { keywords: query, offset: '10', page: '1', extensions: 'all' };
  if (locationBias && inChinaBbox(locationBias.lat, locationBias.lng)) {
    const [glat, glng] = wgs2gcj(locationBias.lat, locationBias.lng);
    params.location = `${glng.toFixed(6)},${glat.toFixed(6)}`;
  }
  const data = await amapFetch('v3/place/text', params, userId);
  const pois = Array.isArray(data.pois) ? (data.pois as AmapPoi[]) : [];
  return { places: pois.map(toPlace), source: 'amap' };
}

export async function autocompleteAmap(
  input: string,
  locationBias?: { lat: number; lng: number },
  userId?: number,
): Promise<{ suggestions: { placeId: string; mainText: string; secondaryText: string }[]; source: string }> {
  const params: Record<string, string> = { keywords: input, datatype: 'poi' };
  if (locationBias && inChinaBbox(locationBias.lat, locationBias.lng)) {
    const [glat, glng] = wgs2gcj(locationBias.lat, locationBias.lng);
    params.location = `${glng.toFixed(6)},${glat.toFixed(6)}`;
  }
  const data = await amapFetch('v3/assistant/inputtips', params, userId);
  const tips = Array.isArray(data.tips) ? (data.tips as AmapPoi[]) : [];
  const suggestions = tips
    .filter((t) => str(t.id) && parseLocation(t.location))
    .slice(0, 5)
    .map((t) => ({
      placeId: `${AMAP_ID_PREFIX}${str(t.id)}`,
      mainText: str(t.name),
      secondaryText: [str((t as { district?: unknown }).district), str(t.address)].filter(Boolean).join(' '),
    }));
  return { suggestions, source: 'amap' };
}

export async function amapPlaceDetails(placeId: string, userId?: number): Promise<{ place: Record<string, unknown> }> {
  const id = placeId.slice(AMAP_ID_PREFIX.length);
  const data = await amapFetch('v3/place/detail', { id, extensions: 'all' }, userId);
  const poi = (Array.isArray(data.pois) ? (data.pois as AmapPoi[]) : [])[0];
  if (!poi) throw Object.assign(new Error('AMap place not found'), { status: 404 });
  return {
    place: {
      ...toPlace(poi),
      rating_count: null,
      opening_hours: null,
      open_now: null,
      summary: null,
      reviews: [],
      cached_at: Date.now(),
    },
  };
}

/** Reverse geocode via AMap regeo; returns null on any miss so callers can fall back. */
export async function reverseAmap(
  lat: number,
  lng: number,
): Promise<{ name: string | null; address: string | null } | null> {
  const [glat, glng] = wgs2gcj(lat, lng);
  const data = await amapFetch('v3/geocode/regeo', {
    location: `${glng.toFixed(6)},${glat.toFixed(6)}`,
    extensions: 'base',
  });
  const regeocode = data.regeocode as { formatted_address?: unknown } | undefined;
  const address = str(regeocode?.formatted_address);
  if (!address) return null;
  return { name: null, address };
}
