# Headplane 汉化执行手册（技能正文）

你正在汉化 Headplane（Headscale 的 Web 管理界面）为简体中文。必备工具：
`headplane_zh_cn`（只读）与 `headplane_zh_cn_apply`（写入，默认 dry-run）。
权威数据：插件 `data/glossary.json`（术语）与 `data/rules.json`（白名单、危险串、保护路径）；
完整说明：`headplane_zh_cn(action="handbook", section="…")`。

## 铁律

1. 只改用户看得见的字：界面、toast、错误页、屏幕阅读器文本。日志、注释、配置键、URL、ACL 语法、API 字段一律不动。
2. 术语全站一致；同一个英文词在任何页面都是同一个中文词。
3. 只改字符串：不重构、不调整 JSX 结构、不动 `{" "}`、`<Link>`、`<Code>`。
4. 每改一处都要可回滚：工具会备份并记 journal，不要绕过它手工批量替换。
5. 危险串绝不硬翻：先看 `scan` 给出的 hazard 原因。

## 标准流程

1. `headplane_zh_cn(action="probe", root="<仓库>")`
   确认 `app/`、`app/root.tsx`、版本、engines，以及**是否已引入 i18n 框架**。
   如果检出里出现 i18next / react-intl / @lingui / next-intl，立刻停止逐文件改，改走资源文件方案。
2. `headplane_zh_cn(action="scan", root="<仓库>", mode="hotspots")`
   先看热点（`app/routes`、`app/layout`、`app/components`）。结果按模块分组，
   每条给出文件:行、种类、原文、术语提示；危险串单独标出。
3. 查词：`headplane_zh_cn(action="terms", term="Auth key", context="app/routes/settings")`。
   表外新词：先查 Tailscale / Headscale 文档的英文定义，按文风定译法，记进术语表再加进代码。
   `headplane_zh_cn(action="suggest", root="<仓库>")` 会按术语表把**加引号的字面量**直接生成条目，
   省掉重复的 `find`/`replace`；JSX 裸文本与需要保留缩进的跨行条目仍手写。
4. 逐模块翻译，一次一个模块：
   ```
   headplane_zh_cn_apply(root="<仓库>", entries=[
     { file: "app/routes/machines/overview.tsx", find: "Last seen", replace: "最后在线" },
     { file: "app/routes/machines/overview.tsx", find: "No machines match the current filters",
       replace: "没有符合筛选条件的设备" }
   ])
   ```
   不带 `write` 时只返回 diff。**看过 diff 再传 `write: true`**。
5. `headplane_zh_cn(action="verify", root="<仓库>")`
   复查残留英文、中文标点与文风、术语禁用译法、危险串是否被误翻、测试断言与截图选择器。
   测试同步项的判定是：**源码已翻译、测试仍按英文原文断言**才报错；两边都改了即通过。
6. 测试与截图选择器跟着改：`headplane_zh_cn_apply(action="sync-tests", journal="<journalPath>")`，
   它只替换 journal 里记录过的 `find`，范围限定 `tests/`，默认 dry-run。
7. 跑项目自身验证：`pnpm typecheck`、`pnpm test:unit`、`pnpm test:integration`、`pnpm build`。
   插件不代替这一步；测试红了就说明碰到哨兵或断言。
8. 人工点检：`headplane_zh_cn(action="handbook", section="08")` 有完整清单。

## 分模块顺序

1. `app/components/`、`app/layout/`、`app/root.tsx`
2. `app/routes/auth/`、`app/routes/home.tsx`、`app/routes/ssh/`
3. `app/routes/machines/`
4. `app/routes/users/`
5. `app/routes/acls/`
6. `app/routes/dns/`
7. `app/routes/settings/`
8. `app/utils/`、`app/server/`（服务端可见消息）

每完成一个模块跑一次 `pnpm typecheck`，提交信息写成 `i18n(machines): 汉化设备列表与对话框`。

## 文档升级（新版本）

1. 准备 old/new 两份检出，各含 `app/`。
2. `headplane_zh_cn(action="diff", oldRoot="<旧>", newRoot="<新>")`
   输出 NEW/MOD/DEL，并直接扫描新增/修改文件里的待翻条目。
3. `headplane_zh_cn(action="scan", root="<新>", paths=["app/routes/machines"])` 复核。
4. 之后按标准流程翻译改动部分。冲突原则：**逻辑用上游的，字符串用中文的**，不要整段选 ours。

