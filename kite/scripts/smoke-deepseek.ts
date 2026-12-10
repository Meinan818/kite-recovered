/** DeepSeek 真实冒烟：两种接口各发一句，打印结果。需要环境变量 DEEPSEEK_API_KEY。 */
import { createProvider, collect, PRESETS } from "../packages/providers/src/index.ts";
const apiKey = process.env.DEEPSEEK_API_KEY ?? "";
for (const [id, p] of Object.entries(PRESETS)) {
  try {
    const r = await collect(createProvider({ id, ...p, apiKey }).stream({ model: process.env.KITE_MODEL ?? "deepseek-flash", messages: [{ role: "user", content: "只回复 ok" }], maxTokens: 20 }));
    console.log(id, "OK", JSON.stringify(r));
  } catch (e) { console.log(id, "FAIL", (e as Error).message); }
}
