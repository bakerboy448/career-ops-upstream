import type { NextRequest } from "next/server";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";

// Serve files under the per-user data root's output/ directory, inline so a PDF
// opens in the browser tab instead of downloading. Path-traversal is refused by
// asserting the resolved path stays inside output/.
const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

export async function GET(_req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await ctx.params;
  const base = path.join(careerOpsRoot(), "output");
  const full = path.resolve(base, parts.join("/"));
  if (full !== base && !full.startsWith(base + path.sep)) {
    return new Response("Bad path", { status: 400 });
  }
  try {
    const s = await stat(full);
    if (!s.isFile()) return new Response("Not a file", { status: 404 });
    const buf = await readFile(full);
    const ext = path.extname(full).toLowerCase();
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": TYPES[ext] || "application/octet-stream",
        "Content-Disposition": "inline",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
