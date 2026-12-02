# tailscale-android 简体中文汉化手册（本地工作）

本手册只覆盖**在本机完成汉化**这部分。提交、推送、打标签、Actions 出包由你自行完成，与本手册无关。

---

## 1. 先看清要翻什么

| 项 | 数量 | 出处 |
|---|---|---|
| `res/values/strings.xml` 的 `<string>` 总数 | 348 | 英文原文件 |
| `translatable="false"`（不译） | 7 | `empty`、`template`、`app_name`、`tile_name`、`placeholder`、`custom_control_placeholder`、`mullvad_exit_nodes` |
| 需要翻译 | **341** | |
| 含占位符（`%s` `%1$s` `%d` `%1$d` `%.1f`） | 28 | 必须逐位一致 |
| 含 XML 实体（`&#160;` `&amp;`）或 `\n` | 12 | 需要时保留 |
| `translatable="true"` 的 `string-array` | 3 | MDM 下拉选项标签 |

用 `tailscale_zh_cn` 的 `check` 看当前覆盖率，用 `diff` 看哪些还没翻。

## 2. 目录策略：只动 `values-zh-rCN/`

- 新建/修改 `android/src/main/res/values-zh-rCN/strings.xml`，只放译好的条目；**未译的 key 自动回退英文**，所以可以分批交付，不会出现 `MissingTranslation` 构建失败。
- **不要**改 `res/values/strings.xml`。那是默认资源目录，提交整份会把所有语言的上游默认值覆盖掉，日后上游改文案你的构建不跟着变——这是最容易埋下新版 bug 的做法。

## 3. `app_name`：不汉化，也不要覆盖

`values/strings.xml` 里 `app_name` 标了 `translatable="false"`，值为 `Tailscale`。**中文目录里不要再建一份 `app_name` 覆盖文件**——内容相同没有意义，只会多一处要维护的事实来源。应用名保持 `Tailscale`。

> 早期版本的插件曾要求必须在 `values-zh-rCN/` 补一条 `<string name="app_name" translatable="false">Tailscale</string>`，并称缺失是「AAPT2 图标资源硬编译错误」。**这条结论不成立**：`app_name` 在默认 `values/` 里已存在，AAPT2 只要求每个 qualifier 目录**不长出一条默认目录没有的**图标引用，不要求反向补齐。实测缺 `app_name` 的中文目录可以正常 `aapt2 compile` + `link`。
>
> 现在 `check` 若在中文目录里发现 `app_name` 覆盖，会报 `app_name-override`（warn），提示删掉即可。

## 3.1 代码引用到的 key，中文目录里必须存在（真正隐蔽的坑）

`suffix` 这类拼接段是通过 `stringResource(R.string.X)` 读的。**中文目录里缺这个 key 时，Android 不会报错，而是静默回退英文**——界面直接变成中英混排，且编译、lint 全绿。

实测（aapt2）：

```
resource string/connect_to_tailnet_suffix
  () " tailnet."          ← 只有英文
                          ← 没有 zh-rCN 条目
```

主界面于是显示「点击连接加入XXX tailnet.」。

所以这类 key 的正确做法是**保留条目、值为空串**：

```xml
<string name="connect_to_tailnet_suffix"></string>
```

- 空串必须真正为空（长度 0）。写成 `<string name="x"> </string>` 或 `&#160;` 会被解析成可见空白，句尾多一个空档。
- 清单在 `data/rules.json` 的 `requiredKeys.keys`，**本文档不重复列举**（单一事实来源）。`check` 缺了就报 `required-key-missing`（error），值里含空白则报 `required-key-blank`（error）。

## 4. 必须遵守的格式规则

1. **占位符逐位一致**：`%s`、`%1$s`、`%d`、`%1$d`、`%.1f` 不能少、不能换编号。错一个就触发 `lint { warningsAsErrors = true }` 的 `StringFormatInvalid`，整包构建失败。
2. **首尾空格**：拼接类字符串必须保留原文的首/尾空格，否则界面会粘连成病句。清单见 `data/rules.json` 的 `whitespaceSensitive`，做法是用 `"引号包裹"` 强制保留，或末尾写 `\u0020`。**若中文有意偏离英文形态，要把该 key 从清单移除，改由 `concatenated[].shape` 约束**，见 5.1.1。
3. **`&` 要写成 `&amp;`**，`<` 写成 `&lt;`；不换行空格保留 `&#160;`。
4. **不要出现裸单引号 `'`**（Android 资源解析会报错）；中文一般不需要，真要写就写 `\'`。
5. `string-array` 的条目数必须与英文一致（顺序对应下拉值）。
6. **字面量 `<` 一定要转义**成 `&lt;`。`>` 相反：**不用**转义——本仓库上游 `enter_code_to_connect_to_tailnet` 就写着 `Machines > Add device`，照常构建。想字面显示尖括号时才两端都转义（`&lt;` / `&gt;`），或直接改用 `→`、`＞`。

