# Headplane 简体中文汉化手册（插件内版本）

> 这是《Headplane 汉化执行手册》的结构化重写版，供 `headplane_zh_cn` 工具按节检索。
> 基线 Headplane 0.8.3；上游 [tale/headplane](https://github.com/tale/headplane)、
> [juanfont/headscale](https://github.com/juanfont/headscale)、
> [tailscale/tailscale](https://github.com/tailscale/tailscale)。

## 00 快速开始

七步走，每步都有对应工具：

1. `headplane_zh_cn(action="probe", root=...)` —— 确认目录、版本、是否已引入 i18n 框架。
2. `headplane_zh_cn(action="scan", root=... , mode="hotspots")` —— 先看 `app/routes`、`app/layout` 的热点。
3. 按模块翻：`headplane_zh_cn_apply(entries=[...])` 不带 `write` 时只出 diff。
4. 看过 diff 再 `write: true` 落盘；不满意用 `restore` 按 sha256 回滚。
5. `headplane_zh_cn(action="verify", root=...)` —— 残留英文、标点、术语、危险串、测试断言。
6. 跑 `pnpm typecheck`、`pnpm test:unit`、`pnpm build`（插件不代替这一步）。
7. 人工点检页面，把新踩的坑补进 `06 危险串` 与 `10 维护`。

一条判断标准：**会出现在浏览器、toast、错误页、屏幕阅读器里的文字要翻；只出现在日志、代码、配置、URL、API 里的不翻。**

## 01 原则

1. 只改用户看得见的：界面文案、tooltip、空状态、`aria-label`、`sr-only`。
2. 不改能跑的：逻辑、配置键、URL、ACL 语法、日志、注释、测试选择器。
3. 术语全站一致：同一个英文词在任何页面都是同一个中文词。
4. 改动可回滚：只改字符串，不顺手重构；按模块提交。

## 02 范围

要翻：

| 位置 | 例子 |
| --- | --- |
| 导航、页面标题、`PageHeader` 描述 | `Machines` → 设备 |
| 表头、按钮、菜单、标签页、筛选器 | `Last seen` → 最后在线 |
| 对话框 `title` / `description` / `submitLabel` | `Rename ${name}` → 重命名 ${name} |
| 表单 `label` / `placeholder` / 校验消息 | `Enter a name.` → 请输入名称。 |
| 空状态、toast、`Callout`、tooltip | `No machines match the current filters` → 没有符合筛选条件的设备 |
| 详情页 `Attribute` / `Section` 名称 | `OS hostname` → 系统主机名 |
| `aria-label` / `sr-only` / `alt` / `title` | `Dismiss` → 关闭 |
| 错误页与 `new Error(...)` 文案 | `Can't reach Headscale` → 无法连接 Headscale |
| 会显示在界面上的服务端消息 | `ok()`、`invalid()`、`ActionError()`、`disabled()` |
| 日期、相对时间、状态词、计数 | `2 days ago` → 2天前 |
| HTML 层 | `<html lang="zh-CN">`、meta description |
| 页脚、复制提示、更新提示 | `Copied to clipboard` → 已复制到剪贴板 |

不翻：

- `docs/`、`cmd/`、`internal/`、`.github/`、`scripts/`
- 日志（`log.*`、`console.*`）、注释、变量名、`className`、CSS
- URL、路由、API 路径、HTTP 头与方法
- 配置键与环境变量（`policy.mode`、`headscale.api_key`）
- ACL 语法与枚举（`accept`/`check`/`deny`/`reject`、`tag:`、`group:`、`autogroup:`）
- DNS 记录类型（`A`、`AAAA`、`CNAME`、`TXT`、`MX`、`SRV`、`NS`）
- Headscale 原样返回的错误、第三方库消息
- 启动配置错误（`app/server/config/error.ts` 只进日志）
- `README.md`、`CHANGELOG.md`、`LICENSE`
- 密钥、IP、CIDR、端口、版本号
- 表单 `intent`、角色 id（`network_admin`）、权限能力（`read_machines`）、URL 状态值（`?s=logout`、`error_*`）

灰色地带的既定做法：

| 项 | 做法 |
| --- | --- |
| `aria-label` / `sr-only` / `alt` / `title` | 翻 |
| `placeholder` 里的示例值（`my-new-user`、`example.com`） | 保留 |
| `placeholder` 里的说明语（`Search by name or IP`） | 翻 |
| `<Code>` / `<CodeBlock>` 内容 | 保留 |
| 测试断言与截图选择器 | 跟随翻，或换成稳定选择器 |
| Agent 同步失败的具体错误文本 | 保留英文 |
| Headscale 上游错误 | 保留英文 |

## 03 术语

用 `headplane_zh_cn(action="terms", term="...")` 查单个词，或 `action="terms"` 看目录。
权威数据在插件 `data/glossary.json`，共 150 余条，含语境覆盖与禁用译法。要点：

- Machine → 设备（ACL/路由/SSH 语境是「节点」）；Host → 主机；Hostname → 主机名。
- Auth key → 认证密钥（不是「认证键」）；API key → API 密钥（两者不能混）。
- Tag-owned → 标签所有；`tagged-devices` 是内部用户名，不翻。
- Expire（动作）→ 设为过期；Expired（状态）→ 已过期。
- Connected（设备详情）→ 已连接；Online（列表）→ 在线。
- Never：密钥语境「永不过期」，同步语境「从未」。
- Grant、Posture 保留英文；MagicDNS 不拆。

表外新词：先查 Tailscale / Headscale 文档的英文定义，按 `04 文风` 定译法，记进术语表再加进代码。

## 04 文风

- 全角标点：，。：；？！、（）「」。
- 中英混排留一个半角空格：`Headplane 用户`、`0.29 或更高版本`、`2 台设备`。
- 按钮、表头、筛选器、标签 ≤ 8 字，不带句号；完整句子带句号。
- 用「你」，不用「您」；界面里不用「我们」。
- 动词开头，避免「请进行……操作」式翻译腔。
- 错误消息先说什么错，再说什么办。
- 省略号用 `……`，引号用 `「」`。
- 数字用阿拉伯数字；单位用中文；版本号/IP/CIDR/端口原样。
- 不要堆「的」；不要为了对齐英文强行加字。

## 05 字符串形态

**JSX 文本整句写在一行**：JSX 里的换行会渲染成空格，中文断行会出现「访问控制 列表」。

```tsx
// ❌ 渲染成「设备如何加入你的 Tailnet 、谁可以登录」
description="设备如何加入你的 Tailnet、
谁可以登录"

// ✅
description="设备如何加入你的 Tailnet、谁可以登录"
```

与 `<Link>` / `<Code>` 拼接时保留 `{" "}`，但中文与元素之间通常不留空格。
`pnpm format` 之后要复查纯 JSX 文本节点：格式化可能把长句折行，折行就多出空格。

**夹在标签之间的裸文本**（扫描器的 `>…<` 抓不到，插件已加规则单独抓）：

```tsx
<span className="bg-line h-px flex-1" />
或
<span className="bg-line h-px flex-1" />
```

**模板字符串保留插值、删掉英文形态**：

```ts
// before
`${n} machine${n === 1 ? "" : "s"}`
`Showing ${a} of ${b} machines`
// after
`${n} 台设备`
`显示 ${a} / ${b} 台设备`
```

中文没有单复数：`n === 1 ? "" : "s"`、`isn't/aren't`、`it/them` 的三元逻辑整段删掉。
英文常把时间放后面，中文要前置：`Expired 3 days ago` → `3天前已过期`。

**冠词**：`This domain already has an ${type} record.` → `该域名已有 ${type} 记录。`（a/an 逻辑直接删）。

**列表**：`join(", ")` → `join("、")`；地址、端点这类多行值保留 `join("\n")`。

**校验消息**：消息带句号，正则、字段名、`intent` 不动。

**服务端消息**：

| 形态 | 译法 |
| --- | --- |
| `ok("Machine renamed")` | 设备已重命名（短，不带句号） |
| `invalid({ name: "Enter a name." })` | 请输入名称。 |
| `ActionError("…")` | 完整句子，带句号 |
| `headscaleErrorMessage()` 透传 | 不翻（上游） |

句子里的配置键保留在反引号里：`请将 \`policy.mode\` 设为 \`database\``。

**日期与相对时间**：`new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" })`；
兜底字符串 `just now` → 刚刚、`now` → 即将；`suppressHydrationWarning` 不要删。

**无障碍**：翻 `aria-label` 的值、`title`、`alt`、`sr-only`；不翻 `aria-sort="ascending"`、`role="dialog"` 这类枚举。

**抛出的 Error 也会显示**：`throw new Error("You do not have permission to view this page.")` 会出现在错误页详情，要翻。

**HTML 层**：`<html lang="zh-CN">`，meta description 要改，`title` 保留 `Headplane`。

## 06 危险串

两类，插件在 `data/rules.json` 里登记，`apply` 会拦。

**哨兵（sentinel）——绝不可翻**：

| 串 | 原因 |
| --- | --- |
| `"Unknown"` | 同时是显示值与比较哨兵（`isUpdateAvailable` 里 `current === "Unknown"`）。要么两处同改，要么在渲染层映射为「未知」而内部保留 |
| `tagged-devices` | `isTaggedDevicesUser` 比较 Headscale 返回的原始用户名；只翻 `getUserDisplayName` 的返回值 |
| `Tag-owned` | 同上，只改显示返回值一处 |
| `The policy must be a JSON object` | 策略解析判定串，改前全仓搜索 |
| `policy is empty` | 可能被比较 |
| `?s=logout`、`error_*`、`intent=*` | URL 状态值，翻了登录不跳转、OIDC 回跳异常 |
| `accept`/`check`/`deny`/`reject`、`up`/`down` | ACL 与路由枚举，会写回策略 |
| `groups`/`tagOwners`/`acls`/`ssh`/`grants`/`via`/`app` 等 | HuJSON 策略键 |
| `owner`/`network_admin`/`read_machines` 等 | 角色与权限 id，存在数据库里 |
| `Tag must start with the string 'tag:'` | Headscale 上游错误，透传显示 |
| `Headscale didn't create an auth key in time` | hp-agent 内部 Error，同时进日志 |

**被断言的串（asserted）——可翻，但必须同步测试**：

| 串 | 测试文件 |
| --- | --- |
| `This machine no longer exists.` | `tests/integration/headplane/machines.test.ts` |
| `Turning off key expiry needs Headscale 0.29 or newer.` | 同上 |
| `The policy must be a JSON object` | `tests/unit/utils/acl-policy.test.ts` |
| `Couldn't reach Headscale. Check that it's running and try again.` | `tests/integration/headscale/contract.test.ts` |

截图脚本 `tests/harness/screenshots.ts` 用可见文本定位，翻译后必须同步：
`Sign in to Headplane`、`Sign in`、`Link your account`、`Link account`、`Connect your devices`、
`Windows`、`Connected`、`Create key`、`Add machine`、`Edit routes`、`Change role`。

更稳的做法是换成 `data-testid`。

## 07 流程

**Step 0 备份**：git 分支或 `tar -czf app-before.tgz app`。插件写盘前另行整份备份原文件并记 journal，
`restore` 校验 sha256 后回填；备份在报告目录（默认 `%USERPROFILE%\.dsh\headplane-zh-cn`）。

**Step 1 对齐上游**：

```powershell
git remote add upstream https://github.com/tale/headplane.git
git fetch upstream --tags
git log --oneline zh-cn..upstream/v0.8.3 -- app
```

冲突原则：**逻辑用上游的，字符串用中文的**，不要整段选 ours。

**Step 2 找改动**：`headplane_zh_cn(action="diff", oldRoot=..., newRoot=...)`，输出 NEW/MOD/DEL 并对改动文件直接扫描。

**Step 3 扫残留英文**：`action="scan"`；建议每轮把结果落盘做 diff。

**Step 4 分模块翻**，顺序按依赖由少到多：

1. `app/components/`、`app/layout/`、`app/root.tsx`
2. `app/routes/auth/`、`app/routes/home.tsx`、`app/routes/ssh/`
3. `app/routes/machines/`
4. `app/routes/users/`
5. `app/routes/acls/`
6. `app/routes/dns/`
7. `app/routes/settings/`
8. `app/utils/`、`app/server/`（服务端可见消息）

每完成一个模块跑 `pnpm typecheck`，再提交：`i18n(machines): 汉化设备列表与对话框`。

**Step 5 同步测试断言**：`action="verify"` 的 `test-references` 检查；或用 `strings=["原文"]` 查引用位置。

**Step 6 构建验证**：`pnpm typecheck` → `pnpm test:unit` → `pnpm test:integration` → `pnpm build`；
跨版本再跑 `$env:HP_HEADSCALE_VERSIONS="all"; pnpm test:integration`。

**Step 7 点检记录**：见 `08 验证`，新坑补进 `09 排错`。

## 08 验证

自动：

- `pnpm typecheck`（必跑，能抓 JSX 结构与引号错误）
- `pnpm test:unit`、`pnpm test:integration`、`pnpm build`
- `pnpm harness`（截图回归，需 Docker + Playwright）
- `headplane_zh_cn(action="verify")`

人工点检清单（插件 `data/rules.json` 里也有）：

- 登录页：标题、SSO 按钮、`或` 分隔词、API 密钥表单、错误提示、HTTP 警告
- OIDC：发现失败、配置错误列表、登录失败、退出登录
- 首页：两步引导、安装命令、状态提示、账号已关联
- 设备列表：表头、搜索、六个筛选器、统计文案、空状态、可更新标记
- 设备详情：路由 / 设备 / 地址 / 连接性四区，标签 tooltip
- 设备对话框：注册、重命名、更改所有者、标签、路由、密钥过期、设为过期、移除
- 用户：两个表格、角色下拉与说明、关联 / 编辑组 / 转移所有权 / 删除
- ACL：五个标签页、五类列表、编辑文件、预览更改、预览规则、只读提示、注释警告
- DNS：常规、搜索域、名称服务器、记录、重命名 Tailnet、排序、只读提示
- 设置：认证密钥、登录限制、Agent 同步状态
- 错误页：停 Headscale、无权限、404、未知错误
- SSH：离线、未启用 Agent、未 SSO、未关联、找不到设备
- 页脚：赞助句、版本号、显示/隐藏服务器 URL
- 无障碍、窄屏折叠菜单、浅色/深色/跟随系统

发布前：`git diff --stat upstream/<tag>..zh-cn -- app` 只应有字符串改动；
中文句子里没有残留英文标点；没有误删 `{" "}`、`<Link>`、`<Code>`。

## 09 排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 改了 `Unknown` 后「有更新」判断失效 | 显示值与比较哨兵同一个串 | 两处同改，或在渲染层映射 |
| `tagged-devices` 变中文后逻辑异常 | 比较的是 Headscale 原始用户名 | 只翻 `getUserDisplayName` 返回值 |
| 单元测试挂在策略解析消息 | 断言写死了英文 | 同改测试 |
| 中文句子中间多一个空格 | JSX 里中文跨行 | 整句单行写 |
| 列表渲染成 `a, b, c` | `join(", ")` 没改 | 改 `join("、")` |
| 句子别扭（`an A record`） | 冠词三元照搬 | 删掉冠词逻辑 |
| 有的报错永远是英文 | Headscale 返回的 message 透传 | 不翻；只翻 `headscaleErrorMessage` 自己写的两句 |
| 保存策略失败 | 翻了 ACL 枚举 | 枚举不翻 |
| 登录后不跳转 | 把 `?s=logout` 当文案翻了 | URL 状态值不翻 |
| 屏幕阅读器仍念英文 | 漏了 `aria-label`/`sr-only` | 用 `scan` 的 `jsx-attr` 分类复查 |
| Agent 页「同步失败」还是英文 | hp-agent 的 `Error.message` | 保持英文，要翻就连测试改 |
| 跑测试一片红 | 断言散在四处 | 用 `verify` 的 `test-references` |
| 错误页出现「无法加载machines」 | `PageError` 的 `page` 参数被拼进模板 | 各路由 `page="…"` 一起翻 |
| 登录页分隔词还是 `or` | 夹在两个 `<span>` 之间的裸文本 | 插件已单独抓 `bare-text` |
| 设置侧栏 `Auth keys` 还是英文 | 数组里的 `label` | 插件已单独抓 `prop-label` |
| `Expired 3 days ago` 直译 | 英文后置时间 | `${time}已过期` |
| 标签警告残留 `isn't/it/them` | 三组单复数三元 | 整段删掉三元 |
| `Magic DNS` 与 `MagicDNS` 混用 | 上游不统一 | 全部统一 MagicDNS |
| `Never` 统一翻成「从不」 | 语境不同 | 密钥「永不过期」、同步「从未」 |
| API 密钥与认证密钥都叫「密钥」 | 两个概念 | API 密钥 / 认证密钥 |
| 页脚赞助句翻译后链接丢了 | 句子中间夹 `<Link>` | 保留 `<Link>`，整句单行 |
| 表格排序失效 | 把 `aria-sort` 值翻了 | 只翻 `aria-label` 的值 |
| 启动配置错误变中文但日志乱 | `ConfigError` 只进日志 | 不翻 |
| 角色名翻了一处另一处还是英文 | 显示名在两处 | 两处一起改，id 不动 |
| 翻译 `Set \`policy.mode\` to ...` 时翻了键 | 反引号里是配置键 | 只翻句子 |
| 页头 `Docs` 翻了但链接坏了 | 误改 `to` | URL 不动只改标签 |
| `pnpm format` 后多空格 | 格式化重排 JSX 文本 | 复查或把长句放进属性 |

**高风险项改前先搜索**：

```powershell
Get-ChildItem app, tests -Recurse -File -Include *.ts, *.tsx |
  Select-String -Pattern 'Unknown|tagged-devices|Tag-owned|policy is empty|JSON object'
```

**上游 i18n 现状**：Headplane 目前没有 i18n 框架，文案直接写在组件里。
若上游合并了 i18n（或检出里已出现 i18next / react-intl / @lingui / next-intl），
立刻切换成资源文件方案，不要再逐文件改——`probe` 会提示这一条。

## 10 维护

- 每个版本一个 tag：`zh-cn-0.8.2`、`zh-cn-0.8.3`。
- 每个模块一个 commit，信息：`i18n(模块): 说明`。
- 升级前 `git diff --stat upstream/<tag>..zh-cn -- app`，确认只有字符串改动。
- 每次新增术语先改术语表，再改代码；不要反过来。
- 每次踩坑先补 `09 排错`，再继续。

## 11 工具参考

`headplane_zh_cn`

| action | 作用 | 关键参数 |
| --- | --- | --- |
| `probe` | 确认目录/版本/引擎/i18n 框架/截图脚本 | `root` |
| `scan` | 列出待翻条目与危险串 | `mode=hotspots|full`、`paths`、`includeWhitelisted` |
| `verify` | 残留英文、文风、术语、危险串、测试同步 | `strings` |
| `suggest` | 按术语表生成加引号字面量的条目 | `mode`、`paths`、`limit` |
| `diff` | 两个版本的 app/ 差异 + 改动文件扫描 | `oldRoot`、`newRoot` |
| `terms` | 查术语 / 看目录 | `term` |
| `handbook` | 手册目录 / 单节正文 | `section` |

`headplane_zh_cn_apply`

| 参数 | 说明 |
| --- | --- |
| `entries[].file` | 相对仓库根，必须在 `app/` 下 |
| `entries[].find` / `replace` | 字面替换，不做正则 |
| `entries[].count` | 期望命中次数，默认 1 |
| `entries[].allowHazard` | 确认要改危险串时才给；显示层（label/title/text/JSX 文本）会自动放行 |
| `entries[].allowStructuralChange` | 确认括号平衡变化是预期时才给 |
| `write` | 默认 false，只出 diff |
| `action=restore` + `journal` | 按 journal 回滚 |
| `action=sync-tests` + `journal` | 把 journal 里记录过的替换同步进 `tests/`，默认 dry-run |

报告与备份默认落在 `%USERPROFILE%\.dsh\headplane-zh-cn`（配置 `reportDir` 或
`HEADPLANE_ZH_CN_REPORT_DIR` 可改）。它们不会写进被汉化的仓库，避免弄脏 `git status` 与 `tsc`。
