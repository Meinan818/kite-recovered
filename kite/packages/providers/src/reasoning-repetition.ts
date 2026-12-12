/**
 * 思考复读保护（自研引擎 + Codex 桥共用，放在 openai-chat 的流读取里）
 * ------------------------------------------------------------
 * Ported from Tianshu Harness (https://github.com/huiliyi37/Tianshu-harness, commit 2d0b22e,
 * Copyright 2025-2026 Tianshu Contributors, Apache-2.0): src/api/reasoning-repetition.ts
 * （判定口径：最近 128 个非空行里，≤32 字符的短句只有 ≤3 种却占 ≥95%）。
 * MODIFIED by Kite, 2026-12-13：错误文案改中文；纠正指令改成 Kite 自己的措辞；
 * 加 "reasoning-repeat" 提示标记，供上层识别；其余阈值与算法保持原样。
 *
 * 为什么存在：DeepSeek flash 在长对话里偶尔会把同几句短话（“好的，继续。”之类）一直复读下去，
 * 烧 token 又没产出。命中后：丢掉这段思考 → 追加一句纠正 → 重来一次；第二次还犯才报错。
 */

/** 终态错误：思考陷入短句复读（第二次命中，或不能丢弃已吐出的思考时抛出） */
export class ReasoningRepetitionError extends Error {
  constructor() {
    super("模型的思考陷入了复读（同几句短话一直重复），已中止。可以新开一个对话，或换个模型再试。");
    this.name = "ReasoningRepetitionError";
  }
}

const WINDOW_LINES = 128;
const MAX_LINE_CHARS = 32;
const MAX_DISTINCT_PHRASES = 3;
const MIN_REPEATED_LINES = Math.ceil(WINDOW_LINES * 0.95);

/**
 * 命中后追加在请求末尾的纠正指令（只进本次重发的请求副本，不进对话历史；前缀字节不变，不伤缓存）。
 * 重发时必须同时丢掉那段退化的思考——把它回放回去会让模型接着打转。
 */
export const REASONING_REPETITION_CORRECTION =
  "<system-reminder>\n"
  + "[reasoning-repeat] 你上一轮的思考陷入了重复：同一句话被反复输出。请换一种方式继续——"
  + "要么用不同的措辞推进一个具体的新步骤，要么直接给出结论；不要再次重复同一句。\n"
  + "</system-reminder>";

/**
 * 与分块边界无关、内存有界的检测器：喂思考增量，命中就抛 ReasoningRepetitionError。
 * 长行（>32 字符）算“新内容”，不计入重复；空行不撑大窗口。健康的长推理不会误中。
 */
export class ReasoningRepetitionGuard {
  private line = "";
  private longLine = false;
  private window: Array<string | null> = [];

  push(delta: string): void {
    for (const char of delta) {
      if (char !== "\n") {
        if (!this.longLine) {
          this.line += char;
          if (this.line.length > MAX_LINE_CHARS) this.longLine = true;
        }
        continue;
      }
      const line = this.line.trim();
      if (this.longLine || line) {
        this.window.push(this.longLine ? null : line);
        if (this.window.length > WINDOW_LINES) this.window.shift();
        if (this.window.length === WINDOW_LINES) {
          const counts = new Map<string, number>();
          for (const entry of this.window) if (entry !== null) counts.set(entry, (counts.get(entry) ?? 0) + 1);
          const repeated = [...counts.values()].sort((a, b) => b - a).slice(0, MAX_DISTINCT_PHRASES).reduce((s, c) => s + c, 0);
          if (repeated >= MIN_REPEATED_LINES) throw new ReasoningRepetitionError();
        }
      }
      this.line = "";
      this.longLine = false;
    }
  }
}
