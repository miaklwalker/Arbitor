/**
 * Every git branch Arbiter makes for a feature, in one place. Git stores refs as
 * paths, so `arbiter/<feature>` can't exist next to `arbiter/<feature>/<task>`:
 * all of a feature's branches are siblings under `arbiter/<feature>/`.
 */
export function taskBranches(featureId: string, taskId: string): { buildBranch: string; testBranch: string; verifyBranch: string } {
    const base = `arbiter/${featureId}/${taskId}`;
    return { buildBranch: `${base}-build`, testBranch: `${base}-test`, verifyBranch: base };
}

/**
 * Where every task merges before Review. A send-back round gets its own
 * (`feature-r<n>`), so earlier rounds stay inspectable. Task ids are `t<n>` or
 * `r<n>-t<m>`, so neither clashes.
 */
export function featureBranch(featureId: string, iteration = 1): string {
    return iteration > 1 ? `arbiter/${featureId}/feature-r${iteration}` : `arbiter/${featureId}/feature`;
}