### 关于「首尾空格」的一条重要澄清

Android 的空白折叠发生在 **XML 解析之后**，所以要保留值首尾的空格必须用 `"引号包裹"` 或 `\u0020`。
但**源码里换行 + 缩进带来的空白不算**：XML 解析器本来就会把它变成一个普通空格，`<string name="x">\n   foo</string>` 这种写法没问题。

还有一处不用纠结：上游英文的 `bug_report_instructions_suffix` 本身就是裸前导空格的 `" and include…"` 形态，中文照抄同一形态即可，`check` 只给 warn 不报错——**要讲究也该先改上游**。


## 5. 术语表（全文件统一）

| 英文 | 中文 |
|---|---|
| exit node | 出口节点 |
| Tailnet | Tailnet（保留英文原名） |
| Tailnet lock | Tailnet lock（保留英文原名） |
| peer | 对等设备 |
| auth key | 认证密钥 |
| key expiry | 密钥有效期 |
| app split tunneling | 应用分流 |
| subnet router / routes | 子网路由器 / 子网路由 |
| admin console | 管理后台 |
| Taildrop / MagicDNS / Mullvad / Headscale | 保留原名 |
| exit node picker | 出口节点选择器 |
| coordination server / control server | 协调服务器 / 控制服务器 |
| hardware attestation | 硬件认证 |
| posture checking | 设备状态检查 |
| onboarding flow | 引导流程 |
| relayed connection / direct connection | 中继连接 / 直连 |
| LAN access | 局域网访问 |
| bug report | 问题报告 |

连接状态四连：`Connect`=连接、`Connected`=已连接、`Not connected`=未连接、`Disconnect`=断开连接。

禁用译法（`tailscale_zh_cn` 会报，完整清单以 `data/glossary.json` 为准）：出口节点们、拆分隧道、分流隧道、管理控制台、管理面板、同伴设备、节点们、登陆、账户登陆、网管、姿态检查、硬件证明、选择框、协调服务器地址、登陆 Tailscale、故障报告。

完整表（术语 + 15 条禁用译法）用 `tailscale_zh_cn action=terms` 查看，数据在 `data/glossary.json`。

> **术语校验看的是「整段译法在不在」，不是「有没有共享两个字」**。
> 校验按中文锚点逐块比对（2 字滑窗）：法定译法里的每个汉字切块都必须出现在译文中。
> 因此 `peer relayed connection` 译成「对等中继连接」不合格——它与「对等设备」共享「对等」，
> 但缺了「设备」，`check` 会直接指出「缺：设备」。

## 5.1 拼接句子：看的是「拼完的效果」，不是单条 key

界面上一句话常常由 **prefix + 运行时插入 + suffix** 拼成，三段之间不会自动补空格，空格必须写在资源里（用 `"引号包裹"` 或 `\u0020`）。

主界面未连接状态的那句就是典型：

```
MainView.kt:580  拼接 connect_to_tailnet_prefix
MainView.kt:582  插入 user.NetworkProfile?.tailnetNameForDisplay()（粗体 = 你的 tailnet 名称）
MainView.kt:584  拼接 connect_to_tailnet_suffix
```

当前中文资源是：

```xml
<string name="connect_to_tailnet_prefix">点击连接加入</string>
<string name="connect_to_tailnet_suffix"></string>
```

拼完显示为 **点击连接加入XXXXX**（汉字与网络名直接相邻，中间不加空格）

> 🔴 **定稿约定（后续汉化必须遵守）**：
> 1. `prefix` **不带**尾随空格——中文里汉字与拉丁字母直接相邻即可；
> 2. `suffix` 保持空串，**不带任何句末标点**，也**不带「网络」等后缀词**；
> 3. `suffix` 这一条**必须保留**（不能删），否则静默回退英文 `" tailnet."`，见 3.1。
>
> 该约定已写进 `rules.json` 的 `concatenated[].rendered`，措辞或标点偏离时 `check` 会报
> `concat-rendered` / `concat-punct` 判失败，不依赖人的记忆。

> ⚠️ **空串必须真正为空**：写成 `<string name="x"></string>`（长度 0）。
> 不要写成 `<string name="x"> </string>`（一个空格）或 `&#160;` —— 那会被解析成可见空白，句尾留下一个空档。
> 也不要加 `"引号包裹"`，`""` 在 Android 里同样是空串但更易被误读。
>
> 该句式的需求变更史（从「再次连接以…」→「点击连接加入 XXX 网络」→ 去掉「网络」→ 再去掉分隔空格）见 `docs/adr/0001-concatenated-rendered-assertion.md`。

