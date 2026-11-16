// 通りの 3D 表示。CesiumJS 1.146.0（Cesium ion は使わない）＋ PLATEAU 3D Tiles（道路 LOD3 → 建物 LOD2 の順）＋ 地理院タイル。
// 「3Dで見る」を押したときだけ動的 import で読む。requestRenderMode で、再生中だけ描き直す（C2 §3-2）。
// 2026-11-11: 通りの両端の角の見通しを描く。見通しの線（建物にさえぎられずに見える所どうし）と、歩道を走る車両が止まるまでの距離の所どうしの線、
// その線をさえぎる建物を色で示す（見通しの計算は tools/city/intersections、建物 LOD2 の壁を目の高さで切った線から）。
// 2026-11-15: 見通しの計算に、目の高さに届く都市設備（frn）と植生（veg）を足した。角の場面では frn・veg の LOD3 を読み、
// さえぎった物の種類（建物・街路樹・植え込み・設備）と、その所を示す。
import { useEffect, useRef, useState } from "react";
import {
  ArcType, BoundingSphere, Cartesian2, Cartesian3, Cartographic, Color, Credit, Cesium3DTileFeature, Cesium3DTileset, Cesium3DTileStyle, Ellipsoid, Entity,
  HeadingPitchRange, HeightReference, HorizontalOrigin, ImageryLayer, JulianDate, LabelStyle, Math as CMath, Matrix4, NearFarScalar, PointPrimitiveCollection,
  PolygonHierarchy, PolylineDashMaterialProperty, Ray, UrlTemplateImageryProvider, VerticalOrigin, Viewer,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { MOBILITIES, sectionTotalWidth, type Demand, type RoadSection, type RuleSpec } from "@pls/schema";
import { MOBILITY_COLORS, VIOLATION_COLOR, ZONE_COLORS } from "../colors.ts";
import { ATTR, MOB_LABEL, num, type Mob } from "../copy.ts";
import { bandPolygon, makeTrack, toLonLat } from "../lib/geo.ts";
import { BLOCKER_LABEL, cornerViews, shortenedByStreetObjects, type CornerView } from "../lib/corners.ts";
import type { StreetEnd } from "../types.ts";
import { BLDG_LOD2, FRN_LOD3, GEOID_OFFSET_M, GSI_PALE, ROAD_HEIGHT_FALLBACK_M, TRAN_LOD3, VEG_COVER_LOD3, VEG_TREE_LOD3 } from "./plateau.ts";
import type { SightBlocker } from "@pls/schema";
import { STRIDE, type WorkerIn, type WorkerOut } from "./simWorker.ts";

const MOB_C = MOBILITIES.map((m) => Color.fromCssColorString(MOBILITY_COLORS[m]));
const VIOL = Color.fromCssColorString(VIOLATION_COLOR);
/** 色はデザインのトークンから（Cesium には実際の色の値が要るので、読み込んだ時点の値を読む） */
const tok = (name: string, fallback: string) => {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; } catch { return fallback; }
};
const EYE_M = 1.5;
const R_EARTH = 6378137;

/** 経緯度 p から、向き bearing（北から時計回り）に d [m] 進んだ点 */
function offset(p: [number, number], bearingDeg: number, d: number): [number, number] {
  const ky = (Math.PI / 180) * R_EARTH, kx = ky * Math.cos((p[1] * Math.PI) / 180);
  const b = (bearingDeg * Math.PI) / 180;
  return [p[0] + (d * Math.sin(b)) / kx, p[1] + (d * Math.cos(b)) / ky];
}
/** 2 本の通り道の向きの間（角の建物の側）の向き */
function bisector(b: [number, number]): number {
  const r = b.map((x) => (x * Math.PI) / 180);
  return (Math.atan2(Math.sin(r[0]) + Math.sin(r[1]), Math.cos(r[0]) + Math.cos(r[1])) * 180) / Math.PI;
}

/** 見通しをさえぎる建物の探索の状態（searching: 探している / found: 色を付けた / none: 見つからない・時間切れ） */
export type BlockerState = "searching" | "found" | "none";
/** さえぎる建物の探索の上限（ヘッドレスや弱い GPU で待ち続けないため。監査 opus2 推-18） */
export const BLOCKER_TIMEOUT_MS = 8000;
/** 路面の高さの測定の上限 */
const HEIGHT_TIMEOUT_MS = 6000;

