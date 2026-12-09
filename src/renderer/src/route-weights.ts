/** The weight routing gives a model it has never seen (its Beta(2,1) prior). */
export const NEUTRAL_WEIGHT = 2 / 3;

/**
 * A resting connection on the canvas, drawn like a weight in a neural network:
 * the heavier the learned weight, the thicker and brighter the line. A model
 * with no evidence sits a little above an unweighted guide; one you keep
 * rejecting fades almost out. Lit and travelling lines don't use this.
 */
export function restingLineStyle(weight: number | undefined): { width: number; alpha: number } {
    if (weight === undefined) return { width: 0.7, alpha: 0.025 };
    const t = Math.min(1, Math.max(0, (weight - 0.45) / 0.5));
    return { width: 0.35 + 3.4 * t, alpha: 0.012 + 0.12 * t };
}
