// Vite 設定。/api はローカルサーバ（127.0.0.1:8787）へ中継する。
// Cesium の静的アセット（Workers・Assets・ThirdParty・Widgets）は、開発時は node_modules から配り、build 時は dist/cesium へ写す。
import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);
const CESIUM_BUILD = join(dirname(require.resolve("cesium/package.json")), "Build", "Cesium");
const CESIUM_DIRS = ["Workers", "Assets", "ThirdParty", "Widgets"];
const MIME: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".xml": "application/xml", ".glb": "model/gltf-binary",
};

function cesiumAssets(): Plugin {
  let outDir = "dist";
  return {
    name: "pls-cesium-assets",
    configResolved(c) { outDir = c.build.outDir; },
    configureServer(server) {
      server.middlewares.use("/cesium", (req, res, next) => {
        const p = normalize(decodeURIComponent((req.url ?? "/").split("?")[0]));
        const file = join(CESIUM_BUILD, p);
        if (!file.startsWith(CESIUM_BUILD) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
        createReadStream(file).pipe(res);
      });
    },
    writeBundle() {
      for (const d of CESIUM_DIRS) cpSync(join(CESIUM_BUILD, d), join(outDir, "cesium", d), { recursive: true });
    },
  };
}

// 公開版（VITE_STATIC=1）: サーバなしで見本だけ動く。相対パスで出すので、GitHub Pages などの下位パスにそのまま置ける。
// 見本の結果などの JSON は tools/demo/build-static-data.ts が demo-public/demo/ に作る（Git に入れない）。
const STATIC = process.env.VITE_STATIC === "1";
// 中継先のサーバ（並列の開発で別のポートを使うとき PLS_API_URL で変える。例: PLS_API_URL=http://127.0.0.1:8801 npx vite --port 5181）
const API = process.env.PLS_API_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  base: STATIC ? "./" : "/",
  publicDir: STATIC ? "demo-public" : "public",
  plugins: [react(), cesiumAssets()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": { target: API, changeOrigin: false } },
  },
  preview: { host: "127.0.0.1", proxy: { "/api": { target: API } } },
  worker: { format: "es" },
  build: { chunkSizeWarningLimit: 6000, target: "es2022", outDir: STATIC ? "dist-static" : "dist" },
});
