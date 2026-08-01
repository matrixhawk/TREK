/**
 * WGS-84 ↔ GCJ-02 coordinate transforms.
 *
 * Chinese map providers (AMap/高德, Tencent) serve tiles in the GCJ-02 datum,
 * which is WGS-84 with a location-dependent obfuscation offset (~100–600 m)
 * mandated inside mainland China. TREK stores every coordinate as WGS-84;
 * these transforms are only used at display time to align GCJ-02 tiles with
 * WGS-84 overlays (see gcj02TileFix.ts). Standard public-domain algorithm
 * (eviltransform); exact outside China by definition (identity).
 */

const PI = Math.PI
const A = 6378245.0
const EE = 0.00669342162296594323

// GCJ-02 only applies inside mainland China; the transform is identity outside.
function outOfChina(lat: number, lng: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(x: number, y: number): number {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3
  ret += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3
  ret += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3
  return ret
}

function transformLng(x: number, y: number): number {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3
  ret += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3
  ret += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3
  return ret
}

/** WGS-84 → GCJ-02. Identity outside mainland China. */
export function wgs2gcj(lat: number, lng: number): [number, number] {
  if (outOfChina(lat, lng)) return [lat, lng]
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI)
  return [lat + dLat, lng + dLng]
}

/**
 * GCJ-02 → WGS-84. Fixed-point iteration on the forward transform; three
 * rounds converge to millimetres (the single-step inverse is off by ~1.5 m in
 * some cities, which is 2–3 px at max tile zoom).
 */
export function gcj2wgs(lat: number, lng: number): [number, number] {
  if (outOfChina(lat, lng)) return [lat, lng]
  let wlat = lat
  let wlng = lng
  for (let i = 0; i < 3; i++) {
    const [glat, glng] = wgs2gcj(wlat, wlng)
    wlat += lat - glat
    wlng += lng - glng
  }
  return [wlat, wlng]
}
