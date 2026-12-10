import { parseDiff } from "./diff.ts";
/** 轻量 diff 视图：行号 + 红绿底色。Monaco 太重，等需要并排对比时再按需加载。 */
export function DiffView({ diff }: { diff: string }) {
  return (
    <div className="diff">
      {parseDiff(diff).map((l, i) => (
        <div key={i} className={"dl " + l.kind}>
          <span className="no">{l.oldNo ?? ""}</span><span className="no">{l.newNo ?? ""}</span>
          <span className="sg">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span><span className="tx">{l.kind === "hunk" ? l.text : l.text || " "}</span>
        </div>
      ))}
    </div>
  );
}
