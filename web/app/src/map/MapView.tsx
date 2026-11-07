// 左側の 3D 地図。CesiumJS 1.146.0（Cesium ion は使わない）＋ PLATEAU 3D Tiles ＋ 地理院タイル（淡色）。
// 区間の中心線をクリックで選び、選んだ区間でシミュレーションの主体を動かす（Web Worker）。
// 地図の下端には同じ主体を真上から見た 2D 横断面（LiveStrip）を出す。Worker の主体は両方で共有する。
//
// Viewer の生成と破棄: Viewer は state（ctx）に持ち、使う effect はすべて ctx に依存させる。
// HMR・StrictMode で作り直されても、破棄済みの Viewer を触らないよう isDestroyed() で確かめる。
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArcType, BoundingSphere, Cartesian2, Cartesian3, Color, Credit, Cesium3DTileset, Cesium3DTileStyle,
  Entity, HeadingPitchRange, ImageryLayer, Math as CMath, Matrix4, NearFarScalar, PerspectiveFrustum, PointPrimitive, PointPrimitiveCollection, PolygonHierarchy,
  ScreenSpaceEventHandler, ScreenSpaceEventType, UrlTemplateImageryProvider, Viewer, defined, Ellipsoid, JulianDate, Cartographic, HeightReference,
  ColorGeometryInstanceAttribute, GeometryInstance, PolylineColorAppearance, PolylineGeometry, Primitive,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { MOBILITIES, MOBILITY_LABELS, sectionTotalWidth, type RoadSection, type RuleSpec, type Zone } from "@pls/schema";
import { CITY_COLORS, MOBILITY_COLORS, MOBILITY_SHORT, MOBILITY_SIZE, VIOLATION_COLOR, ZONE_COLORS, ZONE_SHORT } from "../colors.ts";
import type { CityScreenLink } from "../api.ts";
import { getCityIndex, riskDelta, SIDEWALK_MOBS, type CityIndex } from "../lib/city.ts";
import type { CityAccessMob, CityView } from "../store.ts";
import { bandPolygon, makeTrack, toLonLat, type Track } from "../lib/geo.ts";
import { scenarioSection, useApp, useSection } from "../store.ts";
import {
  AGENT_LIFT_M, ROAD_HEIGHT_FALLBACK_M, ATTRIBUTION_GSI, ATTRIBUTION_GSI_URL, ATTRIBUTION_PLATEAU, ATTRIBUTION_PLATEAU_URL, BLDG_LOD2, GEOID_OFFSET_M, GSI_PALE, HOME_VIEW, TRAN_LOD3,
} from "./plateau.ts";
import { LiveStrip, type SimFrame } from "./LiveStrip.tsx";
import { STRIDE, type WorkerIn, type WorkerOut } from "./simWorker.ts";

const SPEEDS = [0.5, 1, 2, 4, 8];
const MOB_CESIUM = MOBILITIES.map((m) => Color.fromCssColorString(MOBILITY_COLORS[m]));
const VIOL = Color.fromCssColorString(VIOLATION_COLOR);
const WHITE = Color.WHITE.withAlpha(0.95);
/** 近く（80m）で 1.3 倍、遠く（1500m）で 0.5 倍 */
const POINT_SCALE = new NearFarScalar(80, 1.3, 1500, 0.5);
const PITCH_DEG = -60;

interface Ctx { viewer: Viewer; points: PointPrimitiveCollection; }
const alive = (c: Ctx | null): c is Ctx => !!c && !c.viewer.isDestroyed();

function flyHome(viewer: Viewer, duration = 0) {
  if (viewer.isDestroyed()) return;
  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(HOME_VIEW.lon, HOME_VIEW.lat, HOME_VIEW.height),
    orientation: { heading: CMath.toRadians(HOME_VIEW.headingDeg), pitch: CMath.toRadians(HOME_VIEW.pitchDeg), roll: 0 },
    duration,
  });
}

/** 区間がほぼ画面いっぱいになる距離で、真上寄り（ピッチ −60°）に、建物側を奥にして見る */
function flyToSection(viewer: Viewer, s: RoadSection, groundH: number, duration = 1.2) {
  if (viewer.isDestroyed()) return;
  const track = makeTrack(s);
  if (!track) return;
  const L = s.lengthM, W = sectionTotalWidth(s);
  const [lon, lat] = toLonLat(track, L / 2, W / 2, L);
  const a = track.pts[0], b = track.pts[track.pts.length - 1];
  const bearing = Math.atan2(b.e - a.e, b.n - a.n); // 北から時計回り
  const heading = bearing - Math.PI / 2; // 進行方向の左（建物側）を向く → 画面の右が区間の進む向き
  const fr = viewer.camera.frustum as PerspectiveFrustum;
  const fov = fr.fov ?? CMath.toRadians(60);
  const aspect = fr.aspectRatio ?? viewer.canvas.clientWidth / Math.max(1, viewer.canvas.clientHeight);
  const hfov = aspect >= 1 ? fov : 2 * Math.atan(Math.tan(fov / 2) * aspect);
  const range = Math.max(60, (L * 0.58) / Math.tan(hfov / 2));
  const center = Cartesian3.fromDegrees(lon, lat, groundH + AGENT_LIFT_M);
  viewer.camera.flyToBoundingSphere(new BoundingSphere(center, 0), {
    offset: new HeadingPitchRange(heading, CMath.toRadians(PITCH_DEG), range), duration,
  });
}

