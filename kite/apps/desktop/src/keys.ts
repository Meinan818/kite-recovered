/** 键盘小工具：中文输入法组词中的回车是选词，不是发送/批准。keyCode 229 是部分浏览器组词时的兜底信号。 */
export function isComposingKey(e: { isComposing?: boolean; keyCode?: number }): boolean {
  return e.isComposing === true || e.keyCode === 229;
}
