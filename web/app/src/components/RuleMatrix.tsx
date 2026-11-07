// 「主体 × 区画」の表。セルの色は通行の可否（可＝緑・条件つき＝琥珀・禁止＝灰の斜線）。値ごとに出どころの小さな印。
// 値を選ぶと根拠（引用を条文の中で強調）と修正欄を開く。
import { MOBILITIES, MOBILITY_LABELS, ZONES, SIGN_LABELS, type Condition, type Param, type RuleSpec } from "@pls/schema";
import { ACCESS_LABELS, DUTY_LABELS, HELMET_LABELS, MOBILITY_COLORS, POSITION_LABELS, STATUS_LABELS, ZONE_COLORS, ZONE_SHORT } from "../colors.ts";
import { ParamValue, SourceBadge } from "./common.tsx";

export function condText(c: Condition): string {
  switch (c.type) {
    case "signage": return `標識「${SIGN_LABELS[c.sign]}」`;
    case "rider_age": return `年齢 ${c.minAge ?? ""}〜${c.maxAge ?? ""}`;
    case "vehicle_mode": return c.mode === "sidewalk_6kmh" ? "6km/h モード" : "通常モード";
    case "min_width": return `${ZONE_SHORT[c.zone]}の幅 ${c.minWidthM}m 以上`;
    case "unavoidable": return "やむを得ないとき（扱わない）";
    case "other": return `${c.text}（扱わない）`;
  }
}

export function valueText(path: string, v: unknown): string {
  const k = path.split("/").filter(Boolean).pop() ?? "";
  if (v == null) return "定めなし";
  if (k === "access") return ACCESS_LABELS[String(v)] ?? String(v);
  if (k === "status") return STATUS_LABELS[String(v)] ?? String(v);
  if (k === "pedestrianDuty") return DUTY_LABELS[String(v)] ?? String(v);
  if (k === "position") return POSITION_LABELS[String(v)] ?? String(v);
  if (k === "helmet") return HELMET_LABELS[String(v)] ?? String(v);
  if (k === "speedLimitKmh" || k === "vehicleMaxSpeedKmh") return `${v}km/h`;
  if (k === "minAge") return `${v}歳以上`;
  if (k === "minLateralClearanceM") return `${v}m`;
  if (k === "slowWhenClose") { const o = v as { required: boolean; speedKmh: number | null }; return o.required ? `減速義務${o.speedKmh != null ? ` ${o.speedKmh}km/h` : ""}` : "義務なし"; }
  return String(v);
}

interface Props {
  spec: RuleSpec;
  edited: string[];
  focusPath: string | null;
  onPick: (path: string, p: Param<unknown>) => void;
}

const MobHead = ({ m }: { m: (typeof MOBILITIES)[number] }) => (
  <th className="mob" scope="row"><span className="dot" style={{ background: MOBILITY_COLORS[m] }} aria-hidden />{MOBILITY_LABELS[m].replace("電動キックボード", "キックボード")}</th>
);

export function RuleMatrix({ spec, edited, focusPath, onPick }: Props) {
  const cell = (path: string, p: Param<unknown>, opts: { label?: string; strong?: boolean } = {}) => (
    <ParamValue key={path} p={p} label={opts.label ?? valueText(path, p.value)} strong={opts.strong} edited={edited.includes(path)} active={focusPath === path} onClick={() => onPick(path, p)} />
  );
  return (
    <div className="matrix-block">
      <div className="matrix-wrap">
        <table className="matrix">
          <thead>
            <tr>
              <th className="corner">主体 ＼ 区画</th>
              {ZONES.map((z) => <th key={z} scope="col"><span className="zone-chip" style={{ background: ZONE_COLORS[z] }} aria-hidden />{ZONE_SHORT[z]}</th>)}
            </tr>
          </thead>
          <tbody>
            {MOBILITIES.map((m) => {
              const r = spec.mobilities[m];
              const base = `/mobilities/${m}`;
              return (
                <tr key={m}>
                  <MobHead m={m} />
                  {ZONES.map((z) => {
                    const zr = r.zones[z];
                    const zp = `${base}/zones/${z}`;
                    const sp = zr.speedLimitKmh;
                    return (
                      <td key={z} className={`zone-cell acc-${zr.access.value}`}>
                        {cell(`${zp}/access`, zr.access, { strong: true })}
                        {zr.access.value === "conditional" && zr.conditions.length > 0 && (
                          <div className="conds" title={zr.conditions.map(condText).join(" または ")}>{zr.conditions.map(condText).join(" または ")}</div>
                        )}
                        {zr.access.value !== "prohibited" && (
                          <>
                            {cell(`${zp}/speedLimitKmh`, sp, { label: sp.value == null ? "速度 定めなし" : `≤ ${sp.value}km/h` })}
                            {zr.pedestrianDuty.value !== "none" || zr.pedestrianDuty.source !== "baseline" ? cell(`${zp}/pedestrianDuty`, zr.pedestrianDuty, { label: `歩行者: ${valueText(`${zp}/pedestrianDuty`, zr.pedestrianDuty.value)}` }) : null}
                            {zr.position.value !== "any" ? cell(`${zp}/position`, zr.position, { label: `位置: ${valueText(`${zp}/position`, zr.position.value)}` }) : null}
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="legend-inline">
        <span><span className="sw acc-allowed" />通行可</span>
        <span><span className="sw acc-conditional" />条件つき</span>
        <span><span className="sw acc-prohibited" />禁止</span>
        <span className="sep" />
        <span>出どころ</span>
        <span><SourceBadge source="law" mini />条文</span>
        <span><SourceBadge source="interpretation" mini />解釈</span>
        <span><SourceBadge source="baseline" mini />基準線</span>
        <span><SourceBadge source="unspecified" mini />定めなし</span>
        <span><b className="edited-mark">修</b>人が修正</span>
        <span><span className="conf-low">?</span>確信度 低</span>
      </div>

      <details className="fold sub" open>
        <summary>主体の制度・年齢・車体（区画によらない値）</summary>
        <div className="matrix-wrap">
          <table className="matrix meta">
            <thead><tr><th className="corner">主体</th><th>制度上の扱い</th><th>年齢</th><th>車体の上限</th><th>ヘルメット</th></tr></thead>
            <tbody>
              {MOBILITIES.map((m) => {
                const r = spec.mobilities[m];
                const base = `/mobilities/${m}`;
                return (
                  <tr key={m}>
                    <MobHead m={m} />
                    <td>{cell(`${base}/status`, r.status)}</td>
                    <td>{cell(`${base}/minAge`, r.minAge)}</td>
                    <td>{cell(`${base}/vehicleMaxSpeedKmh`, r.vehicleMaxSpeedKmh)}</td>
                    <td>{cell(`${base}/helmet`, r.helmet)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="carpass">
          <b>車の側方通過</b>
          <span className="small muted">対象: {spec.carPassing.appliesTo.map((m) => MOBILITY_LABELS[m]).join("、") || "なし"}</span>
          <div className="row gap">
            {cell("/carPassing/minLateralClearanceM", spec.carPassing.minLateralClearanceM, { label: `側方間隔 ${valueText("/carPassing/minLateralClearanceM", spec.carPassing.minLateralClearanceM.value)}` })}
            {cell("/carPassing/slowWhenClose", spec.carPassing.slowWhenClose as Param<unknown>)}
          </div>
        </div>
      </details>
    </div>
  );
}
