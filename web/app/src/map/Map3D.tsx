// 通りの 3D 表示。CesiumJS 1.146.0（Cesium ion は使わない）＋ PLATEAU 3D Tiles（道路 LOD3 → 建物 LOD2 の順）＋ 地理院タイル。
// 「3Dで見る」を押したときだけ動的 import で読む。requestRenderMode で、再生中だけ描き直す（C2 §3-2）。
import { useEffect, useRef, useState } from "react";
import {
  ArcType, BoundingSphere, Cartesian3, Color, Credit, Cesium3DTileset, Cesium3DTileStyle, Ellipsoid, HeadingPitchRange, HeightReference,
  ImageryLayer, JulianDate, Math as CMath, Matrix4, NearFarScalar, PointPrimitiveCollection, PolygonHierarchy, UrlTemplateImageryProvider, Viewer,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { MOBILITIES, sectionTotalWidth, type Demand, type RoadSection, type RuleSpec } from "@pls/schema";
import { MOBILITY_COLORS, VIOLATION_COLOR, ZONE_COLORS } from "../colors.ts";
import { ATTR } from "../copy.ts";
import { bandPolygon, makeTrack, toLonLat } from "../lib/geo.ts";
import { BLDG_LOD2, GEOID_OFFSET_M, GSI_PALE, ROAD_HEIGHT_FALLBACK_M, TRAN_LOD3 } from "./plateau.ts";
import { STRIDE, type WorkerIn, type WorkerOut } from "./simWorker.ts";

const MOB_C = MOBILITIES.map((m) => Color.fromCssColorString(MOBILITY_COLORS[m]));
const VIOL = Color.fromCssColorString(VIOLATION_COLOR);

export default function Map3D({ section, spec, demand }: { section: RoadSection; spec: RuleSpec; demand: Demand | null }) {
  const el = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("道路を読み込んでいます");
  const [err, setErr] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    if (!el.current) return;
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
    viewer.creditDisplay.addStaticCredit(new Credit(`<a href="${ATTR.plateauUrl}" target="_blank" rel="noopener">${ATTR.plateau}</a>`, true));

    const track = makeTrack(section);
    const L = section.lengthM, W = sectionTotalWidth(section);
    const gh = ROAD_HEIGHT_FALLBACK_M;
    if (track) {
      const [lon, lat] = toLonLat(track, L / 2, W / 2, L);
      const a = track.pts[0], b = track.pts[track.pts.length - 1];
      const heading = Math.atan2(b.e - a.e, b.n - a.n) - Math.PI / 2;
      viewer.camera.flyToBoundingSphere(new BoundingSphere(Cartesian3.fromDegrees(lon, lat, gh), 0), {
        offset: new HeadingPitchRange(heading, CMath.toRadians(-38), Math.max(140, L * 1.3)), duration: 0,
      });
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
        setStatus("建物を読み込んでいます");
        viewer.scene.requestRender();
        await new Promise((r) => (window.requestIdleCallback ?? setTimeout)(r as () => void));
        const bldg = await Cesium3DTileset.fromUrl(BLDG_LOD2, { maximumScreenSpaceError: 24, dynamicScreenSpaceError: true, skipLevelOfDetail: true, cullRequestsWhileMoving: true });
        if (!live || viewer.isDestroyed()) { bldg.destroy(); return; }
        bldg.modelMatrix = down;
        bldg.style = new Cesium3DTileStyle({ color: "color('#ffffff', 0.55)" });
        viewer.scene.primitives.add(bldg);
        setStatus("");
        viewer.scene.requestRender();
      } catch {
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
  }, [section, spec, demand]);

  useEffect(() => { workerRef.current?.postMessage({ type: playing ? "play" : "pause" } satisfies WorkerIn); }, [playing]);

  return (
    <figure className="pls-map3d">
      <div className="pls-map-toolbar" role="toolbar" aria-label="3D地図の操作">
        <button type="button" className="dads-button" data-size="sm" data-type="outline" onClick={() => setPlaying(!playing)} disabled={!demand}>{playing ? "一時停止" : "再生"}</button>
        {status && <span role="status" className="pls-small">{status}</span>}
      </div>
      {err && <p className="pls-field-error" role="alert">{err}</p>}
      <div ref={el} className="pls-map3d__view" role="region" aria-label="通りの3D表示。改正案のルールで歩行者と車両を動かします。" />
      <figcaption className="pls-small">改正案のルールで動かしています。{ATTR.plateau}</figcaption>
    </figure>
  );
}
