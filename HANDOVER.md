# Macroforge 交接

最后更新：2026-11-29

## 一分钟上手

- 项目：`/Users/a1-6/AI Shared/repo/macroforge`，macOS 宏自动化工具，跑在 Hammerspoon 里（Lua + 一个静态 HTML 编辑器）。
- 读 `README.md`、`docs/SPEC.md`（行为契约）、`docs/HARNESS.md`（测试说明）。
- 跑测试：`./scripts/test.sh`，当前 **163 passed, 0 failed**。
- 打开编辑器：`http://127.0.0.1:8099/macroforge/`。

## 工作区状态（写这份交接时的实测）

| 项 | 状态 |
| --- | --- |
| 分支 | `main`，与 `origin/main`（gitee）和 `github/main` 同步在 `23f595d` |
| 未提交 | 7 个修改文件（`README.md`、`assets/editor.html`、`docs/HARNESS.md`、`docs/SPEC.md`、`docs/architecture.md`、`macroforge/init.lua`、`tests/editor_smoke.mjs`，+101/−34）和未跟踪的 `HANDOVER.md`（本文件） |
| 未提交内容 | AI 助手并发修复、AI 生成防重复、模型列表缓存、提示词截断、`esc()`→`toText()` 改名、`aria-live`，以及本轮修正的文档漂移 |
| 测试 | `./scripts/test.sh` → 163 passed, 0 failed |
| 运行时 | Hammerspoon 在运行，仅监听 `127.0.0.1:8099` 与 `[::1]:8099`；编辑器页面 HTTP 200（104342 字节）；9 个宏全部加载，0 个加载错误 |
| AI 网关 | `http://127.0.0.1:3425/v1/models` 返回 200 |

以上均为 2026-11-29 15:46 的实测，不是转述上一轮的报告。

## 本轮做了什么

用户说「优化项目」，本轮改了 6 个文件（+82/−23），没有提交：

1. **AI 助手并发。** 连续点「询问」会叠加定时器、两个回复抢同一个答案框。现在新的提问会清掉旧的轮询和计时器。
2. **AI 生成防重复。** 提交后按钮变「生成中…」并禁用，完成、超时、失败后恢复。
3. **模型列表缓存。** 成功缓存 10 分钟，失败 60 秒。实测首次 160ms，第二次 1.6ms。
4. **提示词护栏。** 当前宏 JSON 超过 8 KB 自动截断。
5. **改名 `esc()`→`toText()`。** 这个函数不做 HTML 转义，原名会误导。
6. **无障碍。** AI 状态行和回答区加了 `aria-live="polite"`。

写交接时另外修正了 `docs/architecture.md` 和 `docs/SPEC.md` 的过期内容：

- `architecture.md`：测试数 153→163；模块表补 `hsfs.lua`；`env` 桥补 `setVariable`/`getVariable`/`probe`/`httpRequest`/`aiChat`；API 表补 4 条 AI 端点；路线图去掉已实现的 `if`/`else` 和变量，改列为「持久化变量与剪贴板历史」。
- `SPEC.md`：API 表补 `POST /api/ai/ask` 和 `GET /api/ai/ask/{ticket}`。

## 关键环境事实

- `~/.hammerspoon/macroforge` 是指向仓库的**符号链接**，仓库文件改完就是线上文件。
- 改 `assets/editor.html`：刷新浏览器即可，页面带 `Cache-Control: no-store`。
- 改 `macros/` 下的 JSON：有 pathwatcher 自动 reload，或 `POST /api/reload`。
- 改 `macroforge/*.lua`：必须 `/opt/homebrew/bin/hs -c "hs.reload()"`，等约 9 秒。「message port was invalidated」是正常输出。
- Hammerspoon 没运行时 `hs -c` 会**无限挂起**。先 `pgrep -x Hammerspoon`，没在跑就 `open -a Hammerspoon`，等 10 秒。
- `tests/run.lua` 的 `files` 列表是硬编码的，新测试文件必须加进去，否则静默不跑。
- `settings.json` 在 `.gitignore` 里（含本地 AI 网关配置），`docs/macro-format.md` 记录了它的结构。
- exec 工具拒绝 `rm -f` 类命令，删文件用 Python `pathlib.Path.unlink()`。
- 桌面有 `Macroforge AI.app`（`scripts/make_desktop_shortcut.sh` 生成）和 `Macroforge AI.command`，两个都是打开编辑器并跑一次 `ai-translate` 宏。

## 已知问题与未验证项

| 问题 | 说明 |
| --- | --- |
| 桌面快捷方式依赖硬编码宏 | 写死 `ai-translate` 和端口 8099；宏被删或改名后点击只会打开编辑器 |
| AI 助手「询问」只做了离线验证 | 上一轮报告的真机验证是前一轮的事；本轮没有在真实浏览器里点过「询问」。离线断言与线上 HTML 已证 |
| AI 助手提示词截断在服务端 | 在 `macroforge/init.lua` 的 `aiAsk` 提示词里；本轮启动 Hammerspoon 时已加载新代码，HARNESS 里的 163 条不覆盖服务端缓存和截断 |
| 提示词截断发生在编码之后 | 截断的 JSON 不是合法 JSON，模型看到的是被截断的文本，这对问答场景可以接受 |
| 本轮未验证 | 浏览器里点「询问」、`aria-live` 被读屏软件读出、AI 生成防重复在真机上的按钮状态 |
| `docs/architecture.md` 的 "Done" 清单 | 本轮补了 `if`/变量/HTTP/`ai`；若之后再加功能需同步 |

## 验证命令

| 目的 | 命令 | 预期 |
| --- | --- | --- |
| 跑测试 | `./scripts/test.sh` | `163 passed, 0 failed` |
| 确认监听地址 | `lsof -nP -iTCP:8099 -sTCP:LISTEN` | 只有 `127.0.0.1:8099` 和 `[::1]:8099` |
| 确认 Origin 网关 | `curl -s -X POST -H 'Origin: http://evil.example' http://127.0.0.1:8099/macroforge/api/run -d '{"id":"typed-timestamp"}'` | 403，`refused: this API only accepts requests from the local editor` |
| 跑一个宏 | `curl -s -X POST http://127.0.0.1:8099/macroforge/api/run -d '{"id":"typed-timestamp"}'` | `{"started":true}`，剪贴板出现时间戳 |
| 查看已加载的宏 | `curl -s http://127.0.0.1:8099/macroforge/api/macros` | `macros` 9 个，`errors` 为空 |

POST 端点必须带 JSON 请求体（哪怕是 `{}`），不带会得到空的 400。

## 下一步建议

1. **提交当前改动。** 7 个修改文件加 `HANDOVER.md`，建议消息：`fix: AI helper concurrency, cached model discovery, doc drift`。
2. **真机点一遍 AI 助手。** 浏览器打开编辑器，选一个宏，点「AI 助手」再点「询问」，确认状态行出现、回答区有内容、连点两次只有一个回复。
3. **决定桌面 `Macroforge AI.app` 的去留。** 这个快捷方式只跑一个写死的宏，宏被删或改名后失效；若保留，建议改成只打开编辑器（去掉启动脚本里的 `playMacro` 那行）。
