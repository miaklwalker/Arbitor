// The header is one full-bleed instrument strip: brand hard left, status in a small
// outlined pill, controls on the right in clusters split by thin rules.
export const HEADER_CLASS = "relative z-30 w-full min-h-12 px-[18px] max-[720px]:px-3.5 py-2 flex flex-wrap items-center gap-3 text-xs shrink-0 bg-[var(--background)]/95 border-b border-[var(--border)]/60";
export const BRAND_CLASS = "flex shrink-0 items-center gap-2.5 whitespace-nowrap";
export const STATUS_CLASS = "inline-flex min-w-0 items-center gap-2 rounded-[7px] border border-[var(--border)]/85 bg-[var(--card)]/90 px-[9px] py-[3px] font-mono text-[11px] text-[var(--muted-foreground)] [overflow-wrap:anywhere]";
export const CONTROLS_CLASS = "ml-auto flex min-w-0 flex-wrap items-center gap-2 font-mono text-[11.5px] text-[var(--muted-foreground)]";
/** A group of related controls. */
export const CLUSTER_CLASS = "inline-flex items-center gap-0.5";
/** The thin rule between clusters; hidden once the strip is narrow enough to wrap. */
export const RULE_CLASS = "mx-0.5 h-4 w-px bg-[var(--border)]/85 max-[720px]:hidden";
export const TOOL_CLASS = "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-[9px] py-[5px] transition-colors hover:bg-[var(--foreground)]/6 hover:text-[var(--foreground)]";
export const TOOL_ACTIVE_CLASS = "bg-[var(--foreground)]/9 text-[var(--foreground)]";
export const LOVED_ACTIVE_CLASS = "bg-[var(--foreground)]/9 text-[#ff8da1]";
export const STOP_CLASS = `${TOOL_CLASS} border border-red-400/30 bg-red-400/12 text-red-200 hover:bg-red-400/22`;
