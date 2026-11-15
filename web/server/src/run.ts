// 「シミュレーション実行」の 1 本の流れ（2026-11-08 作り直し）。
// 改正前の条文と改正後の条文を受け取り、
//   1. 改正前の条文を解釈（キャッシュ・見本ならすぐ）
//   2. 改正の差分だけを解釈（変わる値だけ）
//   3. 区内のすべての道路に、改正前と改正後の規則を当てる
//   4. 影響の大きい通りを選び、改正前と改正後を同じ乱数でシミュレーション
//   5. まとめに差し込む数値をそろえる
// まとめの文章は画面が定型文で作る（LLM には書かせない）。比較の基準は、改正前の条文を同じ方法で読んだ規則（監査 S-2）。
import { pairedDiff, type BehaviorAssumptions, type Demand, type MetricKey, type Mobility, type RoadSection, type RuleSpec, type ScenarioResult, type SightBlocker } from "@pls/schema";
import { robotFlowPerHour, screenSide, type SideCornerScreening } from "@pls/city";
import type { CityModel } from "./city.ts";
import { citySection, screenCity } from "./city.ts";
import type { AmendOutcome, InterpretOutcome, Interpreter } from "./interpret.ts";
import type { LlmProvider } from "./llm/provider.ts";
import type { ArticleInput } from "./validate.ts";
import { numbersIn, walkParams } from "./validate.ts";

export type Stage = "base" | "amend" | "city" | "street" | "summary";
export const STAGE_LABELS: Record<Stage, string> = {
  base: "改正前の条文を読み取っています",
  amend: "改正した条文を読み取っています",
  city: "千代田区のすべての道路に当てはめています",
  street: "影響の大きい通りでシミュレーションしています",
  summary: "結果をまとめています",
};

export interface RunSummary {
  /** 改正で変わった規則（主体・区画・前→後・根拠の文言） */
  ruleChanges: { path: string; label: string; before: unknown; after: unknown; quote: string | null; articlePath: string | null }[];
  city: {
    screened: number;
    changedLinks: number;
    changedLengthKm: number;
    riskUp: number;
    riskDown: number;
    /** 主体ごとの、歩道を通れる道路の延長 [km]（改正前・後） */
    sidewalkKm: Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>;
    topStreets: { linkId: string; name: string | null; riskBefore: number; riskAfter: number; pedPerHour: number; widthM: number }[];
    /** 出会い頭の危険な角（規則どおりに歩道を走っても、角の見通しの中で止まれない角）。intersections.json がなければ null */
    corners: null | {
      assessed: number; dangerBefore: number; dangerAfter: number; newlyDanger: number; resolved: number;
      byMobility: Partial<Record<Mobility, { before: number; after: number }>>;
    };
    /** 坂の区間（勾配の大きさが thresholdPct 以上。PLATEAU LOD3 の標高から） */
    slope: { thresholdPct: number; links: number; riskUp: number; riskDown: number; dangerCornersBefore: number; dangerCornersAfter: number };
  };
  street: null | {
    linkId: string; name: string | null; side: "left" | "right"; section: RoadSection; pedPerHour: number; demand: Demand;
    metrics: Partial<Record<MetricKey, { before: number; after: number; diff: number; ci95: number; significant: boolean }>>;
    /** 歩道の幅の出典（LOD3 / LOD2）と、LOD3 のときの LOD2 の値 */
    width: { effectiveM: number; source: "lod3" | "lod2" | "lod1_estimated"; lod2EffectiveM: number | null };
    /** 区間の勾配 [%]（centerline の始点→終点で上りが正）と最大勾配。LOD3 がなければ null */
    grade: { pct: number; maxPct: number | null } | null;
    /** この側の両端の角（見通しと停止距離。ahead は通りのシミュレーションで車両が向かう先の角） */
    ends: StreetEnd[];
    /** 通りを指定して選んだとき（見本の定義の street）。その理由の文（「見本1と同じ通りで比べる」など）。自動で選んだときはない */
    pinned?: { reason: string | null };
  };
  /** 歩行者の量の較正（建物からの推計に掛けた係数と、合わせた実測）。古い結果の JSON にはない */
  pedCalibration?: { method: "points" | "area_station_ridership" | "none"; pedScale: number; ridershipPerDay?: number; railShare?: number };
  assumptions: string[];
  warnings: string[];
  /** 結果の読み方に関わるデータの限界（該当するときだけ） */
  notes: string[];
}

