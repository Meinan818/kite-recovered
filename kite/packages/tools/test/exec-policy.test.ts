import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateCommand, suggestRules, addRules, ruleMatches, describeRule, commandSegments, type CommandRule } from "../src/index.ts";

const allow = (...prefix: string[]): CommandRule => ({ prefix, decision: "allow" });

test("前缀匹配：按词比较，不按字符串前缀", () => {
  assert.equal(ruleMatches(allow("npm", "test"), ["npm", "test"]), true);
  assert.equal(ruleMatches(allow("npm", "test"), ["npm", "test", "--", "--watch"]), true);
  assert.equal(ruleMatches(allow("npm", "test"), ["npm", "testx"]), false);
  assert.equal(ruleMatches(allow("npm", "test"), ["npm", "install"]), false);
  // Windows：程序名去路径/后缀、不分大小写
  assert.equal(ruleMatches(allow("npm", "test"), ["C:\\Program Files\\nodejs\\npm.cmd", "test"]), true);
  assert.equal(ruleMatches(allow("git", "status"), ["GIT.EXE", "status"]), true);
});

test("复合命令拆开逐条判，最严的说了算（Codex execpolicy 同款）", () => {
  const rules = [allow("npm", "test"), allow("git", "status"), { prefix: ["rm"], decision: "deny" } as CommandRule];
  assert.equal(evaluateCommand("npm test", rules).decision, "allow");
  assert.equal(evaluateCommand("npm test && git status", rules).decision, "allow");
  assert.equal(evaluateCommand("npm test && rm -rf src", rules).decision, "deny");
  assert.equal(evaluateCommand("npm test; curl x", rules).decision, "ask"); // curl 没规则 → 问
  assert.equal(evaluateCommand("npm test | tee out.txt", rules).decision, "ask");
  assert.equal(evaluateCommand("npm test || echo fail", rules).decision, "ask");
  assert.equal(evaluateCommand('bash -c "npm test && rm x"', rules).decision, "deny"); // 包装层里的也拆
  assert.equal(evaluateCommand('cmd /c "npm test & del a.txt"', [...rules, { prefix: ["del"], decision: "deny" }]).decision, "deny");
  assert.equal(evaluateCommand("npm test", []).decision, "ask");
  // 同一段命中多条：最严的胜出
  assert.equal(evaluateCommand("git push origin", [allow("git"), { prefix: ["git", "push"], decision: "ask" }]).decision, "ask");
  const v = evaluateCommand("npm test && ls", rules);
  assert.deepEqual(v.segments.map((x) => x.decision), ["allow", "ask"]);
});

test("拆段：引号内的分隔符不切；Windows 路径反斜杠保留", () => {
  assert.deepEqual(commandSegments(`echo "a && b" && ls`), [["echo", "a && b"], ["ls"]]);
  assert.deepEqual(commandSegments(`C:\\tools\\rg.exe -n "x y" src\\a.ts`), [["C:\\tools\\rg.exe", "-n", "x y", "src\\a.ts"]]);
  assert.deepEqual(commandSegments(`FOO=1 env BAR=2 npm test`), [["npm", "test"]]);
  assert.deepEqual(commandSegments(`powershell -NoProfile -Command "npm test; git status"`), [["npm", "test"], ["git", "status"]]);
});

test("“总是允许”建议规则：每段一条，记到子命令", () => {
  const p = (c: string) => suggestRules(c).map((r) => r.prefix.join(" "));
  assert.deepEqual(p("npm test -- --watch"), ["npm test"]);
  assert.deepEqual(p("npm run build"), ["npm run build"]);
  assert.deepEqual(p("git -C sub status -s"), ["git status"]);
  assert.deepEqual(p("python -m pytest -q"), ["python -m pytest"]);
  assert.deepEqual(p("node scripts/x.js --y"), ["node scripts/x.js"]);
  assert.deepEqual(p("ls -la && npm test && ls"), ["ls", "npm test"]);
  assert.deepEqual(p("C:\\nodejs\\npm.cmd test"), ["npm test"]);
  assert.ok(suggestRules("npm test").every((r) => r.decision === "allow"));
  assert.equal(describeRule(allow("npm", "test")), "npm test 开头允许");
});

test("合并规则：同前缀后来的覆盖", () => {
  const r = addRules([allow("npm", "test")], [{ prefix: ["npm", "test"], decision: "deny" }, allow("ls")]);
  assert.equal(r.length, 2);
  assert.equal(evaluateCommand("npm test", r).decision, "deny");
});

test("包装命令只给一次性批准：suggestRules 不给规则", () => {
  for (const c of [
    'bash -c "npm test"', "sh -lc 'git status'", "cmd /c npm test",
    "powershell -Command npm test", "pwsh -c npm test", "sudo npm test",
    "env FOO=1 npm test", "timeout 10 npm test", "npm test && bash -c 'ls'",
  ]) assert.deepEqual(suggestRules(c), [], c);
  assert.ok(suggestRules("npm test").length > 0, "普通命令照常给规则");
  assert.ok(suggestRules("git status -s").length > 0);
});
