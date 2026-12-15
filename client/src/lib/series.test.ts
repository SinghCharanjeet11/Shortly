import { describe, expect, it } from 'vitest';
import { fillSeries } from './series.js';

const NOW = new Date('2026-03-10T15:30:00.000Z');

describe('fillSeries', () => {
  it('fills the days the API left out with zero', () => {
    const filled = fillSeries(
      [
        { timestamp: '2026-03-04T00:00:00.000Z', clicks: 5 },
        { timestamp: '2026-03-08T00:00:00.000Z', clicks: 5 },
      ],
      '7d',
      NOW,
    );

    expect(filled.map((p) => p.clicks)).toEqual([5, 0, 0, 0, 5, 0, 0]);
    expect(filled[0]?.timestamp).toBe('2026-03-04T00:00:00.000Z');
    expect(filled.at(-1)?.timestamp).toBe('2026-03-10T00:00:00.000Z');
  });

  it('returns a full range of zeros when there were no clicks', () => {
    const filled = fillSeries([], '30d', NOW);
    expect(filled).toHaveLength(30);
    expect(filled.every((p) => p.clicks === 0)).toBe(true);
  });

  it('uses hourly buckets for 24h', () => {
    const filled = fillSeries([{ timestamp: '2026-03-10T14:00:00.000Z', clicks: 3 }], '24h', NOW);
    expect(filled).toHaveLength(24);
    expect(filled.at(-1)?.timestamp).toBe('2026-03-10T15:00:00.000Z');
    expect(filled.at(-2)?.clicks).toBe(3);
  });

  it('starts "all" at the first click and draws nothing without one', () => {
    expect(fillSeries([], 'all', NOW)).toEqual([]);
    const filled = fillSeries([{ timestamp: '2026-03-08T00:00:00.000Z', clicks: 2 }], 'all', NOW);
    expect(filled.map((p) => p.clicks)).toEqual([2, 0, 0]);
  });

  it('keeps every click: the filled total equals the input total', () => {
    const points = [
      { timestamp: '2026-03-01T00:00:00.000Z', clicks: 7 },
      { timestamp: '2026-03-09T00:00:00.000Z', clicks: 4 },
    ];
    const total = fillSeries(points, '30d', NOW).reduce((sum, p) => sum + p.clicks, 0);
    expect(total).toBe(11);
  });
});
