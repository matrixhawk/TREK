/**
 * Aligns GCJ-02 raster tiles (AMap/高德, Tencent) with TREK's WGS-84 data.
 *
 * All app data (markers, routes, viewport) stays WGS-84 end to end. When the
 * tile URL points at a GCJ-02 provider, each tile element is shifted by the
 * local GCJ→WGS offset at its centre, so the imagery lines up with the
 * overlays. The offset varies by only centimetres across one tile, so seams
 * between neighbouring tiles stay sub-pixel.
 *
 * ponytail: patches L.TileLayer.prototype._getTilePos instead of introducing a
 * subclass plus a custom react-leaflet layer component — one hook covers every
 * tile layer in the app (react-leaflet included) with zero call-site changes.
 * _getTilePos is Leaflet private API, stable throughout 1.x; re-verify if
 * leaflet is ever bumped past 1.9.
 */
import L from 'leaflet'
import { gcj2wgs } from './gcj02'

// Hosts that serve GCJ-02 tiles: AMap (autonavi/amap), Tencent (gtimg).
const GCJ_TILE_HOST = /^https?:\/\/[^/]*\.(?:is\.autonavi|amap|gtimg)\.com\//i

/* eslint-disable @typescript-eslint/no-explicit-any */
const proto = L.TileLayer.prototype as any
const origGetTilePos = proto._getTilePos

proto._getTilePos = function (coords: any) {
  const pos = origGetTilePos.call(this, coords)
  if (!GCJ_TILE_HOST.test(this._url || '')) return pos
  const map = this._map
  const size = this.getTileSize()
  // Nominal (GCJ-02) latlng of the tile centre → its true WGS-84 location →
  // pixel shift between the two at this tile's zoom.
  const centerPt = coords.scaleBy(size).add(size.divideBy(2))
  const nominal = map.unproject(centerPt, coords.z)
  const [lat, lng] = gcj2wgs(nominal.lat, nominal.lng)
  const shift = map.project(L.latLng(lat, lng), coords.z).subtract(centerPt)
  return pos.add(shift.round())
}