设置页那条同样处理：`settings_admin_prefix` 为空串、`settings_admin_link` 为「管理后台」，
整条渲染为单个可点击的「管理后台」。`settings_admin_prefix` 也必须保留（同 3.1）。

> **空格来源只能有一个**：`prefix` 带尾空格 + `suffix` 带首空格 = 拼出两个空格，界面上会多一个空档。
>
> ⚠️ **空串必须真正为空**：写成 `<string name="x"></string>`（长度 0）。
> 不要写成 `<string name="x"> </string>`（一个空格）或 `&#160;` —— 那会被解析成可见空白，句尾留下一个空档。
> 也不要加 `"引号包裹"`，`""` 在 Android 里同样是空串但更易被误读。
> 验证：`[System.IO.File]::ReadAllText()` 后取 `'#text'` 应为 `null`/长度 0（原生工具已自动写成合法空元素）。
>
> 该句式的需求变更史（去掉「网络」、去掉句号）不影响现行规则，见 `docs/adr/0001-concatenated-rendered-assertion.md`。

### 5.1.0 `forbidTrailing`：给拼接段设句末标点黑名单

有些界面文案是**用户点名的定稿措辞**，明确不要句末标点。这类要求光写进文档记不住——上游改文案、或重新汉化时很容易顺手补上句号，而句号在界面上完全可见。

所以在 `concatenated[].parts[]` 里可以给某一段声明黑名单：

```json
{
  "key": "connect_to_tailnet_suffix",
  "shape": "",
  "forbidTrailing": ["。", "．", ".", "，", ","],
  "forbidTrailingWhy": "定稿要求这句不带任何句末标点。"
}
```

`review` 会把它报成 `trailing-punct`：

- 判定前先剥掉末尾空白（含 `&#160;`），所以「。」后面跟空格也能抓到；
- 只对声明了 `forbidTrailing` 的段生效，其他段不受影响；
- `forbidTrailingWhy` 会被拼进报错文字，说明为什么不能加。

**新增同类约定时的做法**：把用户点名的措辞固定成规则，而不是写进正文备注——规则会被 `check` 执行，备注不会。

### 5.1.0b `rendered` 是会被逐字校验的定稿（最容易踩的一条）

`concatenated[]` 里的 `rendered` **不是注释**，是界面文案的定稿。`check` 会把当前译文按 `parts` 拼起来，与 `rendered` 逐字比对，不一致就**判 error**（`concat-rendered`），不会只是给个提示。

三道闸（都算 error，`status` 会是 `invalid`）：

| code | 抓什么 | 典型形态 |
|---|---|---|
| `concat-rendered` | 拼出来的整句 ≠ `rendered` | 措辞是另一句话；多/少一个空格也算 |
| `concat-punct` | `style` 声明不带句末标点，却补了「。」 | 顺手补句号 |
| `concat-join` | 两个汉字段之间没有任何分隔 | 段尾空格被编辑器吃掉，两段直接粘成「…XXXXX中的…」 |

比对规则（避免误报/漏报）：

- 两边把 `%s` / `%1$s` / `<tailnet 名称>` 一律折成占位符再比，占位符编号是否一致由 `placeholder` 规则单独负责；
- `&#160;` 与普通空格都折算成空格后**不做折叠**——多一个空格就是多一个界面空档，必须报；
- 段缺译时不报 `concat-rendered`（交给 `missing` 规则），避免同一个问题报两遍。

**工作流上的含义**：写拼接句之前先看 `rendered`，不要先写再回头对。真要改定稿，就同时改 `rendered` 与译文——改完 `check` 会立刻告诉你两边是否对齐。规则来由见 `docs/adr/0001-concatenated-rendered-assertion.md`；`node test/demo-concat-fail.mjs` 可现场验证这条闸门确实拦得住。

> **写法提醒**：`tailscale_zh_cn_apply` 写出的就是**裸空格**（上面这种），不自动加 `"引号包裹"`。
> 裸空格本身是合法的，但它是**不可见**的——改文案时很容易被编辑器或格式化工具吃掉，
> 也会让改用户名的人以为自己少打/多打了一个空格。第 4 节说的 `"引号包裹"`、`\u0020`
> 是**手工编辑时**可选的显式写法；两种都行，只要 `check` 的 `whitespace` 与 `concat-space` 不报。
> 你确认过要保留的措辞请记进 `style.tapAllowlist`，不要让复核每次都报同一个例外。

