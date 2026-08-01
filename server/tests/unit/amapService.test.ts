import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  amapKeyConfigured,
  autocompleteAmap,
  gcj2wgs,
  inChinaBbox,
  isChinaContext,
  reverseAmap,
  searchAmap,
  wgs2gcj,
} from '../../src/services/amapService';

describe('gcj02 transforms (server copy)', () => {
  it('is identity outside mainland China', () => {
    expect(wgs2gcj(48.8566, 2.3522)).toEqual([48.8566, 2.3522]);
  });

  it('round-trips inside China to well under a metre', () => {
    const [glat, glng] = wgs2gcj(39.9042, 116.4074);
    const [blat, blng] = gcj2wgs(glat, glng);
    expect(Math.abs(blat - 39.9042)).toBeLessThan(1e-6);
    expect(Math.abs(blng - 116.4074)).toBeLessThan(1e-6);
  });
});

describe('isChinaContext', () => {
  it('routes CJK queries to AMap', () => {
    expect(isChinaContext('故宫博物院')).toBe(true);
    expect(isChinaContext('Eiffel Tower')).toBe(false);
  });

  it('routes by location bias when the query is Latin', () => {
    expect(isChinaContext('starbucks', 31.23, 121.47)).toBe(true); // Shanghai
    expect(isChinaContext('starbucks', 48.85, 2.35)).toBe(false); // Paris
  });
});

describe('AMap response mapping', () => {
  beforeEach(() => {
    process.env.AMAP_API_KEY = 'test-key';
  });
  afterEach(() => {
    delete process.env.AMAP_API_KEY;
    vi.restoreAllMocks();
  });

  const mockAmap = (body: unknown) =>
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(body), { status: 200 }) as unknown as Awaited<ReturnType<typeof fetch>>,
    );

  it('amapKeyConfigured follows the env var', () => {
    expect(amapKeyConfigured()).toBe(true);
    delete process.env.AMAP_API_KEY;
    expect(amapKeyConfigured()).toBe(false);
  });

  it('maps pois, converts GCJ-02 to WGS-84 and tolerates empty-array fields', async () => {
    mockAmap({
      status: '1',
      pois: [
        {
          id: 'B000A8UIN8',
          name: '故宫博物院',
          location: '116.397026,39.918058', // GCJ-02
          pname: '北京市',
          cityname: '北京市', // duplicate of pname (直辖市) — must not repeat
          adname: '东城区',
          address: '景山前街4号',
          tel: '010-85007421;010-85007422',
          website: [], // AMap's "empty" encoding
          biz_ext: { rating: '4.9' },
        },
      ],
    });

    const { places, source } = await searchAmap('故宫');
    expect(source).toBe('amap');
    expect(places).toHaveLength(1);
    const p = places[0] as Record<string, unknown>;
    expect(p.name).toBe('故宫博物院');
    expect(p.address).toBe('北京市东城区景山前街4号');
    expect(p.phone).toBe('010-85007421');
    expect(p.website).toBeNull();
    expect(p.rating).toBe(4.9);
    // WGS-84 output must differ from the GCJ input by the Beijing offset (~100-600 m)
    const dLng = Math.abs((p.lng as number) - 116.397026);
    expect(dLng).toBeGreaterThan(0.001);
    expect(dLng).toBeLessThan(0.01);
  });

  it('prefixes autocomplete ids with amap: and drops tips without id/location', async () => {
    mockAmap({
      status: '1',
      tips: [
        { id: 'B0FFG9RJ7D', name: '外滩', district: '上海市黄浦区', address: '中山东一路', location: '121.490317,31.236305' },
        { id: [], name: '无id词条', district: '', address: [], location: [] },
      ],
    });

    const { suggestions, source } = await autocompleteAmap('外滩');
    expect(source).toBe('amap');
    expect(suggestions).toEqual([
      { placeId: 'amap:B0FFG9RJ7D', mainText: '外滩', secondaryText: '上海市黄浦区 中山东一路' },
    ]);
  });

  it('reverseAmap converts the query point to GCJ-02 and returns null on empty address', async () => {
    const spy = mockAmap({ status: '1', regeocode: { formatted_address: [] } });
    expect(await reverseAmap(39.9042, 116.4074)).toBeNull();
    const calledUrl = String(spy.mock.calls[0][0]);
    const loc = new URL(calledUrl).searchParams.get('location')!;
    const [lng] = loc.split(',').map(Number);
    // Outbound location must be shifted off the WGS input (wgs2gcj applied)
    expect(Math.abs(lng - 116.4074)).toBeGreaterThan(0.001);
  });

  it('throws on AMap status 0', async () => {
    mockAmap({ status: '0', info: 'INVALID_USER_KEY' });
    await expect(searchAmap('故宫')).rejects.toThrow('INVALID_USER_KEY');
  });
});

describe('inChinaBbox', () => {
  it('matches the GCJ applicability bbox', () => {
    expect(inChinaBbox(39.9, 116.4)).toBe(true);
    expect(inChinaBbox(35.68, 139.65)).toBe(false); // Tokyo
  });
});
