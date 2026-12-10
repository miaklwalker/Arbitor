/** A prototype the developer hearted during a previous run and did not build. */
export interface LovedPrototype {
    featureId: string;
    protoId: string;
    name: string;
    pitch: string;
    html: string;
    modelKey: string;
    note: string;
}

/** One source run that has at least one unbuilt loved prototype. */
export interface LovedRun {
    featureId: string;
    title: string;
    projectId: string;
    projectName: string;
    startedAt: number;
    built: { protoId: string; name: string; html: string } | null;
    prototypes: LovedPrototype[];
}

export interface LovedOverview {
    runs: LovedRun[];
}