`check` / `diff` 的结果里会有一段「界面上实际显示（按拼接规则还原）」，直接把这些句子拼出来给你看——改文案时不用再去读 Kotlin。拼接关系写在 `data/rules.json` 的 `concatenated` 里，目前收录三组：

| 拼接组 | 位置 | 还原效果 |
|---|---|---|
| `main_view_tailnet_hint` | `MainView.kt` | 点击连接加入〔tailnet 名称〕 |
| `settings_admin_hint` | `SettingsView.kt` | 管理后台 |
| `bug_report_hint` | `BugReportView.kt` | 要报告问题，请 联系我们的支持团队 并提供下方的标识符。 |

新增类似句子时，在 `concatenated` 里加一组即可（用 `key` 指资源、`slot`/`label` 指运行时插入）。

### 5.1.1 两套空格校验的分工（改文案时必须同时看）

同一个 key 的空格可能被**两个不同机制**检查，只改一处会出现「改完还是红」：

| 机制| 位置| 判定依据| 适用|
|---|---|---|---|
| `whitespace` | `lib/check.js` | 中文首尾空格形态 **必须与英文完全一致**（英文 `L` 中文也得 `L`）| 只对 `whitespaceSensitive` 里的 key 生效 |
| `concat-space` | `lib/review.js` | 按 `concatenated[].parts[].shape` 判定（`R`=需尾空格，`L`=需首空格，空=不要求）| 对拼接组涉及的 key 生效 |

**判断口径**：当中文文案**有意偏离**英文形态时（重写、删词、换句式、清空），必须把它从 `whitespaceSensitive` 移除，空格约束改由 `shape` 表达；否则两套规则会相互冲突，`check` 会一直报 `首尾空格不一致`。

典型例子是 `connect_to_tailnet_suffix`：英文为 `" tailnet."`（形态 `L`），中文定稿为空串，形态本就不该与英文一致，因此已从清单移除。

```json
"whitespaceSensitive": [
  "settings_admin_prefix",
  "connect_to_tailnet_prefix",     // 保留：要求尾空格
  // connect_to_tailnet_suffix     已移除：中文最终为空串，形态不该与英文一致
  "bug_report_instructions_prefix",
  ...
]
```

> ✅ **改完 `data/rules.json` 直接重跑 `check` 即可，不必重启**：`lib/resources.js` 按文件 mtime 判断是否需要重读，`lib/rules.js` 不保留模块级缓存（否则首调结果常驻进程，改了规则仍输出旧结果）。回归用例见 `test/rule-reload.mjs`。
>
> 只有改了 `lib/*.js` 或 `index.js` 的**代码**才需要重新加载插件——已加载的 ES 模块实例不会自己更新。

### 5.1.2 `&#160;` 与 `\u0020` 不是一回事，不要「统一风格」

同样是「在末尾留一个空格」，底层字符不同，**语义也不同**：

| 写法 | 字符 | 语义 | 什么时候用 |
|---|---|---|---|
| `&#160;` | U+00A0 不换行空格 | 禁止在此处折行 | 英文原文用了 `&#160;` 时 |
| `\u0020` / `"尾空格"` / 裸空格 | U+0020 普通空格 | 仅排版分隔，可折行 | 英文原文用裸空格时 |

**判断依据永远是英文原文，不是个人偏好。** 现行分类（`data/rules.json` 的 `whitespaceKinds`）：

| 类别 | key | 原因 |
|---|---|---|
| `nbsp`（必须用 `&#160;`）| `bug_report_instructions_prefix`、`bug_report_instructions_linktext` | 这两段与随后的链接/正文拼成一句，不换行空格防止折行把链接拆开 |
| `plain`（必须用普通空格）| 见 `data/rules.json` 的 `whitespaceKinds.plain` | 英文原文就是普通空格，只是排版分隔；写成 `&#160;` 会引入原文没有的防折行语义 |

> 🔴 **不要为「看起来统一」而统一两种写法**。同一份资源里既有 `&#160;` 又有 `\u0020` 是正常的：
> `bug_report` 那两段需要不换行，其余几条不需要。把普通空格统一改成 `&#160;` 会引入原文没有的防折行语义，属于制造 bug。

复核会以 `space-kind` 代码报错：

- `nbsp` 类的中文没有 `U+00A0` → 该处允许折行，链接可能被拆开
- `plain` 类的中文出现 `U+00A0` → 多出原文没有的防折行语义

新增这类 key 时，先看英文原文结尾到底是 `&#160;` 还是裸空格，再决定写进 `whitespaceKinds` 的哪一类。

## 5.2 文案复核：编译通过 ≠ 读起来对

