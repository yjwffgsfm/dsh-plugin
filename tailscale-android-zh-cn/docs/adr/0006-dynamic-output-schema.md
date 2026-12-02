# ADR：工具输出 schema 对动态键开放

- 状态：已采纳
- 适用位置：`lib/tool-check.js` 的 `output.schema`
- 守卫用例：`test/selftest.mjs`（stub 复刻宿主 schema 规则）

## 背景

`reviewCounts` 与 `ciCounts` 是「按命中代码累计」的对象：键名由实际命中决定
（`concat-space`、`double-space`、`term`、`tag-not-triggered` …），不可能预先枚举。

最初这两个字段声明为 `additionalProperties: false`。后果是只要出现一个未预先列出的键，
整个工具输出就会被 schema 判为非法、调用报错退出——**最需要看的那段结果反而看不成**，
而且报错信息指向 schema，不指向真正的问题。

## 决策

- `reviewCounts` / `ciCounts` 声明为 `{ type: 'object', additionalProperties: true }`，只保证 `total`；
- 其余字段保持严格（`additionalProperties: false`），避免真正的笔误被放过。

## 后果

- 动态计数可自由增长，新增检查代码时不必同步改 schema；
- 代价是这两个字段内部拼错键名不会被 schema 拦住，改由 `test/selftest.mjs` 的用例覆盖；
- 新增**固定结构**的输出字段时，仍必须在 schema 里显式声明。
