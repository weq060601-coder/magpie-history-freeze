# 喜鹊（Magpie）百轮限制绕过插件

面向 Omini、星驰等使用 Responses 接口的站点。当站点按**单次请求附带的历史轮数**判断是否超限时，插件会把较早的工具调用和返回结果整理成文本，减少这次请求里被计数的轮数。喜鹊里的原始聊天记录照常保留。

**按小时累计的用户发言次数仍按站点规则计数。**Omini、星驰是否适用取决于站点实际采用的计数方式。v2.0.3 已通过本地模拟测试。

插件默认关闭。勾选供应商后即可使用，只有需要在本机额外检查请求预算时才需要启动代理。

## 安装

1. 从 [v2.0.3 发布页](https://github.com/weq060601-coder/magpie-history-freeze/releases/tag/v2.0.3) 下载并解压 ZIP，让 `package.json` 和 `middleware.mjs` 留在同一目录。
2. 在 Magpie 中添加该本地插件目录并启用插件。
3. 打开“历史冻结”设置页，勾选需要处理的 Responses 供应商并保存。

取消勾选某家供应商即可恢复该供应商的原样发送。

## 可选本机代理

需要 Node.js 20 或以上版本。在解压后的插件目录打开 PowerShell，显式填入你要使用的上游地址，再启动脚本。

```powershell
$env:TAAF_UPSTREAM_BASE_URL = 'https://your-provider.example/v1'
.\start-proxy.ps1
```

启动后可访问 `http://127.0.0.1:8789/__taaf/health`。在 Magpie 把对应供应商的 Base URL 指向 `http://127.0.0.1:8789`，并在插件页取消勾选该供应商。使用代理前请核对启动日志中的上游主机，因为代理会转发请求头，包括认证信息。代理应保持绑定到本机。

回滚时停止代理，并恢复 Magpie 中原来的 Base URL。

## v2.0.3

- 修复用户粘贴 `[TAAF_INDEX]` 调试日志时被误删的问题。仅处理保留位置上可以与当前冻结记录精确匹配的旧索引。位置与内容匹配是一种启发式，无法区分恰好位于保留位置的完全相同的手动纯文本。
- 添加索引保护和 SSE 缓存用量透传回归测试。真实缓存用量以客户端收到的上游响应为准。

## 代理行为

- 只处理 `POST .../responses` 的完整 `input`；`previous_response_id`、`conversation`、`generate:false` 和 `/responses/compact` 请求保持原样。
- `/responses` 请求先按配置折叠闭合的旧历史，再对最终请求重新计量；未决工具调用不拆。超出已配置硬上限时，代理在本机返回 `taaf_budget_exceeded`，不会把这份超限请求发给上游。
- 仅遇到明确的 HTTP 400 `session_turn_limit_exceeded` 时，在把错误响应发给客户端之前，且重试请求的主指标严格低于首次请求时，使用更紧窗口重试一次。主指标相同或增加、仅 JSON 不同，都跳过重试。503、连接中断、`response.incomplete: max_messages` 和已开始转发的流都不自动重放。
- 响应流按原样逐块转发。代理使用 Node 的内置 `fetch`/Undici 连接池，不等待 SSE 首帧。
- Regime 2 冷存和 Regime 3 检查点不在此版本范围内。

## 轮数与其他预算

默认值暂设 `measuredLimit=100`、`primaryMetric=model_turns`，从 65 轮触发折叠，硬峰值留在 90 轮。这些是本地默认设置。可以根据供应商文档通过环境变量配置请求预算：

```powershell
$env:TAAF_MEASURED_LIMIT = '100'
$env:TAAF_PRIMARY_METRIC = 'model_turns' # model_turns / model_items / total_items / estimated_tokens
$env:TAAF_HARD_TOTAL_ITEMS = '...'      
$env:TAAF_HARD_SINGLE_MSG_BYTES = '...'
$env:TAAF_HARD_BODY_BYTES = '...'
$env:TAAF_HARD_TOKEN_LIMIT = '...'
$env:TAAF_OUTPUT_TOKEN_RESERVE = '...'
```

未配置的消息数、单消息字节数、请求体字节数和 Token 硬上限不会被猜测。Token 计量是字节估算，不是上游 tokenizer，也不是可靠的 Token 数学上界；设置 `TAAF_HARD_TOKEN_LIMIT` 时会同时留出 `max_output_tokens` / `max_tokens` 或 `TAAF_OUTPUT_TOKEN_RESERVE` 指定的输出空间。

频繁屏障会产生较多冻结小块。现在会继续减少旧原生动作数，但若实际配置的 `hardTotalItems`、请求字节数或上下文预算仍超限，最终预算门照常报告对应维度；减少轮数不等于消除其他上限。

## 重跑本地测试

在本插件目录使用 Node.js 20+ 执行 `npm test`。测试只使用本机模拟供应商，不访问真实 API，不消耗真实账户配额。代理测试会临时启动隐藏的 Node 子进程，测试结束自动退出。

gzip、deflate 和 br 的生成请求会在限制解压后体积的前提下解析；改写后移除旧 `Content-Encoding`。`/responses/input_tokens` 和 `/responses/compact` 原样转发。日志只含本地随机请求编号、条数、处理结果和重试状态，不记录 Key、头部或对话正文。

## 缓存用量观察

代理通过 `pipeline` 转发 SSE，不额外解析或汇总 `usage`。真实缓存对比应从客户端收到的上游响应中读取。Responses 的常见位置是 `response.completed` 事件的 `response.usage.input_tokens_details.cached_tokens`；其他兼容上游按实际响应字段读取。字段缺失表示未报告，不按 0 计算。本地测试验证带有该字段的 SSE 完整原样转发，不代表真实缓存已经测量。

## Magpie 中间件模式

不启用本机代理时，插件仍可对勾选供应商的 Responses 请求执行冻结转换。但这条中间件路径不能执行本机拒发门，也不能控制完整网络重试，因此只适合验证请求改写；严格部署应使用上面的本机代理。

当前验证范围是本地模拟供应商。实际上游的请求限制和兼容性取决于所用供应商。
