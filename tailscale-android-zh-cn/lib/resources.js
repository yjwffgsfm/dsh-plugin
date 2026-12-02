/**
 * 资源定位：所有 lib 模块通过这里读 data/ 与 docs/，避免各自拼路径。
 * 同步版本用于插件激活时注册技能（注册是同步的）。
 *
 * 缓存按 mtime 失效：rules.json / glossary.json 由人工维护，改完必须立刻生效。
 * 上层不要再叠加模块级缓存，否则改了规则却看不到效果；理由见
 * docs/adr/0005-rule-hot-reload.md。
 */
import { readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 相对路径 → { text, mtimeMs } */
const syncCache = new Map()

/**
 * 读包内文本资源（同步，按文件 mtime 失效）。
 * @param {string} relativePath 相对包根，使用 /
 * @returns {string}
 */
export function readResourceSync(relativePath) {
  const full = path.join(PACKAGE_ROOT, relativePath)
  let mtimeMs = 0
  try {
    mtimeMs = statSync(full).mtimeMs
  } catch {
    // 文件读不到时交给下面的 readFileSync 抛出原始错误
  }
  const hit = syncCache.get(relativePath)
  if (hit !== undefined && hit.mtimeMs === mtimeMs) return hit.text
  const text = readFileSync(full, 'utf8')
  syncCache.set(relativePath, { text, mtimeMs })
  return text
}

/**
 * 读包内 JSON 资源（同步，带缓存）。
 * @param {string} relativePath
 * @returns {any}
 */
export function readJsonSync(relativePath) {
  return JSON.parse(readResourceSync(relativePath))
}

/**
 * 包内资源绝对路径。
 * @param {string} relativePath
 * @returns {string}
 */
export function resourcePath(relativePath) {
  return path.join(PACKAGE_ROOT, relativePath)
}