/** ⑤ 都市: 区間 1 本の色と太さ（px） */
function cityStyle(s: CityScreenLink | undefined, b: CityScreenLink | undefined, hasRun: boolean, view: CityView, mob: CityAccessMob): { c: string; w: number } {
  if (!hasRun) return { c: CITY_COLORS.same, w: 2 };
  if (!s) return { c: CITY_COLORS.outside, w: 1.5 };
  if (view === "access") {
    const now = s[mob], was = b ? b[mob] : now;
    if (now && !was) return { c: CITY_COLORS.newAllowed, w: 4 };
    if (now) return { c: CITY_COLORS.allowed, w: 3 };
    if (was) return { c: CITY_COLORS.lost, w: 4 };
    return { c: CITY_COLORS.notAllowed, w: 2 };
  }
  const d = riskDelta(s), a = Math.abs(d), [e0, e1, e2] = CITY_COLORS.steps;
  if (a > e0) {
    const k = a > e2 ? 2 : a > e1 ? 1 : 0;
    return { c: (d > 0 ? CITY_COLORS.up : CITY_COLORS.down)[k], w: 3 + k };
  }
  return s.changed.length ? { c: CITY_COLORS.accessOnly, w: 2 } : { c: CITY_COLORS.same, w: 2 };
}

/** 区全体（地上の道路）が入る高さで、南から斜めに見る */
function flyCity(viewer: Viewer, idx: CityIndex, duration = 1.2) {
  if (viewer.isDestroyed()) return;
  const pts: Cartesian3[] = [];
  for (const l of idx.links) if (!l.elevated) pts.push(Cartesian3.fromDegrees(l.centerline[0][0], l.centerline[0][1], 0));
  if (!pts.length) return;
  const bs = BoundingSphere.fromPoints(pts);
  viewer.camera.flyToBoundingSphere(bs, { offset: new HeadingPitchRange(0, CMath.toRadians(-58), bs.radius * 2.05), duration });
}

