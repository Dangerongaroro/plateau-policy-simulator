import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR } from "../src/defaults.ts";
import { numbersIn, parseKanjiNumber } from "../src/validate.ts";
import {
  applyDraftRows, articleMap, changedPathsOf, checkDraft, draftArticles, draftSpec, enumerateKnobs, kanjiNum, knobsId, parseKnobsId, planName, readBackKnobs,
} from "../src/inverse/draft.ts";
import { expandInverse } from "../../app/src/lib/inverse.ts";
import { GOALS, cityMetrics, dominates, isRealistic, objectiveVector, paretoFront, rankForGoal, type CityMetrics } from "../src/inverse/explore.ts";

const DATA = fileURLToPath(new URL("../../data/", import.meta.url));
const base = JSON.parse(readFileSync(DATA + "baseline/current-law.articles.json", "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(DATA + "baseline/current-law.rulespec.json", "utf8")));
const sample = (id: string) => JSON.parse(readFileSync(DATA + `samples/${id}.json`, "utf8"));
const hasCity = existsSync(DATA + "city/roads.json") && existsSync(DATA + "city/intersections.json");

describe("候補の組み合わせ", () => {
  it("数百通りで、id は重ならず、読み戻せる。現行法と同じ組は入れない", () => {
    const ks = enumerateKnobs();
    // 2026-11-12 までの 195 通り ＋ 交差点の手前の速さ（時速6km: 98・4km: 147・2km: 196。歩道での速さより低いときだけ）
    expect(ks.length).toBe(636);
    expect(ks.filter((k) => k.approachKmh == null).length).toBe(195);
    const ids = ks.map(knobsId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const k of ks) expect(parseKnobsId(knobsId(k))).toEqual(k);
    expect(ids).not.toContain("bxx-kxx-vsl");
    expect(parseKnobsId("b31-kxx-vsl")).toBeNull();
    // 交差点の手前の軸がない案の id は前と同じ形。効き目のない組（歩道の速さ以上）は読めない
    expect(knobsId({ bicycle: 3, scooter: null, speedKmh: null })).toBe("b30-kxx-vsl");
    expect(knobsId({ bicycle: 3, scooter: null, speedKmh: null, approachKmh: 4 })).toBe("b30-kxx-vsl-a04");
    expect(parseKnobsId("b30-kxx-v06-a06")).toBeNull();
    expect(parseKnobsId("b30-kxx-v04-a04")).toBeNull();
    expect(parseKnobsId("b30-kxx-vsl-a05")).toBeNull();
  });
  it("漢数字は法令の書き方で、検査の数の読み取りと往復する", () => {
    for (const n of [2, 2.5, 3, 3.5, 4, 6, 8, 10, 12, 20]) {
      expect(parseKanjiNumber(kanjiNum(n))).toBe(n);
      expect(numbersIn(`${kanjiNum(n)}メートル`)).toEqual([n]);
    }
    expect(kanjiNum(2.5)).toBe("二・五");
  });
});

describe("条文への書き起こしと、条文 → RuleSpec の決定的な検査", () => {
  it("すべての候補が、引用・数値・幅員・読み返しの検査に通る", () => {
    for (const k of enumerateKnobs()) {
      const c = checkDraft(base, gold, k);
      expect({ id: knobsId(k), ok: c.ok, stale: c.staleQuotes, rb: c.readBack.ok }).toEqual({ id: knobsId(k), ok: true, stale: [], rb: true });
      expect(c.validate.errors).toBe(0);
    }
  });
  it("デモ 2 件と同じ組は、デモとまったく同じ条文になる（デモの条文の書き方に合わせた）", () => {
    expect(JSON.stringify(draftArticles(base, parseKnobsId("b30-kxx-vsl")!).newArticles)).toBe(JSON.stringify(sample("bike-sidewalk-3m").newArticles));
    expect(JSON.stringify(draftArticles(base, parseKnobsId("b30-kxx-v06")!).newArticles)).toBe(JSON.stringify(sample("bike-sidewalk-3m-6kmh").newArticles));
  });
  it("交差点の手前の軸がない案は、軸を足す前とまったく同じ条文（AI の読み返しの使い回しの鍵が変わらない）", () => {
    for (const k of enumerateKnobs().filter((x) => x.approachKmh == null)) {
      const withUndefined = draftArticles(base, { ...k, approachKmh: undefined });
      expect(JSON.stringify(withUndefined.newArticles)).toBe(JSON.stringify(draftArticles(base, k).newArticles));
      expect(withUndefined.rows.some((r) => r.articlePath.endsWith("第三項"))).toBe(false);
    }
  });
  it("交差点の手前は、第六十三条の四・第十七条の二に第三項を加え、道路交通法の「手前の側端から前に三十メートル以内」の書き方にする", () => {
    const k = parseKnobsId("b30-kxx-vsl-a04")!;
    const d = draftArticles(base, k);
    const added = d.rows.filter((r) => !r.oldText).map((r) => [r.articlePath, r.newText]);
    expect(added).toContainEqual(["第六十三条の四第三項", "第一項の場合において、普通自転車は、交差点の手前の側端から前に三十メートル以内の歩道の部分においては、時速四キロメートル以下で徐行しなければならない。"]);
    expect(added).toContainEqual(["第十七条の二第三項", "第一項の場合において、特例特定小型原動機付自転車は、交差点の手前の側端から前に三十メートル以内の歩道の部分においては、時速四キロメートル以下で徐行しなければならない。"]);
    // 第三項は第二項のすぐ後ろ
    const i = d.newArticles.findIndex((a) => a.articlePath === "第六十三条の四第三項");
    expect(d.newArticles[i - 1].articlePath).toBe("第六十三条の四第二項");
    const s = draftSpec(gold, k);
    expect(s.mobilities.bicycle.zones.sidewalk.cornerApproach.value).toEqual({ required: true, distanceM: 30, speedKmh: 4 });
    expect(s.mobilities.escooter_sidewalk.zones.sidewalk_bike.cornerApproach.value).toEqual({ required: true, distanceM: 30, speedKmh: 4 });
    expect(s.mobilities.bicycle.zones.roadway.cornerApproach.value.required).toBe(false);
    expect(readBackKnobs(d.newArticles)).toMatchObject({ approachKmh: 4, approachDistanceM: 30, scooterApproachKmh: 4 });
    expect(planName(k)).toBe("幅3m以上の歩道で自転車を通す案（交差点の手前は時速4km）");
    // 時速6kmはキックボードの車体の上限と同じなので、キックボードの項は加えない
    const d6 = draftArticles(base, parseKnobsId("b30-kxx-vsl-a06")!);
    expect(d6.rows.map((r) => r.articlePath)).not.toContain("第十七条の二第三項");
    expect(draftSpec(gold, parseKnobsId("b30-kxx-vsl-a06")!).mobilities.escooter_sidewalk.zones.sidewalk.cornerApproach.value.required).toBe(false);
  });
  it("交差点の手前の速さが条文と合わない読み取りは、検査で落ちる（距離・速さの数が引用にない）", () => {
    const k = parseKnobsId("b30-kxx-vsl-a04")!;
    const d = draftArticles(base, k);
    const s = draftSpec(gold, k);
    s.mobilities.bicycle.zones.sidewalk.cornerApproach.value = { required: true, distanceM: 30, speedKmh: 5 };
    const c = checkDraft(base, gold, k, d, s);
    expect(c.ok).toBe(false);
    expect(c.issues.some((i) => i.path.endsWith("/cornerApproach/speedKmh") && i.level === "error")).toBe(true);
  });
  it("新旧対照表の行から改正後の束を作り直せる。基準の束は変えない", () => {
    const before = JSON.stringify(base);
    for (const id of ["b00-k00-v04", "b25-k35-v06", "bxx-k00-vsl", "b40-kxx-v08", "b30-k30-v06-a04", "bxx-kxx-v08-a02"]) {
      const d = draftArticles(base, parseKnobsId(id)!);
      expect(articleMap(applyDraftRows(base, d.rows))).toBe(articleMap(d.newArticles));
    }
    expect(JSON.stringify(base)).toBe(before);
  });
  it("幅の条件なしは各号を削り、自転車は歩道をどこでも通れる", () => {
    const k = parseKnobsId("b00-kxx-vsl")!;
    const d = draftArticles(base, k);
    expect(d.rows.filter((r) => !r.newText).map((r) => r.articlePath)).toEqual(["第六十三条の四第一項第一号", "第六十三条の四第一項第二号", "第六十三条の四第一項第三号"]);
    const s = draftSpec(gold, k);
    expect(s.mobilities.bicycle.zones.sidewalk.access.value).toBe("allowed");
    expect(readBackKnobs(d.newArticles).bicycle).toBe(0);
  });
  it("書き起こしの RuleSpec は型に合い、変えた場所だけが基準線と違う", () => {
    const s = draftSpec(gold, parseKnobsId("b25-k30-v04")!);
    expect(RuleSpec.safeParse(s).success).toBe(true);
    const ch = changedPathsOf(gold, s);
    expect(ch.every((p) => p.startsWith("/mobilities/bicycle/") || p.startsWith("/mobilities/escooter_sidewalk/"))).toBe(true);
    expect(s.mobilities.bicycle.zones.sidewalk.conditions).toContainEqual({ type: "min_width", zone: "sidewalk", minWidthM: 2.5 });
    expect(s.mobilities.escooter_sidewalk.zones.sidewalk.speedLimitKmh.value).toBe(4);
    expect(planName(parseKnobsId("b30-kxx-v06")!)).toBe("幅3m以上の歩道で自転車を通す案（時速6km）");
  });
});

const M = (convKm: number, riskUp: number, corners: number, sidewalkKmh = 10): CityMetrics => ({
  convKm, sidewalkKmh, km: { bicycle: { before: 0, after: 0 }, escooter_sidewalk: { before: 0, after: 0 }, delivery_robot: { before: 0, after: 0 } },
  riskUp, riskDown: 0, changedLinks: 0, changedLengthKm: 0, corners: { before: 64, after: corners, newlyDanger: 0, resolved: 0 },
  slope: { links: 0, riskUp: 0, riskDown: 0, cornersBefore: 0, cornersAfter: 0 },
});
describe("パレート最適と目標", () => {
  it("どの指標も悪くせずに、さらに良くできる案がほかにある案を除き、ない案（パレート最適）だけを残す。全部の指標で負ける相手がいない案（弱いパレート最適）とは違う", () => {
    const a = { id: "a", metrics: M(10, 5, 100) }, b = { id: "b", metrics: M(10, 6, 100) }, c = { id: "c", metrics: M(20, 9, 120) }, d = { id: "d", metrics: M(5, 0, 64) };
    expect(dominates(a.metrics, b.metrics)).toBe(true);
    expect(dominates(a.metrics, a.metrics)).toBe(false);
    expect([...paretoFront([a, b, c, d])].map((x) => x.id).sort()).toEqual(["a", "c", "d"]);
  });
  it("「危険を今より増やさない」は、簡易危険度が上がる区間がない案だけを、長い順に並べる", () => {
    const xs = [{ id: "a", metrics: M(10, 0, 100) }, { id: "b", metrics: M(30, 2, 100) }, { id: "c", metrics: M(20, 0, 300) }];
    expect(rankForGoal("safe", xs, M(0, 0, 64)).map((x) => x.id)).toEqual(["c", "a"]);
    expect(rankForGoal("corner", xs, M(0, 0, 64)).map((x) => x.id)).toEqual(["a", "c"]);
  });
  it("時速4kmの案は、速さの指標で負けるので、時速6km以上の案に勝てない（「時速6km以上に限る」でパレート最適の印は変わらない）", () => {
    const slow = M(30, 0, 64, 4), fast = M(10, 5, 300, 6);
    expect(dominates(slow, fast)).toBe(false);
    expect(isRealistic(slow)).toBe(false);
    expect(isRealistic(fast)).toBe(true);
    expect(isRealistic(M(1, 0, 64, 10))).toBe(true); // 徐行のまま（時速10kmとみなす）は含む
  });
  it("交差点の手前の速さは便利さの指標。規定のない案どうしの勝ち負けは変わらず、手前を遅くした案は角が減っても速さで負ける", () => {
    const at = (m: CityMetrics, cornerKmh: number) => ({ ...m, cornerKmh });
    const plain = M(70, 0, 592, 6), slowCorner = at(M(70, 0, 232, 6), 4);
    expect(dominates(slowCorner, plain)).toBe(false);
    expect(dominates(plain, slowCorner)).toBe(false);
    // 古い指標（cornerKmh がない）は sidewalkKmh と同じとみなす
    expect(dominates(M(10, 5, 100), M(10, 6, 100))).toBe(dominates(at(M(10, 5, 100), 10), at(M(10, 6, 100), 10)));
    // 交差点の手前の時速2kmは「現実的か要検討」
    expect(isRealistic(at(M(70, 0, 70, 6), 2))).toBe(false);
    expect(isRealistic(at(M(70, 0, 232, 6), 4))).toBe(true);
  });
});

describe.skipIf(!hasCity)("区内での評価（都市データがあるとき）", () => {
  it("デモと同じ組のひな形の読み取りは、デモの AI の読み取りと区内の指標がすべて同じ", () => {
    const city = loadCity(DATA);
    const before = screenCity(city, gold, gold, DEFAULT_BEHAVIOR);
    for (const [sid, id] of [["bike-sidewalk-3m", "b30-kxx-vsl"], ["bike-sidewalk-3m-6kmh", "b30-kxx-v06"], ["bike-sidewalk-3m-corner4kmh", "b30-kxx-vsl-a04"]]) {
      const a = cityMetrics(city, sample(sid).fixed.amended, gold, DEFAULT_BEHAVIOR, before);
      const b = cityMetrics(city, draftSpec(gold, parseKnobsId(id)!), gold, DEFAULT_BEHAVIOR, before);
      expect(b).toEqual(a);
    }
  }, 120000);
});

const EXPLORE = DATA + "inverse/explore.json";
describe.skipIf(!existsSync(EXPLORE))("探索の結果（data/inverse/explore.json）", () => {
  const d = existsSync(EXPLORE) ? JSON.parse(readFileSync(EXPLORE, "utf8")) : null;
  it("1MB 未満で、パレート最適の印は指標と食い違わない", () => {
    expect(statSync(EXPLORE).size).toBeLessThan(1024 * 1024);
    const items = d.candidates as { id: string; metrics: CityMetrics; pareto: boolean }[];
    const front = paretoFront(items);
    for (const x of items) expect(x.pareto).toBe(front.has(x));
    expect(d.counts.candidates).toBe(items.length);
    // 「全部の指標で負ける相手がいない案」（弱いパレート最適）は同点が多いのでずっと多い。画面と資料でこの言い方をしない理由（監査 final-tech 3）
    const vec = (m: CityMetrics) => Object.values(objectiveVector(m));
    const allWorse = (a: CityMetrics, b: CityMetrics) => { const x = vec(a), y = vec(b); return x.every((v, i) => v > y[i]); };
    const weak = items.filter((a) => !items.some((b) => b !== a && allWorse(a.metrics, b.metrics))).length;
    expect(weak).toBeGreaterThan(front.size);
  });
  it("現行法とデモには、主体ごとの止まりきれない角の数がある（画面の「今は254か所。うち…」に使う）", () => {
    const by = d.base.corners.byMobility;
    expect(by).toBeDefined();
    expect(Math.max(...Object.values(by as Record<string, { after: number }>).map((x) => x.after))).toBeLessThanOrEqual(d.base.corners.after);
    for (const s of d.samples) expect(s.metrics.corners.byMobility).toBeDefined();
  });
  it("パレート最適の案はすべて条文に書き起こしてあり、検査に通っている。既定の並び（時速6km以上）の上位 3 案は通りで確かめてある", () => {
    for (const x of d.candidates) if (x.pareto) expect(x.draft?.check.ok).toBe(true);
    // 並びの上位（6 + 9 件まで）に、前回までに確かめた案（keptFromPrevious）を足したもの
    expect(d.verified.length - (d.keptFromPrevious ?? []).length).toBeLessThanOrEqual(6 + 9);
    // 前の 13 件の AI の読み返しは、交差点の手前の軸を足した後も残っている
    expect(d.candidates.filter((x: any) => x.ai?.status === "done").length).toBeGreaterThanOrEqual(13);
    // 交差点の手前の速さの軸（2026-11-15）
    expect(d.counts.candidates).toBe(636);
    const byId = new Map(d.candidates.map((x: any) => [x.id, x]));
    for (const g of d.goals) {
      expect(g.rankingMin6.length).toBeGreaterThan(0);
      for (const id of g.rankingMin6) expect(isRealistic((byId.get(id) as any).metrics)).toBe(true);
      for (const id of g.rankingMin6.slice(0, 3)) expect(d.verified).toContain(id);
    }
    // 新しく AI に読み返させるのは 1 回 6 件まで。読み返していない案は「未実施」と書く
    for (const id of d.verified) expect(["done", "not_run", "error"]).toContain((byId.get(id) as any).ai?.status);
    for (const id of d.verified) expect(d.candidates.find((x: any) => x.id === id).street).toBeDefined();
    expect(d.samples.map((s: any) => s.candidateId)).toEqual(["b30-kxx-vsl", "b30-kxx-v06", "b30-kxx-vsl-a04"]);
  });
  it("新旧対照表の行は rowTable にまとめてあり、画面で戻すと、ひな形の書き起こしとまったく同じ行になる", () => {
    const e = expandInverse(structuredClone(d));
    for (const c of e.candidates) if (c.draft) expect(JSON.stringify(c.draft.rows)).toBe(JSON.stringify(draftArticles(base, parseKnobsId(c.id)!).rows));
  });
  it("目標の名前と説明は、explore.ts の GOALS と同じ。目標 1 の説明は、角が増えることを主語つきで先に言う（監査 opus3 任-d）", () => {
    expect(d.goals.map((g: any) => [g.id, g.label, g.description, g.axis])).toEqual(GOALS.map((g) => [g.id, g.label, g.description, g.axis]));
    expect(GOALS[0].description.startsWith("この目標の上位の案でも、新たに止まりきれなくなる角は出ます。")).toBe(true);
  });
});
