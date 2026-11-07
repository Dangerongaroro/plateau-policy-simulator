// アプリ内 LLM の共通インターフェース。
// 既定は DeepSeek（OpenCode の無料モデル、ユーザー指示 2026-11-07）。Opus 5.5（claude CLI）は人が選んだときだけ使う。
// 自動で別の提供元・有料モデルへ切り替えない（AIエージェント共通指針）。

export type ProviderId = "deepseek-opencode" | "claude-cli";

export interface GenerateRequest {
  system: string;
  user: string;
  /** 出力の JSON Schema。claude CLI は検証付きで、DeepSeek はプロンプトに埋めてサーバ側で検証する */
  schema: Record<string, unknown>;
  timeoutMs?: number;
  /** 呼び出し内容の短い名前（ログ用） */
  label: string;
}

export interface GenerateResult {
  json: unknown;
  rawText: string;
  provider: ProviderId;
  model: string;
  ms: number;
}

/** 利用枠切れ・未導入など、その提供元が今は使えないことを表す */
export class ProviderUnavailableError extends Error {
  constructor(
    public provider: ProviderId,
    public reason: "free_limit" | "not_installed" | "model_missing" | "auth" | "paid_route_refused",
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** 応答はあったが、形式が壊れているなど */
export class ProviderCallError extends Error {
  constructor(public provider: ProviderId, message: string, public rawText = "") {
    super(message);
  }
}

export interface LlmProvider {
  id: ProviderId;
  model: string;
  label: string;
  /** 使えるかどうか（軽い確認。利用枠は呼んでみないとわからないことがある） */
  status(): Promise<{ available: boolean; detail: string; retryAt?: string }>;
  generate(req: GenerateRequest): Promise<GenerateResult>;
}

/** 文章から最初の JSON オブジェクトを取り出す（```json の囲みにも対応） */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("JSON が見つからない");
  return JSON.parse(body.slice(start, end + 1));
}
