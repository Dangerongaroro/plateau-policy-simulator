// 値を人が直す欄。直した値は note に「人が修正」と書き、バッジに印をつける。
import { useEffect, useState } from "react";
import type { Param } from "@pls/schema";
import { ACCESS_LABELS, DUTY_LABELS, HELMET_LABELS, POSITION_LABELS, STATUS_LABELS } from "../colors.ts";

const ENUMS: Record<string, Record<string, string>> = {
  access: ACCESS_LABELS, status: STATUS_LABELS, pedestrianDuty: DUTY_LABELS, position: POSITION_LABELS, helmet: HELMET_LABELS,
};

export function ParamEditor({ path, p, onSave }: { path: string; p: Param<unknown>; onSave: (v: unknown) => void }) {
  const key = path.split("/").filter(Boolean).pop() ?? "";
  const [v, setV] = useState<unknown>(p.value);
  useEffect(() => setV(p.value), [path, p.value]);
  let input;
  if (ENUMS[key]) {
    input = <select value={String(v)} onChange={(e) => setV(e.target.value)}>{Object.entries(ENUMS[key]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>;
  } else if (key === "slowWhenClose") {
    const o = v as { required: boolean; speedKmh: number | null };
    input = (
      <span className="row gap">
        <label className="chk"><input type="checkbox" checked={o.required} onChange={(e) => setV({ ...o, required: e.target.checked })} />減速義務</label>
        <input type="number" className="w6" value={o.speedKmh ?? ""} placeholder="km/h" onChange={(e) => setV({ ...o, speedKmh: e.target.value === "" ? null : Number(e.target.value) })} />
      </span>
    );
  } else {
    input = <input type="number" className="w6" value={v == null ? "" : String(v)} placeholder="定めなし" onChange={(e) => setV(e.target.value === "" ? null : Number(e.target.value))} />;
  }
  const changed = JSON.stringify(v) !== JSON.stringify(p.value);
  return (
    <div className="param-editor row gap">
      <span className="lbl">値を直す</span>{input}
      <button disabled={!changed} onClick={() => onSave(v)}>直す</button>
      {key === "access" && v === "conditional" && p.value !== "conditional" && <span className="muted small">条件つきにするときは条件が要る（いまの条件を引き継ぐ。条件がなければシミュレーションでは通れない扱いになる場合がある）</span>}
    </div>
  );
}
