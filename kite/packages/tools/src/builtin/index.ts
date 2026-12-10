import { ToolRegistry } from "../registry.ts";
import { readFile, writeFile, editFile, listDir } from "./files.ts";
import { search, findFiles } from "./search.ts";
import { runCommand, shellFor } from "./shell.ts";
import { webFetch, webSearch } from "./web.ts";

export { webFetch, webSearch, readFile, writeFile, editFile, listDir, search, findFiles, runCommand, shellFor };

/** 内置工具全家桶：核心默认用它；想加/换工具就自己 new ToolRegistry() 再逐个 register */
export function createDefaultRegistry(): ToolRegistry {
  return new ToolRegistry().register(readFile).register(listDir).register(search).register(findFiles).register(writeFile).register(editFile).register(runCommand).register(webFetch).register(webSearch);
}