`check` 除了「能不能编译」，还会跑一轮**文案复核**（`lib/review.js`），结果单独列为「文案复核」一段，不影响 `status`，但交付前应当清零或逐条确认。它抓的是这几类机器能看、人眼盯不住的毛病：

| 代码 | 含义 | 典型事故 |
|---|---|---|
| `concat-space` | 拼接段缺首/尾空格 | `connect_to_tailnet_prefix` 少了尾部空格，界面上「加入」和 tailnet 名粘在一起 |
| `space-kind` | `&#160;` 与普通空格用错 | 原文用 `&#160;`（防折行）却写成普通空格；或反之把普通空格写成 `&#160;`，见 5.1.2 |
| `trailing-punct` | 拼接段以黑名单标点结尾 | 定稿不带句号的提示被补回了「。」，见 5.1.0 |
| `double-space` | 连续两个空格 | 给 `linktext` 补 `&#160;` 时又多打了一个普通空格，拼出来是双空格 |
| `inner-space` | 汉字与半角标点之间有空格 | `管理方 - 说明文字`，应写成 `管理方-说明文字` |
| `term` | 术语回潮 | peer 被译成「同伴」，没走「对等设备」 |
| `wording` | 措辞不统一 | 移动端统一「点按」，出现「点击」 |
| `punctuation` | 标点风格 | 中文句子里出现半角 `(%s)` |
| `concat-rendered` | 拼接结果 ≠ `rendered` 定稿 | 定稿是「点击连接加入 XXX」，却写成了另一句话；**已升级为 error**，见 5.1.0b |
| `concat-punct` | 定稿不带句末标点却补了标点 | 给 `connect_to_tailnet_suffix` 补回「。」；**已升级为 error** |
| `concat-join` | 两段汉字之间无任何分隔 | 段尾空格被吃掉，界面拼成「…加入XXX中的…」；**已升级为 error** |

> ⚠️ 表中前几类仍是**提示**（不影响 `status`）；最后三类 `concat-rendered` / `concat-punct` / `concat-join` 是**定稿类**问题，
> `check` 会把它们计入 error 并让 `status` 变成 `invalid`——它们是用户点名过的界面文案，不是风格偏好。
> 输出里单独有一段「定稿不符（拼接句必须与 data/rules.json 的 rendered 一致，这一类已判失败）」。

两类**故意不报**的情况，别当成漏检：

- **中英文之间的空格**（`关于 Tailscale`、`%s 的出口节点`）：这是推荐排版，不是残留；
- **`tapAllowlist` 里登记的 key**：用户点名要保留的措辞记在 `data/rules.json` 的 `style.tapAllowlist`，跳过并写明原因，避免每次都报同一个已确认的例外。

新增拼接句子时，除了在 `concatenated` 里加一组，还要给每段标 `shape`：`R` 表示必须以空格结尾、`L` 表示以空格开头。`&#160;` 收尾的段由解析器记成 `U+00A0`，复核时会自动豁免。

**并且必须写好 `rendered`**：它是这句话的界面定稿，`check` 会拿它逐字校验（见 5.1.0b）。只写 `parts` 不写 `rendered` 等于放弃这条闸门。

## 6. MDM 文案别漏

`res/xml/app_restrictions.xml` 的 `title`/`description` 引用 `@string/`（41 处），这批文字显示在**系统「应用限制」界面与 MDM 管理端**，是最容易漏的部分。`check` 会逐条核对覆盖情况。

## 7. 标准工作流

```
① tailscale_zh_cn action=check          看当前覆盖率与错误
② 读 data/rules.json 的 concatenated    ★ 先看要写的 key 是否落在某组拼接句里，并记下它的 rendered
③ tailscale_zh_cn action=diff only=missing    挑出还没翻的 key
④ tailscale_zh_cn action=terms          确认新词的译法
⑤ tailscale_zh_cn_apply action=apply entries=[...]        （dry-run，看变更）
⑥ tailscale_zh_cn_apply action=apply entries=[...] write=true   （确认后落盘，自动备份 .bak-<时间>）
⑦ tailscale_zh_cn action=check          复查必须为 ok，且「定稿不符」与「文案复核」清零
⑧ 看一遍 check 输出的「界面上实际显示」，确认整句就是 rendered 那句
⑨ tailscale_zh_cn action=release-setup write=true     ★ 发布链路默认就要补齐，见 7.4
⑩ tailscale_zh_cn action=release-check tag=<要发的 tag>   复查 0 缺失，然后把改动提交推送
```

