// 通りの端の角（PLATEAU の建物 LOD2 で計算した見通しと、歩道を走る車両の停止距離）を、画面で使う形にする。
import type { Mobility, SightBlocker } from "@pls/schema";
import type { StreetEnd } from "../types.ts";

/** 角で見る主体の順（歩道を走る車両のうち、改正で変わりやすいもの） */
const ORDER: Mobility[] = ["bicycle", "escooter_sidewalk", "escooter", "delivery_robot"];

export interface CornerView {
  id: string; ahead: boolean; sightM: number; capped: boolean; otherName: string | null; crossPedPerHour: number;
  /** 角へ向かう勾配 [%]（上りが正） */
  gradePct: number;
  /** 停止距離を見る主体（歩道を走れる車両がなければ null） */
  mob: Mobility | null;
  /** その主体の、規則どおりに走るときの停止距離 [m]（歩道を走れなければ null） */
  stopBefore: number | null; stopAfter: number | null;
  speedBefore: number | null; speedAfter: number | null;
  /** その主体が見えてから止まれないか */
  dangerBefore: boolean; dangerAfter: boolean;
  p: [number, number]; bearings: [number, number];
  /** 見通しをさえぎった物（40m まで見通せた角は null） */
  blockedBy: SightBlocker | null;
  /** 見通しの線が最初にさえぎられた所 [経度, 緯度] */
  blockPoint: [number, number] | null;
  /** 建物だけで計算したときの見通し [m] */
  buildingOnlyM: number;
  /** さえぎった都市設備・植生の gml:id（3D Tiles の gml_id）と区分の名前（例: 地下出入口） */
  blockerId: string | null; blockerLabel: string | null;
}

/** 見通しをさえぎった物の呼び名（画面の表と 3D の説明で同じ言い方にする） */
export const BLOCKER_LABEL: Record<SightBlocker, string> = { building: "建物", tree: "街路樹", planting: "植え込み", furniture: "設備" };

/** 都市設備・植生を足して、建物だけのときより見通しが短くなった角か */
export const shortenedByStreetObjects = (c: Pick<CornerView, "sightM" | "buildingOnlyM">): boolean => c.sightM < c.buildingOnlyM - 1e-9;

export function pickMob(e: StreetEnd): Mobility | null {
  const has = (m: Mobility) => e.dangerAfter.includes(m) || e.dangerBefore.includes(m);
  return ORDER.find(has) ?? ORDER.find((m) => e.after[m] || e.before[m]) ?? null;
}

/** 交わる通りの名前。OpenStreetMap の英語名（「丸の内 3rd」など）は出さない（監査 opus2 推-21） */
export const japaneseName = (n: string | null | undefined): string | null => (n && !/[A-Za-z]/.test(n) ? n : null);

export function cornerViews(ends: StreetEnd[] | undefined): CornerView[] {
  return (ends ?? []).map((e) => {
    const mob = pickMob(e);
    const b = mob ? e.before[mob] : undefined, a = mob ? e.after[mob] : undefined;
    return {
      id: e.cornerId, ahead: e.ahead, sightM: e.sightM, capped: e.capped, otherName: japaneseName(e.geom.otherName), crossPedPerHour: e.crossPedPerHour,
      gradePct: e.approachGradePct, mob,
      stopBefore: b?.stopM ?? null, stopAfter: a?.stopM ?? null, speedBefore: b?.speedKmh ?? null, speedAfter: a?.speedKmh ?? null,
      dangerBefore: !!mob && e.dangerBefore.includes(mob), dangerAfter: !!mob && e.dangerAfter.includes(mob),
      p: e.geom.p, bearings: e.geom.bearings,
      blockedBy: e.blocker ? e.blocker.kind : e.capped ? null : "building",
      blockPoint: e.blocker?.p ?? null, buildingOnlyM: e.blocker?.buildingOnlyM ?? e.sightM,
      blockerId: e.blocker?.id ?? null, blockerLabel: e.blocker?.label ?? null,
    };
  }).sort((x, y) => Number(y.ahead) - Number(x.ahead));
}

/** 勾配の言い方（「上り2.3%」「下り1.0%」「ほぼ平ら」） */
export function gradeText(pct: number): string {
  if (Math.abs(pct) < 0.5) return "ほぼ平ら";
  return `${pct > 0 ? "上り" : "下り"}${Math.abs(pct).toLocaleString("ja-JP", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`;
}