/** 改正の中身に応じて、結果の読み方に関わるデータの限界を添える */
function dataNotes(changes: RunSummary["ruleChanges"], city?: CityModel): string[] {
  const notes: string[] = [];
  const text = JSON.stringify(changes);
  const jartic = !!(city?.summary.attrsMatchedBySource as Record<string, number> | undefined)?.jartic;
  if (/bicycle_sidewalk_ok|通れる条件|bicycle/.test(text))
    notes.push(jartic
      ? "「自転車通行可」の標識は警察の交通規制の公開データ（日本道路交通情報センター）と地図データ（OpenStreetMap）で確かめられた区間に反映しています。公開データにない標識や、道路の区間に結び付けられなかった標識もあるため、改正前に自転車が歩道を通れる道路の長さは、実際より短く表示されることがあります。"
      : "「自転車通行可」の標識は地図データ（OpenStreetMap）で確認できた一部の区間にしか反映していません。そのため、改正前に自転車が歩道を通れる道路の長さは、実際より短く表示されます。");
  const est = city ? city.links.filter((l) => l.sides.some((x) => x.widthSource === "lod1_estimated")) : [];
  if (est.length)
    notes.push(`番町・麹町など西側の${est.length.toLocaleString("ja-JP")}区間は、PLATEAUの道路モデルがLOD1だけで歩道と車道を分けられないため、歩道の幅を推計しています（区内のLOD2の道路のうち、全幅と種類（国道・都道か、名前のない道路か）が近い区間で測った歩道の幅の中央値。地図では淡い線）。これらの区間の交差点の角の見通しは計算していません。`);
  if (/requirements|絞り込み/.test(text))
    notes.push("「〜に限る」という絞り込みは、その場所を通れるすべての場合にかかるものとして計算しています。");
  if (/cornerApproach/.test(text))
    notes.push("交差点の手前の速さの上限は角へ向かうときの速さと止まるまでの距離にだけ当てています。区内の簡易危険度のうち区間の途中の分には入れていません。通りのシミュレーションでは進む先の角の手前でだけ速さを落とします。");
  return notes;
}

/** 「仮定と限界」の交通量の文（較正のしかたで変える） */
export function pedNote(c: RunSummary["pedCalibration"]): string {
  if (c?.method === "area_station_ridership")
    return `歩行者の量は建物の用途と床面積から見積もり、全体を${c.pedScale.toFixed(2)}倍にしています。この倍率は大手町・丸の内・有楽町の駅の乗り降りの人数（1日${Math.round((c.ridershipPerDay ?? 0) / 10000)}万人）を鉄道を使う人の割合${c.railShare ? `（${(c.railShare * 100).toFixed(1)}%）` : ""}で割った、地区に出入りする人の数に合わせたものです。通りごとの実測とは比べていません。自転車などの量は歩行者の量に比例させています。数値は比べるための目安です。`;
  if (c?.method === "points") return `歩行者の量は建物の用途と床面積から見積もったうえで、実測のある地点に合うよう全体を${c.pedScale.toFixed(2)}倍にしています。数値は比べるための目安です。`;
  return "交通量は建物の用途と床面積から見積もった値で、実測による補正はしていません。数値は比べるための目安です。";
}

