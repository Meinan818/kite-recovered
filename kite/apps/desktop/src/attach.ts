/** 输入框附图：粘贴 / 拖入 / “+”选的图片读成 data URL（只认 png/jpg/gif/webp，单张 ≤5MB，最多 6 张）。 */
export interface Attachment { name: string; url: string; size: number }
export const MAX_ATTACH = 6;
export const MAX_ATTACH_BYTES = 5 * 1024 * 1024;
const OK_TYPE = /^image\/(png|jpe?g|gif|webp)$/;
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** 哪些文件能收：纯函数，可测 */
export function pickImages(files: { name: string; type: string; size: number }[], have: number): { ok: number[]; skipped?: string } {
  const ok: number[] = []; const why: string[] = [];
  files.forEach((f, i) => {
    if (!OK_TYPE.test(f.type)) { why.push(`${f.name || "文件"} 不是图片`); return; }
    if (f.size > MAX_ATTACH_BYTES) { why.push(`${f.name || "图片"} 超过 5MB`); return; }
    if (have + ok.length >= MAX_ATTACH) { why.push("最多附 6 张图"); return; }
    ok.push(i);
  });
  return { ok, ...(why.length ? { skipped: Array.from(new Set(why)).join("；") } : {}) };
}

export async function readImageFiles(files: Iterable<File>, have: number): Promise<{ ok: Attachment[]; skipped?: string }> {
  const list = Array.from(files);
  const { ok, skipped } = pickImages(list, have);
  const read = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
  const out: Attachment[] = [];
  for (const i of ok) {
    const f = list[i]!;
    const name = /\.(png|jpe?g|gif|webp)$/i.test(f.name) ? f.name : `粘贴的图片.${EXT[f.type] ?? "png"}`;
    try { out.push({ name, url: await read(f), size: f.size }); } catch { /* 读不了就跳过 */ }
  }
  return { ok: out, ...(skipped ? { skipped } : {}) };
}
