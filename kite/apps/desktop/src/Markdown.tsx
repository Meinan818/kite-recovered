/** 轻量 Markdown：标题 / 段落 / 列表 / 表格 / 代码块 / 引用 / 粗体 / 行内代码。 */
import React, { memo, type ReactNode } from "react";

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let last = 0, key = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0]!;
    if (tok.startsWith("**")) out.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={key++}>{tok.slice(1, -1)}</code>);
    else out.push(<em key={key++}>{tok.slice(1, -1)}</em>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((s) => s.trim());
}

function renderBlocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0, key = 0;
  const para: string[] = [];
  const flushPara = () => {
    if (!para.length) return;
    blocks.push(
      <p key={key++}>
        {para.map((l, j) => (
          <span key={j}>{inline(l)}{j < para.length - 1 && <br />}</span>
        ))}
      </p>,
    );
    para.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i]!;
    // 代码块
    if (/^```/.test(line.trim())) {
      flushPara();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!.trim())) { buf.push(lines[i]!); i++; }
      i++;
      blocks.push(<pre key={key++} className="md-code"><code>{buf.join("\n")}</code></pre>);
      continue;
    }
    // 标题
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      const level = Math.min(3, h[1]!.length);
      const Tag = (`h${level}`) as "h1" | "h2" | "h3";
      blocks.push(<Tag key={key++} className="md-h">{inline(h[2]!)}</Tag>);
      i++;
      continue;
    }
    // 表格
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]!)) {
      flushPara();
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) { rows.push(splitRow(lines[i]!)); i++; }
      blocks.push(
        <div key={key++} className="md-table-wrap">
          <table className="md-table">
            <thead><tr>{header.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    // 列表
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      flushPara();
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*([-*]|\d+\.)\s+/, ""));
        i++;
      }
      const Tag = ordered ? "ol" : "ul";
      blocks.push(<Tag key={key++} className="md-list">{items.map((it, j) => <li key={j}>{inline(it)}</li>)}</Tag>);
      continue;
    }
    // 引用
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) { buf.push(lines[i]!.replace(/^\s*>\s?/, "")); i++; }
      blocks.push(<blockquote key={key++}>{buf.map((l, j) => <p key={j}>{inline(l)}</p>)}</blockquote>);
      continue;
    }
    // 分隔线
    if (/^\s*---+\s*$/.test(line)) {
      flushPara();
      blocks.push(<hr key={key++} />);
      i++;
      continue;
    }
    // 空行
    if (!line.trim()) { flushPara(); i++; continue; }
    // 段落
    para.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

/**
 * 按空行把正文切成块（代码围栏里的空行不切）。流式输出时前面的块文字不变，
 * memo 按字符串比较直接跳过，只有最后一块重新解析、重新渲染。
 */
export function splitChunks(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let cur: string[] = [], fence = false;
  for (const l of lines) {
    if (/^```/.test(l.trim())) fence = !fence;
    if (!fence && !l.trim()) { if (cur.length) { out.push(cur.join("\n")); cur = []; } continue; }
    cur.push(l);
  }
  if (cur.length) out.push(cur.join("\n"));
  return out;
}

const Chunk = memo(function Chunk({ text }: { text: string }) {
  return <>{renderBlocks(text)}</>;
});

export function Markdown({ text }: { text: string }) {
  return <>{splitChunks(text).map((c, i) => <Chunk key={i} text={c} />)}</>;
}
