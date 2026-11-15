// DeepSeek を OpenCode の無料モデルで呼ぶ（AIエージェント共通指針 _system/OPENCODE_DEEPSEEK.md に準拠）。
// - モデルは opencode/deepseek-v4.1-flash-free に固定。一覧になければ止める。有料・他モデルへ自動で切り替えない。
// - 呼び出しごとに一時領域を作り、そこだけを作業場所にする。ツール権限はすべて拒否。PWD と cwd を一時領域に揃える。
// - 費用記録が 0 でなければ失敗として扱う。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractJson, GenerateRequest, GenerateResult, LlmProvider, ProviderCallError, ProviderUnavailableError } from "./provider.ts";

export const DEEPSEEK_MODEL = "opencode/deepseek-v4.1-flash-free";
const CLI = process.env.OPENCODE_CLI ?? "/Applications/OpenCode.app/Contents/Resources/opencode-cli";

function run(args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; out: string; err: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const p = spawn(CLI, args, { cwd, env: { ...process.env, PWD: cwd }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "", err = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-p.pid!, "SIGTERM"); } catch { /* 終了済み */ } }, timeoutMs);
    // 文字コードを指定しないと、日本語の 1 文字がチャンクの境目で割れて文字化けする
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err, timedOut }); });
  });
}

export class DeepSeekOpenCodeProvider implements LlmProvider {
  id = "deepseek-opencode" as const;
  model = DEEPSEEK_MODEL;
  label = "DeepSeek V4.1 Flash（OpenCode 無料枠）";
  /** 利用枠切れを覚えておき、その間は呼ばない（サーバを再起動しても覚えておけるよう、ファイルにも書く） */
  private blockedUntil = 0;
  constructor(private stateFile?: string) {
    try { if (stateFile && existsSync(stateFile)) this.blockedUntil = Number(JSON.parse(readFileSync(stateFile, "utf8")).blockedUntil) || 0; } catch { /* 読めなければ覚えていないものとする */ }
  }
  private remember() {
    if (!this.stateFile) return;
    try { mkdirSync(join(this.stateFile, ".."), { recursive: true }); writeFileSync(this.stateFile, JSON.stringify({ blockedUntil: this.blockedUntil })); } catch { /* 書けなくても動作は続ける */ }
  }
  private modelsCheckedAt = 0;

  async status() {
    if (Date.now() < this.blockedUntil)
      return { available: false, detail: "無料の利用枠の上限に達しています", retryAt: new Date(this.blockedUntil).toISOString() };
    try {
      await this.ensureModel();
      return { available: true, detail: `${DEEPSEEK_MODEL} が一覧にある（利用枠は呼び出すまでわからない）` };
    } catch (e) {
      return { available: false, detail: (e as Error).message };
    }
  }

  private async ensureModel() {
    if (Date.now() - this.modelsCheckedAt < 10 * 60 * 1000) return;
    let r;
    try {
      r = await run(["models"], tmpdir(), 45000);
    } catch (e) {
      throw new ProviderUnavailableError(this.id, "not_installed", `OpenCode CLI が見つからない: ${CLI}`);
    }
    if (!r.out.split("\n").map((s) => s.trim()).includes(DEEPSEEK_MODEL))
      throw new ProviderUnavailableError(this.id, "model_missing", `${DEEPSEEK_MODEL} が OpenCode のモデル一覧にない（無料提供の終了の可能性）。有料には切り替えない`);
    this.modelsCheckedAt = Date.now();
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    if (Date.now() < this.blockedUntil)
      throw new ProviderUnavailableError(this.id, "free_limit", "無料の利用枠が上限に達している", this.blockedUntil - Date.now());
    await this.ensureModel();
    const t0 = Date.now();
    const stage = mkdtempSync(join(tmpdir(), "pls-deepseek-"));
    try {
      writeFileSync(join(stage, "opencode.json"), JSON.stringify({
        $schema: "https://opencode.ai/config.json", model: DEEPSEEK_MODEL,
        permissions: [{ action: "*", resource: "*", effect: "deny" }],
      }));
      const prompt = [
        req.system,
        "ツールは使わない。ファイルを読み書きしない。",
        "出力は次の JSON Schema に合う JSON オブジェクト 1 つだけ。前置き・説明・コードの囲みは書かない。",
        "JSON Schema:", JSON.stringify(req.schema),
        "---- 入力 ----", req.user,
      ].join("\n\n");
      const r = await run(["run", "--standalone", "--model", DEEPSEEK_MODEL, "--format", "json", prompt], stage, req.timeoutMs ?? 300000);
      const events = r.out.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      const err = events.find((e) => e.type === "error");
      if (err) {
        const type = err.error?.type ?? "";
        if (type === "provider.free-limit" || err.error?.status === 429) {
          const retry = Number(err.error?.retryAfterMs ?? 3600000);
          this.blockedUntil = Date.now() + retry;
          this.remember();
          throw new ProviderUnavailableError(this.id, "free_limit", err.error?.message ?? "free limit", retry);
        }
        throw new ProviderCallError(this.id, `${type}: ${err.error?.message ?? ""}`, r.out);
      }
      if (r.timedOut) throw new ProviderCallError(this.id, `時間切れ（${req.timeoutMs ?? 300000}ms）`, r.out);
      const costs = events.filter((e) => e.type === "step_finish").map((e) => Number(e.part?.cost ?? 0));
      if (costs.some((c) => c !== 0))
        throw new ProviderUnavailableError(this.id, "paid_route_refused", `費用記録が 0 でない: ${costs.join(",")}。無料の呼び出しでないため結果を使わない`);
      const texts = events.filter((e) => e.type === "text").map((e) => String(e.part?.text ?? ""));
      const rawText = texts.join("");
      if (!rawText) throw new ProviderCallError(this.id, `応答が空（終了コード ${r.code}）: ${r.err.slice(0, 300)}`, r.out);
      let json: unknown;
      try { json = extractJson(rawText); } catch (e) { throw new ProviderCallError(this.id, `JSON を取り出せない: ${(e as Error).message}`, rawText); }
      return { json, rawText, provider: this.id, model: DEEPSEEK_MODEL, ms: Date.now() - t0 };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
}
