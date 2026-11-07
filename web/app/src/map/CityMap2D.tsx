// まとめの 2D 地図（Leaflet 1.9.4 ＋ 地理院の淡色地図 ＋ canvas）。区内の道路を、簡易危険度の変化で色分けする。
// この塊は まとめを開いたときだけ読む（React.lazy）。Cesium は使わない。
import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { getCityLinks } from "../api.ts";
import { ATTR, num } from "../copy.ts";
import type { CityLink, CityRow } from "../types.ts";

/** 色はデザインのトークンから取る（canvas と Leaflet には実際の色の値が要るので、読み込んだ時点の値を読む。監査 v4 軽12） */
const tok = (name: string, fallback: string) => {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; } catch { return fallback; }
};
export const MAP_STYLE = {
  up: { color: tok("--pls-delta-worse", "#ce0000"), weight: 5, dashArray: undefined as string | undefined, label: "簡易危険度が上がる" },
  down: { color: tok("--pls-delta-better", "#197a4b"), weight: 5, dashArray: "6 4", label: "簡易危険度が下がる" },
  rule: { color: tok("--color-semantic-warning-yellow-1", "#b78f00"), weight: 3.5, dashArray: "2 4", label: "ルールだけ変わる" },
  same: { color: tok("--color-neutral-solid-gray-420", "#949494"), weight: 1.6, dashArray: undefined, label: "変わらない" },
  out: { color: tok("--color-neutral-solid-gray-200", "#cccccc"), weight: 1, dashArray: undefined, label: "対象外（歩道なし）" },
};
type Kind = keyof typeof MAP_STYLE;
const kindOf = (r: CityRow | undefined): Kind => {
  if (!r) return "out";
  const d = r.r - r.b;
  if (d > 0.02) return "up";
  if (d < -0.02) return "down";
  return r.changed ? "rule" : "same";
};

