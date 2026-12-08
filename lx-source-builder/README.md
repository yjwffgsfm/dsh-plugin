# lx-source-builder

采集 LX Music 音源仓库的最新发布，在沙箱里跑出各脚本的后端接口，逐条验证能否完整播放，
最后按一份模版合成合并音源。

## 它做什么

1. **采集**：`guoyue2010/lxmusic-` 取最新 Release 的 zip（内部按「优质 / 一般」分级）；
   `liuyunss/LX-source` 没有 Release，取默认分支根目录的 js。
2. **探针**：每个脚本在 `node:vm` 沙箱里跑一遍。这些脚本基本都混淆过，静态抠不出后端地址，
   但它们的接口很窄 —— 只认 `globalThis.lx` 的 `on / send / request / env / version`。
   把 `lx` 换成自己的一套，能力清单和它真正请求的 URL 就全录下来了。
3. **测活**：只取每条直链的前 2 KB。认容器魔数（MP3 / FLAC / M4A / OGG / WAV）、排掉加密容器、
   算时长（MP3 按比特率折算、FLAC 读 STREAMINFO 的总采样数、M4A 读 mvhd），低于 120 秒判为片段。
4. **合成**：模版里的引擎骨架一个字不动，只替换 `SERVERS` / `KEYS` / `BACKENDS` / `DEFAULT_TIERS`
   四张表，输出 `我的音源YYYY.MM.DD.js` 和 `报告-YYYY.MM.DD.md`。

## 目录

```
lx-source-builder/
├── package.json
├── cordis.patch.yml          挂载行（没有它，插件装了也不会被载入）
├── icon.svg
├── LICENSE
├── assets/template.js        内置模版（引擎骨架，四张表留空、运行时填充）
├── lib/
│   ├── index.js              Host 入口，注册工具 lx_source_build
│   ├── pipeline.js           串起采集 → 探针 → 测活 → 合成
│   ├── collect.js            GitHub Release / 分支采集与缓存复用
│   ├── zip.js                最小 zip 读取（含 GBK 文件名兜底）
│   ├── probe.js              vm 沙箱探针
│   ├── health.js             直链测活与时长判定
│   ├── render.js             四张表渲染 + 报告
│   └── net.js                网络层（系统 CA 并入、超时、限长读取）
├── scripts/smoke.mjs         离线自检（不联网）
├── skills/build-lx-source/SKILL.md   让 `/` 菜单出现「生成音源」
├── docs/DETAIL.md            插件详情
└── README.md
```

## 模版从哪来

按这个顺序找，找到就用：

1. 调用时显式传的 `template` 参数；
2. 输出目录里的 `我的音源.js`（自己改过引擎就放这儿）；
3. 插件自带的 `assets/template.js`。

第三级是兜底，所以插件装到哪儿都能自给自足——工作目录被清理过、换了台机器、头一次跑，都不会因为
「模版不见了」失败。返回值和日志里会写明这次用的是哪一份。

## 安装

装进 profile 的 `node_modules`，再让 profile 载入本包的 patch：

```
dsh plugin --profile <profile> add ./lx-source-builder
```

手工装也可以：把整个目录放到 `~/.dsh/profiles/<profile>/node_modules/lx-source-builder/`，
然后在 profile 的 `cordis.patch.yml` 里加一条挂载（内容同本包的 `cordis.patch.yml`）。
装完重启 DSH 生效。

技能随包发布（`files` 里声明了 `skills`），装好之后在**任何工作目录**输入 `/` 都能搜到「生成音源」，
不依赖工作区的 `.dsh/skills`。

## 用法

装好后：输入框敲 `/` → 选「生成音源」→ 说一句「生成音源」。

或者直接调工具 `lx_source_build`：

| 参数 | 作用 |
| --- | --- |
| `outDir` | 输出目录，默认当前工作目录 |
| `template` | 模版路径，默认 `<outDir>/我的音源.js` |
| `only` / `limit` | 只跑文件名匹配的 / 前 N 个脚本，调试用 |
| `minSeconds` | 判「整曲」的最短时长，默认 120 |
| `tracks` | 覆盖测试曲目，形如 `{"wy":[{"songmid":"347230",...}]}` |
| `noFetch` | 跳过网络，复用 `_cache` |

产物都在 `outDir`：`我的音源YYYY.MM.DD.js`、`报告-YYYY.MM.DD.md`、`_cache/`。同一天再跑覆盖同名文件。

## 自检

```
npm run check   # 逐文件语法检查
npm run smoke   # 离线自检：渲染、请求折叠、时长解析、zip、沙箱
```

`smoke` 不联网、不写工作区；跑完能自然退出，同时说明探针没有遗留定时器。

## 默认测试曲目

| 平台 | songmid | 曲目 |
| --- | --- | --- |
| wy | 259138 | 青花瓷（刘芳版，269 秒） |
| wy | 1929370348 | 热带雨林（原唱 S.H.E，280 秒） |
| tx | 002qU5aY3Qu24y | 青花瓷（周杰伦原版，239 秒） |
| tx | 003uqixR0MtCUw | 热带雨林（S.H.E 原版，281 秒） |
| kw / kg / mg | 无 | 没配，报告里标「缺测试曲目」，**不代表后端坏了** |

网易云没有周杰伦《青花瓷》和 S.H.E《热带雨林》的原版（版权原因，搜出来全是翻唱），
所以 wy 用的是同名、时长接近原曲的完整录音 —— 测的是「这个后端能不能给出整首歌」，
不是「有没有这两首的版权」。QQ 音乐用的是原版。

每个平台配几首就测几首，报告里的「曲目」列显示「通过数 / 总数」。要换歌就传 `tracks`。

## 已知限制

- **测活按 2 KB 头判断时长**：VBR 的 MP3 会有误差，但「整曲还是片段」这个判断足够。
  算不出时长时（OGG / WAV / moov 在尾部的 M4A）退回按体积兜底（≥ 1.5 MB 视为整曲）。
- **`vm` 不是安全边界**：探针只为脚本提供了收窄后的全局（`lx`、`console`、定时器、`Buffer` 等），
  并断开了 `lx` 的原型链，能挡住误伤；但刻意越狱的代码不是这套机制能拦的。真跑不可信脚本
  需要 worker 加权限模型，不在本插件范围内。
- **抽不出后端的脚本不会进合并文件**。有私有解密逻辑的音源（比如星海对酷我的中转短链）
  折叠成 `BACKENDS` 表会丢功能，这类脚本原样留在 `_cache` 里，需要在 LX 里另挂一份。
- **卡密**：脚本里能抽到的 key 参数值会写进 `KEYS`（来源在产物注释里标出），抽不到的不写；
  需要卡密但没有值的后端会被模版自动跳过。
- **`qs` 等非标准平台**：有的脚本声明了 LX 五平台之外的平台，渲染时只认 `wy / tx / kw / kg / mg`。
- **接口是别人的**：这些后端今天活明天死是常态，报告里的死亡原因按天看才有意义。
