/** 桌宠第一批：三只迷你蟹各有外观/性格、跟 agent 状态联动的状态动画、摸头 / 拎起 / 投喂 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PetWorld, renderPets, PET_TOKENS_DARK, GY, SH, topH, halfW, CLICK_GAP, LAZY_DOZE, MINI_SET, MINI_PERSONA, MINI_PAL, CRAB_LEG_HELD, PIX_STAR, type PetCtx, type Pet } from "../src/index.ts";

const mk = (o: Partial<ConstructorParameters<typeof PetWorld>[0]> = {}) => new PetWorld({ width: 440, seed: 9, season: "none", extWeather: true, ...o });
const run = (w: PetWorld, sec: number, each?: () => void) => { for (let i = 0; i < Math.round(sec * 60); i++) { w.step(); each?.(); } };
const click = (w: PetWorld, p: Pet) => { w.press(p.x, GY - p.y - 3); w.release(p.x, GY - p.y - 3); };
/** 记下每次 fillRect 的颜色和位置 */
const rec = (w: PetWorld) => { const calls: { c: string; x: number; y: number; w: number; h: number }[] = []; const ctx: PetCtx = { fillStyle: "", fillRect(x, y, ww, h) { calls.push({ c: String(this.fillStyle), x, y, w: ww, h }); }, clearRect() {} }; renderPets(w, ctx, PET_TOKENS_DARK); return calls; };

test("三只迷你蟹：体型不同（宽×高）、每套精灵尺寸一致、拎起挣扎 4 帧", () => {
  const dims = MINI_PERSONA.map((k) => { const s = MINI_SET[k]; return `${s.n[0]!.length}x${s.n.length}`; });
  assert.deepEqual(dims, ["7x5", "9x5", "7x4"], "学霸 7×5 端正、懒虫 9×5 圆胖、活宝 7×4 最小");
  for (const k of MINI_PERSONA) {
    const s = MINI_SET[k], wd = s.n[0]!.length, ht = s.n.length;
    for (const g of [s.n, s.a, s.up, s.L, s.sleep, ...s.held]) assert.ok(g.length === ht && g.every((r) => r.length === wd), `${k} 每帧 ${wd}×${ht}`);
    assert.equal(new Set(s.held.map((g) => g.join("/"))).size, 4, `${k} 被拎起 4 帧各不相同`);
  }
  assert.equal(new Set(CRAB_LEG_HELD.map((g) => g.join("/"))).size, 4, "大螃蟹蹬腿 4 帧");
  assert.equal(PIX_STAR.length, 4, "小星星 4 帧");
  const w = mk(); const [a, b, c] = w.minis as [Pet, Pet, Pet];
  assert.deepEqual([a.persona, b.persona, c.persona], ["nerd", "lazy", "buddy"]);
  assert.ok(halfW(b) > halfW(a) && topH(c) < topH(a), "懒虫最宽、活宝最矮");
  assert.ok(topH(b) <= 10 && topH(w.crab) === 16, "桌宠高度不增加");
  assert.notEqual(MINI_PAL.nerd.X, MINI_PAL.buddy.X); // 同是螃蟹橙一家，深浅略不同
});

test("一眼能分：学霸画眼镜（浅色镜片）、活宝眼睛有高光、懒虫半睁眼", () => {
  const w = mk(); run(w, 0.2);
  w.minis.forEach((m, i) => { m.x = 150 + i * 70; m.act = w.A.do(99, (q) => { q.pose = "stand"; }); m.forced = true; m.blinkAt = 999; });
  run(w, 0.05);
  const calls = rec(w), near = (m: Pet) => calls.filter((k) => Math.abs(k.x - m.x) < 9 && k.y > GY - 14 && k.y < GY);
  const [nerd, lazy, buddy] = w.minis as [Pet, Pet, Pet];
  assert.ok(near(nerd).some((k) => k.c === "#f1e4da") && near(nerd).some((k) => k.c === "#2a1f1d"), "学霸：镜片 + 镜框");
  assert.ok(!near(lazy).some((k) => k.c === "#f1e4da" || k.c === "#2a1f1d") && !near(buddy).some((k) => k.c === "#2a1f1d"), "只有学霸戴眼镜");
  assert.ok(near(buddy).some((k) => k.c.startsWith("rgba(255,255,255")), "活宝亮眼");
  assert.ok(near(lazy).some((k) => k.c === MINI_PAL.lazy.E && k.h === 1 && k.w === 2), "懒虫半睁眼（只画下半格）");
});

