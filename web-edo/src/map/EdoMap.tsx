// 3D の地図。CesiumJS 1.146.0（Cesium ion は使わない）＋ PLATEAU の地形（自前の格子）・建物 3D Tiles ＋ 切絵図の画像の層。
// 画面の状態は <html> の data 属性に出す（録画・検査のスクリプトが待てるように）：
//   data-map="ready|loading|error"、data-stop（今の場面）、data-tiles="loaded"（建物を出す場面で建物を読み終えた）
import { useEffect, useRef, useState } from "react";
import {
  BoundingSphere, Cartesian3, Cesium3DTileset, Cesium3DTileStyle, Color, Credit, CustomHeightmapTerrainProvider, HeadingPitchRange,
  ImageryLayer, Math as CMath, Rectangle, SingleTileImageryProvider, UrlTemplateImageryProvider, Viewer,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { ATTR, ATTR_SHORT, BLDG_LOD1, GSI_PALE, USE_COLORS, USE_OTHER_COLOR, HEIGHT_STOPS } from "../copy.ts";
import type { Camera, Layers } from "../stops.ts";
import type { EdoMeta, TerrainMeta } from "../types.ts";
import { TerrainGrid } from "./terrain.ts";

export interface MapState extends Layers {
  edoAlpha: number;
  colorBy: "use" | "height";
}

const TILE = 32;
const setFlag = (k: string, v: string) => { document.documentElement.dataset[k] = v; };

function heightStyle(): Cesium3DTileStyle {
  const conds: [string, string][] = HEIGHT_STOPS.map(([h, c]) => [`Number(\${feature['bldg:measuredHeight']}) >= ${h}`, `color('${c}')`]);
  conds.push(["true", `color('${HEIGHT_STOPS[HEIGHT_STOPS.length - 1][1]}')`]);
  return new Cesium3DTileStyle({ color: { conditions: conds } });
}

function useStyle(): Cesium3DTileStyle {
  const conds: [string, string][] = Object.entries(USE_COLORS).map(([u, c]) => [`\${feature['bldg:usage']} === '${u}'`, `color('${c}')`]);
  conds.push(["true", `color('${USE_OTHER_COLOR}')`]);
  return new Cesium3DTileStyle({ color: { conditions: conds } });
}

export default function EdoMap({ state, camera, stopId, base, stopExaggeration }: { state: MapState; camera: Camera; stopId: string; base: string; stopExaggeration: number }) {
  const el = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const layersRef = useRef<Record<string, ImageryLayer>>({});
  const tilesetRef = useRef<Cesium3DTileset | null>(null);
  const terrainRef = useRef<TerrainGrid | null>(null);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** スマホの幅では出典欄を畳む（畳んでも 1 行の出典は常に出す） */
  const [creditsOpen, setCreditsOpen] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  // 一度だけ：地図を作る
  useEffect(() => {
    if (!el.current) return;
    let dead = false;
    setFlag("map", "loading");
    const viewer = new Viewer(el.current, {
      baseLayer: new ImageryLayer(new UrlTemplateImageryProvider({
        url: GSI_PALE, minimumLevel: 2, maximumLevel: 18,
        credit: new Credit(`<a href="${ATTR.gsiUrl}" target="_blank" rel="noopener">${ATTR.gsi}</a>`, true),
      })),
      baseLayerPicker: false, geocoder: false, timeline: false, animation: false, sceneModePicker: false,
      navigationHelpButton: false, homeButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
      requestRenderMode: true, maximumRenderTimeChange: Infinity,
    });
    viewerRef.current = viewer;
    viewer.scene.globe.baseColor = Color.fromCssColorString("#f2f2f2");
    viewer.scene.backgroundColor = Color.fromCssColorString("#f2f2f2");
    if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = false;
    viewer.scene.globe.showGroundAtmosphere = false;
    viewer.scene.fog.enabled = false;
    viewer.scene.globe.maximumScreenSpaceError = 1.5;
    for (const c of [ATTR.plateau, ATTR.edo]) viewer.creditDisplay.addStaticCredit(new Credit(c, true));
    if (import.meta.env.DEV) Object.assign(window, { __edoViewer: viewer });

    (async () => {
      try {
        const [tm, edo] = await Promise.all([
          fetch(`${base}data/terrain.json`).then((r) => r.json() as Promise<TerrainMeta>),
          fetch(`${base}data/edo.json`).then((r) => r.json() as Promise<EdoMeta>),
        ]);
        const buf = await fetch(`${base}data/terrain.bin`).then((r) => r.arrayBuffer());
        if (dead) return;
        const grid = new TerrainGrid(tm, new Int16Array(buf));
        terrainRef.current = grid;
        const tiling = new CustomHeightmapTerrainProvider({ width: TILE, height: TILE, callback: () => undefined }).tilingScheme;
        viewer.terrainProvider = new CustomHeightmapTerrainProvider({
          width: TILE, height: TILE,
          callback: (x, y, level) => {
            const r = tiling.tileXYToRectangle(x, y, level);
            const out = new Float32Array(TILE * TILE);
            for (let j = 0; j < TILE; j++) {
              const lat = CMath.toDegrees(r.north - ((r.north - r.south) * j) / (TILE - 1));
              for (let i = 0; i < TILE; i++) {
                const lon = CMath.toDegrees(r.west + ((r.east - r.west) * i) / (TILE - 1));
                out[j * TILE + i] = grid.ellipsoidal(lon, lat);
              }
            }
            return out;
          },
          credit: new Credit(ATTR.plateauTerrain, true),
        });
        viewer.scene.verticalExaggerationRelativeHeight = tm.geoidM;

        const rect = (b: { west: number; south: number; east: number; north: number }) => Rectangle.fromDegrees(b.west, b.south, b.east, b.north);
        const add = async (key: string, url: string, b: Parameters<typeof rect>[0]) => {
          const p = await SingleTileImageryProvider.fromUrl(url, { rectangle: rect(b) });
          if (dead) return;
          const layer = viewer.imageryLayers.addImageryProvider(p);
          layer.show = false;
          layersRef.current[key] = layer;
        };
        await add("bunkyo", `${base}data/${edo.bunkyo.file}`, edo.bunkyo);
        await add("roads", `${base}data/${edo.bunkyo.roads}`, edo.bunkyo);
        await add("edo", `${base}data/${edo.hongo.file}`, edo.hongo);
        await add("landuse", `${base}data/landuse.png`, edo.hongo);
        await add("narrow", `${base}data/narrow_roads.png`, edo.hongo);

        const ts = await Cesium3DTileset.fromUrl(BLDG_LOD1, { maximumScreenSpaceError: 8 });
        if (dead) return;
        ts.show = false;
        viewer.scene.primitives.add(ts);
        tilesetRef.current = ts;
        setReady(true);
      } catch (e) {
        console.error(e);
        setErr("地図を読み込めませんでした。通信の状態を確かめて、読み込み直してください。");
        setFlag("map", "error");
      }
    })();
    return () => { dead = true; viewer.destroy(); viewerRef.current = null; };
  }, [base]);

  // 層の表示と濃さ・高さの強調・建物の色
  useEffect(() => {
    const v = viewerRef.current;
    if (!ready || !v) return;
    const L = layersRef.current;
    L.bunkyo.show = state.bunkyo; L.bunkyo.alpha = state.edoAlpha;
    L.roads.show = state.bunkyo;
    L.edo.show = state.edo; L.edo.alpha = state.edoAlpha;
    L.landuse.show = state.landuse; L.landuse.alpha = 0.75;
    L.narrow.show = state.narrow;
    v.scene.verticalExaggeration = state.exaggeration;
    const ts = tilesetRef.current;
    if (ts) {
      ts.show = state.buildings;
      ts.style = state.colorBy === "use" ? useStyle() : heightStyle();
    }
    v.scene.requestRender();
  }, [ready, state.bunkyo, state.edo, state.edoAlpha, state.landuse, state.narrow, state.exaggeration, state.buildings, state.colorBy]);

  // 場面が変わったらカメラを動かす
  useEffect(() => {
    const v = viewerRef.current;
    if (!ready || !v) return;
    setFlag("map", "loading");
    setFlag("stop", stopId);
    delete document.documentElement.dataset.tiles;
    const g = terrainRef.current;
    const ex = stopExaggeration;
    const h0 = g ? g.meta.geoidM : 0;
    const gh = g ? h0 + (g.ellipsoidal(camera.lon, camera.lat) - h0) * ex : 0;
    v.camera.flyToBoundingSphere(new BoundingSphere(Cartesian3.fromDegrees(camera.lon, camera.lat, gh), 0), {
      offset: new HeadingPitchRange(CMath.toRadians(camera.headingDeg), CMath.toRadians(camera.pitchDeg), camera.range),
      duration: 1.2,
    });
    let flying = true;
    const t0 = performance.now();
    const off1 = v.camera.moveEnd.addEventListener(() => { flying = false; v.scene.requestRender(); });
    // 読み終えたかを描くたびに確かめる（20 秒で打ち切り、そのときも ready にする）
    const off2 = v.scene.postRender.addEventListener(() => {
      if (flying) return;
      const ts = tilesetRef.current;
      const needTiles = stateRef.current.buildings && ts;
      const tilesOk = !needTiles || ts!.tilesLoaded;
      if (needTiles && tilesOk) setFlag("tiles", "loaded");
      if ((v.scene.globe.tilesLoaded && tilesOk) || performance.now() - t0 > 20000) {
        setFlag("map", "ready");
      } else {
        v.scene.requestRender();
      }
    });
    const tick = window.setInterval(() => v.scene.requestRender(), 500);
    return () => { off1(); off2(); window.clearInterval(tick); };
  }, [ready, stopId, stopExaggeration, camera.lon, camera.lat, camera.range, camera.headingDeg, camera.pitchDeg]);

  return (
    <div className={`map-wrap${creditsOpen ? " credits-open" : ""}`}>
      <div ref={el} className="map" aria-label="3D の地図" />
      {state.exaggeration !== 1 && <div className="badge" role="status">高さを{state.exaggeration}倍に強調しています{state.buildings ? "（建物も）" : ""}</div>}
      <div className="credit-short">
        <span>{ATTR_SHORT}</span>
        <button type="button" onClick={() => setCreditsOpen((v) => !v)} aria-expanded={creditsOpen}>{creditsOpen ? "出典を畳む" : "出典をすべて表示"}</button>
      </div>
      {!ready && !err && <div className="map-msg">地図を読み込んでいます</div>}
      {err && <div className="map-msg error" role="alert">{err}</div>}
    </div>
  );
}
