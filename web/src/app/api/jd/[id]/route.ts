import type { NextRequest } from "next/server";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { findStoredJdFor, rootScript } from "@/lib/career-ops";

// The file is resolved from a row number or exact posting URL within the user's
// own jds/. The request never supplies a file name or path.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const params = new URL(req.url).searchParams;
  const kind = params.get("kind");
  if (kind && kind !== "pdf") return new Response("Invalid kind", { status: 400 });
  const source = id === "by-url" ? params.get("url") ?? "" : id;
  if (id === "by-url") {
    if (!/^https?:\/\//i.test(source) || /\s/.test(source)) return new Response("Invalid posting URL", { status: 400 });
    try {
      new URL(source);
    } catch {
      return new Response("Invalid posting URL", { status: 400 });
    }
  }
  const jd = findStoredJdFor(source, { kind: kind === "pdf" ? "pdf" : undefined });
  if (!jd) return new Response("Not found", { status: 404 });
  try {
    const buf = fs.readFileSync(jd.path);
    if (jd.kind === "pdf") {
      try {
        const { postingPdfText } = await import(/* webpackIgnore: true */ pathToFileURL(rootScript("archive-posting")).href);
        await postingPdfText(buf);
      } catch {
        return new Response("This saved PDF has no verified job description. The original file is preserved; open the saved text or refresh the posting archive.", { status: 422, headers: { "Cache-Control": "no-store" } });
      }
    }
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": jd.kind === "pdf" ? "application/pdf" : "text/plain; charset=utf-8",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
