// 既定の交通量・人の行動の仮定・判定閾値。どれも条文からは決まらない仮の値で、画面とレポートで「仮定」と明示する。
import { MetricConfig, type BehaviorAssumptions, type Demand, type Zone } from "@pls/schema";

/** 丸の内の幹線道路の片側を想定した仮の交通量（較正していない） */
export const DEFAULT_DEMAND: Demand = {
  flows: {
    pedestrian: { flowPerHour: 2800, forwardShare: 0.5 },
    bicycle: { flowPerHour: 300, forwardShare: 1 },
    escooter: { flowPerHour: 150, forwardShare: 1 },
    escooter_sidewalk: { flowPerHour: 0, forwardShare: 1 }, // escooterSidewalkModeShare で escooter から分ける
    delivery_robot: { flowPerHour: 20, forwardShare: 1 },
    car: { flowPerHour: 900, forwardShare: 1 },
    av_l4: { flowPerHour: 100, forwardShare: 1 },
  } as Demand["flows"],
};

const p = (complianceRate: number, violationZone: Zone, speedingRate: number) =>
  ({ complianceRate, violationZone, speedingRate });

/** 人の行動の仮定（全シナリオ共通。提案では変えられない） */
export const DEFAULT_BEHAVIOR: BehaviorAssumptions = {
  perMobility: {
    pedestrian: p(0.95, "sidewalk_bike", 0),
    bicycle: p(0.6, "sidewalk", 0.1),          // 歩道走行が多い実態を仮定
    escooter: p(0.8, "sidewalk", 0.1),
    escooter_sidewalk: p(0.9, "sidewalk", 0.1),
    delivery_robot: p(1.0, "sidewalk", 0),      // 遠隔監視で規則どおりと仮定
    car: p(0.9, "roadway", 0.2),
    av_l4: p(1.0, "roadway", 0),                // 規則を厳守すると仮定
  } as BehaviorAssumptions["perMobility"],
  escooterSidewalkModeShare: 0.2,
  demandShiftOnProhibition: {
    escooter: { bicycle: 0.5, pedestrian: 0.3 },
    escooter_sidewalk: { pedestrian: 0.5 },
    bicycle: { pedestrian: 0.4 },
    delivery_robot: {},
    av_l4: { car: 1.0 },
  } as BehaviorAssumptions["demandShiftOnProhibition"],
  note: "すべて仮の値（較正していない）。遵守率は東京都心の観察報告などで今後調整する。",
};

export const DEFAULT_METRIC_CONFIG = MetricConfig.parse({});