export interface StreetEnd {
  end: "start" | "end"; ahead: boolean; cornerId: string; sightM: number; capped: boolean; crossPedPerHour: number; approachGradePct: number;
  before: SideCornerScreening["legal"]; after: SideCornerScreening["legal"];
  dangerBefore: Mobility[]; dangerAfter: Mobility[];
  /** 3D の見通しの線: 交点と、2 本の通り道の向き（交差点から外へ、北から時計回り）。交わる通りの名前 */
  geom: { p: [number, number]; bearings: [number, number]; paths: [string, string]; otherLinkId: string; otherName: string | null };
  /** 見通しをさえぎった物（種類・所）と、建物だけで計算したときの見通し */
  blocker: { kind: SightBlocker | null; p: [number, number] | null; buildingOnlyM: number; id: string | null; label: string | null };
}

/**
 * 角の判定が改正で変わるか（通りを選ぶため）。
 * 止まりきれない主体（danger）の顔ぶれが変わるか、改正の前後とも規則どおりに歩道を走る主体の停止距離（stopM）が変わると true。
 * 交差点の手前の減速のように、角を安全にするが顔ぶれは変えない規定も拾う。
 */
export function cornerShifts(before: SideCornerScreening | undefined, after: SideCornerScreening | undefined): boolean {
  if (!before || !after) return false;
  const key = (x: SideCornerScreening) => [...x.danger].sort().join();
  if (key(before) !== key(after)) return true;
  for (const m of Object.keys(after.legal) as Mobility[]) {
    const b = before.legal[m], a = after.legal[m];
    if (b && a && Math.abs(a.stopM - b.stopM) > 0.005) return true;
  }
  return false;
}

export interface StreetCandidate {
  linkId: string;
  /** 歩行者の多い側から順に */
  sides: { section: RoadSection; hasCorner: boolean; crossPedPerHour: number; shifts: boolean }[];
}

/**
 * 候補（変化の大きい順）から通りと側を選ぶ。
 * 1. 進む先に角があり、交わる通りに歩行者がいて、角の判定が変わる（cornerShifts）最初の側
 * 2. なければ、進む先に角があり、交わる通りに歩行者がいる最初の側
 * 3. それもなければ、いちばん上の通りの最初の側
 */
export function pickStreetSide(cands: StreetCandidate[]): { linkId: string; section: RoadSection; reason: "shifts" | "corner" | "first" } | null {
  const usable = (s: StreetCandidate["sides"][number]) => s.hasCorner && s.crossPedPerHour > 0;
  for (const reason of ["shifts", "corner"] as const)
    for (const c of cands) for (const s of c.sides)
      if (usable(s) && (reason === "corner" || s.shifts)) return { linkId: c.linkId, section: s.section, reason };
  const top = cands.find((c) => c.sides.length);
  return top ? { linkId: top.linkId, section: top.sides[0].section, reason: "first" } : null;
}

/** シミュレーションする通りの指定（見本の定義の street、/api/run の street）。side がなければ歩行者の多い側 */
export interface StreetPin { linkId: string; side?: "left" | "right"; reason?: string }

export interface RunResult {
  base: Pick<InterpretOutcome, "ok" | "cached" | "issues"> & { spec: RuleSpec };
  amended: Pick<AmendOutcome, "ok" | "cached" | "issues" | "changedPaths" | "autoReverted"> & { spec: RuleSpec };
  /** 地図の色分け用に軽くした区内の結果（区間ごとに 1 行） */
  city: null | {
    links: { id: string; r: number; b: number; changed: boolean; bike: boolean; ped: number; w: number; ca?: number; cb?: number }[];
    representatives: ReturnType<typeof screenCity>["representatives"];
    /** 改正の前後で、出会い頭の危険な角かどうかが変わった角（地図の印） */
    corners: ReturnType<typeof screenCity>["corners"]["changed"];
  };
  summary: RunSummary;
  timings: Partial<Record<Stage, number>>;
}