/** 角の見通しの説明（3D の下に出す文）。さえぎる物に色を付けられたかで、言い方を変える */
export function cornerCaption(cv: CornerView, blocker: BlockerState = "found"): string {
  const where = cv.ahead ? "通りの先の角" : "通りの手前の角";
  const other = `（${cv.otherName ? `${cv.otherName}との角` : "名前のない道路との角"}）`;
  const what = BLOCKER_LABEL[cv.blockedBy ?? "building"];
  const sight = (cv.capped ? `${num(cv.sightM, 0)}m以上` : `${num(cv.sightM, 1)}m`)
    + (shortenedByStreetObjects(cv) ? `、${what}にさえぎられる。建物だけなら${num(cv.buildingOnlyM, 1)}m` : "");
  if (!cv.mob || cv.stopAfter == null) return `${where}${other}：見通し${sight}。改正案では、この側の歩道を走れる車両はありません。`;
  const who = MOB_LABEL[cv.mob as Mob];
  if (!cv.dangerAfter) return `${where}${other}：見通し（青い線）${sight}。改正案で歩道を走る${who}が止まるまでの距離 約${num(cv.stopAfter, 1)}m（緑の点）は、見通しの中に収まります。`;
  const head = `${where}${other}：見通し（青い線）${sight}。改正案で歩道を走る${who}が止まるまでの距離は約${num(cv.stopAfter, 1)}mです。その距離にある2つの点を結ぶ赤い点線は、`;
  if (blocker === "found") return `${head}${what}（赤）にさえぎられて見えません。`;
  if (blocker === "searching") return `${head}${what}にさえぎられて見えません（さえぎる${what}を探しています）。`;
  return `${head}${what}にさえぎられて見えません。さえぎる${what}は色分けできませんでした（見通しの値は計算済みです）。`;
}

