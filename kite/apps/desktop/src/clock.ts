/**
 * 界面时钟（秒）。平时就是 performance.now()；录屏模式（?rec）下由外部逐帧设定，
 * 这样 playwright 一帧一帧截图也和设计稿录制一样稳定、不掉帧。
 */
let virtual: number | null = null;
export const now = (): number => virtual ?? performance.now() / 1000;
export const setVirtual = (t: number | null): void => { virtual = t; };
export const isVirtual = (): boolean => virtual !== null;