const LABEL: Record<string, string> = {
  pedestrian: "歩行者", bicycle: "自転車", escooter: "電動キックボード（車道）", escooter_sidewalk: "電動キックボード（歩道）",
  delivery_robot: "配送ロボット", car: "自動車", av_l4: "自動運転車",
  sidewalk: "歩道", sidewalk_bike: "歩道の自転車通行部分", bike_lane: "自転車専用通行帯", roadway: "車道",
  access: "通行", speedLimitKmh: "上限速度", pedestrianDuty: "歩行者への配慮", position: "通る位置",
  status: "制度上の扱い", vehicleMaxSpeedKmh: "車体の最高速度", minAge: "年齢", helmet: "ヘルメット",
  minLateralClearanceM: "側方の間隔", slowWhenClose: "近いときの減速", cornerApproach: "交差点の手前の速さ",
};
export function pathLabel(path: string): string {
  return path.split("/").filter(Boolean).filter((k) => !["mobilities", "zones", "carPassing"].includes(k)).map((k) => LABEL[k] ?? k).join("・");
}

const getAt = (o: any, path: string) => path.split("/").filter(Boolean).reduce((x, k) => x?.[k], o);

export async function runAmendment(args: {
  provider: LlmProvider; interpreter: Interpreter; city: CityModel;
  baseArticles: ArticleInput[]; newArticles: ArticleInput[];
  behavior: BehaviorAssumptions; baseDemand: Demand;
  simulate: (spec: RuleSpec, section: RoadSection, demand: Demand) => Promise<ScenarioResult>;
  onStage: (s: Stage, detail?: string) => void;
  /** 見本など、読み取り結果が決まっているとき（LLM を呼ばない） */
  fixed?: { base: RuleSpec; amended: RuleSpec; changedPaths: string[] };
  /** シミュレーションする通りを決めるとき（見本 3 は見本 1 と同じ通りで比べる。2026-11-15）。なければ自動で選ぶ（pickStreet） */
  street?: StreetPin;
}): Promise<RunResult> {
  const t = (s: Stage, f: () => Promise<any> | any) => { const t0 = Date.now(); args.onStage(s); return Promise.resolve(f()).then((r) => { timings[s] = (Date.now() - t0) / 1000; return r; }); };
  const timings: RunResult["timings"] = {};
  let base: RunResult["base"], amended: RunResult["amended"];
  if (args.fixed) {
    base = { ok: true, cached: true, issues: [], spec: args.fixed.base };
    amended = { ok: true, cached: true, issues: [], changedPaths: args.fixed.changedPaths, autoReverted: [], spec: args.fixed.amended };
  } else {
    // 改正前が現行法の条文のままなら、条文から作った基準線（専門家の確認前）を比べる基準にする（AI で読み直さない。監査 v4 重大 1）
    const gold = args.interpreter.baselineSpec;
    const same = gold && args.interpreter.baselineArticles && JSON.stringify(args.baseArticles) === JSON.stringify(args.interpreter.baselineArticles);
    if (same) {
      base = { ok: true, cached: true, issues: [], spec: gold! };
    } else {
      const b: InterpretOutcome = await t("base", () => args.interpreter.interpret(args.provider, args.baseArticles, "current"));
      if (!b.ok) throw new Error("改正前の条文をうまく読み取れませんでした。条文の内容を確かめて、もう一度実行してください。");
      base = { ok: b.ok, cached: b.cached, issues: b.issues, spec: b.doc.spec };
    }
    const a: AmendOutcome = await t("amend", () => args.interpreter.interpretAmendment(args.provider, args.baseArticles, args.newArticles));
    if (!a.ok) throw new Error("改正した条文をうまく読み取れませんでした。文言が条文の書き方になっているか確かめて、もう一度実行してください。");
    amended = { ok: a.ok, cached: a.cached, issues: a.issues, changedPaths: a.changedPaths, autoReverted: a.autoReverted, spec: a.doc.spec };
  }

  // 規則の変化（まとめの「何が変わるか」）
  const ruleChanges: RunSummary["ruleChanges"] = [];
  const baseTexts = new Map(args.baseArticles.map((a) => [`${a.docId}|${a.articlePath}`, a.text]));
  const changedArticleTexts = args.newArticles.filter((a) => baseTexts.get(`${a.docId}|${a.articlePath}`) !== a.text).map((a) => a.text.replace(/\s+/g, ""));
  for (const { path, p } of walkParams(amended.spec)) {
    const before = getAt(base.spec, path);
    if (!before || JSON.stringify(before.value) === JSON.stringify(p.value)) continue;
    // 根拠の引用は、改正で変わった条文のものを優先する
    const inChanged = p.evidence.filter((e) => changedArticleTexts.some((t) => t.includes(e.quote.replace(/\s+/g, ""))));
    // 数値の変化なら、その数を含む引用を優先する
    const withNum = typeof p.value === "number" ? inChanged.find((e) => numbersIn(e.quote).includes(p.value as number)) : undefined;
    const ev = withNum ?? inChanged[0] ?? p.evidence[0];
    let beforeValue: unknown = before.value;
    // 上限速度に数値の定めがなくても「徐行」の義務がある場合は、それを改正前の値として示す
    if (path.endsWith("/speedLimitKmh") && before.value === null) {
      const duty = getAt(base.spec, path.replace(/speedLimitKmh$/, "pedestrianDuty"))?.value;
      if (duty === "slow") beforeValue = "徐行";
    }
    ruleChanges.push({ path, label: pathLabel(path), before: beforeValue, after: p.value, quote: ev?.quote ?? null, articlePath: ev?.articlePath ?? null });
  }
  for (const [m, rule] of Object.entries(amended.spec.mobilities)) for (const [z, zr] of Object.entries(rule.zones)) {
    const b = (base.spec.mobilities as any)[m].zones[z].conditions;
    const ev = zr.access.evidence[0];
    if (JSON.stringify(b) !== JSON.stringify(zr.conditions) && !ruleChanges.some((r) => r.path === `/mobilities/${m}/zones/${z}/access`))
      ruleChanges.push({ path: `/mobilities/${m}/zones/${z}/conditions`, label: `${LABEL[m]}・${LABEL[z]}・通れる条件`, before: b, after: zr.conditions, quote: ev?.quote ?? null, articlePath: ev?.articlePath ?? null });
    const br = (base.spec.mobilities as any)[m].zones[z].requirements ?? [];
    if (JSON.stringify(br) !== JSON.stringify(zr.requirements ?? []))
      ruleChanges.push({ path: `/mobilities/${m}/zones/${z}/requirements`, label: `${LABEL[m]}・${LABEL[z]}・通れる場合の絞り込み`, before: br, after: zr.requirements ?? [], quote: ev?.quote ?? null, articlePath: ev?.articlePath ?? null });
  }

  // 区内のすべての道路
  let cityRes: ReturnType<typeof screenCity> | null = null;
  const summaryCity: RunSummary["city"] = {
    screened: 0, changedLinks: 0, changedLengthKm: 0, riskUp: 0, riskDown: 0,
    sidewalkKm: { bicycle: { before: 0, after: 0 }, escooter_sidewalk: { before: 0, after: 0 }, delivery_robot: { before: 0, after: 0 } }, topStreets: [],
    corners: null, slope: { thresholdPct: 2, links: 0, riskUp: 0, riskDown: 0, dangerCornersBefore: 0, dangerCornersAfter: 0 },
  };
  // 変化の大きい順の区間（同じなら歩行者の多い順、それも同じなら区間の名前の順。毎回同じ通りを選ぶ）
  let ranked: ReturnType<typeof screenCity>["links"] = [];
  const rowOf = (r: ReturnType<typeof screenCity>["links"][number]) => ({
    linkId: r.linkId, name: args.city.links.find((l) => l.id === r.linkId)?.name ?? null,
    riskBefore: +r.baseRiskIndex.toFixed(2), riskAfter: +r.riskIndex.toFixed(2), pedPerHour: r.pedPerHour, widthM: +r.riskSideWidthM.toFixed(1),
  });
  if (args.city.ready) {
    const cr: ReturnType<typeof screenCity> = await t("city", () => screenCity(args.city, amended.spec, base.spec, args.behavior));
    cityRes = cr;
    ranked = [...cr.links].sort((a, b) => (Math.abs(b.riskIndex - b.baseRiskIndex) - Math.abs(a.riskIndex - a.baseRiskIndex)) || (b.pedPerHour - a.pedPerHour) || a.linkId.localeCompare(b.linkId))
      // 簡易危険度の差が小さくても、通行のルールが変わる区間は候補にする（速さの上限などで差が打ち消し合う場合も通りで確かめる）
      .filter((r) => Math.abs(r.riskIndex - r.baseRiskIndex) > 0.02 || r.accessChanged);
    const before = screenCity(args.city, base.spec, base.spec, args.behavior); // 基準の当てはめはキャッシュ済み
    const lenOf = new Map(args.city.links.map((l) => [l.id, l.lengthM]));
    const km = (rows: typeof cr.links, key: "bicycleSidewalk" | "escooterSidewalk" | "robotSidewalk") =>
      +(rows.filter((r) => r[key]).reduce((s, r) => s + (lenOf.get(r.linkId) ?? 0), 0) / 1000).toFixed(1);
    Object.assign(summaryCity, {
      screened: cr.summary.screened, changedLinks: cr.summary.changedLinks, changedLengthKm: cr.summary.changedLengthKm,
      riskUp: cr.summary.riskUp, riskDown: cr.summary.riskDown,
      sidewalkKm: {
        bicycle: { before: km(before.links, "bicycleSidewalk"), after: km(cr.links, "bicycleSidewalk") },
        escooter_sidewalk: { before: km(before.links, "escooterSidewalk"), after: km(cr.links, "escooterSidewalk") },
        delivery_robot: { before: km(before.links, "robotSidewalk"), after: km(cr.links, "robotSidewalk") },
      },
      // 差の大きい順。同じなら歩行者の多い順、それも同じなら区間の名前の順（毎回同じ通りを選ぶ）
      topStreets: ranked.slice(0, 5).map(rowOf),
      corners: args.city.cornerInfo.size ? (({ changed: _c, ...rest }) => rest)(cr.corners) : null,
      slope: cr.slope,
    });
  }

  // 影響の大きい通り 1 本を、改正前と改正後で同じ乱数でシミュレーション
  let street: RunSummary["street"] = null;
  // 通りを選ぶ（2026-11-11、2026-11-15 に広げた）: 変化の大きい上位 STREET_POOL 区間を変化の大きい順に見て、
  // シミュレーションで車両が進む先の角について、交わる通りに歩行者がいて、改正により
  // 「止まりきれない主体の顔ぶれ」か「主体の止まるのに要る距離」が変わる最初の通りと側を選ぶ（cornerShifts）。
  // なければ、進む先に角があり交わる通りに歩行者がいる最初の側、それもなければいちばん上の通りの歩行者の多い側（pickStreetSide）。
  const STREET_POOL = 30;
  const pickStreet = () => {
    const cands: StreetCandidate[] = [];
    for (const cand of ranked.slice(0, STREET_POOL)) {
      const link = args.city.links.find((l) => l.id === cand.linkId);
      if (!link) continue;
      const d = args.city.demand.get(link.id);
      const pref: "left" | "right" = (d?.pedRight ?? 0) > (d?.pedLeft ?? 0) && link.sides.some((s) => s.side === "right") ? "right" : "left";
      const secs = [citySection(args.city, link.id, pref), citySection(args.city, link.id, pref === "left" ? "right" : "left")].filter((x): x is RoadSection => !!x);
      if (!secs.length) continue;
      cands.push({
        linkId: link.id,
        sides: secs.map((sec) => {
          const ec = sec.endCorner;
          if (!ec) return { section: sec, crossPedPerHour: 0, hasCorner: false, shifts: false };
          const idx = link.sides.findIndex((x) => sec.id.endsWith(`:${x.side}`));
          const corner = (spec: RuleSpec) => screenSide(spec, link, idx, d, args.behavior, args.city.assumptions, args.city.corners)?.corners.find((c) => c.id === ec.id);
          return { section: sec, crossPedPerHour: ec.crossPedPerHour, hasCorner: true, shifts: cornerShifts(corner(base.spec), corner(amended.spec)) };
        }),
      });
    }
    return pickStreetSide(cands);
  };
  // 通りの指定があれば、その通りと側を使う（区内の当てはめの結果によらない）。区間が見つからなければ自動で選ぶ
  const pinned = (() => {
    const pin = args.street;
    if (!pin || !args.city.ready) return null;
    const link = args.city.links.find((l) => l.id === pin.linkId);
    if (!link) return null;
    const d = args.city.demand.get(link.id);
    const pref: "left" | "right" = pin.side ?? ((d?.pedRight ?? 0) > (d?.pedLeft ?? 0) && link.sides.some((s) => s.side === "right") ? "right" : "left");
    const section = citySection(args.city, link.id, pref);
    return section && section.id.endsWith(`:${pref}`) ? { linkId: link.id, section, reason: "pinned" as const } : null;
  })();
  const picked = pinned ?? (ranked.length ? pickStreet() : null);
  // 選んだ通りが一覧（上位 5 本）になければ、一覧の最後に足す（地図の番号と通りの詳細を合わせる）
  if (picked && !summaryCity.topStreets.some((x) => x.linkId === picked.linkId)) {
    const row = ranked.find((r) => r.linkId === picked.linkId) ?? cityRes?.links.find((r) => r.linkId === picked.linkId);
    if (row) summaryCity.topStreets.push(rowOf(row));
  }
  if (picked) {
    await t("street", async () => {
      const link = args.city.links.find((l) => l.id === picked.linkId)!;
      const d = args.city.demand.get(link.id);
      const section = picked.section;
      const side: "left" | "right" = section.id.endsWith(":right") ? "right" : "left";
      const ped = ((side === "right" ? d?.pedRight : d?.pedLeft) ?? 0) * args.city.assumptions.pedScale;
      const flows = structuredClone(args.baseDemand.flows);
      const k = ped / (args.baseDemand.flows.pedestrian?.flowPerHour ?? 2800);
      for (const m of ["pedestrian", "bicycle", "escooter"] as const) flows[m] = { ...flows[m]!, flowPerHour: (flows[m]?.flowPerHour ?? 0) * k };
      flows.delivery_robot = { flowPerHour: robotFlowPerHour(d, link, args.city.assumptions), forwardShare: 1 };
      const demand = { flows };
      const [rb, ra] = await Promise.all([args.simulate(base.spec, section, demand), args.simulate(amended.spec, section, demand)]);
      const keys: MetricKey[] = ["ped_conflict_near_miss", "ped_conflict_severe", "corner_conflict", "micro_car_near_miss", "micro_car_close_pass_same", "violation_share", "ped_speed_ratio", "served_demand_ratio"];
      const metrics: NonNullable<RunSummary["street"]>["metrics"] = {};
      for (const key of keys) {
        const pd = pairedDiff(rb, ra, key);
        metrics[key] = { before: rb.metrics[key].mean, after: ra.metrics[key].mean, diff: pd?.mean ?? ra.metrics[key].mean - rb.metrics[key].mean, ci95: pd?.ci95 ?? 0, significant: !!pd?.significant };
      }
      // 歩道の幅の出典・勾配・両端の角（条文の判定に使った有効幅員と、角の見通し・停止距離）
      const usedSide = section.id.endsWith(":right") ? "right" : "left";
      const sideIdx = link.sides.findIndex((s) => s.side === usedSide);
      const sd = link.sides[sideIdx];
      const sb = screenSide(base.spec, link, sideIdx, d, args.behavior, args.city.assumptions, args.city.corners);
      const sa = screenSide(amended.spec, link, sideIdx, d, args.behavior, args.city.assumptions, args.city.corners);
      const aheadEnd = usedSide === "left" ? "end" : "start";
      const ends: StreetEnd[] = (sa?.corners ?? []).map((ca) => {
        const cb = sb?.corners.find((x) => x.id === ca.id);
        const info = args.city.cornerInfo.get(ca.id)!;
        const me = info.sides.findIndex((x) => x.linkId === link.id && x.side === usedSide);
        const own = info.sides[me < 0 ? 0 : me], other = info.sides[me === 1 ? 0 : 1];
        return {
          end: ca.end, ahead: ca.end === aheadEnd, cornerId: ca.id, sightM: ca.sightM, capped: info.capped,
          crossPedPerHour: Math.round(args.city.corners.get(`${link.id}:${usedSide}`)?.find((x) => x.id === ca.id)?.crossPedPerHour ?? 0),
          approachGradePct: ca.approachGradePct, before: cb?.legal ?? {}, after: ca.legal, dangerBefore: cb?.danger ?? [], dangerAfter: ca.danger,
          geom: { p: info.conflictPoint, bearings: [own.bearingDeg, other.bearingDeg], paths: [own.path, other.path], otherLinkId: other.linkId, otherName: args.city.links.find((l) => l.id === other.linkId)?.name ?? null },
          blocker: { kind: info.blockedBy, p: info.blockPoint, buildingOnlyM: info.buildingOnlyM, id: info.blockerId, label: info.blockerLabel },
        };
      });
      street = {
        linkId: link.id, name: link.name ?? null, side: usedSide, section, pedPerHour: Math.round(ped), demand, metrics,
        width: { effectiveM: sd.effectiveSidewalkWidthM, source: sd.widthSource ?? "lod2", lod2EffectiveM: sd.lod2EffectiveSidewalkWidthM ?? null },
        grade: link.gradePct != null ? { pct: link.gradePct, maxPct: link.gradeMaxPct ?? null } : null,
        ends,
        ...(pinned ? { pinned: { reason: args.street?.reason ?? null } } : {}),
      };
    });
  }

  args.onStage("summary");
  const cal = (args.city.summary as any)?.calibration;
  const pedCal: RunSummary["pedCalibration"] = cal?.calibrated
    ? { method: cal.method ?? "points", pedScale: +args.city.assumptions.pedScale.toFixed(3), ...(cal.area ? { ridershipPerDay: cal.area.ridership, railShare: cal.area.railShare } : {}) }
    : { method: "none", pedScale: +args.city.assumptions.pedScale.toFixed(3) };
  const summary: RunSummary = {
    ruleChanges, city: summaryCity, street, pedCalibration: pedCal,
    assumptions: [
      "人の行動（規則を守る人の割合、通る場所の選び方）は仮の値で、改正の前後で同じにしています。",
      pedNote(pedCal),
      "交差点は角の見通しと出会い頭だけを扱い、信号や右左折は扱っていません。角の見通しは建物と、目の高さに届く都市設備・街路樹・植え込みから計算しています。都市設備と植生のモデルは区の一部にしかなく、そのほかの場所の街路樹は入っていません。塀は向こうが見える柵と見分けられないため、目の高さより高い物（8件）しか入れていません。駐車車両も入っていません。逆走と時間帯による違いも扱っていません。",
    ],
    warnings: [...base.issues, ...amended.issues].filter((i) => i.level === "warning").map((i) => i.message).slice(0, 5),
    notes: dataNotes(ruleChanges, args.city),
  };
  const cityOut: RunResult["city"] = cityRes ? {
    links: cityRes.links.map((x) => ({
      id: x.linkId, r: +x.riskIndex.toFixed(3), b: +x.baseRiskIndex.toFixed(3), changed: x.changed.length > 0, bike: x.bicycleSidewalk, ped: x.pedPerHour, w: +x.minEffectiveSidewalkM.toFixed(1),
      ...(x.dangerCorners ? { ca: x.dangerCorners } : {}), ...(x.baseDangerCorners ? { cb: x.baseDangerCorners } : {}),
    })),
    representatives: cityRes.representatives,
    corners: cityRes.corners.changed,
  } : null;
  return { base, amended, city: cityOut, summary, timings };
}
