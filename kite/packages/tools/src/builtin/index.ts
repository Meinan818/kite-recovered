import { ToolRegistry } from "../registry.ts";
import { readFile, writeFile, editFile, listDir } from "./files.ts";
import { applyPatch } from "./apply-patch.ts";
import { search, findFiles } from "./search.ts";
import { repoMap } from "./repo-map.ts";
import { runCommand, shellFor } from "./shell.ts";
import { webFetch, webSearch } from "./web.ts";
import { execStart, execPoll, execInput, execStop } from "./exec-session.ts";
import { browserOpen, browserSnapshot, browserClick, browserType, browserPress, browserScreenshot, browserClose } from "../browser.ts";

export { webFetch, webSearch, readFile, writeFile, editFile, applyPatch, listDir, search, findFiles, repoMap, runCommand, shellFor };
export { buildRepoMap, extractSymbols, extractImports } from "./repo-map.ts";
export { parsePatch, patchPaths } from "./apply-patch.ts";
export { execStart, execPoll, execInput, execStop, execSessions, ExecSessionManager, closeExecSessions, closeAllExecSessions, type ExecSessionInfo } from "./exec-session.ts";
export { browserOpen, browserSnapshot, browserClick, browserType, browserPress, browserScreenshot, browserClose, browserTools } from "../browser.ts";

/** 内置工具全家桶：核心默认用它；想加/换工具就自己 new ToolRegistry() 再逐个 register */
export function createDefaultRegistry(): ToolRegistry {
  return new ToolRegistry().register(readFile).register(listDir).register(search).register(findFiles).register(repoMap).register(writeFile).register(editFile).register(applyPatch).register(runCommand).register(execStart).register(execPoll).register(execInput).register(execStop).register(webFetch).register(webSearch)
    .register(browserOpen).register(browserSnapshot).register(browserClick).register(browserType).register(browserPress).register(browserScreenshot).register(browserClose);
}
