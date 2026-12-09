import type { ArbiterBridge } from "#shared/contract.ts";

declare global {
    interface Window {
        arbiter: ArbiterBridge;
    }
}
