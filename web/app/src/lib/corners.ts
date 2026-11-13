// 通りの端の角（PLATEAU の建物 LOD2 で計算した見通しと、歩道を走る車両の停止距離）を、画面で使う形にする。
import type { Mobility } from "@pls/schema";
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
}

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
    };
  }).sort((x, y) => Number(y.ahead) - Number(x.ahead));
}

/** 勾配の言い方（「上り2.3%」「下り1.0%」「ほぼ平ら」） */
export function gradeText(pct: number): string {
  if (Math.abs(pct) < 0.5) return "ほぼ平ら";
  return `${pct > 0 ? "上り" : "下り"}${Math.abs(pct).toLocaleString("ja-JP", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`;
}
