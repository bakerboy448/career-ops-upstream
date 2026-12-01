import fs from "node:fs";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { findStoredJdFor, findApplication } from "@/lib/career-ops";
import { parseStoredJd } from "@/lib/stored-jd.mjs";
import { PageFrame } from "@/components/page-frame";

export const dynamic = "force-dynamic";

export default async function StoredJdPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const jd = findStoredJdFor(id);
  if (!jd) notFound();
  const app = findApplication(id);
  const back = `/pipeline/${encodeURIComponent(id)}`;
  let parsed: { fields: Record<string, string>; body: string } | null = null;
  if (jd.kind === "md") {
    parsed = parseStoredJd(fs.readFileSync(/* turbopackIgnore: true */ jd.path, "utf8"));
  }
  const url = parsed?.fields.url;
  const shownUrl = url && /^https?:\/\//i.test(url) ? url : null;
  const meta = parsed
    ? [parsed.fields.location, parsed.fields.posted_at && `posted ${parsed.fields.posted_at}`, parsed.fields.captured && `saved ${parsed.fields.captured}`]
        .filter(Boolean)
        .join(" · ")
    : "";
  return (
    <PageFrame className="max-w-3xl">
      <Link href={back} className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-brand-text">
        <ArrowLeft className="size-4" /> Report
      </Link>
      <h1 className="mt-5 font-display text-2xl tracking-tight text-landing">
        {parsed?.fields.title || app?.role || `Job description #${id}`}
      </h1>
      <p className="mt-1 text-muted">{parsed?.fields.company || app?.company}</p>
      {meta && <p className="mt-1 text-xs text-faint">{meta}</p>}
      {shownUrl && (
        <p className="mt-2 text-xs">
          <a href={shownUrl} target="_blank" rel="noreferrer" className="text-brand-text hover:underline">
            original posting
          </a>
        </p>
      )}
      {parsed ? (
        <article className="mt-6 whitespace-pre-wrap break-words text-sm leading-relaxed">{parsed.body}</article>
      ) : (
        <iframe
          title="Saved job description"
          src={`/api/jd/${encodeURIComponent(id)}`}
          className="mt-6 h-[80vh] w-full rounded-lg border border-border"
        />
      )}
    </PageFrame>
  );
}