test("思考：大螃蟹冒省略号 + 挠头（多帧），迷你蟹头顶小点", () => {
  const w = mk(); run(w, 0.3); w.setAgent("thinking"); run(w, 3);
  const poses = new Set<string>(); run(w, 2.5, () => poses.add(w.crab.pose));
  assert.ok(w.crab.think && w.minis.every((m) => m.think), "都在想");
  assert.ok(poses.has("L") && poses.has("stand"), "挠头：单钳一举一放");
  const calls = rec(w); assert.ok(calls.length > 0);
});

test("敲代码：迷你蟹各自小键盘，左-停-右-停 4 帧；大螃蟹在大键盘", () => {
  const w = mk(); run(w, 0.3); w.setAgent("run"); run(w, 4);
  const frames = new Set<number>(), poses = new Set<string>(); run(w, 1.5, () => { frames.add(w.minis[0]!.kbd); poses.add(w.minis[0]!.pose); });
  assert.ok(w.minis.every((m) => m.act?.name === "minitype" || m.kbd > 0), "三只都在敲");
  assert.deepEqual([...frames].sort(), [1, 2, 3, 4], "4 帧");
  assert.ok(poses.has("L") && poses.has("R"));
  assert.equal(w.kb.vis, 1); assert.equal(w.crab.act?.name, "type");
  // 读改时：学霸、懒虫敲键盘，活宝还是跟着大螃蟹搬文件
  w.setAgent("edit"); run(w, 4);
  assert.ok(w.minis[0]!.kbd > 0 && w.minis[1]!.kbd > 0 && w.minis[2]!.kbd === 0);
});

test("等你批准：迷你蟹举小牌看审批卡，不挡卡片；大螃蟹照旧举大牌", () => {
  const w = mk(); run(w, 0.3); w.setAgent("approval"); run(w, 4);
  assert.equal(w.crab.carry, "sign");
  for (const m of w.minis) { assert.ok(m.msign, "举牌"); assert.ok(m.x < w.L.cx - 85, "在审批卡左边外面"); assert.ok(m.gdx > 0 || m.face > 0, "朝卡片看"); }
  const xs = w.minis.map((m) => m.x).sort((a, b) => a - b); for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! - xs[i - 1]! >= 14, "不挤成一团");
});

test("出错：愣住（大白眼）+ 冒汗；完成：庆祝跳 + 小星星", () => {
  const w = mk(); run(w, 0.3); w.setAgent("run"); run(w, 3);
  w.pulse("error"); let shock = 0, sweat = 0; run(w, 1.6, () => { if (w.minis.some((m) => m.emo === "shock") && w.crab.emo === "shock") shock++; sweat = Math.max(sweat, w.parts.filter((q) => q.type === "sweat").length); });
  assert.ok(shock > 10, "愣住一会儿"); assert.ok(sweat >= 3, "冒汗");
  w.setAgent("idle"); w.pulse("done"); let stars = 0, happy = false, air = false;
  run(w, 2, () => { stars = Math.max(stars, w.parts.filter((q) => q.type === "star").length); if (w.minis.every((m) => m.emo === "happy")) happy = true; if (w.minis.some((m) => m.air)) air = true; });
  assert.ok(stars >= 6 && happy && air, "跳、开心、星星");
});

test("空闲：懒虫先站着打盹 Zzz，别的还醒着；再久全员睡（原来的睡觉不变）", () => {
  const w = mk(); run(w, LAZY_DOZE - 1);
  const lazy = w.minis[1]!; assert.notEqual(lazy.emo, "doze", "12 秒前不打盹");
  let k = 0, z = false; while (lazy.emo !== "doze" && k++ < 60 * 20) w.step();
  assert.equal(lazy.emo, "doze"); assert.ok(lazy.eyeClosed && w.idleT < 40, "40 秒全员睡之前，懒虫先打盹");
  assert.notEqual(w.crab.pose, "sleep");
  for (let i = 0; i < 150; i++) { w.step(); if (w.parts.some((q) => q.type === "z")) z = true; } assert.ok(z, "冒 z");
  w.poke(); w.step(); assert.notEqual(lazy.emo, "doze", "一有动静就醒");
  // （大螃蟹偶尔会叠在某只小蟹头上睡——原来就有的叠罗汉结果，底下那只驮着它站着；这里只看没被压着的）
  const allSleep = () => w.activePets().every((p) => p.pose === "sleep" || p.rider);
  k = 0; while (!allSleep() && k++ < 60 * 70) w.step(); assert.ok(allSleep() && w.idleT >= 40, "40 秒后全员睡");
});

