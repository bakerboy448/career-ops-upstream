import { readdir } from "node:fs/promises";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";

export const dynamic = "force-dynamic";

async function listDir(rel: string, match: RegExp): Promise<string[]> {
  try {
    const dir = path.join(careerOpsRoot(), "output", rel);
    const files = await readdir(dir);
    return files.filter((f) => match.test(f)).sort();
  } catch {
    return [];
  }
}

const STYLE = `
:root {
  --bg: #ffffff;
  --fg: #14181f;
  --muted: #5b6472;
  --card-bg: #ffffff;
  --card-border: #d9dde3;
  --card-hover: #f4f6f9;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1319;
    --fg: #e8ebf0;
    --muted: #9aa4b2;
    --card-bg: #171c24;
    --card-border: #2a313c;
    --card-hover: #1f2630;
  }
}
.previews-root { max-width: 900px; margin: 0 auto; padding: 32px 20px; font-family: system-ui, sans-serif; background: var(--bg); color: var(--fg); min-height: 100vh; }
.previews-root h1 { font-size: 26px; margin-bottom: 4px; }
.previews-root h2 { font-size: 18px; margin-top: 28px; }
.previews-lead { color: var(--muted); margin-top: 0; }
.previews-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 12px; }
.previews-card { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; border: 1px solid var(--card-border); border-radius: 10px; text-decoration: none; color: var(--fg); background: var(--card-bg); }
.previews-card:hover { background: var(--card-hover); }
.previews-card .title { font-weight: 600; }
.previews-card .sub { font-size: 12.5px; color: var(--muted); }
.previews-empty { color: var(--muted); }
`;

function Card({ href, title, sub }: { href: string; title: string; sub: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="previews-card">
      <span className="title">{title}</span>
      <span className="sub">{sub}</span>
    </a>
  );
}

export default async function PreviewsPage() {
  const previews = await listDir("previews", /\.pdf$/i);
  const resumes = await listDir("", /^(cv|resume|anthony).*\.pdf$/i);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: STYLE }} />
      <main className="previews-root">
        <h1>Resumes &amp; template previews</h1>
        <p className="previews-lead">Each opens inline in a new tab. Behind Authentik.</p>

        <h2>Template previews ({previews.length})</h2>
        <div className="previews-grid">
          {previews.map((f) => (
            <Card key={f} href={`/api/output/previews/${encodeURIComponent(f)}`} title={f.replace(/\.pdf$/i, "")} sub="template preview" />
          ))}
          {previews.length === 0 && <p className="previews-empty">No previews rendered yet.</p>}
        </div>

        <h2>Tailored resumes ({resumes.length})</h2>
        <div className="previews-grid">
          {resumes.map((f) => (
            <Card key={f} href={`/api/output/${encodeURIComponent(f)}`} title={f.replace(/\.pdf$/i, "")} sub="resume PDF" />
          ))}
          {resumes.length === 0 && <p className="previews-empty">No resumes generated yet.</p>}
        </div>
      </main>
    </>
  );
}
