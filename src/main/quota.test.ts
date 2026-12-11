import { describe, expect, it } from 'vitest';
import { quotaWindow } from './quota.ts';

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