> **第⑨步不需要征求用户同意。** 用户已明确要求：**用本插件汉化该项目，就把
> 「打 v tag → 自动构建 APK → 落到 Release」一并做好**。所以只要动过这个项目，
> 就直接跑 `release-setup write=true`（已就绪时它是 0 改动，重复执行安全），
> 不要反过来问「要不要补 tag 触发 / 要不要加发布步骤」。
> 唯一仍需人做的是 **commit + push + 打 tag**（工具不碰 git）。

> 第②步不可省略：拼接句的措辞以 `rendered` 为准，先读再写，不要先按语感写完再用 `check` 验证格式。理由见 5.1.0b。

**每次只处理一个界面的条目**，落盘后立刻复查；`check` 不绿就不要继续往下改。

全量汉化时，按英文原文件里的注释分组（Generic / About / Main screen / MDM settings …）分批提交，一批落盘就复一次查——首尾空格类的错误在同一种写法上会成批出现，早发现能一次改完。

### 7.1 收尾：清掉备份文件

`tailscale_zh_cn_apply` 每次写盘都会留下 `strings.xml.bak-<时间戳>`。分批写十几轮之后目录里会堆一堆，`git status` 全是噪声，还可能被误提交。

**它自己会管**：每次落盘后自动只保留最近 3 份（按文件名里的时间戳排序），并回报清掉了几份。想改保留份数就传 `keepBackups`：

```
tailscale_zh_cn_apply action=apply entries=[...] write=true keepBackups=0   # 落盘后清空全部备份
```

要手动一次清干净：

```powershell
Get-ChildItem android/src/main/res/values-zh-rCN -Filter 'strings.xml.bak-*' | Remove-Item -Force
```

删之前确认最后一次 `check` 是 ok——备份是唯一的回滚点，清早了就只剩 git diff。

### 7.2 交付前必须真机构建

`check` 是纯文本层面的校验，**它不能证明 AAPT2 编译得过**。尤其是：

- 占位符编号写错导致的 `StringFormatInvalid`（`warningsAsErrors = true`）；
- 拼接段引用的 key 被改名或删除（编译能过，界面回退英文）。

本机没有 Android SDK 时，让 CI 出包验证，别只凭 `check` 就认为可以发版。要本地验证资源能否编译，最低成本是取一份 aapt2 直接跑：

```bash
# aapt2 可从 Google Maven 取：com/android/tools/build/aapt2/<ver>/aapt2-<ver>-windows.jar
aapt2 compile --dir android/src/main/res -o /tmp/flat
```

注意 `--dir` 会把所有配置（含 `values-zh-rCN`）编进同一批 `.flat`；若手工逐个文件链接，`values_strings.arsc.flat` 与 `values-zh-rCN_strings.arsc.flat` 会因同基名被覆盖，表现为「resource has a conflicting value for configuration」——那是验证脚本的问题，不是资源的问题。

写盘工具会在落盘前拦下**确定会让 AAPT2 失败**的译文（字面量 `<`、裸单引号），并确认改完后整份文件仍是良构 XML。但这只是把已知的雷排掉，不能替代真机编译。

### 7.3 发版 tag 拉不起构建：`check` 会替你盯

打了版本 tag，GitHub Actions 里**什么都没跑，而且没有报错**。根因是 `.github/workflows/android.yml` 写成这样：

```yaml
on:
  push:
    branches:
      - main
      - "release-branch/*"
```

GitHub Actions 的规则是：**`push` 只写了 `branches:` 而没写 `tags:` 时，推送 tag 不会触发任何 workflow**。不报错、不提示，页面上就是一片空白——非常容易被误判成「GitHub 出问题了」。

`check` 现在会扫 `.github/workflows/`，把风险直接列出来：

```
tailscale_zh_cn action=check tag=v1.104.7
```

会报的代码：

| 代码 | 含义 |
|---|---|
| `tag-not-triggered` | push 只有 `branches:`，tag 推上去不会触发（最常见） |
| `tag-glob-miss` | 有 `tags:` 但 glob 不匹配你给的 tag |
| `no-push-trigger` | 该 workflow 没有 push 触发器（只有 workflow_dispatch / schedule） |
| `pr-only` | 只在 pull_request 上跑，合并后与 tag 都不会再跑 |
| `ci-skip-guard` | job 里有 `[ci skip]` 条件，提交信息带这个词就整体跳过 |
| `no-workflow-dir` | 仓库没有 `.github/workflows` |

正确写法：

```yaml
on:
  push:
    branches:
      - main
      - "release-branch/*"
    tags:
      - "v*"        # ← 补这一段，tag 推上去才会跑
  pull_request:
```

**这一条不参与 `status`**（它属于发版配置，不是汉化正确性），但会在 summary 里出现「CI 触发风险 N 条」，别漏看。

