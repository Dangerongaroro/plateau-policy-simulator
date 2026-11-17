// Opus 5.5 を claude CLI 経由で呼ぶ（ユーザーの Claude の利用枠。追加の API 課金なし）。
// ツールは一切与えず、MCP も読まない。JSON Schema 付きの structured output を使う。
import { spawn } from "node:child_process";
import { GenerateRequest, GenerateResult, LlmProvider, ProviderCallError, ProviderUnavailableError } from "./provider.ts";

const MODEL = "claude-opus-5-5";

function run(cmd: string, args: string[], stdin: string, timeoutMs: number): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => { p.kill("SIGTERM"); reject(new Error(`timeout ${timeoutMs}ms`)); }, timeoutMs);
    // 文字コードを指定しないと、日本語の 1 文字がチャンクの境目で割れて文字化けする
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    p.stdin.end(stdin);
  });
}

export class ClaudeCliProvider implements LlmProvider {
  id = "claude-cli" as const;
  model = MODEL;
  label = "Claude Opus 5.5（claude CLI）";
  constructor(private bin = process.env.CLAUDE_BIN ?? "claude") {}

  async status() {
    try {
      const r = await run(this.bin, ["--version"], "", 15000);
      return { available: r.code === 0, detail: r.out.trim() || r.err.trim() };
    } catch (e) {
      return { available: false, detail: String(e) };
    }
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const t0 = Date.now();
    const args = [
      "-p", "--model", MODEL, "--output-format", "json",
      "--tools", "", "--strict-mcp-config", "--no-session-persistence",
      "--system-prompt", req.system,
      "--json-schema", JSON.stringify(req.schema),
    ];
    let r;
    try {
      r = await run(this.bin, args, req.user, req.timeoutMs ?? 300000);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        throw new ProviderUnavailableError(this.id, "not_installed", "claude CLI が見つからない");
      throw new ProviderCallError(this.id, String(e));
    }
    let d: any;
    try { d = JSON.parse(r.out); } catch { throw new ProviderCallError(this.id, `CLI の出力が JSON でない: ${r.err.slice(0, 300)}`, r.out); }
    if (d.is_error) {
      const msg = String(d.result ?? d.api_error_status ?? "error");
      if (/limit|quota|rate/i.test(msg)) throw new ProviderUnavailableError(this.id, "free_limit", msg);
      if (/auth|login/i.test(msg)) throw new ProviderUnavailableError(this.id, "auth", msg);
      throw new ProviderCallError(this.id, msg, r.out);
    }
    const models = Object.keys(d.modelUsage ?? {});
    if (models.length && !models.includes(MODEL))
      throw new ProviderCallError(this.id, `想定外のモデルが応答した: ${models.join(",")}`);
    const json = d.structured_output;
    if (json == null) throw new ProviderCallError(this.id, "structured_output が空", String(d.result ?? ""));
    // claude CLI は内部の補助処理に別のモデルを使うことがあるので、記録するのは指定した Opus（応答に含まれていることは上で確認済み）
    return { json, rawText: JSON.stringify(json), provider: this.id, model: models.includes(MODEL) ? MODEL : (models[0] ?? MODEL), ms: Date.now() - t0 };
  }
}
