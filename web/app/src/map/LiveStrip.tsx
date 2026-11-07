// 2D 横断面ライブ表示（通りの詳細の中だけで使う）。選んだ区間を真上から見た図（区画の色帯）に、Worker のシミュレーションの主体をそのまま描く。
// 上が建物側、下が道路中央（地図で区間に寄ったときの見え方と同じ向き）。右へ進むほど区間の先。
// 横（区間長）と縦（幅）は縮尺が違う（幅を見やすく広げている）。
import { useEffect, useRef, type MutableRefObject } from "react";
import { MOBILITIES, sectionTotalWidth, type RoadSection } from "@pls/schema";
import { ZONE_LABEL } from "../copy.ts";
import { MOBILITY_COLORS, VIOLATION_COLOR, ZONE_COLORS } from "../colors.ts";
import { STRIDE } from "./simWorker.ts";

export interface SimFrame { t: number; n: number; data: Float32Array; L: number; }

const PAD = { l: 124, r: 16, t: 18, b: 22 };
const MIN_ZONE_PX = 16;

/** 1 つの規則の主体を、真上から見た横断面に描く canvas（再生中は毎フレーム描き直す） */
export function LiveCanvas({ section, frameRef, label, height = 170 }: { section: RoadSection; frameRef: MutableRefObject<SimFrame | null>; label: string; height?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const cv = canvasRef.current, wrap = wrapRef.current;
      if (!cv || !wrap) return;
      const dpr = window.devicePixelRatio || 1;
      const cw = wrap.clientWidth, ch = wrap.clientHeight;
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
        cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
        cv.style.width = `${cw}px`; cv.style.height = `${ch}px`;
      }
      const g = cv.getContext("2d");
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, cw, ch);
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, cw, ch);
      g.font = "14px 'Noto Sans JP', system-ui, sans-serif";
      g.textBaseline = "middle";
      drawSection(g, section, frameRef.current, cw, ch);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [section, frameRef]);
  return (
    <div className="pls-live" ref={wrapRef} style={{ height }}>
      <canvas ref={canvasRef} role="img" aria-label={`${label}：${section.name}を真上から見た横断面に、歩行者と車両の位置を描いた図`} />
    </div>
  );
}

