/**
 * 采集：把两个仓库的音源脚本抓到本地缓存。
 *
 * - guoyue2010/lxmusic-：取最新 Release 的 zip，整包解开（内部按「优质 / 一般」分级）。
 * - liuyunss/LX-source：这个仓库没有发过 Release，只能取默认分支根目录的 js。
 *
 * 只读公开接口，不需要 token；GitHub API 未认证时限速 60 次/小时，一次完整采集只用 3 次
 * （releases/latest、仓库信息、commits），raw 下载走另一套域名不计入。
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { readZip } from './zip.js'
import { getJson, getBuffer } from './net.js'

const RAW_BASE = 'https://raw.githubusercontent.com'
const API_BASE = 'https://api.github.com'

export const DEFAULT_SOURCES = [
  { key: 'lxmusic', owner: 'guoyue2010', repo: 'lxmusic-', kind: 'release', label: 'LX&澜音音乐源' },
  { key: 'lxsource', owner: 'liuyunss', repo: 'LX-source', kind: 'branch', label: 'LX-source' },
]

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/** 按名取文件，把 zip 内的 `V261208/优质/xxx.js` 拆成 group + 文件名。 */
function describeEntry(entryName) {
  const parts = entryName.replace(/\\/g, '/').split('/')
  const file = parts[parts.length - 1]
  const group = parts.length >= 3 ? parts[1] : ''
  return { file, group }
}

/** 从脚本自己的注释头读 @name / @version / @author / @description / @homepage。 */
export function readScriptMeta(text) {
  const head = text.slice(0, 2000)
  const pick = (key) => {
    const m = head.match(new RegExp('@' + key + '\\s+([^\\n\\r*]+)'))
    return m ? m[1].trim() : ''
  }
  return {
    name: pick('name'),
    version: pick('version'),
    author: pick('author'),
    description: pick('description'),
    homepage: pick('homepage'),
  }
}

function scriptRecord({ src, release, group, file, target, buf }) {
  return {
    source: src.key,
    sourceLabel: src.label,
    release,
    group,
    file,
    path: target,
    bytes: buf.length,
    sha256: sha256(buf),
    meta: readScriptMeta(buf.toString('utf8')),
  }
}

async function collectRelease(src, cacheDir, log) {
  const meta = await getJson(`${API_BASE}/repos/${src.owner}/${src.repo}/releases/latest`)
  const tag = meta.tag_name || meta.name || 'latest'
  const asset = (meta.assets || []).find((a) => /\.zip$/i.test(a.name)) || (meta.assets || [])[0]
  if (!asset) throw new Error(`${src.key}：最新 Release ${tag} 里没有可下载的资产`)

  log?.(`${src.repo} 最新 Release：${tag}（${asset.name}，${(asset.size / 1024).toFixed(0)} KB）`)

  const buf = await getBuffer(asset.browser_download_url, { timeout: 120000 })
  await writeFile(path.join(cacheDir, asset.name), buf)

  const dir = path.join(cacheDir, tag)
  await mkdir(dir, { recursive: true })

  const scripts = []
  for (const entry of readZip(buf)) {
    if (!/\.js$/i.test(entry.name)) continue
    const { file, group } = describeEntry(entry.name)
    const target = path.join(dir, group || '_', file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, entry.data)
    scripts.push(scriptRecord({ src, release: tag, group, file, target, buf: entry.data }))
  }

  log?.(`${src.repo}：解出 ${scripts.length} 个音源脚本 → ${dir}`)
  return { tag, scripts }
}

