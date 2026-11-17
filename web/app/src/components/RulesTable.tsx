// 読み取った通行ルール（種類 × 場所の表）。値を押すと、根拠の条文が表示される。
import { useState } from "react";
import type { RuleSpec } from "@pls/schema";
import { ACCESS_LABEL, MOB_LABEL, MOBS, SOURCE_LABEL, ZONE_LABEL, ZONES, pathJa, type Mob, type ZoneKey } from "../copy.ts";
import { condsText } from "../lib/summary.ts";
import { Chip } from "./dads.tsx";

type ZR = RuleSpec["mobilities"]["pedestrian"]["zones"]["sidewalk"];

function cellText(z: ZR) {
  const a = ACCESS_LABEL[z.access.value] ?? z.access.value;
  const sp = z.speedLimitKmh.value != null && z.access.value !== "prohibited" ? `・時速${z.speedLimitKmh.value}km` : "";
  return a + sp + approachText(z);
}
/** 交差点の手前の速さ（2026-11-15）。定めがなければ空。古い読み取り結果には値がない */
function approachText(z: ZR) {
  const v = z.cornerApproach?.value;
  if (!v?.required || z.access.value === "prohibited") return "";
  return `・交差点の手前${v.distanceM != null ? `${v.distanceM}m` : ""}は${v.speedKmh != null ? `時速${v.speedKmh}km` : "徐行"}`;
}

export function RulesTable({ spec, before }: { spec: RuleSpec; before: RuleSpec }) {
  const [sel, setSel] = useState<{ m: Mob; z: ZoneKey } | null>(null);
  const zr = (s: RuleSpec, m: Mob, z: ZoneKey) => (s.mobilities as Record<Mob, { zones: Record<ZoneKey, ZR> }>)[m].zones[z];
  const picked = sel ? zr(spec, sel.m, sel.z) : null;
  const pickedBefore = sel ? zr(before, sel.m, sel.z) : null;
  return (
    <>
      <p>値を押すと、根拠の条文が出ます。「改正」の印が付いているのは、現行法から変わった値です。</p>
      <div className="pls-scroll">
        <figure className="dads-table">
          <table className="dads-table__table pls-rules" data-cell-border="bottom" data-size="dense">
            <caption className="dads-u-visually-hidden">種類と場所ごとの通行ルール</caption>
            <thead>
              <tr>
                <th className="dads-table__col-header" scope="col">種類</th>
                {ZONES.map((z) => <th key={z} className="dads-table__col-header" scope="col">{ZONE_LABEL[z]}</th>)}
              </tr>
            </thead>
            <tbody>
              {MOBS.map((m) => (
                <tr key={m}>
                  <th scope="row" className="dads-table__row-header">{MOB_LABEL[m]}</th>
                  {ZONES.map((z) => {
                    const c = zr(spec, m, z), b = zr(before, m, z);
                    const changed = JSON.stringify([c.access.value, c.conditions, c.speedLimitKmh.value, approachText(c)]) !== JSON.stringify([b.access.value, b.conditions, b.speedLimitKmh.value, approachText(b)]);
                    const on = sel?.m === m && sel?.z === z;
                    return (
                      <td key={z} data-access={c.access.value}>
                        <button type="button" className="pls-cell-btn" aria-pressed={on} aria-controls="rule-evidence" onClick={() => setSel(on ? null : { m, z })}>
                          {cellText(c)}
                        </button>
                        {changed && <> <Chip color="cyan">改正</Chip></>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </figure>
      </div>
      <div id="rule-evidence" aria-live="polite" className="pls-evidence">
        {sel && picked && pickedBefore && (
          <>
            <h4 className="pls-h5">{MOB_LABEL[sel.m]}・{ZONE_LABEL[sel.z]}</h4>
            <p>
              {cellText(picked)}{picked.access.value === "conditional" && `（${condsText(picked.conditions)}）`}
              {cellText(picked) !== cellText(pickedBefore) && `。現行法では${cellText(pickedBefore)}${pickedBefore.access.value === "conditional" ? `（${condsText(pickedBefore.conditions)}）` : ""}です`}。
            </p>
            <p>根拠：<Chip>{SOURCE_LABEL[picked.access.source] ?? picked.access.source}</Chip></p>
            {picked.access.evidence.length ? (
              <ul className="pls-quotes">
                {picked.access.evidence.map((e, i) => <li key={i}>「{e.quote}」（{pathJa(e.articlePath)}）</li>)}
              </ul>
            ) : (
              <p className="pls-muted">{picked.access.source === "baseline" || picked.access.source === "unspecified" ? "この値には入力した条文の根拠がないので、現行法の基準線の値を使っています。" : "引用はありません。"}</p>
            )}
            {approachText(picked) && (picked.cornerApproach?.evidence ?? []).length > 0 && (
              <ul className="pls-quotes" aria-label="交差点の手前の速さの根拠">
                {picked.cornerApproach!.evidence.map((e, i) => <li key={i}>「{e.quote}」（{pathJa(e.articlePath)}）</li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </>
  );
}