test("性格小动作：懒虫打哈欠、学霸推眼镜、活宝挥手/蹦", () => {
  const w = mk({ seed: 4 }); const seen = { yawn: false, glint: false, buddy: false };
  run(w, 25, () => { if (Math.floor(w.t * 60) % 600 === 0) w.poke(); const [n, l, b] = w.minis as [Pet, Pet, Pet]; if (l.mouth === 2) seen.yawn = true; if (n.glint) seen.glint = true; if (b.emo === "happy" || b.air) seen.buddy = true; });
  assert.deepEqual(seen, { yawn: true, glint: true, buddy: true });
});

test("学霸爱跟光标看代码：有人打字就走到光标下面盯着", () => {
  const w = mk(); run(w, 0.5); const nerd = w.minis[0]!;
  w.force(w.crab, w.A.do(99, (q) => { q.pose = "stand"; })); // 大螃蟹别正好去打盹
  run(w, 6, () => w.setCaret(330));
  assert.ok(Math.abs(nerd.x - 320) < 4, `走到光标下 (${nerd.x.toFixed(1)})`);
  w.setCursor(nerd.x + 300, 10, true); w.step(); assert.equal(nerd.gdx, 1, "远处的光标也盯着");
});

test("单击摸头：0.3 秒后结算，开心表情 + 压两下 + 爱心", () => {
  const w = mk(); run(w, 0.3); const p = w.minis[2]!;
  click(w, p); w.step(); assert.notEqual(p.act?.name, "pat", "先等等看是不是双击");
  let happy = 0, heart = false; run(w, CLICK_GAP + 0.6, () => { if (p.emo === "happy") happy++; if (w.parts.some((q) => q.type === "heart")) heart = true; });
  assert.ok(happy > 10 && heart);
  // 大螃蟹、小猫也能摸
  for (const q of [w.crab, w.cat]) { click(w, q); let h = false; run(w, 0.8, () => { if (q.emo === "happy") h = true; }); assert.ok(h); }
});

test("双击投喂：小鱼干掉下来，一口一口吃（剩 3/2/1/0），吃完开心", () => {
  const w = mk(); run(w, 0.3); const p = w.minis[0]!;
  click(w, p); w.step(); click(w, p);
  const bites = new Set<number>(); let drop = false, chew = 0, after = false;
  run(w, 3.2, () => { if (p.fish >= 0) bites.add(p.fish); if (w.parts.some((q) => q.type === "fishdrop")) drop = true; if (p.mouth === 2 && p.fish >= 0) chew++; if (p.act?.name === "yum" && p.emo === "happy") after = true; });
  assert.ok(drop, "鱼干从上面掉下来"); assert.deepEqual([...bites].sort(), [0, 1, 2, 3]); assert.ok(chew > 5 && after);
  // 小猫也吃
  click(w, w.cat); w.step(); click(w, w.cat); let catFish = false; run(w, 1.5, () => { if (w.cat.fish >= 0) catFish = true; }); assert.ok(catFish);
  // 连点三下还是晕
  for (let i = 0; i < 3; i++) { click(w, w.crab); w.step(); } assert.equal(w.crab.act?.name, "dizzy");
});

test("拖拽拎起：挣扎 4 帧、放下落地；高度不超舞台", () => {
  const w = mk(); run(w, 0.3); const p = w.minis[1]!; const x = p.x;
  w.press(x, GY - 3); w.move(x + 3, GY - 30); w.step();
  assert.ok(p.held && p.pose === "held");
  const shots = new Set<string>(); for (let i = 0; i < 40; i++) { w.move(x, GY - 40); w.step(); shots.add(rec(w).filter((k) => Math.abs(k.x - p.x) < 10 && k.y < GY - 10).map((k) => `${k.x - Math.round(p.x)},${k.y},${k.w}`).join(";")); }
  assert.ok(shots.size >= 4, `至少 4 种挣扎画面（${shots.size}）`);
  w.release(x, GY - 40); run(w, 1.5); assert.ok(!p.held && !p.air && p.y === 0);
  for (const q of w.pets) assert.ok(GY - q.y - topH(q) > 0 && GY < SH);
});

test("静止动效：状态动画不乱动，互动仍可用", () => {
  const w = mk({ settings: { motion: "off" } }); run(w, 0.3); w.setAgent("run"); run(w, 2);
  assert.ok(w.activePets().every((p) => p.pose === "stand" || p.pose === "sit"));
  w.setAgent("idle"); run(w, 0.5); const p = w.minis[0]!; click(w, p); w.step(); click(w, p); run(w, 1); assert.ok(p.fish >= 0 || p.act?.name === "eat" || p.act?.name === "catch");
});
