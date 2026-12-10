/**
 * 图片输入：把用户给的图片路径（相对工作目录或绝对）读成 base64，交给模型看。
 * 只认 png/jpg/gif/webp，单张最多 5MB；读不到的由调用方提示。
 */
import { readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import type { ImagePart } from "@kite/providers";

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const isImagePath = (p: string): boolean => extname(p).toLowerCase() in MIME;

/** 读取图片；返回成功的与失败的路径 */
export function readImages(cwd: string, paths: string[] | undefined): { images: ImagePart[]; failed: string[] } {
  const images: ImagePart[] = [], failed: string[] = [];
  for (const p of paths ?? []) {
    try {
      const abs = resolve(cwd, p);
      const mediaType = MIME[extname(abs).toLowerCase()];
      if (!mediaType || statSync(abs).size > MAX_IMAGE_BYTES) { failed.push(p); continue; }
      images.push({ mediaType, data: readFileSync(abs).toString("base64") });
    } catch { failed.push(p); }
  }
  return { images, failed };
}
