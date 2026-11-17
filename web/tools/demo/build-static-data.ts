// 公開版（デモだけ動く静的版）の JSON を作る。ローカルサーバ（127.0.0.1:8787）が動いている状態で実行する。
// 出力: web/app/demo-public/demo/*.json（都市データを含むので Git に入れない）。その後 npm run build:static -w @pls/app。
// 使い方: node --experimental-strip-types tools/demo/build-static-data.ts [http://127.0.0.1:8787]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = process.argv[2] ?? "http://127.0.0.1:8787";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "app", "demo-public", "demo");
mkdirSync(OUT, { recursive: true });

async function get(path: string): Promise<any> {
  const r = await fetch(SERVER + path);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
function save(name: string, v: unknown) {
  const s = JSON.stringify(v);
  writeFileSync(join(OUT, `${name}.json`), s);
  console.log(`${name}.json ${(s.length / 1024).toFixed(0)}KB`);
}

const baseline = await get("/api/baseline");
save("baseline", baseline);
const samples = await get("/api/samples");
save("samples", samples);
save("city-links", await get("/api/city/links"));
save("defaults", await get("/api/defaults"));

async function runFixed(name: string, sampleId: string, newArticles: unknown) {
  const t0 = Date.now();
  const r = await fetch(SERVER + "/api/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseArticles: baseline.articles, newArticles, provider: "claude-cli", sampleId }),
  });
  const { jobId, fixed } = await r.json();
  if (!fixed) throw new Error(`${sampleId}: 決まった読み取り結果が使われていない（AI を呼んでしまう）`);
  for (;;) {
    const j = await get(`/api/jobs/${jobId}`);
    if (j.state === "error") throw new Error(`${sampleId}: ${j.error?.message}`);
    if (j.state === "done") { save(name, j.result); break; }
    await new Promise((res) => setTimeout(res, 500));
  }
  console.log(`  ${sampleId}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
for (const s of samples) await runFixed(`run-${s.id}`, s.id, s.newArticles);

// 目標から条文の案を探す: 探索の結果と、通りのシミュレーションまで確かめた案の結果（公開版の「この案で試す」用）
type Row = { docId: string; lawTitle: string; articlePath: string; oldText: string; newText: string; after?: string };
/** app/src/lib/inverse.ts の applyDraft と同じ規則 */
function applyDraft(base: any[], rows: Row[]) {
  const key = (a: { docId: string; articlePath: string }) => `${a.docId}|${a.articlePath}`;
  let out = structuredClone(base);
  for (const r of rows) {
    if (r.oldText && r.newText) { const a = out.find((x: any) => key(x) === key(r)); if (a) a.text = r.newText; }
    else if (r.oldText) out = out.filter((x: any) => key(x) !== key(r));
  }
  for (const r of rows) if (!r.oldText) {
    const i = r.after ? out.findIndex((x: any) => key(x) === r.after) : -1;
    out.splice(i + 1, 0, { docId: r.docId, lawTitle: r.lawTitle, articlePath: r.articlePath, text: r.newText });
  }
  return out;
}
const inverse = await get("/api/inverse");
save("inverse", inverse);
for (const id of inverse.verified as string[]) {
  const c = inverse.candidates.find((x: any) => x.id === id);
  // 新旧対照表の行は rowTable にまとめてある（2026-11-15。app/src/lib/inverse.ts の expandInverse と同じ）
  const rows: Row[] = c.draft.rows ?? c.draft.rowRefs.map((i: number) => inverse.rowTable[i]);
  await runFixed(`run-inv-${id}`, `inv:${id}`, applyDraft(baseline.articles, rows));
}
