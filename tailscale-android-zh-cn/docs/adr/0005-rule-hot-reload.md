# ADR：规则文件必须按 mtime 热加载

- 状态：已采纳
- 适用位置：`lib/resources.js`、`lib/rules.js`
- 守卫用例：`test/rule-reload.mjs`

## 背景

`data/rules.json` 与 `data/glossary.json` 是人工维护的规则文件，改完需要立刻生效。

曾经的结构是双层缓存：`resources.js` 里无条件缓存读到的文本，`rules.js` 又做了一层模块级缓存。于是出现：

- 改了 `rules.json`（例如调整 `shape`），`check` 仍输出旧结果；
- 输出看起来完全正常，没有报错、没有警告，只是「规则没生效」；
- 只能靠重启 DSH 解决，而排查时会先怀疑规则写错了，而不是缓存。

## 决策

1. `resources.js` 的 `readResourceSync` 以**文件 mtime** 作为缓存键，mtime 变了就重读；
2. `rules.js` **不做**模块级缓存，每次 `loadRuleSet()` 都走底层按 mtime 判断的读取；
3. 唯一保留的缓存是「mtime 未变则不重读」这一层。

## 后果

- 改规则文件无需重启插件，`test/rule-reload.mjs` 保护该行为；
- 每次 `loadRuleSet()` 都有一次 `statSync`，对本地插件的调用频率可以忽略；
- 如果将来规则文件变大到影响性能，应先测量，不要恢复无条件缓存。