function flyLink(viewer: Viewer, cl: [number, number][], lengthM: number) {
  if (viewer.isDestroyed()) return;
  const bs = BoundingSphere.fromPoints(cl.map(([lon, lat]) => Cartesian3.fromDegrees(lon, lat, ROAD_HEIGHT_FALLBACK_M)));
  viewer.camera.flyToBoundingSphere(bs, { offset: new HeadingPitchRange(0, CMath.toRadians(-55), Math.max(480, lengthM * 4)), duration: 1.2 });
}

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const ctxRef = useRef<Ctx | null>(null);
  ctxRef.current = ctx;
  const bldgRef = useRef<Cesium3DTileset | null>(null);
  const sectionEntities = useRef<Entity[]>([]);
  const bandEntities = useRef<Entity[]>([]);
  const workerRef = useRef<Worker | null>(null);
  const trackRef = useRef<{ track: Track; L: number } | null>(null);
  const frameRef = useRef<SimFrame | null>(null);
  const ghRef = useRef(ROAD_HEIGHT_FALLBACK_M);
  const [mapError, setMapError] = useState<string | null>(null);
  const [tilesError, setTilesError] = useState<string | null>(null);
  const [simInfo, setSimInfo] = useState<{ t: number; n: number; viol: number; counts: number[] } | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [simWarnings, setSimWarnings] = useState<string[]>([]);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [seed, setSeed] = useState(1);
  const [translucent, setTranslucent] = useState(true);
  const [legendOpen, setLegendOpen] = useState(true);
  const [stripOpen, setStripOpen] = useState(true);
  const [rebuild, setRebuild] = useState(0);
  /** 区間の路面の高さ（楕円体高 [m]）。PLATEAU の道路タイルから測る。測れるまでは仮の値 */
  const [groundH, setGroundH] = useState<number | null>(null);
  const [tilesReady, setTilesReady] = useState(false);
  const gh = groundH ?? ROAD_HEIGHT_FALLBACK_M;
  ghRef.current = gh;

  const sections = useApp((s) => s.sections);
  const sectionId = useApp((s) => s.sectionId);
  const section = useSection();
  const scenarios = useApp((s) => s.scenarios);
  const mapScenarioId = useApp((s) => s.mapScenarioId);
  const baseline = useApp((s) => s.baseline);
  const defaults = useApp((s) => s.defaults);
  const set = useApp((s) => s.set);
  const tab = useApp((s) => s.tab);
  const city = useApp((s) => s.city);
  const cityView = useApp((s) => s.cityView);
  const cityAccessMob = useApp((s) => s.cityAccessMob);
  const citySel = useApp((s) => s.citySel);
  const cityFly = useApp((s) => s.cityFly);
  const sectionDemand = useApp((s) => s.sectionDemand);
  const cityOn = tab === "city";
  const [cityIdx, setCityIdx] = useState<CityIndex | null>(null);
  const [cityErr, setCityErr] = useState<string | null>(null);
  const cityPrim = useRef<Primitive | null>(null);
  const citySelEnt = useRef<Entity | null>(null);

  const scenario = scenarios.find((s) => s.id === mapScenarioId) ?? null;
  const spec: RuleSpec | null = scenario?.spec ?? baseline?.spec ?? null;
  const simSection = useMemo(() => (scenario ? scenarioSection(useApp.getState(), scenario) : section), [scenario, section]);

  // ---- Viewer を作る（rebuild で作り直せる） ----
  useEffect(() => {
    if (!el.current) return;
    let viewer: Viewer;
    try {
      viewer = new Viewer(el.current, {
        baseLayer: new ImageryLayer(new UrlTemplateImageryProvider({
          url: GSI_PALE, minimumLevel: 2, maximumLevel: 18, // 淡色地図はズーム 2 から
          credit: new Credit(`<a href="${ATTRIBUTION_GSI_URL}" target="_blank" rel="noopener">${ATTRIBUTION_GSI}</a>`, true),
        })),
        baseLayerPicker: false, geocoder: false, timeline: false, animation: false, sceneModePicker: false,
        navigationHelpButton: false, homeButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
        requestRenderMode: false, showRenderLoopErrors: false,
      });
    } catch (e) {
      setMapError(`3D 地図を作れなかった（WebGL が使えない可能性）: ${(e as Error).message}`);
      return;
    }
    setMapError(null);
    viewer.scene.globe.depthTestAgainstTerrain = false;
    viewer.scene.globe.baseColor = Color.fromCssColorString("#f3f3f1");
    if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = false;
    viewer.scene.backgroundColor = Color.fromCssColorString("#eef1f4");
    // 日本時間の正午に固定して、建物が夜の暗さで描かれないようにする
    viewer.clock.currentTime = JulianDate.fromIso8601("2026-05-15T03:00:00Z");
    viewer.clock.shouldAnimate = false;
    if (import.meta.env.DEV) (window as unknown as { __viewer: Viewer }).__viewer = viewer;
    flyHome(viewer, 0);
    const offRenderError = viewer.scene.renderError.addEventListener((_s: unknown, err: unknown) => {
      setMapError(`3D 地図の描画が止まった: ${String((err as Error)?.message ?? err)}`);
    });

    const down = Matrix4.fromTranslation(Cartesian3.multiplyByScalar(
      Ellipsoid.WGS84.geodeticSurfaceNormal(Cartesian3.fromDegrees(139.764, 35.6815), new Cartesian3()), GEOID_OFFSET_M, new Cartesian3()));
    const credit = new Credit(`<a href="${ATTRIBUTION_PLATEAU_URL}" target="_blank" rel="noopener">${ATTRIBUTION_PLATEAU}</a>`, true);
    viewer.creditDisplay.addStaticCredit(credit);
    let live = true;
    (async () => {
      try {
        const road = await Cesium3DTileset.fromUrl(TRAN_LOD3, { maximumScreenSpaceError: 8 });
        if (!live || viewer.isDestroyed()) { road.destroy(); return; }
        road.modelMatrix = down;
        road.style = new Cesium3DTileStyle({
          color: {
            conditions: [
              ["${feature['tran:function']} === '歩道部'", "color('#e9e1d2')"],
              ["${feature['tran:function']} === '車道部'", "color('#a3a8ae')"],
              ["${feature['tran:function']} === '車道交差部'", "color('#b8bcc1')"],
              ["true", "color('#cfdcc6')"],
            ],
          },
        });
        viewer.scene.primitives.add(road);
        const bldg = await Cesium3DTileset.fromUrl(BLDG_LOD2, { maximumScreenSpaceError: 16 });
        if (!live || viewer.isDestroyed()) { bldg.destroy(); return; }
        bldg.modelMatrix = down;
        viewer.scene.primitives.add(bldg);
        bldgRef.current = bldg;
        setTilesReady(true);
      } catch (e) {
        if (live) setTilesError(`PLATEAU の 3D Tiles を読めなかった: ${(e as Error).message}`);
      }
    })();

    const points = viewer.scene.primitives.add(new PointPrimitiveCollection()) as PointPrimitiveCollection;

    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((ev: { position: Cartesian2 }) => {
      if (viewer.isDestroyed()) return;
      const picked = viewer.scene.pick(ev.position, 9, 9);
      if (defined(picked) && typeof picked.id === "string" && picked.id.startsWith("city:")) {
        useApp.getState().set({ citySel: picked.id.slice(5) });
        return;
      }
      const id = defined(picked) && picked.id instanceof Entity ? (picked.id.properties?.sectionId?.getValue() as string | undefined) : undefined;
      if (id) useApp.getState().set({ sectionId: id });
    }, ScreenSpaceEventType.LEFT_CLICK);

    const c: Ctx = { viewer, points };
    setCtx(c);

    return () => {
      live = false;
      setCtx(null);
      setTilesReady(false);
      bldgRef.current = null;
      sectionEntities.current = [];
      bandEntities.current = [];
      cityPrim.current = null;
      citySelEnt.current = null;
      offRenderError();
      if (!handler.isDestroyed()) handler.destroy();
      if (!viewer.isDestroyed()) viewer.destroy();
    };
  }, [rebuild]);

  // ---- 建物を半透明にする ----
  useEffect(() => {
    const b = bldgRef.current;
    if (!alive(ctx) || !b || b.isDestroyed()) return;
    b.style = new Cesium3DTileStyle({ color: translucent ? "color('#ffffff', 0.38)" : "color('#ffffff', 0.94)" });
  }, [ctx, tilesReady, translucent]);

  // ---- 区間の中心線 ----
  useEffect(() => {
    if (!alive(ctx)) return;
    const { viewer } = ctx;
    for (const e of sectionEntities.current) viewer.entities.remove(e);
    sectionEntities.current = [];
    for (const s of sections) {
      if (!s.centerline || s.centerline.length < 2) continue;
      if (cityOn) continue; // ⑤ 都市では区内の道路の色分けを主役にする
      const sel = s.id === sectionId;
      sectionEntities.current.push(viewer.entities.add({
        name: s.name,
        properties: { sectionId: s.id },
        polyline: {
          positions: Cartesian3.fromDegreesArrayHeights(s.centerline.flatMap(([lon, lat]) => [lon, lat, gh + 0.6])),
          width: sel ? 3 : 8,
          material: Color.fromCssColorString(sel ? "#123A68" : "#1B4F8A").withAlpha(sel ? 0.9 : 0.75),
          depthFailMaterial: Color.fromCssColorString("#1B4F8A").withAlpha(0.4),
          arcType: ArcType.NONE,
        },
      }));
    }
  }, [ctx, sections, sectionId, gh, cityOn]);

  // 区間を選んだら寄る
  useEffect(() => {
    if (!alive(ctx) || !simSection) return;
    flyToSection(ctx.viewer, simSection, ghRef.current);
    // 区間が変わったときだけ寄る（路面の高さが決まったときは寄り直さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, sectionId]);

  // ---- 路面の高さを道路タイルから測る ----
  useEffect(() => {
    const cl = simSection?.centerline;
    if (!alive(ctx) || !tilesReady || !cl?.length) return;
    const { viewer, points } = ctx;
    let live = true;
    const pick = [0, Math.floor(cl.length / 2), cl.length - 1].map((i) => Cartographic.fromDegrees(cl[i][0], cl[i][1]));
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      if (!live || viewer.isDestroyed()) return;
      tries++;
      const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000));
      Promise.race([viewer.scene.sampleHeightMostDetailed(pick.map((c) => c.clone()), [...sectionEntities.current, ...bandEntities.current, points], 0.5), timeout])
        .then((res) => {
          if (!live) return;
          const hs = res.map((c) => c?.height).filter((h): h is number => typeof h === "number" && Number.isFinite(h)).sort((a, b) => a - b);
          if (hs.length) setGroundH(hs[Math.floor(hs.length / 2)]);
          else if (tries < 20) timer = setTimeout(attempt, 2500);
        }).catch(() => { if (live && tries < 20) timer = setTimeout(attempt, 2500); });
    };
    timer = setTimeout(attempt, 1500);
    return () => { live = false; clearTimeout(timer); };
  }, [ctx, simSection, tilesReady]);

  // ---- 選んだ区間の横断面の帯（区画ごとの色で地面に描く） ----
  useEffect(() => {
    const s = simSection;
    const track = s ? makeTrack(s) : null;
    trackRef.current = s && track ? { track, L: s.lengthM } : null;
    if (!alive(ctx)) return;
    const { viewer } = ctx;
    for (const e of bandEntities.current) viewer.entities.remove(e);
    bandEntities.current = [];
    if (!s || !track) return;
    // ⑤ 都市では、区内の区間（chiyoda-…）を再生しているときだけ横断面の帯を出す
    if (cityOn && !s.id.startsWith("chiyoda-")) return;
    let y = 0;
    for (const z of s.zones) {
      const ring = bandPolygon(track, y, y + z.widthM, s.lengthM);
      bandEntities.current.push(viewer.entities.add({
        polygon: {
          hierarchy: new PolygonHierarchy(Cartesian3.fromDegreesArray(ring.flat())),
          material: Color.fromCssColorString(ZONE_COLORS[z.zone]).withAlpha(0.85),
          height: gh + 0.15,
          heightReference: HeightReference.NONE,
          outline: false,
        },
      }));
      y += z.widthM;
    }
    // 区間の外枠（建物側と道路中央）を細い線で
    const W = y;
    for (const yy of [0, W]) {
      const pts: number[] = [];
      for (let k = 0; k <= 40; k++) { const [lon, lat] = toLonLat(track, (s.lengthM * k) / 40 - (k === 40 ? 1e-6 : 0), yy, s.lengthM); pts.push(lon, lat, gh + 0.25); }
      bandEntities.current.push(viewer.entities.add({
        polyline: { positions: Cartesian3.fromDegreesArrayHeights(pts), width: 2, material: Color.fromCssColorString("#123A68").withAlpha(0.8), arcType: ArcType.NONE },
      }));
    }
  }, [ctx, simSection, gh, cityOn]);

  // ---- ⑤ 都市: 区内の全道路（地上）を中心線で色分けする ----
  useEffect(() => {
    if (!cityOn || cityIdx) return;
    let live = true;
    getCityIndex().then((i) => { if (live) { setCityIdx(i); setCityErr(null); } })
      .catch((e) => { if (live) setCityErr(`区内の道路を読めなかった: ${(e as Error).message}`); });
    return () => { live = false; };
  }, [cityOn, cityIdx]);

  useEffect(() => {
    if (!alive(ctx) || !cityOn || !cityIdx) return;
    const { viewer } = ctx;
    const plan = new Map((city?.plan.links ?? []).map((l) => [l.linkId, l]));
    const base = new Map((city?.base?.links ?? []).map((l) => [l.linkId, l]));
    const h = ROAD_HEIGHT_FALLBACK_M + 0.8;
    const instances: GeometryInstance[] = [];
    for (const l of cityIdx.links) {
      if (l.elevated || l.centerline.length < 2) continue;
      const st = cityStyle(plan.get(l.id), base.get(l.id), !!city, cityView, cityAccessMob);
      instances.push(new GeometryInstance({
        id: `city:${l.id}`,
        geometry: new PolylineGeometry({ positions: Cartesian3.fromDegreesArrayHeights(l.centerline.flatMap(([lon, lat]) => [lon, lat, h])), width: st.w, arcType: ArcType.NONE }),
        attributes: { color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(st.c)), depthFailColor: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(st.c)) },
      }));
    }
    // 5,000 本超を 1 つのプリミティブにまとめる。地面（PLATEAU の道路）の下に隠れる所も同じ色で描く（西側の台地は高さが違うため）
    const prim = new Primitive({
      geometryInstances: instances,
      appearance: new PolylineColorAppearance({ translucent: false }),
      depthFailAppearance: new PolylineColorAppearance({ translucent: false }),
      asynchronous: true,
    });
    viewer.scene.primitives.add(prim);
    const old = cityPrim.current;
    cityPrim.current = prim;
    // 新しい色が描けるまで古い方を残す（ちらつき防止）
    let done = false;
    const off = viewer.scene.postRender.addEventListener(() => {
      if (done || !prim.ready) return;
      done = true;
      if (old && !old.isDestroyed()) viewer.scene.primitives.remove(old);
    });
    return () => {
      off();
      if (viewer.isDestroyed()) return;
      if (!done && old && !old.isDestroyed()) viewer.scene.primitives.remove(old);
      // 次の色分けが来るなら、その effect が消す。都市を離れたときはここで消す
      if (!useApp.getState().city || useApp.getState().tab !== "city") {
        if (!prim.isDestroyed()) viewer.scene.primitives.remove(prim);
        if (cityPrim.current === prim) cityPrim.current = null;
      }
    };
  }, [ctx, cityOn, cityIdx, city, cityView, cityAccessMob]);

  // 都市では地図の地を薄くして、道路の色分けを読みやすくする
  useEffect(() => {
    if (!alive(ctx) || ctx.viewer.imageryLayers.length === 0) return;
    const base = ctx.viewer.imageryLayers.get(0);
    base.alpha = cityOn ? 0.35 : 1;
  }, [ctx, cityOn]);

  // 都市を離れたら色分けを消す（上の effect の後片付けで消えなかった分）
  useEffect(() => {
    if (cityOn || !alive(ctx)) return;
    const p = cityPrim.current;
    if (p && !p.isDestroyed()) ctx.viewer.scene.primitives.remove(p);
    cityPrim.current = null;
  }, [ctx, cityOn]);

  // 選んだ区間を濃い紺の太線で
  useEffect(() => {
    if (!alive(ctx)) return;
    const { viewer } = ctx;
    if (citySelEnt.current) { viewer.entities.remove(citySelEnt.current); citySelEnt.current = null; }
    const l = cityOn && citySel ? cityIdx?.byId.get(citySel) : null;
    if (!l) return;
    const sel = Color.fromCssColorString(CITY_COLORS.selected);
    citySelEnt.current = viewer.entities.add({
      polyline: {
        positions: Cartesian3.fromDegreesArrayHeights(l.centerline.flatMap(([lon, lat]) => [lon, lat, ROAD_HEIGHT_FALLBACK_M + 1.2])),
        width: 9, material: sel, depthFailMaterial: sel, arcType: ArcType.NONE,
      },
    });
  }, [ctx, cityOn, citySel, cityIdx]);

  // 都市に入ったら区全体を見る
  useEffect(() => {
    if (!alive(ctx) || !cityOn || !cityIdx) return;
    const sel = useApp.getState().citySel;
    const l = sel ? cityIdx.byId.get(sel) : null;
    if (l) flyLink(ctx.viewer, l.centerline, l.lengthM);
    else flyCity(ctx.viewer, cityIdx);
  }, [ctx, cityOn, cityIdx]);

  // 一覧から選んだら寄る
  useEffect(() => {
    if (!alive(ctx) || !cityOn || !cityIdx || !cityFly) return;
    const l = citySel ? cityIdx.byId.get(citySel) : null;
    if (l) flyLink(ctx.viewer, l.centerline, l.lengthM);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityFly]);

  // ---- シミュレーション（Worker）。地図が作れなくても 2D 横断面のために回す ----
  useEffect(() => {
    setSimError(null); setSimWarnings([]); setSimInfo(null);
    frameRef.current = null;
    if (!spec || !simSection || !defaults) return;
    const w = new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module" });
    workerRef.current = w;
    let pool: PointPrimitive[] = [];
    let poolOwner: PointPrimitiveCollection | null = null;
    let lastInfo = 0;
    w.onmessage = (ev: MessageEvent<WorkerOut>) => {
      const m = ev.data;
      if (m.type === "error") { setSimError(m.message); setPlaying(false); return; }
      if (m.type === "ready") { setSimWarnings(m.warnings); return; }
      frameRef.current = { t: m.t, n: m.n, data: m.data, L: simSection.lengthM };
      const counts = new Array(MOBILITIES.length).fill(0);
      let viol = 0;
      for (let i = 0; i < m.n; i++) { counts[m.data[i * STRIDE + 2]]++; if (m.data[i * STRIDE + 3]) viol++; }
      const now = performance.now();
      if (now - lastInfo > 250) { lastInfo = now; setSimInfo({ t: m.t, n: m.n, viol, counts }); }

      const c = ctxRef.current;
      const tr = trackRef.current;
      if (!alive(c) || !tr || c.points.isDestroyed()) return;
      if (poolOwner !== c.points) { pool = []; poolOwner = c.points; c.points.removeAll(); }
      while (pool.length < m.n) pool.push(c.points.add({ disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: POINT_SCALE, outlineWidth: 2 }));
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (i >= m.n) { p.show = false; continue; }
        const x = m.data[i * STRIDE], y = m.data[i * STRIDE + 1], mi = m.data[i * STRIDE + 2], v = m.data[i * STRIDE + 3];
        const [lon, lat] = toLonLat(tr.track, x, y, tr.L);
        p.show = true;
        p.position = Cartesian3.fromDegrees(lon, lat, ghRef.current + AGENT_LIFT_M, undefined, p.position);
        p.color = MOB_CESIUM[mi];
        p.pixelSize = MOBILITY_SIZE[MOBILITIES[mi]] + (v ? 2 : 0);
        p.outlineColor = v ? VIOL : WHITE;
        p.outlineWidth = v ? 3 : 1.5;
      }
    };
    const demand = sectionDemand[simSection.id] ?? defaults.demand;
    const init: WorkerIn = { type: "init", spec, section: simSection, demand, behavior: defaults.behavior, metricConfig: defaults.metricConfig, seed };
    w.postMessage(init);
    w.postMessage({ type: "speed", value: speed } satisfies WorkerIn);
    if (playing) w.postMessage({ type: "play" } satisfies WorkerIn);
    return () => {
      w.postMessage({ type: "stop" } satisfies WorkerIn);
      w.terminate();
      if (workerRef.current === w) workerRef.current = null;
      if (poolOwner && !poolOwner.isDestroyed()) poolOwner.removeAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, simSection, defaults, seed, sectionDemand]);

  useEffect(() => { workerRef.current?.postMessage({ type: playing ? "play" : "pause" } satisfies WorkerIn); }, [playing]);
  useEffect(() => { workerRef.current?.postMessage({ type: "speed", value: speed } satisfies WorkerIn); }, [speed]);

  const scenarioOptions = scenarios.filter((s) => s.spec);
  const canPlay = !!spec && !!simSection && !simError;
  const zonesHere = new Set<Zone>(simSection?.zones.map((z) => z.zone) ?? []);

  return (
    <div className="map-wrap">
      <div className="map-stage">
        <div ref={el} className="map" />

        {/* 操作（1 枚の浮きカード） */}
        <div className="map-card map-controls" role="group" aria-label="地図の操作">
          <div className="mc-row">
            <span className="mc-lbl">区間</span>
            <select className="mc-select" value={sectionId ?? ""} onChange={(e) => set({ sectionId: e.target.value || null })} title={section?.name}>
              <option value="">（地図の青い線をクリック）</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="mc-row">
            <span className="mc-lbl">規則</span>
            <select className="mc-select" value={mapScenarioId ?? ""} onChange={(e) => set({ mapScenarioId: e.target.value || null })} title={scenario?.name}>
              {!scenarioOptions.length && <option value="">（シナリオなし）</option>}
              {scenarioOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="mc-row">
            <button className={`mc-play ${playing ? "on" : ""}`} onClick={() => setPlaying((p) => !p)} disabled={!canPlay} aria-label={playing ? "一時停止" : "再生"}>
              {playing ? "❚❚ 停止" : "▶ 再生"}
            </button>
            <select className="mc-speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="速さ">
              {SPEEDS.map((v) => <option key={v} value={v}>×{v}</option>)}
            </select>
            <button className="mc-icon" onClick={() => setSeed((s) => s + 1)} title="乱数シードを変えて最初から" aria-label="最初から">↺</button>
            <span className="mc-time tnum" title="シミュレーションの経過時間">{simInfo ? fmtClock(simInfo.t) : "0:00"}</span>
          </div>
          {simInfo && <div className="mc-stat tnum">{simInfo.n} 主体・違反 <b className={simInfo.viol ? "viol-text" : ""}>{simInfo.viol}</b></div>}
          {simError && <div className="mc-msg bad">{simError}</div>}
          {!spec && <div className="mc-msg">規則がまだない。基準線の読み込みを待つか、③ 解釈でシナリオを作る。</div>}
          {simWarnings.length > 0 && <details className="mc-msg"><summary>シミュレーションの注意 {simWarnings.length} 件</summary><ul>{simWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
        </div>

        {/* 視点の道具 */}
        <div className="map-card map-tools">
          {cityOn
            ? <button onClick={() => alive(ctx) && cityIdx && flyCity(ctx.viewer, cityIdx)} disabled={!cityIdx} title="千代田区の全体を見る">区全体</button>
            : <button onClick={() => alive(ctx) && flyHome(ctx.viewer, 1)} title="丸の内・大手町の全体を見る">全体</button>}
          <button onClick={() => alive(ctx) && simSection && flyToSection(ctx.viewer, simSection, gh)} disabled={!simSection} title="選んだ区間に寄る">区間に寄る</button>
          <label className="mc-chk" title="建物を半透明にして、道路の主体を見やすくする">
            <input type="checkbox" checked={translucent} onChange={(e) => setTranslucent(e.target.checked)} />建物を半透明
          </label>
        </div>

        {/* 凡例（折りたためる） */}
        <div className={`map-card map-legend ${legendOpen ? "" : "closed"}`}>
          <button className="legend-toggle" onClick={() => setLegendOpen((o) => !o)} aria-expanded={legendOpen}>凡例 {legendOpen ? "▾" : "▸"}</button>
          {legendOpen && cityOn && <CityLegend view={cityView} mob={cityAccessMob} hasRun={!!city} loading={!cityIdx && !cityErr} />}
          {legendOpen && !cityOn && (
            <div className="legend-body">
              <div className="legend-col">
                {MOBILITIES.map((m, i) => (
                  <div key={m} className="legend-row">
                    <span className="dot" style={{ background: MOBILITY_COLORS[m], width: MOBILITY_SIZE[m], height: MOBILITY_SIZE[m] }} />
                    <span title={MOBILITY_LABELS[m]}>{MOBILITY_SHORT[m]}</span>{simInfo ? <span className="legend-n tnum">{simInfo.counts[i]}</span> : null}
                  </div>
                ))}
                <div className="legend-row"><span className="dot viol" />違反走行（赤い縁）</div>
              </div>
              <div className="legend-col">
                {(Object.keys(ZONE_COLORS) as Zone[]).map((z) => (
                  <div key={z} className={`legend-row ${zonesHere.size && !zonesHere.has(z) ? "dim" : ""}`}><span className="sw" style={{ background: ZONE_COLORS[z] }} />{ZONE_SHORT[z]}</div>
                ))}
              </div>
            </div>
          )}
        </div>

        {mapError && (
          <div className="map-card map-error">
            <div>{mapError}</div>
            <div className="small">下の 2D 横断面と右のパネルは使える。</div>
            <button onClick={() => setRebuild((n) => n + 1)}>地図を作り直す</button>
          </div>
        )}
        {tilesError && !mapError && <div className="map-card map-error">{tilesError}</div>}
        {cityOn && cityErr && <div className="map-card map-error">{cityErr}</div>}
      </div>

      <LiveStrip section={simSection} frameRef={frameRef} open={stripOpen && !(cityOn && !simSection?.id.startsWith("chiyoda-"))} onToggle={() => setStripOpen((o) => !o)}
        info={simInfo} playing={playing} scenarioName={scenario?.name ?? (spec ? "現行法の正解（基準線）" : null)} />

      <div className="map-attrib">
        出典: <a href={ATTRIBUTION_PLATEAU_URL} target="_blank" rel="noopener">{ATTRIBUTION_PLATEAU}</a>／
        <a href={ATTRIBUTION_GSI_URL} target="_blank" rel="noopener">{ATTRIBUTION_GSI}</a>
      </div>
    </div>
  );
}

/** ⑤ 都市の凡例と色分けの切り替え */
function CityLegend({ view, mob, hasRun, loading }: { view: CityView; mob: CityAccessMob; hasRun: boolean; loading: boolean }) {
  const set = useApp((s) => s.set);
  const line = (c: string, w: number) => <span className="city-sw" style={{ background: c, height: Math.max(3, w) }} aria-hidden />;
  return (
    <div className="city-legend">
      <div className="seg" role="group" aria-label="地図の色分け">
        <button className={view === "risk" ? "on" : ""} aria-pressed={view === "risk"} onClick={() => set({ cityView: "risk" })}>危険の目安の差</button>
        <button className={view === "access" ? "on" : ""} aria-pressed={view === "access"} onClick={() => set({ cityView: "access" })}>規則の当てはめ</button>
      </div>
      {view === "access" && (
        <select className="mc-select city-mob" value={mob} onChange={(e) => set({ cityAccessMob: e.target.value as CityAccessMob })} aria-label="歩道を通れるかを見る主体">
          {SIDEWALK_MOBS.map((m) => <option key={m.key} value={m.key}>{m.label}が歩道を通れるか</option>)}
        </select>
      )}
      {loading && <div className="legend-row">区内の道路を読み込み中…</div>}
      {!hasRun && !loading && <div className="legend-row muted">右の「区内に当てる」を押すと色が付く</div>}
      {hasRun && view === "risk" && (<>
        <div className="legend-row">{line(CITY_COLORS.up[2], 5)}{line(CITY_COLORS.up[1], 4)}{line(CITY_COLORS.up[0], 3)}危険の目安が上がる（+0.2 / +0.1 / +0.02 超）</div>
        <div className="legend-row">{line(CITY_COLORS.down[2], 5)}{line(CITY_COLORS.down[1], 4)}{line(CITY_COLORS.down[0], 3)}下がる</div>
        <div className="legend-row">{line(CITY_COLORS.accessOnly, 2)}通行は変わるが目安はほぼ同じ</div>
        <div className="legend-row">{line(CITY_COLORS.same, 2)}変わらない</div>
      </>)}
      {hasRun && view === "access" && (<>
        <div className="legend-row">{line(CITY_COLORS.newAllowed, 4)}案で通れるようになる</div>
        <div className="legend-row">{line(CITY_COLORS.allowed, 3)}基準でも通れる</div>
        <div className="legend-row">{line(CITY_COLORS.lost, 4)}案で通れなくなる</div>
        <div className="legend-row">{line(CITY_COLORS.notAllowed, 2)}通れない</div>
      </>)}
      {hasRun && <div className="legend-row">{line(CITY_COLORS.outside, 1.5)}対象外（歩道なし・幅 0.5m 以下）</div>}
      <div className="legend-row">{line(CITY_COLORS.selected, 6)}選んだ区間</div>
      <div className="legend-note">地上の道路だけ（高架は除く）。線をクリックで区間を選ぶ</div>
    </div>
  );
}

function fmtClock(t: number) {
  const s = Math.floor(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
