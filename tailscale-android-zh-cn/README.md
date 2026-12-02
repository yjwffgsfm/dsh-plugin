# tailscale-android-zh-cn

DSH 插件：**tailscale-android 简体中文汉化助手**。覆盖译文校验与写入、发布链路（v tag 触发 → release 变体构建 → 签名门禁 → GitHub Release）。

## 这一版改了什么（v2.0.0，破坏性）

旧版存在两个用户可见缺陷，根因是**打的是 debug 包**：

| 缺陷 | 根因 |
|---|---|
| 设置页多出「MDM settings」菜单，全英文、改不了 | `SettingsView.kt` 的 `if (state.isDebugBuild)`，`BuildConfig.DEBUG` 只在 debug 为真 |
| 能连上、能 ping，但访问不到同 tailnet 的其他设备 | `android/src/debug/DebugPolicies.kt` 读取打进 APK 的 `debug_policies.json`，命中即**整体替换**真实 MDM 策略，改变组网行为 |

v2 把「交付物必须是 release 变体 + 正式签名」写成了硬红线，并删除了为 debug 链路服务的一整套补丁代码：

- **删除** `fix-tag-trigger` / `fix-exec-bit` / `fix-chmod-guard` 三个动作与对应测试（约 24KB）
- **删除** `ci.js` 里的可执行位检查（`make` 链路才有这个问题）
- **重写** `release.js`：不再往上游 `android.yml` 插入步骤，改为整份写入 `templates/release.yml`
- **新增** `required-key-missing` 检查：代码引用到的 key 在中文目录缺失时**静默回落英文**，这是编译、lint 都发现不了的坑
- **修正** `app_name` 的错误结论：旧版声称中文目录必须补 `app_name` 否则 AAPT2 报错，实测不成立，现已改为「不要覆盖」
- **修正** `concat-join` 规则：中文正常不用空格分词，该规则改为显式 `requireSeparator` 才生效

## 提供什么

| 工具 | 权限 | 作用 |
|---|---|---|
| `tailscale_zh_cn` | 只读 + workflow 写入 | `check` 完整体检 / `diff` 英文对中文逐条比对 / `terms` 查术语 / `untranslated` 列未译 key / `release-setup` 写入发布链路 / `release-check` 只读核对 |
| `tailscale_zh_cn_apply` | 写入 | 往 `values-zh-rCN/` 写译文；默认 dry-run，`write:true` 才落盘，落盘前自动备份与自检 |

`release-setup` 默认 dry-run，`write:true` 才落盘；只改 `.github/workflows/release.yml`，改前自动备份，已就绪时零改动（幂等）。

> **`release-setup` 是汉化后的默认动作。** 唯一仍需人做的是 `git commit + push + 打 tag`。

宿主提供 skills 服务时还会注册同名技能，正文取自 `docs/playbook.md`。

## 检查覆盖范围

**构建期硬伤**

| 项 | 说明 |
|---|---|
| 占位符 | `%s` `%1$s` `%.1f` 须与英文逐位一致，否则 `lint warningsAsErrors=true` 触发 `StringFormatInvalid` |
| 必需 key 缺失 | `requiredKeys` 里的 key 在中文目录缺失 → **静默回落英文**，界面中英混排（`required-key-missing`，error） |
| 空串形态 | 该为空的 key 里含空白字符 → 解析成可见空档（`required-key-blank`，error） |
| 字面量 `<` / 裸 `'` / 未转义 `&` | 直接破坏 XML 或遭 aapt 拒绝 |
| 良构性 | 写入后整份文件仍须是合法 XML |
| `string-array` | 条目数须与英文一致 |
| MDM 文案 | `app_restrictions.xml` 引用的 41 处最易漏译 |

**发布链路红线**（`lib/release.js`）

| 代码 | 含义 |
|---|---|
| `debug-variant-build` | 构建命令是 `tailscale-debug.apk` / `assembleDebug` → 会带出 MDM 菜单与策略覆盖 |
| `not-release-variant` | 没有 `assembleRelease` |
| `forbidden-build-command` | 出现 `zip -d` / `jarsigner`（构建后重签会导致「该安装包未包含任何证书」），或 `bundleRelease`（`.aab` 不能直接装） |
| `no-signature-gate` | 缺 `apksigner verify` 门禁 |
| `tag-not-triggered` | push 只有 `branches:`，tag 不会触发且不报错 |
| `no-contents-write` | 缺 `permissions.contents: write`，创建 Release 被 403 |

**文案质量**

| 检查 | 说明 |
|---|---|
| 拼接句还原 | 按 `data/rules.json` 的 `concatenated` 把 prefix + 运行时插入 + suffix 拼成整句，直接显示「界面上实际是什么」 |
| **定稿对齐** | 拼接结果与 `concatenated[].rendered` 逐字比对，不符即 error |
| 空格形态 | 拼接段的首尾空格、`&#160;` 与普通空格混用 |
| 术语 / 措辞 / 标点 | 术语回潮、半角括号、「点击」与「点按」不一致 |

只报 `warn` 的：字面量 `>`（上游 `Machines > Add device` 本身如此，正常构建）。

## 用法

```
tailscale_zh_cn action=check
tailscale_zh_cn action=check tag=v1.0.0        # 顺带检查该 tag 能否触发构建
tailscale_zh_cn action=diff only=missing
tailscale_zh_cn action=terms term="exit node"
tailscale_zh_cn_apply action=apply entries=[{name:"log_in", value:"登录"}]
tailscale_zh_cn_apply action=apply entries=[...] write=true
```

发版链路：

