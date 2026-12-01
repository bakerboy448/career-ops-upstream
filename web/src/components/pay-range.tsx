import type { CompFields } from "@/lib/comp-server";
import { Badge } from "@/components/ui/badge";
import { HOURS_PER_YEAR, SOURCE_BADGES, SOURCE_LABELS, formatMoney, formatPayRange, payRange } from "@/lib/comp.mjs";
import { cn } from "@/lib/cn";

type Tone = "good" | "warn" | "bad" | "info" | "muted";

/** Small stated / law / est chip for a comp_source. Nothing for none/missing. */
export function PaySourceBadge({ source, className }: { source: string | null | undefined; className?: string }) {
  const b = source ? SOURCE_BADGES[source as keyof typeof SOURCE_BADGES] : undefined;
  if (!b) return null;
  return (
    <Badge tone={b.tone as Tone} title={b.title} className={cn("font-medium", className)}>
      {b.label}
    </Badge>
  );
}

/** Annualized range + source chip, or a dash. Hourly pay carries an "hr" marker. */
export function PayRange({ comp }: { comp: CompFields | null | undefined }) {
  const range = payRange(comp);
  if (!comp || !range) return <span className="text-faint">—</span>;
  const hourlyTitle = range.hourly
    ? `Hourly ${formatMoney(comp.comp_min, range.currency)}-${formatMoney(comp.comp_max, range.currency)}/h, annualized at ${HOURS_PER_YEAR} h`
    : undefined;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="tabular-nums" title={hourlyTitle}>
        {formatPayRange(range)}
        {range.hourly && <sup className="ml-0.5 text-[10px] font-medium text-faint">hr</sup>}
      </span>
      {range.location && (
        <span className="max-w-[9rem] truncate text-[11px] text-faint" title={`Pay band for ${range.location}`}>
          {range.location}
        </span>
      )}
      <PaySourceBadge source={range.source} />
    </span>
  );
}

const TYPE_LABEL: Record<string, string> = { base: "base", total: "total comp", ote: "OTE" };
const SOURCE_LABEL: Record<string, string> = SOURCE_LABELS;
const FLAG_LABEL: Record<string, string> = {
  wide_range: "wide range",
  total_comp: "total comp",
  ote: "OTE (no base split posted)",
  up_to: "\"up to\" figure",
  floor_only: "floor only",
  hourly: "hourly",
};

export type PayTarget = { currency: string; floor: number | null; targetMin: number | null; targetMax: number | null };

const BASIS_LABEL: Record<string, string> = { base: "base", total: "total comp", ote: "OTE" };

/** "+$12K vs target low end" / "below the $180K floor" for a normalised range. */
function targetLine(range: NonNullable<ReturnType<typeof payRange>>, target: PayTarget | null | undefined) {
  if (!target || (range.currency || "USD") !== target.currency) return null;
  const money = (n: number) => formatMoney(n, target.currency);
  if (target.floor != null && range.max < target.floor) {
    return { tone: "bad" as const, text: `top of range ${money(target.floor - range.max)} below the ${money(target.floor)} floor` };
  }
  if (target.targetMin != null) {
    const gap = range.mid - target.targetMin;
    return {
      tone: gap >= 0 ? ("good" as const) : ("warn" as const),
      text: `midpoint ${gap >= 0 ? "+" : "-"}${money(Math.abs(gap))} vs the ${money(target.targetMin)} target low end`,
    };
  }
  if (target.floor != null) return { tone: "good" as const, text: `can reach the ${money(target.floor)} floor` };
  return null;
}

/** Report-page pay block: every comp_* field, the normalised range and the profile comparison. */
export function PayBlock({ comp, target = null }: { comp: CompFields; target?: PayTarget | null }) {
  const range = payRange(comp);
  const versus = range ? targetLine(range, target) : null;
  const cur = comp.comp_currency;
  const perHour = comp.comp_period === "hour";
  const raw = (n: number | null) => (n == null ? "—" : perHour ? `${formatMoney(n, cur)}/h` : formatMoney(n, cur));
  const cells: [string, React.ReactNode][] = [
    ["min", raw(comp.comp_min)],
    ["max", raw(comp.comp_max)],
    ["currency", cur ?? "—"],
    ["period", comp.comp_period ?? "—"],
    ["type", comp.comp_type ? (TYPE_LABEL[comp.comp_type] ?? comp.comp_type) : "—"],
    ["source", comp.comp_source ? (SOURCE_LABEL[comp.comp_source] ?? comp.comp_source) : "—"],
    ["confidence", range?.posted ? "posted: used as stated" : (comp.comp_confidence ?? "—")],
  ];
  return (
    <section aria-label="Pay" className="mt-4 rounded-2xl border border-border bg-surface/40 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-faint">Pay</span>
        {range ? (
          <>
            <span className="text-sm font-semibold tabular-nums">{formatPayRange(range)}/yr</span>
            {range.location && <span className="text-xs text-muted">{range.location}</span>}
            {range.hourly && <span className="text-xs text-faint">annualized at {HOURS_PER_YEAR} h</span>}
            <PaySourceBadge source={range.source} />
          </>
        ) : (
          <span className="text-sm text-muted">Not posted</span>
        )}
      </div>
      {range && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {range.normalized && (
            <span title="Normalised by the core: annual, profile currency, base where an OTE split is stated">
              {BASIS_LABEL[range.basis ?? ""] ?? range.basis ?? "base"}
              {range.converted && comp.comp_currency ? `, converted from ${comp.comp_currency}` : ""}
            </span>
          )}
          <span>posted (pay-transparency)</span>
          {range.flags
            .filter((f: string) => FLAG_LABEL[f])
            .map((f: string) => (
              <span key={f}>{FLAG_LABEL[f]}</span>
            ))}
          {comp.location && <span>{comp.location}</span>}
          {versus && (
            <Badge tone={versus.tone} className="font-medium">
              {versus.text}
            </Badge>
          )}
        </div>
      )}
      {range?.posted && (range.cited || comp.comp_cited) && (
        <p className="mt-1.5 text-xs text-muted">
          Posting: <q className="text-foreground/80">{range.cited ?? comp.comp_cited}</q>
        </p>
      )}
      {range && (range.bands?.length ?? 0) > 1 && (
        <ul aria-label="Posted pay by location" className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          {range.bands!.map((b, i) => (
            <li key={i} className={b.label === range.location ? "font-medium text-foreground/80" : undefined}>
              {b.label ?? "unlabelled"}: <span className="tabular-nums">{formatPayRange({ min: b.min ?? b.max, max: b.max ?? b.min, currency: b.currency })}{b.period === "hour" ? "/h" : ""}</span>
            </li>
          ))}
        </ul>
      )}
      {range && (
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
          {cells.map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <dt className="text-faint">{k}</dt>
              <dd className="tabular-nums text-muted">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