function drawSection(g: CanvasRenderingContext2D, s: RoadSection, f: SimFrame | null, cw: number, ch: number) {
  const W = sectionTotalWidth(s);
  const L = s.lengthM;
  const x0 = PAD.l, x1 = cw - PAD.r, y0 = PAD.t, y1 = ch - PAD.b;
  const plotW = Math.max(10, x1 - x0), plotH = Math.max(10, y1 - y0);
  // 区画ごとの高さ（幅に比例。ただし細い区画も見えるよう最小値を設ける）
  const raw = s.zones.map((z) => Math.max(MIN_ZONE_PX, (z.widthM / W) * plotH));
  const k = plotH / raw.reduce((a, b) => a + b, 0);
  const hs = raw.map((h) => h * k);
  const tops: number[] = [];
  let acc = y0;
  for (const h of hs) { tops.push(acc); acc += h; }
  const bounds: number[] = [];
  let ym = 0;
  for (const z of s.zones) { bounds.push(ym); ym += z.widthM; }
  const yToPx = (y: number) => {
    let i = s.zones.length - 1;
    while (i > 0 && y < bounds[i]) i--;
    const z = s.zones[i];
    const fr = Math.min(1, Math.max(0, (y - bounds[i]) / z.widthM));
    return tops[i] + fr * hs[i];
  };
  const sx = plotW / L;
  const xToPx = (x: number) => x0 + ((((x % L) + L) % L) * sx);

  // 建物側
  g.fillStyle = "#c9ced4";
  g.fillRect(x0, y0 - 6, plotW, 6);
  g.fillStyle = "#5F6875";
  g.fillText("建物側", 8, y0 - 4);
  // 区画
  s.zones.forEach((z, i) => {
    g.fillStyle = ZONE_COLORS[z.zone];
    g.fillRect(x0, tops[i], plotW, hs[i]);
    if (i > 0) { g.strokeStyle = "#ffffff"; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, tops[i]); g.lineTo(x1, tops[i]); g.stroke(); }
    // 左の見出し
    g.fillStyle = "#1C232B";
    const label = ZONE_LABEL[z.zone].replace("歩道上の自転車通行部分", "自転車通行部分");
    g.font = "600 14px 'Noto Sans JP', system-ui, sans-serif";
    g.fillText(label, 8, tops[i] + hs[i] / 2 - (hs[i] > 30 ? 7 : 0));
    if (hs[i] > 30) { g.font = "14px 'Noto Sans JP', system-ui, sans-serif"; g.fillStyle = "#5F6875"; g.fillText(`${z.widthM.toFixed(1)}m`, 8, tops[i] + hs[i] / 2 + 9); }
    g.font = "14px 'Noto Sans JP', system-ui, sans-serif";
    // 車線の破線
    if (z.zone === "roadway" && s.lanes > 1) {
      g.strokeStyle = "rgba(255,255,255,.85)"; g.lineWidth = 1.5; g.setLineDash([10, 8]);
      for (let l = 1; l < s.lanes; l++) { const yy = tops[i] + (hs[i] * l) / s.lanes; g.beginPath(); g.moveTo(x0, yy); g.lineTo(x1, yy); g.stroke(); }
      g.setLineDash([]);
    }
  });
  // 道路中央
  g.strokeStyle = "#F2C200"; g.lineWidth = 2; g.beginPath(); g.moveTo(x0, y1); g.lineTo(x1, y1); g.stroke();
  g.fillStyle = "#5F6875";
  g.fillText("道路中央", 8, y1 + 9);
  // 縮尺
  const step = L > 160 ? 50 : L > 60 ? 20 : 10;
  g.fillStyle = "#5F6875"; g.strokeStyle = "#8a929c"; g.lineWidth = 1;
  g.textAlign = "center";
  for (let m = 0; m <= L + 1e-6; m += step) {
    const px = x0 + m * sx;
    g.beginPath(); g.moveTo(px, y1 + 1); g.lineTo(px, y1 + 5); g.stroke();
    if (px > x0 + 12 && px < x1 - 30) g.fillText(`${m}`, px, y1 + 12);
  }
  g.textAlign = "right";
  g.fillText(`${L.toFixed(0)}m →`, x1, y1 + 12);
  g.textAlign = "left";

  if (!f) {
    g.fillStyle = "rgba(28,35,43,.75)";
    g.fillText("「再生」を押すと、歩行者と車両が動きます。", x0 + 12, y0 + 14);
    return;
  }
  // 主体（違反は最後に重ねる）
  const order: number[] = [];
  for (let i = 0; i < f.n; i++) if (!f.data[i * STRIDE + 3]) order.push(i);
  for (let i = 0; i < f.n; i++) if (f.data[i * STRIDE + 3]) order.push(i);
  const pxPerMy = plotH / W;
  for (const i of order) {
    const x = f.data[i * STRIDE], y = f.data[i * STRIDE + 1], mi = f.data[i * STRIDE + 2], v = f.data[i * STRIDE + 3];
    const mob = MOBILITIES[mi];
    const px = xToPx(x), py = yToPx(y);
    g.fillStyle = MOBILITY_COLORS[mob];
    g.strokeStyle = v ? VIOLATION_COLOR : "#ffffff";
    g.lineWidth = v ? 2.5 : 1.2;
    g.beginPath();
    if (mob === "car" || mob === "av_l4") {
      const w = Math.max(10, 4.5 * sx), h = Math.max(7, Math.min(16, 1.7 * pxPerMy));
      roundRect(g, px - w / 2, py - h / 2, w, h, 2);
    } else if (mob === "delivery_robot") {
      const r = 4.5;
      g.rect(px - r, py - r, r * 2, r * 2);
    } else {
      const r = mob === "pedestrian" ? 3.6 : 4.4;
      g.arc(px, py, r, 0, Math.PI * 2);
    }
    g.fill();
    g.stroke();
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