```
tailscale_zh_cn action=release-setup            # 看计划
tailscale_zh_cn action=release-setup write=true # 写入 release.yml
tailscale_zh_cn action=release-check            # 只读核对，应 0 error
```

根目录默认取会话工作目录，可用 `root` 参数显式指定。

## 安全边界

- 只写 `android/src/main/res/values-zh-rCN/`，目标不含该目录一律拒写；
- **不碰** `res/values/strings.xml`（那是所有语言的上游默认值）；
- `release-setup` 只写 `.github/workflows/release.yml`，默认 dry-run，落盘前自动备份；
- 写盘前生成 `strings.xml.bak-<时间戳>`，落盘后只保留最近 3 份（`keepBackups` 可调，0=清空）；
- 落盘前拦下必然让 AAPT2 失败的译文，并校验改完后文件仍良构。

## 测试

```bash
node test/all.mjs    # 一次跑完全部套件，任一失败则非零退出
```

| 套件 | 覆盖 |
|---|---|
| `selftest.mjs` | 工具契约 / 真实仓库 / dry-run / 写盘 / 备份 |
| `harness.mjs` | 构建期风险：哪些算错、哪些不算 |
| `review.mjs` | 文案复核各规则正例反例（含拼接句定稿对齐） |
| `negative.mjs` | 负向：故意改坏若干类，验证全部能抓到 |
| `apply-guard.mjs` | 写入闸门与备份裁剪 |
| `ci.mjs` | CI 触发链路判定 |
| `release.mjs` | 发布链路：模板红线 / create·noop·overwrite / 幂等 / 注释不误判 |
| `ssot.mjs` | 单一事实来源：文档不复述 `rules.json` / `glossary.json` 的清单 |
| `audit-exports.mjs` | 静态分析：无未使用导出（死接口面） |
| `whitespace-report.mjs` | 从真实英文文件推导空白敏感 key，核对 `rules.json` |
| `rule-reload.mjs` | 规则热加载：改 `rules.json` 无需重启 |

仓库路径默认 `D:/项目/tailscale-android`，可用 `TSZH_REPO` 指向别的检出。除 `whitespace-report` 外均只在**临时副本**上改写，不动真实仓库。

### 写文件时的 BOM 陷阱

不要用 PowerShell 5.1 的 `Set-Content -Encoding UTF8` 改本插件的 `.js` / `.json`：它会写入 UTF-8 **BOM**，`.json` 用 `JSON.parse` 立刻失败。需脚本化改写时用 `[System.IO.File]::WriteAllBytes()` 写无 BOM 的 UTF-8，或改完后扫描：

```powershell
Get-ChildItem . -Recurse -Include *.js,*.mjs,*.json | ForEach-Object {
  $b = [System.IO.File]::ReadAllBytes($_.FullName)
  if ($b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) { "BOM: $($_.Name)" }
}
```

## 目录

```
index.js               插件入口（注册两个工具与技能）
cordis.patch.yml       Loader 层挂载
lib/xml.js             Android 资源 XML 解析、转义/反转义、占位符提取
lib/rules.js           术语与规则加载（按 mtime 热加载，无进程级缓存）
lib/check.js           体检引擎
lib/review.js          文案复核（定稿对齐、拼接空格、留白种类、句末标点、术语、措辞、标点）
lib/harness.js         构建期风险（字面量 <、裸引号、良构性）
lib/ci.js              CI 触发链路与 debug 变体检查
lib/diff.js            英文/中文逐条比对
lib/apply.js           精确写入（upsert + 备份 + 风险拦截 + 备份裁剪）
lib/resources.js       路径解析与 JSON 读取（按 mtime 失效）
lib/release.js         发布链路：模板写入 + 只读核对
lib/tool-check.js      只读工具定义
lib/tool-apply.js      写入工具定义
templates/release.yml  发布 workflow 模板（已验证可用）
data/glossary.json     术语表与禁用译法
data/rules.json        占位符、空白敏感 key、必需 key、拼接组、release 红线、style
docs/playbook.md       汉化手册（同时是技能正文）
docs/adr/              决策记录
test/                  自测套件
```

## 文档分工

| 文档 | 内容 | 不该有 |
|---|---|---|
| `docs/playbook.md` | 现行规则与操作步骤（竣工态 / as-built） | 变更史、事故叙述、**rules.json 清单的副本** |
| `docs/adr/` | 为什么这样定、放弃过什么（只增不改） | 操作步骤 |
| 代码注释 | 规定性（prescriptive）与依据性（rationale）说明 | 「当初我以为……结果……」 |
| `data/*.json` | 全部可执行事实的唯一来源 | 无 |

**事实只放在一处**：术语译法在 `data/glossary.json`，空白敏感 key、拼接定稿、必需 key、
发布红线都在 `data/rules.json`。文档只解释「怎么判断、为什么」，不复制清单——
文档没有测试保护，复制出来就会静默过期。该约定由 `test/ssot.mjs` 守护。

已知决策记录：

- `0001-concatenated-rendered-assertion.md` — 拼接句定稿由机器逐字校验
- `0002-exec-bit-chmod-guard.md` — **已废弃**，由 0003 取代
- `0003-release-variant-only.md` — 交付物必须是 release 变体，debug 包不作为选项
- `0004-documentation-and-comment-conventions.md` — 事实单一来源、注释只留规定性、叙述迁 ADR
- `0005-rule-hot-reload.md` — 规则文件按 mtime 热加载，不叠模块级缓存
- `0006-dynamic-output-schema.md` — 动态计数对 schema 开放，避免整次调用报错
- `0007-concat-space-not-collapsed.md` — 定稿比较不折叠空格
- `0008-backup-prune-separation.md` — 备份裁剪分开统计，不靠前缀反推
