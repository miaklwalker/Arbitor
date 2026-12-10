// The header is two stacked full-width strips: top tier for setup and library
// controls in labelled zones, bottom tier for the live run rail and actions.
export const HEADER_CLASS = "relative z-30 w-full flex flex-col shrink-0 bg-[var(--background)]/95 text-xs";
export const BRAND_CLASS = "flex shrink-0 items-center gap-2.5 whitespace-nowrap self-center pr-[18px] py-2";
export const TOP_TIER_CLASS = "relative z-20 flex w-full flex-wrap items-stretch px-[18px] max-[720px]:px-3.5 border-b border-[var(--border)]/60 bg-[var(--background)]/95 font-mono text-[11.5px] text-[var(--muted-foreground)]";
export const ZONE_CLASS = "flex min-w-0 flex-col justify-center border-l border-[var(--border)]/60 px-3 py-1.5 max-[720px]:px-2";
export const ZONE_LABEL_CLASS = "px-2 pb-0.5 text-[9px] font-normal uppercase tracking-[0.12em] text-[var(--muted-foreground)]/80";
export const LIBRARY_ZONE_CLASS = `${ZONE_CLASS} ml-auto`;
export const RUN_TIER_CLASS = "relative z-10 flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-[18px] max-[720px]:px-3.5 py-2 min-h-[62px] bg-[var(--card)]/70 border-b border-[var(--border)]/60 font-mono text-[11.5px] text-[var(--muted-foreground)]";
export const RUN_TIER_EDIT_CLASS = "run-tier-edit bg-sky-950/40 border-sky-300/35";
export const RAIL_CLASS = "flex flex-1 flex-wrap items-start gap-1 min-w-[min(100%,520px)]";
export const RAIL_STEP_CLASS = "min-w-[82px] flex-1 border-t-[3px] pt-1.5 px-0.5";
export const RUN_ACTIONS_CLASS = "flex flex-wrap items-center gap-1.5";
/** A group of related controls inside a zone. */
export const CLUSTER_CLASS = "flex flex-wrap items-center gap-0.5";
export const TOOL_CLASS = "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-[9px] py-[5px] whitespace-nowrap transition-colors hover:bg-[var(--foreground)]/6 hover:text-[var(--foreground)]";
export const TOOL_ACTIVE_CLASS = "bg-[var(--foreground)]/9 text-[var(--foreground)]";
export const LOVED_ACTIVE_CLASS = "bg-[var(--foreground)]/9 text-[#ff8da1]";
export const STOP_CLASS = `${TOOL_CLASS} border border-red-400/30 bg-red-400/12 text-red-200 hover:bg-red-400/22`;
