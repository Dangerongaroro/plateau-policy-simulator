// 公開版（見本だけ動く静的版）の JSON を作る。ローカルサーバ（127.0.0.1:8787）が動いている状態で実行する。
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

for (const s of samples) {
  const t0 = Date.now();
  const r = await fetch(SERVER + "/api/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseArticles: baseline.articles, newArticles: s.newArticles, provider: "claude-cli", sampleId: s.id }),
  });
  const { jobId, fixed } = await r.json();
  if (!fixed) throw new Error(`${s.id}: 見本の読み取り結果が使われていない（AI を呼んでしまう）`);
  for (;;) {
    const j = await get(`/api/jobs/${jobId}`);
    if (j.state === "error") throw new Error(`${s.id}: ${j.error?.message}`);
    if (j.state === "done") { save(`run-${s.id}`, j.result); break; }
    await new Promise((res) => setTimeout(res, 500));
  }
  console.log(`  ${s.id}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