async function collectBranch(src, cacheDir, log) {
  // 先拿默认分支与最后一次提交，用提交 sha 当版本号，保证「同一个快照」可复现
  const info = await getJson(`${API_BASE}/repos/${src.owner}/${src.repo}`)
  const branch = info.default_branch || 'master'
  const commits = await getJson(`${API_BASE}/repos/${src.owner}/${src.repo}/commits?per_page=1&sha=${encodeURIComponent(branch)}`)
  const sha = (commits[0] && commits[0].sha) || ''
  const tag = sha ? sha.slice(0, 7) : branch

  log?.(`${src.repo}：没有 Release，取 ${branch} 分支最后一次提交 ${tag}`)

  const list = await getJson(`${API_BASE}/repos/${src.owner}/${src.repo}/contents/?ref=${encodeURIComponent(branch)}`)
  const files = (Array.isArray(list) ? list : []).filter((f) => f.type === 'file' && /\.js$/i.test(f.name))
  if (!files.length) throw new Error(`${src.key}：${branch} 根目录没有 js`)

  const dir = path.join(cacheDir, `${src.repo}-${tag}`)
  await mkdir(dir, { recursive: true })

  const scripts = []
  for (const f of files) {
    const url = f.download_url || `${RAW_BASE}/${src.owner}/${src.repo}/${sha || branch}/${encodeURIComponent(f.name)}`
    const buf = await getBuffer(url, { timeout: 60000 })
    const target = path.join(dir, f.name)
    await writeFile(target, buf)
    scripts.push(scriptRecord({ src, release: tag, group: '', file: f.name, target, buf }))
  }

  log?.(`${src.repo}：取到 ${scripts.length} 个音源脚本 → ${dir}`)
  return { tag, scripts }
}

/**
 * 采集全部来源。单个源失败只记进 failures，不影响另一个源。
 * @param {{ cacheDir: string, sources?: any[], log?: (msg: string) => void }} options
 */
export async function collect({ cacheDir, sources = DEFAULT_SOURCES, log } = {}) {
  if (!cacheDir) throw new Error('collect 需要 cacheDir')
  await mkdir(cacheDir, { recursive: true })

  const scripts = []
  const releases = {}
  const failures = []

  for (const src of sources) {
    try {
      const result = src.kind === 'release'
        ? await collectRelease(src, cacheDir, log)
        : await collectBranch(src, cacheDir, log)
      releases[src.key] = { tag: result.tag, count: result.scripts.length }
      scripts.push(...result.scripts)
    } catch (error) {
      const message = error && error.message ? error.message : String(error)
      failures.push({ source: src.key, message })
      log?.(`采集失败 ${src.key}：${message}`)
    }
  }

  return { scripts, releases, failures }
}

/** 扫一遍缓存目录，把上次落下的脚本重新捡起来（noFetch 或者网络不通时用）。 */
async function reuseCache(cacheDir) {
  const out = []
  let dirs = []
  try {
    dirs = await readdir(cacheDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const d of dirs) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue
    const stack = [path.join(cacheDir, d.name)]
    while (stack.length) {
      const cur = stack.pop()
      for (const e of await readdir(cur, { withFileTypes: true })) {
        const full = path.join(cur, e.name)
        if (e.isDirectory()) { stack.push(full); continue }
        if (!/\.js$/i.test(e.name)) continue
        const buf = await readFile(full)
        out.push({
          source: 'cache',
          sourceLabel: '本地缓存',
          release: d.name,
          group: path.basename(path.dirname(full)) === d.name ? '' : path.basename(path.dirname(full)),
          file: path.basename(full),
          path: full,
          bytes: buf.length,
          sha256: sha256(buf),
          meta: readScriptMeta(buf.toString('utf8')),
        })
      }
    }
  }
  return out
}

/**
 * 用缓存拼出与 collect 同形的结果，版本号从缓存目录名还原：
 * V261208 → lxmusic@V261208，LX-source-95b836e → lxsource@95b836e。
 */
export async function collectFromCache(cacheDir, log) {
  const scripts = await reuseCache(cacheDir)
  const releases = {}
  for (const s of scripts) {
    const key = /^LX-source/i.test(s.release) ? 'lxsource' : 'lxmusic'
    const tag = s.release.replace(/^LX-source-/i, '')
    if (!releases[key]) releases[key] = { tag, count: 0 }
    releases[key].count++
  }
  log?.(`跳过采集，复用缓存 ${scripts.length} 个脚本`)
  return { scripts, releases, failures: [] }
}