> 注意：`check` 只做静态分析，**不联网**、不会去查你远端 tag 指向哪个提交。
> 「tag 打在了不含汉化的提交上」这类问题它看不出来——打完 tag 后请自己确认
> tag 指向的提交确实包含 `values-zh-rCN/`。

### 7.4 一条命令写入发布链路：`release-setup`（默认动作，不要再问）

> 「要不要补 tag 触发」「要不要加发布步骤」——用户已经明确要求过：**用这个插件汉化一次，
> 就把「打 v tag → 自动构建 APK → 落到 Release」这件事一并做好。**

`release-setup` 不再往上游 `android.yml` 里插入零碎步骤，而是**整份写入
`.github/workflows/release.yml`**（模板见 `templates/release.yml`）。理由见 7.5。

```
# ① 先看计划（默认 dry-run，不改任何文件）
tailscale_zh_cn action=release-setup

# ② 落盘（改前自动生成 .bak-<时间> 备份）
tailscale_zh_cn action=release-setup write=true

# ③ 只读核对，应为 0 error
tailscale_zh_cn action=release-check
```

幂等：已存在且链路完整时为 `noop`，零改动。只有在缺失或**存在 error** 时才覆盖。

模板做的事：

| 环节 | 做法 |
|---|---|
| 触发 | `on: push: tags: ["v*"]` + `workflow_dispatch`（可在 Actions 页面重跑） |
| 权限 | `permissions: contents: write`（否则创建 Release 被 403） |
| 构建 | `make gradle-dependencies` → `gradlew assembleRelease -PVERSION_CODE_BASE=…` |
| 签名 | 交给 AGP 的 `signingConfig`；未配置 `ANDROID_KEYSTORE_BASE64` 时回落到 debug 密钥 |
| 门禁 | `apksigner verify --print-certs`，签名不合法直接让任务失败 |
| 发布 | `softprops/action-gh-release` 上传 APK + `.sha256` + Release 说明 |

改完必须提交推送，否则 tag 读到的是旧配置：

```bash
git add .github/workflows/release.yml
git commit -m "ci: build and publish release APK on v* tags"
git push
git tag v1.0.0 && git push origin v1.0.0
```

### 7.5 交付物必须是 release 变体（这是两个真实 bug 的根源）

**不要用 `make tailscale-debug.apk` / `assembleDebug` 出包。** debug 包会带来两个用户可见缺陷，
二者都只在 debug 变体出现，release 包没有：

| 缺陷 | 成因 |
|---|---|
| 设置页多出一个「MDM settings」菜单，全英文、点进去也改不了 | `SettingsView.kt` 里 `if (state.isDebugBuild) { … ListItemText(R.string.mdm_settings …) }`，`isDebugBuild = BuildConfig.DEBUG`，只在 debug 生效 |
| 能连上、能 ping，但访问不到其他设备 | `android/src/debug/DebugPolicies.kt` 会读取打进 APK 的 `debug_policies.json`，命中即**整体替换**真实 MDM 策略（源码注释：*A non-null result replaces the real restrictions entirely*），其中的 `HiddenNetworkDevices`、`ExitNodeAllowLANAccess` 等会改变组网行为。release 变体在 `android/src/release/DebugPolicies.kt` 是空桩，永远返回 `null` |

> 旧版插件把「debug 包 150MB vs release 100MB」当成体积权衡，并建议「先用 debug 变体」。
> 这个取舍是错的：省下的构建配置换来两个功能性缺陷。**体积不是决策因素，变体才是。**

`check` 会在 CI 风险里报 `debug-variant-build`（error），`bundleRelease` 报 `aab-not-installable`
（`.aab` 不能直接安装）。

### 7.6 签名：交给 AGP，绝不在构建后重签

**禁止**在构建完成后执行 `zip -d META-INF/*.SF … META-INF/MANIFEST.MF` 再 `jarsigner`。

那样会删掉 `META-INF/MANIFEST.MF`（v1 签名清单）。一旦重签因别名/密码/工具缺失等原因没成功，
产出的 APK 就**没有任何证书**，安装时手机提示：

> 该安装包未包含任何证书 / The package contains no certificates

正确做法是在 `android/build.gradle.kts` 里声明 `signingConfigs`，让 AGP 在构建时签名：

```kotlin
signingConfigs {
  create("releaseFromEnv") {
    val path = System.getenv("ANDROID_KEYSTORE_PATH")
    if (path != null && File(path).exists()) {
      storeFile = File(path)
      storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
      keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "tailscale"
      keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
    }
  }
}
buildTypes {
  release {
    signingConfig =
        if (System.getenv("ANDROID_KEYSTORE_PATH") != null) signingConfigs.getByName("releaseFromEnv")
        else signingConfigs.getByName("debug")
  }
}
```

