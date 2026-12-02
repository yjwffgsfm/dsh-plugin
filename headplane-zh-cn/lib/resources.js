/**
 * 资源定位：所有 lib 模块通过这里读 data/ 与 docs/，避免各自拼路径。
 * 提供同步与异步两种读取：同步版本给插件激活时注册技能用（注册是同步的）。
 */
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const syncCache = new Map()
const asyncCache = new Map()

/**
 * 读包内文本资源（同步，带缓存）。
 * @param {string} relativePath 相对包根，使用 `/`
 * @returns {string}
 */
export function readResourceSync(relativePath) {
  const hit = syncCache.get(relativePath)
  if (hit !== undefined) return hit
  const text = readFileSync(path.join(PACKAGE_ROOT, relativePath), 'utf8')
  syncCache.set(relativePath, text)
  return text
}

/**
 * 读包内文本资源（异步，带缓存）。
 * @param {string} relativePath 相对包根，使用 `/`
 * @returns {Promise<string>}
 */
export function readResource(relativePath) {
  const hit = asyncCache.get(relativePath)
  if (hit !== undefined) return hit
  const promise = readFile(path.join(PACKAGE_ROOT, relativePath), 'utf8')
  asyncCache.set(relativePath, promise)
  promise.catch(() => asyncCache.delete(relativePath))
  return promise
}

/**
 * 读包内 JSON 资源（带缓存）。
 * @param {string} relativePath
 * @returns {Promise<any>}
 */
export async function readJsonResource(relativePath) {
  return JSON.parse(await readResource(relativePath))
}

/**
 * 包内资源的绝对路径。
 * @param {string} relativePath
 * @returns {string}
 */
export function resourcePath(relativePath) {
  return path.join(PACKAGE_ROOT, relativePath)
}
