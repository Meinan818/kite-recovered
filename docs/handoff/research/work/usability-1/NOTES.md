# 可用性第 1 步（gaps.md 修复顺序最前面：真内核能用）— 2026-12-11

截图：真内核 `kite serve`（非 demo）+ 本地假模型 `mock_model.py`（OpenAI 流式协议，DeepSeek 服务指向它，用非回环 IP，所以和真 DeepSeek 一样“没 key 不可用”）。
脚本 `shoot_u1.py`，自动检查结果 `checks.json`（全部通过）。
- u1-01 内核没起：输入框上方常驻红条 + 重试；回车后消息不上屏，文字留在输入框
- u1-02 内核起了但没 key：“还没配置模型”提示条 + 打开设置；发送键禁用
- u1-03 设置 → 模型服务：填 DeepSeek key
- u1-04 保存后：提示条消失，自动选到 deepseek-flash、建会话；项目名=文件夹名；权限“自动”；右栏收起
- u1-05 第一句话正常回答
- u1-06 默认“自动”：工作区内写 hello.txt 没弹审批
- u1-07 权限四档下拉

测试：`baseline-test.log`（改之前）/ `test-after.log`（改之后）。唯一红的是 web_fetch 超时用例（cancelled），改之前就红，和本次无关。
没做/没验证：Electron 实机（safeStorage 保存→重启内核→重载界面）只走了类型检查和构建，没真开窗口点；网页版存 key 是明文写 config.json（0600）。