## 危险串（改之前先看原因）

`sentinel` 绝不可翻；`asserted` 可翻但必须同步测试。
完整表在 `data/rules.json`，`scan` 会随条目一起给出。最常见的几个：

`apply` 会区分上下文：`value:` 字面量、`===`、`.includes(` 这类比较用法一律拒绝；
`label` / `title` / `text` / JSX 文本这类显示用法自动放行，并在结果的 summary 里标注
「显示层危险串」。拿不准时仍然显式写 `allowHazard` 并在 `note` 说明理由。

- `"Unknown"`：同时是显示值与比较哨兵。要么两处同改，要么渲染层映射为「未知」而内部保留哨兵。
- `tagged-devices`：内部用户名，比较逻辑依赖它；只翻 `getUserDisplayName` 的返回值（`Tag-owned` → 标签所有）。
- `?s=logout`、`error_*`、`intent=*`：URL 状态值，翻了登录不跳转、OIDC 回跳异常。
- `accept`/`check`/`deny`/`reject`、`up`/`down`、`tag:`/`group:`/`autogroup:`：ACL 与路由枚举，会写回策略。
- `groups`/`tagOwners`/`acls`/`ssh`/`grants`/`via`/`app` 等策略键；`network_admin`、`read_machines` 等权限 id。
- Headscale 上游错误（`headscaleErrorMessage()` 透传）：不翻。
- `app/server/config/error.ts` 的启动配置错误：只进日志，不翻。

被测试断言的串（翻了必须同时改测试）：`This machine no longer exists.`、
`Turning off key expiry needs Headscale 0.29 or newer.`、`The policy must be a JSON object`、
`Couldn't reach Headscale. Check that it's running and try again.`。
截图脚本 `tests/harness/screenshots.ts` 用可见文本定位，翻译后必须同步，或换成 `data-testid`。

## 文风速查

- 全角标点；中英之间留一个半角空格（`Headplane 用户`、`0.29 或更高版本`、`2 台设备`）。
- 按钮/表头/筛选器/标签 ≤ 8 字且不带句号；完整句子带句号。
- 用「你」不用「您」；不用「我们」；动词开头。
- 省略号 `……`；引号 `「」`；数字用阿拉伯数字，单位用中文。
- 中文没有单复数：`n === 1 ? "" : "s"`、`isn't/aren't`、`it/them` 的三元逻辑整段删掉。
- 英文后置时间要前置：`Expired 3 days ago` → `3天前已过期`。
- 列表 `join(", ")` → `join("、")`；地址/端点这类多行值保留 `join("\n")`。
- 中文句子必须写在 JSX 的一行里，跨行会渲染出多余空格。

## 常见错误

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 「有更新」判断失效 | 改了 `"Unknown"` 这个哨兵 | 两处同改，或渲染层映射 |
| 用户表 `tagged-devices` 逻辑异常 | 翻的是内部用户名 | 只翻显示名 |
| 保存 ACL 失败 | 翻了枚举或策略键 | 枚举与键不翻 |
| 登录后不跳转 | 把 `?s=logout` 当文案 | URL 状态值不翻 |
| 单元测试挂在策略解析 | 断言写死英文 | 同改测试 |
| 句子中间多空格 | JSX 中文跨行 | 整句单行 |
| 列表是 `a, b, c` | `join(", ")` 没改 | 改 `join("、")` |
| 屏幕阅读器还念英文 | 漏了 `aria-label`/`sr-only` | 用 `scan` 的 `jsx-attr` 复查 |
| `Magic DNS` 与 `MagicDNS` 混用 | 上游不统一 | 统一成 `MagicDNS` |
| `Never` 统一翻成「从不」 | 语境不同 | 密钥「永不过期」、同步「从未」 |
| API 密钥与认证密钥都叫「密钥」 | 两个概念 | API 密钥 / 认证密钥 |

## 边界

- 不改 `docs/`、`cmd/`、`internal/`、`.github/`、`scripts/`、`tests/harness/`。
- 不改 `app/server/config/`、`app/server/hp-agent.ts`、`app/server/oidc/provider.ts`。
- 不改 `package.json`、锁文件、配置 schema、路由表、测试结构。
- 发布前用 `git diff --stat upstream/<tag>..zh-cn -- app` 确认只有字符串改动。
