// LLM の選択と状態。既定は DeepSeek（OpenCode 無料枠）。使えないときは理由と再開予定を出すだけで、自動では切り替えない。
import { useApp } from "../store.ts";
import { MOCK_LLM } from "../api.ts";

const hm = (iso?: string) => (iso ? new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

/** ヘッダ右端の選択欄 */
export function ProviderPicker() {
  const providers = useApp((s) => s.providers);
  const provider = useApp((s) => s.provider);
  const set = useApp((s) => s.set);
  const cur = providers.find((p) => p.id === provider);
  return (
    <div className="provider">
      <label className="provider-lbl" htmlFor="llm-pick">LLM</label>
      <select id="llm-pick" value={provider} onChange={(e) => {
        const id = e.target.value as typeof provider;
        const p = providers.find((x) => x.id === id);
        if (p && !p.isDefault && !confirm(`${p.label}（${p.model}）で実行する。既定の DeepSeek とは別の利用枠を使う。よいか？`)) return;
        set({ provider: id });
      }}>
        {providers.map((p) => <option key={p.id} value={p.id}>{p.label}{p.isDefault ? "（既定）" : "（手動）"}</option>)}
        {!providers.length && <option value={provider}>（読み込み中）</option>}
      </select>
      {cur && (
        <span className={`status-pill ${cur.available ? "ok" : "ng"}`} title={`${cur.model}\n${cur.detail}`}>
          <span className="status-dot" aria-hidden />
          {cur.available ? "使える" : cur.retryAt ? `枠切れ・再開 ${hm(cur.retryAt)}` : "使えない"}
        </span>
      )}
      {MOCK_LLM && <span className="badge warnb" title="LLM はモック: 解釈・提案は src/mocks の固定データ（シミュレーションは本物）">モック</span>}
    </div>
  );
}

/** 解釈・提案のタブに出す、選んだ LLM の注意（使えないときだけ目立つ） */
export function ProviderNotice() {
  const providers = useApp((s) => s.providers);
  const provider = useApp((s) => s.provider);
  const cur = providers.find((p) => p.id === provider);
  if (!cur) return null;
  if (cur.available) return <div className="provider-note">使う LLM: <b>{cur.label}</b> <span className="muted">（{cur.model}）。右上で変えられる。</span></div>;
  return (
    <div className="callout warn">
      <b>{cur.label} は今は使えない。</b> {cur.detail}{cur.retryAt ? `（再開予定 ${new Date(cur.retryAt).toLocaleString("ja-JP")}）` : ""}
      <div className="small">自動では切り替えない。Opus 5.5 で実行したいときだけ、右上の「LLM」で明示的に選ぶ。キャッシュがある条文はそのまま返る。</div>
    </div>
  );
}
