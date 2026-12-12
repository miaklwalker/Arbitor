import { describe, expect, it } from 'vitest';
import { quotaWindow, parseMuseQuota } from './quota.ts';

describe('provider quota normalization', () => {
    it('converts provider reset seconds and duration to the workspace format', () => {
        expect(quotaWindow({ usedPercent: 62, windowDurationMins: 300, resetsAt: 1700000000 })).toEqual({ used: 62, durationMinutes: 300, resetsAt: 1700000000000 });
    });
    it('does not manufacture data for missing or invalid values', () => {
        expect(quotaWindow(null)).toBeNull();
        expect(quotaWindow({ usedPercent: null })).toBeNull();
        expect(quotaWindow({ usedPercent: NaN })).toBeNull();
        expect(quotaWindow({ usedPercent: 25 })).toEqual({ used: 25, durationMinutes: null, resetsAt: null });
    });
});

describe('Antigravity quota', () => {
    it('reads structured buckets, uses the highest Gemini window, and keeps model limits', async () => {
        const { parseAgyQuota } = await import('./quota.ts');
        const result = parseAgyQuota(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
            { name: 'Gemini', buckets: [{ id: 'gemini-fast', remaining_fraction: 0.7, window: '5h', reset_time: '2030-01-01T00:00:00Z' }, { id: 'gemini-pro', remaining_fraction: 0.2, window: '5h' }] },
            { name: 'Other', buckets: [{ id: 'other', remaining_fraction: 0, window: '5h' }] },
        ] } } }), 123);
        expect(result?.short?.used).toBeCloseTo(80);
        expect(result?.weekly).toBeNull();
        expect(result?.sublimits).toHaveLength(3);
        expect(result?.updatedAt).toBe(123);
    });
    it('rejects model replies and invalid quota values', async () => {
        const { parseAgyQuota } = await import('./quota.ts');
        expect(parseAgyQuota(JSON.stringify({ status: 'SUCCESS', result: 'usage' }))).toBeNull();
        expect(parseAgyQuota(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'x', buckets: [{ id: 'x', remaining_fraction: null }] }] } } }))).toBeNull();
    });
});

describe('Muse quota', () => {
    it('reads the 5-hour and weekly windows from `muse usage --json`', () => {
        const output = JSON.stringify({ allowance: { tier: 'Everyday', window: { usedPercent: 12, resetsAtMs: 5 }, weekly: { usedPercent: 3, resetsAtMs: 9 } } });
        expect(parseMuseQuota(output, 1)).toEqual({ provider: 'muse', short: { used: 12, durationMinutes: 300, resetsAt: 5 }, weekly: { used: 3, durationMinutes: 10080, resetsAt: 9 }, plan: 'Everyday', updatedAt: 1, error: null });
        expect(parseMuseQuota(JSON.stringify({ allowance: null, reason: 'server_sent_no_usage' }))).toBeNull();
        expect(parseMuseQuota('not json')).toBeNull();
    });
});
