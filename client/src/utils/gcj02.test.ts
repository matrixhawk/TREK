import { describe, it, expect } from 'vitest'
import { wgs2gcj, gcj2wgs } from './gcj02'

describe('gcj02 transforms', () => {
  it('is identity outside mainland China', () => {
    expect(wgs2gcj(48.8566, 2.3522)).toEqual([48.8566, 2.3522]) // Paris
    expect(gcj2wgs(35.6762, 139.6503)).toEqual([35.6762, 139.6503]) // Tokyo
  })

  it('applies a plausible offset inside China (Beijing ~ 100-600 m)', () => {
    const [glat, glng] = wgs2gcj(39.9042, 116.4074)
    const dLat = Math.abs(glat - 39.9042)
    const dLng = Math.abs(glng - 116.4074)
    // GCJ-02 offset is roughly 0.002–0.008 degrees in Beijing
    expect(dLat).toBeGreaterThan(0.0005)
    expect(dLat).toBeLessThan(0.01)
    expect(dLng).toBeGreaterThan(0.0005)
    expect(dLng).toBeLessThan(0.01)
  })

  it('round-trips wgs → gcj → wgs to well under a metre', () => {
    const cities: Array<[number, number]> = [
      [39.9042, 116.4074], // Beijing
      [31.2304, 121.4737], // Shanghai
      [22.5431, 114.0579], // Shenzhen
      [30.5728, 104.0668], // Chengdu
    ]
    for (const [lat, lng] of cities) {
      const [glat, glng] = wgs2gcj(lat, lng)
      const [blat, blng] = gcj2wgs(glat, glng)
      // 1e-5 deg ≈ 1.1 m; single-step inverse should be far below that
      expect(Math.abs(blat - lat)).toBeLessThan(1e-5)
      expect(Math.abs(blng - lng)).toBeLessThan(1e-5)
    }
  })
})