export function popupText(l: CityLink | undefined, r: CityRow | undefined): string {
  const name = l?.name ?? "名前のない道路";
  if (!r) return `<strong>${esc(name)}</strong><br>歩道がないため、試算の対象外です。`;
  const d = r.r - r.b;
  const move = d > 0.02 ? "上がります" : d < -0.02 ? "下がります" : "ほとんど変わりません";
  return `<strong>${esc(name)}</strong><br>簡易危険度：${num(r.b, 2)}から${num(r.r, 2)}に${move}。<br>通行ルール：${r.changed ? "変わります" : "変わりません"}。<br>歩道の幅：${num(r.w, 1)}m（狭い側。植樹帯を含みます）<br>歩行者：${num(r.ped)}人/時（建物から見積もった値）`;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** 印刷用の静止画（背景の地図なし。道路の線だけを同じ色で描く。Leaflet の枠は印刷で崩れやすいため） */
function drawPrint(cv: HTMLCanvasElement, links: CityLink[], rows: CityRow[], top: { linkId: string }[]) {
  const W = 1600, H = 1000;
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  if (!g) return;
  const byId = new Map(rows.map((r) => [r.id, r]));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const l of links) if (!l.elevated) for (const [x, y] of l.centerline) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const kx = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
  const sc = Math.min((W - 40) / ((x1 - x0) * kx), (H - 40) / (y1 - y0));
  const ox = (W - (x1 - x0) * kx * sc) / 2, oy = (H - (y1 - y0) * sc) / 2;
  const P = (x: number, y: number): [number, number] => [ox + (x - x0) * kx * sc, H - oy - (y - y0) * sc];
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  g.lineCap = "butt";
  for (const k of ["out", "same", "rule", "down", "up"] as Kind[]) {
    const st = MAP_STYLE[k];
    g.strokeStyle = st.color; g.lineWidth = st.weight * 1.1; g.setLineDash(st.dashArray ? st.dashArray.split(" ").map(Number) : []);
    for (const l of links) {
      if (l.elevated || l.centerline.length < 2 || kindOf(byId.get(l.id)) !== k) continue;
      g.beginPath();
      l.centerline.forEach(([x, y], i) => { const [px, py] = P(x, y); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
      g.stroke();
    }
  }
  g.setLineDash([]);
  top.forEach((t, i) => {
    const l = links.find((x) => x.id === t.linkId); if (!l) return;
    const [px, py] = P(...l.centerline[Math.floor(l.centerline.length / 2)]);
    g.fillStyle = "#1a1a1a"; g.strokeStyle = "#fff"; g.lineWidth = 3;
    g.beginPath(); g.arc(px, py, 16, 0, Math.PI * 2); g.fill(); g.stroke();
    g.fillStyle = "#fff"; g.font = "bold 18px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(i + 1), px, py + 1);
  });
}

export default function CityMap2D({ rows, top, selected, onSelect }: {
  rows: CityRow[]; top: { linkId: string; name: string | null }[]; selected: string | null; onSelect: (id: string) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const printRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const lineRef = useRef(new Map<string, L.Polyline>());
  const [links, setLinks] = useState<CityLink[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const onSelectRef = useRef(onSelect); onSelectRef.current = onSelect;

  useEffect(() => { getCityLinks().then(setLinks).catch(() => setErr("千代田区の道路データを読み込めませんでした。")); }, []);

  useEffect(() => {
    if (!el.current || !links) return;
    const map = L.map(el.current, { preferCanvas: true, zoomSnap: 0.25, scrollWheelZoom: false, attributionControl: true });
    mapRef.current = map;
    map.attributionControl.setPrefix(false);
    L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
      maxZoom: 18, minZoom: 5, crossOrigin: true,
      attribution: `<a href="${ATTR.gsiUrl}" target="_blank" rel="noopener">${ATTR.gsi}</a>｜<a href="${ATTR.plateauUrl}" target="_blank" rel="noopener">PLATEAU</a>`,
    }).addTo(map);
    const renderer = L.canvas({ tolerance: 6 });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const linkById = new Map(links.map((l) => [l.id, l]));
    const groups: Record<Kind, CityLink[]> = { out: [], same: [], rule: [], down: [], up: [] };
    for (const l of links) if (!l.elevated && l.centerline.length >= 2) groups[kindOf(byId.get(l.id))].push(l);
    const bounds = L.latLngBounds([]);
    // 変わらない道路を先に、上がる道路を最後に描く（重なったとき目立つ方を上に）
    for (const k of ["out", "same", "rule", "down", "up"] as Kind[]) {
      const st = MAP_STYLE[k];
      for (const l of groups[k]) {
        const ll = l.centerline.map(([x, y]) => L.latLng(y, x));
        ll.forEach((p) => bounds.extend(p));
        const pl = L.polyline(ll, { renderer, color: st.color, weight: st.weight, dashArray: st.dashArray, opacity: 0.95, lineCap: "butt" });
        pl.on("click", () => { onSelectRef.current(l.id); });
        pl.bindPopup(() => popupText(linkById.get(l.id), byId.get(l.id)));
        pl.addTo(map);
        lineRef.current.set(l.id, pl);
      }
    }
    // 影響の大きい通りの印（番号）
    top.forEach((t, i) => {
      const l = linkById.get(t.linkId);
      if (!l) return;
      const c = l.centerline[Math.floor(l.centerline.length / 2)];
      L.marker([c[1], c[0]], {
        icon: L.divIcon({ className: "pls-map-pin", html: `<span>${i + 1}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
        title: `${i + 1} ${t.name ?? "名前のない道路"}`, alt: `${i + 1} ${t.name ?? "名前のない道路"}`, keyboard: true,
      }).on("click", () => onSelectRef.current(t.linkId)).addTo(map);
    });
    map.fitBounds(bounds, { padding: [8, 8] });
    (map as unknown as { _plsHome: L.LatLngBounds })._plsHome = bounds;
    if (printRef.current) drawPrint(printRef.current, links, rows, top);
    return () => { map.remove(); mapRef.current = null; lineRef.current.clear(); };
  }, [links, rows, top]);

  useEffect(() => {
    const map = mapRef.current, pl = selected ? lineRef.current.get(selected) : null;
    if (!map || !pl) return;
    map.fitBounds(pl.getBounds(), { maxZoom: 15, padding: [80, 80] }); // 通りの周りの街並みも見えるよう、寄りすぎない
    pl.openPopup(pl.getCenter());
  }, [selected, links]);

  const home = () => { const m = mapRef.current; const b = (m as unknown as { _plsHome?: L.LatLngBounds })?._plsHome; if (m && b) { m.closePopup(); m.fitBounds(b, { padding: [8, 8] }); } };

  return (
    <div className="pls-map2d">
      <div className="pls-map-toolbar" role="toolbar" aria-label="地図の操作">
        <button type="button" className="dads-button" data-size="sm" data-type="outline" onClick={home}>区全体を表示</button>
      </div>
      {err ? <p className="pls-map-err" role="alert">{err}</p> : (
        <div ref={el} className="pls-map2d__map" role="region" aria-label="千代田区の道路の地図。道路を押すと、その区間の値が表示されます。">
          {!links && <p className="pls-map-loading">読み込んでいます</p>}
        </div>
      )}
      <canvas ref={printRef} className="pls-map-print" aria-hidden="true" />
      <ul className="pls-legend" aria-label="凡例">
        {(Object.keys(MAP_STYLE) as Kind[]).reverse().map((k) => {
          const s = MAP_STYLE[k];
          return (
            <li key={k}>
              <svg width="28" height="10" aria-hidden="true"><line x1="0" y1="5" x2="28" y2="5" stroke={s.color} strokeWidth={Math.min(6, s.weight)} strokeDasharray={s.dashArray} /></svg>
              {s.label}
            </li>
          );
        })}
        <li><span className="pls-map-pin pls-map-pin--legend" aria-hidden="true"><span>1</span></span>影響の大きい通り</li>
      </ul>
    </div>
  );
}
