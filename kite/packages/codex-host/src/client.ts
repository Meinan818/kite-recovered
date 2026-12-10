/**
 * codex app-server 的 JSON-RPC 客户端（stdio，每行一条 JSON）
 * ------------------------------------------------------------
 * 三类消息：
 *   我们 → codex：请求（带 id）与通知（initialized）
 *   codex → 我们：响应（id 对上）、通知（item/*、turn/* …）、服务端请求（审批等，要回复）
 *
 * 类型来自 `codex app-server generate-ts` 生成的 ./protocol（codex 0.175.0）。
 * 升级 codex 时重新生成：npm run gen-protocol -w @kite/codex-host
 */
import { EventEmitter } from "node:events";
import readline from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ClientRequest } from "./protocol/ClientRequest";
import type { InitializeParams } from "./protocol/InitializeParams";
import type { InitializeResponse } from "./protocol/InitializeResponse";
import type { RequestId } from "./protocol/RequestId";
import type { ServerNotification } from "./protocol/ServerNotification";
import type { ServerRequest } from "./protocol/ServerRequest";
import type { CommandExecutionRequestApprovalResponse } from "./protocol/v2/CommandExecutionRequestApprovalResponse";
import type { FileChangeRequestApprovalResponse } from "./protocol/v2/FileChangeRequestApprovalResponse";
import type { PermissionsRequestApprovalResponse } from "./protocol/v2/PermissionsRequestApprovalResponse";
import type { ThreadStartParams } from "./protocol/v2/ThreadStartParams";
import type { ThreadStartResponse } from "./protocol/v2/ThreadStartResponse";
import type { Turn } from "./protocol/v2/Turn";
import type { TurnInterruptResponse } from "./protocol/v2/TurnInterruptResponse";
import type { TurnStartParams } from "./protocol/v2/TurnStartParams";
import type { TurnStartResponse } from "./protocol/v2/TurnStartResponse";
import type { UserInput } from "./protocol/v2/UserInput";

export type ClientMethod = ClientRequest["method"];
export type ParamsOf<M extends ClientMethod> = Extract<ClientRequest, { method: M }>["params"];

/** 已知方法的返回类型；其它方法返回 unknown，调用方自己断言 */
interface KnownResults {
  initialize: InitializeResponse;
  "thread/start": ThreadStartResponse;
  "turn/start": TurnStartResponse;
  "turn/interrupt": TurnInterruptResponse;
}
export type ResultOf<M extends ClientMethod> = M extends keyof KnownResults ? KnownResults[M] : unknown;

export type NotificationMethod = ServerNotification["method"];
export type NotificationOf<M extends NotificationMethod> = Extract<ServerNotification, { method: M }>["params"];

export type ServerRequestMethod = ServerRequest["method"];

/** 审批回复（v2 方法 + 旧版兼容方法） */
export interface ApprovalReplies {
  "item/commandExecution/requestApproval": CommandExecutionRequestApprovalResponse;
  "item/fileChange/requestApproval": FileChangeRequestApprovalResponse;
  "item/permissions/requestApproval": PermissionsRequestApprovalResponse;
}

/**
 * 服务端请求处理器：返回值就是回复给 codex 的 result。
 * 抛错则回 JSON-RPC error。未注册处理器时：审批类一律拒绝（安全默认），其它回 method not found。
 */
export type ServerRequestHandler = (req: ServerRequest) => Promise<unknown> | unknown;

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

interface Pending { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string }

/** 拒绝审批时的默认回复（未设置 handler 时使用） */
export function declineReply(req: ServerRequest): unknown {
  switch (req.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: "decline" };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: "denied" };
    case "item/permissions/requestApproval":
      return { permissions: {}, scope: "turn" };
    default:
      throw new JsonRpcError(-32601, `Kite 未实现服务端请求 ${req.method}`);
  }
}

/** 同意审批（本回合内） */
export function acceptReply(req: ServerRequest): unknown {
  switch (req.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: "accept" };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: "approved" };
    case "item/permissions/requestApproval":
      return { permissions: req.params.permissions, scope: "turn" };
    default:
      return declineReply(req);
  }
}

export class CodexAppServerClient extends EventEmitter {
  private readonly out: Writable;
  private nextId = 1;
  private readonly pending = new Map<RequestId, Pending>();
  private handler: ServerRequestHandler | undefined;
  private closed = false;
  /** 收到的原始行（调试用，可选） */
  onRawLine: ((dir: "in" | "out", line: string) => void) | undefined;

