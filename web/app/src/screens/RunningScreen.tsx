// 手順 2「シミュレーション」。実行中だけ、条文の画面の右側（改正案の欄）に出す。画面は切り替えない。終われば自動でまとめへ移る。
import { useEffect, useState } from "react";
import { articleTitle, fmtElapsed } from "../copy.ts";
import { IS_STATIC } from "../api.ts";
import { Banner, Button, Disclosure, Progress, StepNav, type StepItem } from "../components/dads.tsx";
import { keyOf } from "../components/DiffTable.tsx";
import { amendmentsBetween } from "../lib/amend.ts";
import { diffChars } from "../lib/text.ts";
import type { Lab } from "../App.tsx";

const STAGE_TEXT: Record<string, { title: string; now: string }> = {
  base: { title: "現行法の条文の読み取り", now: "現行法の条文を確かめています" },
  amend: { title: "書き換えた条文の読み取り", now: "条文から通行ルールを読み取っています" },
  city: { title: "千代田区の道路への当てはめ", now: "千代田区の道路に当てはめています" },
  street: { title: "主な通りのシミュレーション（1本）", now: "影響の大きい通りをシミュレーションしています" },
  summary: { title: "結果のまとめ", now: "結果をまとめています" },
};

/** 本文（段階・経過時間・読み取っている条文）。下端の「中止」は LawScreen の右側の下端に置く */
export function RunningPanel({ lab, headingRef }: { lab: Lab; headingRef: React.RefObject<HTMLHeadingElement> }) {
  const r = lab.running!;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (r.error) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [r.error]);
  const stages = r.stages.length ? r.stages : ["base", "amend", "city", "street", "summary"];
  const idx = Math.max(0, stages.indexOf(r.stage ?? stages[0]));
  const rows = amendmentsBetween(lab.base, r.articles);
  const nAmend = rows.length;
  const items: StepItem[] = stages.map((s, i) => ({
    title: s === "amend" ? `書き換えた条文の読み取り（${nAmend}か所）` : STAGE_TEXT[s]?.title ?? s,
    state: i < idx ? "completed" : i === idx ? "reached" : "default",
    current: i === idx,
  }));
  const value = Math.round((idx / stages.length) * 100);
  const nowText = STAGE_TEXT[stages[idx]]?.now ?? "処理しています";

  return (
    <div className="pls-running" role="region" aria-labelledby="running-h">
      <hgroup className="dads-heading pls-h1 pls-running__head" data-size="24">
        <p className="dads-heading__shoulder">手順2／3</p>
        <h2 className="dads-heading__heading" id="running-h" ref={headingRef} tabIndex={-1}>{r.error ? "シミュレーションを実行できませんでした" : "シミュレーション中"}</h2>
      </hgroup>
      {r.error ? (
        <Banner type="error" title={r.error.title} role="alert"
          actions={<>
            <Button type="outline" onClick={lab.backToLaw}>条文に戻る</Button>
            {r.error.settings && <Button type="outline" onClick={lab.openSettings}>設定を開く</Button>}
            {/* 公開版では、もう一度実行しても結果は変わらないので出さない（監査 opus2 必-3） */}
            {!IS_STATIC && <Button type="solid-fill" onClick={lab.run}>もう一度実行</Button>}
          </>}>
          <p>{r.error.body}</p>
        </Banner>
      ) : (
        <>
          <p className="pls-now" aria-hidden="true">{nowText}</p>
          <div className="pls-progress-row">
            <Progress value={value} label={`${idx + 1}/${stages.length}　経過 ${fmtElapsed((now - r.startedAt) / 1000)}`} />
          </div>
          <StepNav steps={items} label="処理の段階" orientation="vertical" nav={false} />
          {(stages[idx] === "amend" || stages[idx] === "base") && rows.length > 0 && (
            <section aria-labelledby="reading-h">
              <h2 id="reading-h" className="pls-h3">読み取っている条文</h2>
              <ul className="pls-reading">
                {rows.map((row) => {
                  const a = r.articles.find((x) => keyOf(x) === keyOf(row));
                  const added = diffChars(row.oldText, row.newText).filter((p) => p.kind === "add").map((p) => p.text).join("…");
                  return <li key={keyOf(row)}><span className="pls-reading__path">{a ? articleTitle(a) : row.articlePath}</span>{added && <> 「{added.length > 80 ? `${added.slice(0, 80)}…` : added}」</>}</li>;
                })}
              </ul>
            </section>
          )}
        </>
      )}
      {r.log.length > 0 && (
        <Disclosure summary="詳細な記録">
          <ul className="pls-log">{r.log.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </Disclosure>
      )}
    </div>
  );
}