> 注意：上游原版 `release` 变体**没有** `signingConfig`，所以 `assembleRelease` 默认产出的是**未签名** APK，
> 一样装不上。必须显式指定。

可选密钥（仓库 Settings → Secrets and variables → Actions）：
`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。
生成自签名密钥：

```bash
keytool -genkeypair -keystore release.jks -alias tailscale -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.jks   # 填进 ANDROID_KEYSTORE_BASE64
```

### 7.7 构建绿了但 Release 里没有 APK：产物没有出口

两个 `fail_on_unmatched_files` / `if-no-files-found: error` 是**故意让空产物直接失败**——
否则会静默发出一条没有文件的 Release，是最难发现的那种故障。模板已包含。

> 📌 **先定义交付物，再修构建。** 动手前先确认「APK 要出现在 Actions Artifacts 还是 Release 页面」。
> 顺序反了会先解决构建报错，等构建绿了才发现没有出口，白多花一轮。

### 7.8 不再需要的旧故障：可执行位 / `Error 126`

旧版插件有 `fix-exec-bit`（改 `.git/index` 二进制）和 `fix-chmod-guard`（插 `chmod +x` 兜底），
处理 Windows 检出丢失可执行位导致 `./tool/go: Permission denied` / `Error 126`。

**这两个动作已删除。** 现在模板走 `gradlew assembleRelease`，不跑 `make go-test` / `fmt-check`
（上游 `android.yml` 里 `go-test` 的 target 前有两个多余空格，本身就解析不了），因此不受可执行位影响。

若你仍需要在 Windows 上直接运行 `make`，自行执行 `git update-index --chmod=+x tool/go android/gradlew`。

## 8. 交付前自检（全部由 `check` 覆盖）

- [ ] 可译条目覆盖率 100%（或明确知道哪些故意留英文）
- [ ] 占位符差异 0
- [ ] 首尾空格敏感字段与英文形态一致
- [ ] 无未转义 `'`、无裸 `&`、无重复 key
- [ ] 无字面量 `<`（`>` 不必转义，与上游一致）
- [ ] **`requiredKeys` 四条都在**（`connect_to_tailnet_prefix/suffix`、`settings_admin_prefix/link`），空串的确实为空
- [ ] **中文目录里没有 `app_name` 覆盖**（应用名不汉化，见 3）
- [ ] `string-array` 条目数一致
- [ ] MDM 引用 41 处全部有中文（注意：app 内的 MDM 菜单只在 debug 包出现，不要为它改包名）
- [ ] 「定稿不符」为 0（`concat-rendered` / `concat-punct` / `concat-join` 都会让 `status` 变成 `invalid`）
- [ ] 「文案复核」为 0，或每条都确认过是例外
- [ ] 「界面上实际显示」三句与 `data/rules.json` 的 `rendered` 逐字一致
- [ ] 「CI 触发风险」已处理：`tag-not-triggered` 不存在，且**没有 `debug-variant-build`**（见 7.5）
- [ ] **跑过 `release-setup write=true`**（默认就要跑，不要先问用户），`release-check` 为 0 error，且改动**已提交推送**
- [ ] 产物有出口：`release.yml` 里有 `upload-artifact`/`action-gh-release` 与 `permissions: contents: write`
- [ ] 构建命令是 `assembleRelease`，不是 `tailscale-debug.apk` / `assembleDebug` / `bundleRelease`
- [ ] 构建后没有 `zip -d` / `jarsigner` 重签（签名交给 AGP，见 7.6）
- [ ] 装了包之后确认：设置页没有「MDM settings」菜单
- [ ] 装了包之后确认：能访问同 tailnet 的其他设备（不只是能 ping 通）
- [ ] 改了 `data/rules.json` 后重跑过 `check`（规则按 mtime 热加载，无需重启）；改了 `lib/*.js` 则已重载插件
- [ ] `values-zh-rCN` 下没有残留 `*.bak-*`（写盘工具会自动只留最近 3 份）
- [ ] 已在有 SDK 的环境跑过一次构建（`check` 不能替代编译）

## 9. 上游升级后补译

上游新增的字符串不会自动翻译，界面会回退英文。升级后只需：

```
tailscale_zh_cn action=diff only=missing     # 新增/改动的 key
tailscale_zh_cn action=diff only=changed     # 占位符变了的 key，必须回头看
```

`only=changed` 尤其重要：上游把 `%s` 改成 `%1$s` 这类改动不会让 key 消失，但会让格式校验失败。