export default function Map3D({ section, spec, demand, ends, focus = "street" }: {
  section: RoadSection; spec: RuleSpec; demand: Demand | null;
  /** 通りの両端の角（見通しと停止距離） */
  ends?: StreetEnd[];
  /** 初めに見せる所（通り全体か、通りの先の角） */
  focus?: "street" | "corner";
}) {
  const el = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("道路を読み込んでいます");
  const [err, setErr] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [blk, setBlk] = useState<Record<string, BlockerState>>({});
  const workerRef = useRef<Worker | null>(null);
  const flyRef = useRef<(target: "street" | number) => void>(() => {});
  const views = cornerViews(ends);

  useEffect(() => {
    if (!el.current) return;
    setBlk({});
    const viewer = new Viewer(el.current, {
      baseLayer: new ImageryLayer(new UrlTemplateImageryProvider({
        url: GSI_PALE, minimumLevel: 2, maximumLevel: 18,
        credit: new Credit(`<a href="${ATTR.gsiUrl}" target="_blank" rel="noopener">${ATTR.gsi}</a>`, true),
      })),
      baseLayerPicker: false, geocoder: false, timeline: false, animation: false, sceneModePicker: false,
      navigationHelpButton: false, homeButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
      requestRenderMode: true, maximumRenderTimeChange: Infinity, showRenderLoopErrors: false,
    });
    viewer.scene.globe.depthTestAgainstTerrain = false;
    viewer.scene.globe.baseColor = Color.fromCssColorString("#f2f2f2");
    if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = false;
    viewer.scene.backgroundColor = Color.fromCssColorString("#f2f2f2");
    viewer.clock.currentTime = JulianDate.fromIso8601("2026-05-15T03:00:00Z");
    viewer.clock.shouldAnimate = false;
    // 開発中だけ、撮影のスクリプトからカメラを動かせるようにする（条文の画面の角の絵を撮るため。公開版とビルドには入らない）
    if (import.meta.env.DEV) Object.assign(window, { __plsViewer: viewer, __plsFlyCorner: (i: number, opt: { dHeading?: number; pitch?: number; range?: number }) => { flyCorner(i, 0, opt); viewer.scene.requestRender(); } });
    viewer.creditDisplay.addStaticCredit(new Credit(`<a href="${ATTR.plateauUrl}" target="_blank" rel="noopener">${ATTR.plateau}</a>`, true));

    const track = makeTrack(section);
    const L = section.lengthM, W = sectionTotalWidth(section);
    let gh = ROAD_HEIGHT_FALLBACK_M; // 路面の高さ（道路 LOD3 から測れたら置き換える）
    const mid = track ? toLonLat(track, L / 2, W / 2, L) : null;
    const heading0 = track ? (() => { const a = track.pts[0], b = track.pts[track.pts.length - 1]; return Math.atan2(b.e - a.e, b.n - a.n) - Math.PI / 2; })() : 0;
    const flyStreet = (duration = 0.8) => {
      if (!mid) return;
      viewer.camera.flyToBoundingSphere(new BoundingSphere(Cartesian3.fromDegrees(mid[0], mid[1], gh), 0), {
        offset: new HeadingPitchRange(heading0, CMath.toRadians(-38), Math.max(140, L * 1.3)), duration,
      });
    };
    const cornerH = new Map<string, number>();
    /** 角へ寄る。opt は開発中の撮影用（向き・見下ろす角度・距離を変える） */
    const flyCorner = (i: number, duration = 0.8, opt?: { dHeading?: number; pitch?: number; range?: number }) => {
      const cv = views[i];
      if (!cv) return;
      const h = cornerH.get(cv.id) ?? gh;
      const reach = Math.max(cv.sightM, cv.stopAfter ?? 0, 8);
      viewer.camera.flyToBoundingSphere(new BoundingSphere(Cartesian3.fromDegrees(cv.p[0], cv.p[1], h + EYE_M), 0), {
        // 角の建物の側を、交差点の上から斜めに見下ろす（建物で視界がふさがらないよう、高めに・少し引いて）
        offset: new HeadingPitchRange(CMath.toRadians(bisector(cv.bearings) + 20 + (opt?.dHeading ?? 0)), CMath.toRadians(opt?.pitch ?? -66), opt?.range ?? Math.max(45, reach * 3.6)), duration,
      });
    };
    flyRef.current = (t) => { if (t === "street") { showLabels(false); flyStreet(); } else { showLabels(true); flyCorner(t); } viewer.scene.requestRender(); };
    flyStreet(0);

    const addBands = () => {
      if (!track) return;
      let y = 0;
      for (const z of section.zones) {
        const ring = bandPolygon(track, y, y + z.widthM, L);
        viewer.entities.add({ polygon: { hierarchy: new PolygonHierarchy(Cartesian3.fromDegreesArray(ring.flat())), material: Color.fromCssColorString(ZONE_COLORS[z.zone]).withAlpha(0.85), height: gh + 0.15, heightReference: HeightReference.NONE } });
        y += z.widthM;
      }
      for (const yy of [0, W]) {
        const pts: number[] = [];
        for (let k = 0; k <= 40; k++) { const [x1, y1] = toLonLat(track, (L * k) / 40 - (k === 40 ? 1e-6 : 0), yy, L); pts.push(x1, y1, gh + 0.25); }
        viewer.entities.add({ polyline: { positions: Cartesian3.fromDegreesArrayHeights(pts), width: 2, material: Color.fromCssColorString("#004c59"), arcType: ArcType.NONE } });
      }
    };

    // 角の見通しの線。h は交点の路面の高さ
    const SEE = Color.fromCssColorString(tok("--color-primitive-blue-900", "#0031d8"));
    const BAD = Color.fromCssColorString(tok("--pls-delta-worse", "#ce0000"));
    const OK = Color.fromCssColorString(tok("--pls-delta-better", "#197a4b"));
    const sightEntities: Entity[] = [];
    const labels: Entity[] = [];
    // 文字は白い板の上に置く。濃い赤の建物や角の点の上でも沈まないようにする（監査 final-app 推-5）
    const label = (pos: Cartesian3, text: string, color: Color, lift = -8, below = false) => { const e = viewer.entities.add({
      position: pos,
      label: {
        text, font: "bold 15px sans-serif", fillColor: color, outlineColor: Color.WHITE, outlineWidth: 3, style: LabelStyle.FILL_AND_OUTLINE,
        showBackground: true, backgroundColor: Color.WHITE.withAlpha(0.88), backgroundPadding: new Cartesian2(7, 4),
        horizontalOrigin: HorizontalOrigin.CENTER, verticalOrigin: below ? VerticalOrigin.TOP : VerticalOrigin.BOTTOM, pixelOffset: new Cartesian2(0, below ? Math.abs(lift) : -Math.abs(lift)),
        disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: new NearFarScalar(30, 1.0, 400, 0.6),
      },
    }); labels.push(e); sightEntities.push(e); };
    /** 「通り全体」では角の文字を隠す（遠くから見ると小さく、歩行者の点と重なって読めないため。角に寄ると出す） */
    const showLabels = (on: boolean) => { for (const e of labels) if (e.label) e.label.show = on as any; };
    const line = (a: [number, number], b: [number, number], h: number, color: Color | PolylineDashMaterialProperty, width: number) =>
      sightEntities.push(viewer.entities.add({ polyline: { positions: Cartesian3.fromDegreesArrayHeights([a[0], a[1], h, b[0], b[1], h]), width, material: color, arcType: ArcType.NONE } }));
    const dot = (p: [number, number], h: number, color: Color) =>
      sightEntities.push(viewer.entities.add({ position: Cartesian3.fromDegrees(p[0], p[1], h), point: { pixelSize: 11, color, outlineColor: Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY } }));
    const addSight = (cv: CornerView, h: number) => {
      const eye = h + EYE_M;
      const reach = Math.max(cv.sightM, cv.stopAfter ?? 0) + 4;
      // 2 本の通り道（歩道の真ん中。歩道のない側は車道の端）
      for (const b of cv.bearings) line(cv.p, offset(cv.p, b, reach), h + 0.3, Color.fromCssColorString("#595959").withAlpha(0.8), 2);
      // 見える所どうし（見通しの距離 d）
      const A = offset(cv.p, cv.bearings[0], cv.sightM), B = offset(cv.p, cv.bearings[1], cv.sightM);
      line(A, B, eye, SEE, 4);
      dot(A, eye, SEE); dot(B, eye, SEE);
      label(Cartesian3.fromDegrees((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, eye), `見通し ${cv.capped ? `${num(cv.sightM, 0)}m以上` : `${num(cv.sightM, 1)}m`}`, SEE, 12, true);
      // 見通しの線が最初にさえぎられた所（計算で求めた所）。建物は色で分かるので、建物以外の物（小さく見落としやすい）だけ印と名前を出す
      if (cv.blockPoint && cv.blockedBy && cv.blockedBy !== "building") {
        const col = cv.dangerAfter ? BAD : Color.fromCssColorString("#8a6d00");
        dot(cv.blockPoint, eye, col);
        label(Cartesian3.fromDegrees(cv.blockPoint[0], cv.blockPoint[1], eye), `さえぎる物：${BLOCKER_LABEL[cv.blockedBy]}${cv.blockerLabel && cv.blockedBy === "furniture" ? `（${cv.blockerLabel}）` : ""}`, col, 10);
      }
      // 止まるまでの距離 s の所どうし（改正案）
      if (cv.mob && cv.stopAfter != null) {
        const s = cv.stopAfter;
        const As = offset(cv.p, cv.bearings[0], s), Bs = offset(cv.p, cv.bearings[1], s);
        const col = cv.dangerAfter ? BAD : OK;
        if (cv.dangerAfter) line(As, Bs, eye, new PolylineDashMaterialProperty({ color: BAD, dashLength: 12 }), 4);
        dot(As, eye, Color.fromCssColorString(MOBILITY_COLORS[cv.mob])); dot(Bs, eye, Color.fromCssColorString(MOBILITY_COLORS.pedestrian));
        // 文字は 2 つの点の真ん中の上に置き、端の点（人・車両の印）に重ねない（監査 opus3 任-f）
        label(Cartesian3.fromDegrees((As[0] + Bs[0]) / 2, (As[1] + Bs[1]) / 2, eye + 0.6), `${MOB_LABEL[cv.mob as Mob]}が止まるまでの距離 ${num(s, 1)}m${cv.dangerAfter ? "（▲ 見えない）" : "（止まれる）"}`, col, 46);
      }
    };

    /** 見通しをさえぎる建物を、見通しのすぐ外の線（d + 0.5m）で探して色を付ける */
    const blockers: { id: string; prop: string; danger: boolean; kind: SightBlocker }[] = [];
    /** 種類ごとの、さえぎらない物の色（建物は白く透かし、植生は緑、設備は灰） */
    const BASE: Record<SightBlocker, string> = { building: "color('#ffffff', 0.55)", tree: "color('#6f9e63', 0.85)", planting: "color('#8fb87f', 0.85)", furniture: "color('#7a7f86', 0.9)" };
    const styleOf = (kind: SightBlocker) => new Cesium3DTileStyle({ color: { conditions: [
      ...blockers.filter((b) => b.kind === kind).map((b) => [`\${feature['${b.prop}']} === '${b.id.replace(/'/g, "\\'")}'`, b.danger ? "color('#ff3b3b', 0.9)" : "color('#e0b000', 0.9)"] as [string, string]),
      ["true", BASE[kind]],
    ] } });
    const bldgStyle = () => styleOf("building");
    /** 角の場面で読む都市設備・植生の LOD3（種類ごと） */
    const extra = new Map<SightBlocker, Cesium3DTileset>();
    async function findBlocker(cv: CornerView, h: number, excludeBase: object[], bldg: Cesium3DTileset): Promise<boolean> {
      // 計算でさえぎった種類のタイルだけに当てる（ほかの種類のタイルは除く）
      const kind: SightBlocker = cv.blockedBy ?? "building";
      const target = kind === "building" ? bldg : extra.get(kind);
      if (!target) return false;
      // 都市設備・植生は、計算でさえぎった物の gml:id が分かっているので、その地物に色を付ける（光線で探さない。細い物は当たりにくい）
      if (kind !== "building" && cv.blockerId && !cv.capped) {
        blockers.push({ id: cv.blockerId, prop: "gml_id", danger: cv.dangerAfter, kind });
        return true;
      }
      const exclude = [...excludeBase, ...[bldg, ...extra.values()].filter((t) => t !== target)];
      const pick = (viewer.scene as unknown as { pickFromRayMostDetailed?: (r: Ray, ex: object[], w?: number) => Promise<{ object?: unknown; position?: Cartesian3 } | undefined> }).pickFromRayMostDetailed;
      if (!pick) return false;
      if (cv.capped) return false; // 40m まで見通せた角には、さえぎる建物がない
      const d = cv.sightM + 0.5;
      const a = offset(cv.p, cv.bearings[0], d), b = offset(cv.p, cv.bearings[1], d);
      const A = Cartesian3.fromDegrees(a[0], a[1], h + EYE_M), B = Cartesian3.fromDegrees(b[0], b[1], h + EYE_M);
      const dir = Cartesian3.normalize(Cartesian3.subtract(B, A, new Cartesian3()), new Cartesian3());
      const len = Cartesian3.distance(A, B);
      for (const [from, v] of [[A, dir], [B, Cartesian3.negate(dir, new Cartesian3())]] as const) {
        const hit = await pick.call(viewer.scene, new Ray(from, v), exclude, 0.1).catch(() => undefined);
        if (!hit?.position || Cartesian3.distance(from, hit.position) > len) continue;
        const f = hit.object;
        if (!(f instanceof Cesium3DTileFeature)) continue;
        const prop = ["gml_id", "id", "_gml_id"].find((k) => f.getProperty(k) != null);
        if (!prop) continue;
        blockers.push({ id: String(f.getProperty(prop)), prop, danger: cv.dangerAfter, kind });
        return true;
      }
      return false;
    }

    const down = Matrix4.fromTranslation(Cartesian3.multiplyByScalar(
      Ellipsoid.WGS84.geodeticSurfaceNormal(Cartesian3.fromDegrees(139.764, 35.6815), new Cartesian3()), GEOID_OFFSET_M, new Cartesian3()));
    let live = true;
    (async () => {
      try {
        const road = await Cesium3DTileset.fromUrl(TRAN_LOD3, { maximumScreenSpaceError: 8, cullRequestsWhileMoving: true });
        if (!live || viewer.isDestroyed()) { road.destroy(); return; }
        road.modelMatrix = down;
        road.style = new Cesium3DTileStyle({ color: { conditions: [
          ["${feature['tran:function']} === '歩道部'", "color('#e9e1d2')"],
          ["${feature['tran:function']} === '車道部'", "color('#a3a8ae')"],
          ["true", "color('#cfdcc6')"],
        ] } });
        viewer.scene.primitives.add(road);
        // 路面の高さを道路 LOD3 から測る（坂の上の通りでも、帯と主体と見通しの線を路面に合わせる）
        setStatus("路面の高さを測っています");
        const spots: [number, number][] = [...(mid ? [mid] : []), ...views.map((v) => v.p)];
        // 弱い GPU やヘッドレスでは終わらないことがあるので、上限を付ける（間に合わなければ既定の高さで描く）
        const hs: (Cartographic | undefined)[] = viewer.scene.sampleHeightSupported
          ? await Promise.race([
            viewer.scene.sampleHeightMostDetailed(spots.map(([lon, lat]) => Cartographic.fromDegrees(lon, lat)), [], 0.5).catch(() => []),
            new Promise<[]>((r) => setTimeout(() => r([]), HEIGHT_TIMEOUT_MS)),
          ])
          : [];
        if (!live || viewer.isDestroyed()) return;
        const okH = (c: Cartographic | undefined) => (c && Number.isFinite(c.height) && Math.abs(c.height) < 80 ? c.height : null);
        if (mid) gh = okH(hs[0]) ?? gh;
        views.forEach((v, i) => cornerH.set(v.id, okH(hs[(mid ? 1 : 0) + i]) ?? gh));
        addBands();
        views.forEach((v) => addSight(v, cornerH.get(v.id)!));
        if (focus === "corner" && views.length) flyCorner(0, 0); else { showLabels(false); flyStreet(0); }
        setStatus("建物を読み込んでいます");
        viewer.scene.requestRender();
        // 描画が続いて手が空かないときも待ち続けないよう、上限を付ける
        await new Promise<void>((r) => (window.requestIdleCallback ? window.requestIdleCallback(() => r(), { timeout: 1000 }) : setTimeout(r, 0)));
        const bldg = await Cesium3DTileset.fromUrl(BLDG_LOD2, { maximumScreenSpaceError: 24, dynamicScreenSpaceError: true, skipLevelOfDetail: true, cullRequestsWhileMoving: true });
        if (!live || viewer.isDestroyed()) { bldg.destroy(); return; }
        bldg.modelMatrix = down;
        bldg.style = bldgStyle();
        viewer.scene.primitives.add(bldg);
        viewer.scene.requestRender();
        if (views.length) {
          // 角の場面: 都市設備・街路樹・植え込みの LOD3 も読む（読めなくても建物の表示は続ける）
          setStatus("街路樹と設備を読み込んでいます");
          for (const [kind, url] of [["tree", VEG_TREE_LOD3], ["planting", VEG_COVER_LOD3], ["furniture", FRN_LOD3]] as const) {
            const t = await Cesium3DTileset.fromUrl(url, { maximumScreenSpaceError: 16, cullRequestsWhileMoving: true }).catch(() => null);
            if (!live || viewer.isDestroyed()) { t?.destroy(); return; }
            if (!t) continue;
            t.modelMatrix = down;
            t.style = styleOf(kind);
            viewer.scene.primitives.add(t);
            extra.set(kind, t);
          }
          viewer.scene.requestRender();
          setStatus("見通しをさえぎる物を探しています");
          setBlk(Object.fromEntries(views.map((v) => [v.id, "searching" as const])));
          // 全体で BLOCKER_TIMEOUT_MS まで。見つからない・時間切れの角は「色分けできませんでした」と書く
          const deadline = Date.now() + BLOCKER_TIMEOUT_MS;
          for (const v of views) {
            let found = false;
            // 建物の細かいタイルが読み込まれる前だと当たらないことがあるので、止まりきれない角は上限まで間をおいて探し直す
            for (let tries = 0; !found; tries++) {
              const left = deadline - Date.now();
              if (left <= 0 || (tries > 0 && (!v.dangerAfter || v.capped))) break;
              if (tries > 0) { await new Promise((r) => setTimeout(r, Math.min(1000, left))); viewer.scene.requestRender(); }
              found = await Promise.race([
                findBlocker(v, cornerH.get(v.id)!, [road, ...sightEntities], bldg).catch(() => false),
                new Promise<false>((r) => setTimeout(() => r(false), Math.max(0, deadline - Date.now()))),
              ]);
              if (!live || viewer.isDestroyed()) return;
            }
            setBlk((b) => ({ ...b, [v.id]: found ? "found" : "none" }));
          }
          if (blockers.length) { bldg.style = bldgStyle(); for (const [k, t] of extra) t.style = styleOf(k); }
        }
        setStatus("");
        viewer.scene.requestRender();
      } catch {
        if (live) setBlk((b) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k] === "found" ? "found" : "none"])));
        if (live) setErr("PLATEAUの3D都市モデルを読み込めませんでした。通信の状態を確かめてください。");
      }
    })();

    // 主体（改正案の規則で動かす）
    const points = viewer.scene.primitives.add(new PointPrimitiveCollection()) as PointPrimitiveCollection;
    const scale = new NearFarScalar(80, 1.3, 1500, 0.5);
    if (demand && track) {
      const w = new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module" });
      workerRef.current = w;
      w.onmessage = (ev: MessageEvent<WorkerOut>) => {
        const m = ev.data;
        if (m.type !== "frame" || viewer.isDestroyed()) return;
        points.removeAll();
        for (let i = 0; i < m.n; i++) {
          const x = m.data[i * STRIDE], y = m.data[i * STRIDE + 1], mi = m.data[i * STRIDE + 2], v = m.data[i * STRIDE + 3];
          const [lon, lat] = toLonLat(track, x, y, L);
          points.add({ position: Cartesian3.fromDegrees(lon, lat, gh + 1), pixelSize: MOBILITIES[mi] === "car" || MOBILITIES[mi] === "av_l4" ? 12 : 8,
            color: MOB_C[mi], outlineColor: v ? VIOL : Color.WHITE, outlineWidth: v ? 3 : 1.5, scaleByDistance: scale, disableDepthTestDistance: Number.POSITIVE_INFINITY });
        }
        viewer.scene.requestRender();
      };
      w.postMessage({ type: "init", spec, section, demand, behavior: null, seed: 1 } satisfies WorkerIn);
    }
    return () => {
      live = false;
      workerRef.current?.terminate(); workerRef.current = null;
      if (!viewer.isDestroyed()) viewer.destroy();
    };
    // views は ends から作るので、ends を依存にする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, spec, demand, ends, focus]);

  useEffect(() => { workerRef.current?.postMessage({ type: playing ? "play" : "pause" } satisfies WorkerIn); }, [playing]);

  return (
    <figure className="pls-map3d">
      <div className="pls-map-toolbar" role="toolbar" aria-label="3D地図の操作">
        {views.map((v, i) => (
          <button key={v.id} type="button" className="dads-button" data-size="sm" data-type="outline" onClick={() => flyRef.current(i)}>{v.ahead ? "先の角を見る" : "手前の角を見る"}</button>
        ))}
        {views.length > 0 && <button type="button" className="dads-button" data-size="sm" data-type="outline" onClick={() => flyRef.current("street")}>通り全体</button>}
        <button type="button" className="dads-button" data-size="sm" data-type="outline" onClick={() => setPlaying(!playing)} disabled={!demand}>{playing ? "一時停止" : "再生"}</button>
        {status && <span role="status" className="pls-small">{status}</span>}
      </div>
      {err && <p className="pls-field-error" role="alert">{err}</p>}
      <div ref={el} className="pls-map3d__view" role="region" aria-label="通りの3D表示。通りの両端の角の見通しと、改正案のルールで動く歩行者と車両を示します。" />
      <figcaption className="pls-small">
        {views.length > 0 && <ul className="pls-sight-notes">{views.map((v) => <li key={v.id}>{cornerCaption(v, blk[v.id] ?? "searching")}</li>)}</ul>}
        {views.length > 0 && <span>見通しはPLATEAUの建物（LOD2）の壁と、目の高さに届く都市設備・街路樹・植え込みを、目の高さで切った線から計算した値です。都市設備と植生のモデルは区の一部（東京駅のまわりなど）にしかなく、駐車車両は入っていません。街路樹と植え込みは緑、設備は灰色で示します（PLATEAUの都市設備・植生モデルLOD3）。{Object.values(blk).includes("found") ? "色の付いた物は見通しをさえぎっている物です（止まりきれない角では赤、ほかは黄色）。" : ""}</span>}
        {demand ? "「再生」を押すと、改正案のルールで歩行者と車両が動きます。" : ""}
      </figcaption>
    </figure>
  );
}
