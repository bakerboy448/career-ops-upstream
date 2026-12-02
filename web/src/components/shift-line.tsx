import type { CompFields } from "@/lib/comp-server";
import { shiftLabel } from "@/lib/shift.mjs";

/** One muted line: the shift the posting states. Nothing when it states none. */
export function ShiftLine({ comp }: { comp: CompFields | null | undefined }) {
  const label = shiftLabel(comp);
  if (!label) return null;
  return <div className="mt-0.5 text-xs text-faint">{label}</div>;
}

/** Report-page block with the stated shift and the JD line it came from. */
export function ShiftBlock({ comp }: { comp: CompFields }) {
  const label = shiftLabel(comp);
  return (
    <section aria-label="Shift" className="mt-3 rounded-2xl border border-border bg-surface/40 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-faint">Shift</span>
        <span className={label ? "text-sm font-semibold" : "text-sm text-muted"}>{label ?? "Not stated"}</span>
      </div>
      {label && comp.shift_raw && (
        <p className="mt-1.5 text-xs text-muted">
          Posting: <q className="text-foreground/80">{comp.shift_raw}</q>
        </p>
      )}
    </section>
  );
}
