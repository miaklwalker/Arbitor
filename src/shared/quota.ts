import type { Provider } from './models.ts';

export interface QuotaWindow { used: number; durationMinutes: number | null; resetsAt: number | null }
export interface ProviderQuota { provider: Provider; short: QuotaWindow | null; weekly: QuotaWindow | null; plan: string | null; updatedAt: number | null; error: string | null; sublimits?: Array<{ name: string; window: QuotaWindow }> }