  constructor(input: Readable, output: Writable) {
    super();
    this.out = output;
    const rl = readline.createInterface({ input });
    rl.on("line", (line) => this.onLine(line));
    rl.on("close", () => this.dispose(new Error("codex app-server 的输出流已关闭")));
  }

  /** 设置审批等服务端请求的处理器 */
  setServerRequestHandler(h: ServerRequestHandler | undefined): void {
    this.handler = h;
  }

  /** 发请求并等结果 */
  request<M extends ClientMethod>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
    if (this.closed) return Promise.reject(new Error(`连接已关闭，无法调用 ${method}`));
    const id = this.nextId++;
    return new Promise<ResultOf<M>>((resolve, reject) => {
      this.pending.set(id, { resolve: (v) => resolve(v as ResultOf<M>), reject, method });
      this.send({ id, method, params });
    });
  }

  /** 发通知（无回复） */
  notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params });
  }

  /** 订阅某种通知（带类型） */
  onNotification<M extends NotificationMethod>(method: M, fn: (params: NotificationOf<M>) => void): () => void {
    const wrapped = (p: unknown) => fn(p as NotificationOf<M>);
    this.on(`n:${method}`, wrapped);
    return () => this.off(`n:${method}`, wrapped);
  }

  /** 订阅所有通知 */
  onAnyNotification(fn: (n: ServerNotification) => void): () => void {
    this.on("notification", fn);
    return () => this.off("notification", fn);
  }

  // ---------- 便捷方法 ----------

  async initialize(clientInfo: InitializeParams["clientInfo"] = { name: "kite", title: "Kite", version: "0.0.1" }): Promise<InitializeResponse> {
    const r = await this.request("initialize", { clientInfo, capabilities: { experimentalApi: false, requestAttestation: false } } as ParamsOf<"initialize">);
    this.notify("initialized", {});
    return r;
  }

  startThread(params: ThreadStartParams): Promise<ThreadStartResponse> {
    return this.request("thread/start", params);
  }

  /** 发起一个回合（纯文本输入的简写） */
  startTurn(threadId: string, input: string | UserInput[], extra: Omit<TurnStartParams, "threadId" | "input"> = {}): Promise<TurnStartResponse> {
    const items: UserInput[] = typeof input === "string" ? [{ type: "text", text: input, text_elements: [] }] : input;
    return this.request("turn/start", { ...extra, threadId, input: items });
  }

  /** 等某个回合结束（turn/completed），返回最终 Turn */
  waitTurnCompleted(threadId: string, turnId?: string, timeoutMs = 300_000): Promise<Turn> {
    return new Promise<Turn>((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(`等待 turn/completed 超时（${timeoutMs}ms）`)); }, timeoutMs);
      const off = this.onNotification("turn/completed", (p) => {
        if (p.threadId !== threadId || (turnId && p.turn.id !== turnId)) return;
        clearTimeout(timer);
        off();
        resolve(p.turn);
      });
    });
  }

  close(): void {
    this.dispose(new Error("客户端已关闭"));
  }

  // ---------- 内部 ----------

  private send(msg: unknown): void {
    const line = JSON.stringify(msg);
    this.onRawLine?.("out", line);
    this.out.write(line + "\n");
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    this.onRawLine?.("in", line);
    let m: { id?: RequestId; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      this.emit("stray", line);
      return;
    }
    // 1) 响应
    if (m.id !== undefined && m.method === undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new JsonRpcError(m.error.code, `${p.method} 失败：${m.error.message}`, m.error.data));
      else p.resolve(m.result);
      return;
    }
    // 2) 服务端请求
    if (m.id !== undefined && m.method !== undefined) {
      void this.answerServerRequest({ id: m.id, method: m.method, params: m.params } as ServerRequest);
      return;
    }
    // 3) 通知
    if (m.method !== undefined) {
      const n = { method: m.method, params: m.params } as ServerNotification;
      this.emit("notification", n);
      this.emit(`n:${m.method}`, m.params);
    }
  }

  private async answerServerRequest(req: ServerRequest): Promise<void> {
    try {
      const result = this.handler ? await this.handler(req) : declineReply(req);
      this.send({ id: req.id, result });
    } catch (e) {
      const code = e instanceof JsonRpcError ? e.code : -32603;
      this.send({ id: req.id, error: { code, message: e instanceof Error ? e.message : String(e) } });
    }
  }

  private dispose(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.emit("close", err);
  }
}
