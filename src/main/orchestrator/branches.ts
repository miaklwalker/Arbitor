/**
 * Every git branch Arbiter makes for a feature, in one place. Git stores refs as
 * paths, so `arbiter/<feature>` can't exist next to `arbiter/<feature>/<task>`:
 * all of a feature's branches are siblings under `arbiter/<feature>/`.
 */
export function taskBranches(featureId: string, taskId: string): { buildBranch: string; testBranch: string; verifyBranch: string } {
    const base = `arbiter/${featureId}/${taskId}`;
    return { buildBranch: `${base}-build`, testBranch: `${base}-test`, verifyBranch: base };
}

/** Where every task merges before Review. Task ids are `t<n>`, so "feature" never clashes. */
export function featureBranch(featureId: string): string {
    return `arbiter/${featureId}/feature`;
}
