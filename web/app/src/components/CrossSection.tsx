// 横断面図（SVG）。建物側（左）から道路中央（右）へ区画を並べる。
import { SIGN_LABELS, ZONE_LABELS, sectionTotalWidth, type RoadSection } from "@pls/schema";
import { ZONE_COLORS } from "../colors.ts";

export function CrossSectionSvg({ section, height = 150 }: { section: RoadSection; height?: number }) {
  const W = sectionTotalWidth(section);
  const vw = 400, pad = 16, scale = (vw - pad * 2) / W;
  let x = pad;
  const rw = section.zones.find((z) => z.zone === "roadway");
  return (
    <svg viewBox={`0 0 ${vw} ${height}`} className="xsec" role="img" aria-label="横断面図">
      <rect x={0} y={20} width={pad} height={70} fill="#d9d4cc" />
      <text x={2} y={14} fontSize={12} fill="#666">建物側</text>
      <text x={vw - 54} y={14} fontSize={12} fill="#666">道路中央</text>
      {section.zones.map((z, i) => {
        const w = z.widthM * scale;
        const g = (
          <g key={i}>
            <rect x={x} y={30} width={w} height={50} fill={ZONE_COLORS[z.zone]} stroke="#fff" strokeWidth={1.5} />
            {z.zone === "roadway" && Array.from({ length: section.lanes - 1 }, (_, k) => (
              <line key={k} x1={x + (w * (k + 1)) / section.lanes} x2={x + (w * (k + 1)) / section.lanes} y1={32} y2={78} stroke="#fff" strokeDasharray="6 5" strokeWidth={1.5} />
            ))}
            <text x={x + w / 2} y={60} fontSize={13} fontWeight={700} textAnchor="middle" fill={z.zone === "roadway" ? "#fff" : "#222"}>{z.widthM.toFixed(2)}m</text>
            <text x={x + w / 2} y={96} fontSize={12} textAnchor="middle" fill="#444">{ZONE_LABELS[z.zone].replace("歩道上の自転車通行部分", "自転車通行部分")}</text>
          </g>
        );
        x += w;
        return g;
      })}
      <line x1={pad} x2={vw - pad} y1={110} y2={110} stroke="#888" />
      <text x={vw / 2} y={124} fontSize={12} textAnchor="middle" fill="#555">全幅 {W.toFixed(2)}m（片側）{rw ? `・車線 ${section.lanes}・規制速度 ${section.speedLimitKmh}km/h` : ""}</text>
      <text x={pad} y={142} fontSize={12} fill="#555">標識: {section.signs.length ? section.signs.map((s) => SIGN_LABELS[s]).join("、") : "なし"}</text>
    </svg>
  );
}
