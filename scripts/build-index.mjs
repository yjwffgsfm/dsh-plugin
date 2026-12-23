#!/usr/bin/env node
// Builds the format-1 index from scripts/sources.json.
// Every source is cloned into a temporary directory at its configured branch tip;
// the resulting commit and commit timestamp become the immutable version pin.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'

tls.setDefaultCACertificates([...tls.rootCertificates, ...tls.getCACertificates('system')])
const scriptDir = dirname(fileURLToPath(import.meta.url))
const root = dirname(scriptDir)
const indexPath = join(root, 'index.json')
const config = JSON.parse(readFileSync(join(scriptDir, 'sources.json'), 'utf8').replace(/^\uFEFF/, ''))
const MAX_INLINE_ICON_BYTES = 32 * 1024
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/u
const ICON_MIME = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}
const npmCache = new Map()

function compareSemver(left, right) {
  const parse = (value) => {
    const match = SEMVER.exec(value)
    if (!match) return null
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      prerelease: match[4] === undefined ? [] : match[4].split('.'),
    }
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) return 0
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i]
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < length; i += 1) {
    const leftPart = a.prerelease[i]
    const rightPart = b.prerelease[i]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumeric = /^\d+$/u.test(leftPart)
    const rightNumeric = /^\d+$/u.test(rightPart)
    if (leftNumeric && rightNumeric) return Number(leftPart) - Number(rightPart)
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return leftPart < rightPart ? -1 : 1
  }
  return 0
}

function runGit(directory, args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim()
}

function normalizeRepoUrl(value) {
  if (typeof value !== 'string') throw new Error('source repo must be a string')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error(`source repo must be a clean HTTPS URL: ${value}`)
  }
  return url.href.replace(/\/+$/, '').replace(/\.git$/i, '')
}

function removeTree(directory) {
  if (!existsSync(directory)) return
  // Git pack files are read-only on Windows; clear that attribute before removing.
  const makeWritable = (target) => {
    const stats = lstatSync(target)
    if (stats.isDirectory()) {
      for (const name of readdirSync(target)) makeWritable(join(target, name))
    }
    if ((stats.mode & 0o200) === 0) chmodSync(target, stats.mode | 0o200)
  }
  makeWritable(directory)
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

function inlineIcon(file) {
  const mime = ICON_MIME[extname(file).toLowerCase()]
  if (!mime || !existsSync(file) || !statSync(file).isFile()) return undefined
  const bytes = readFileSync(file)
  if (bytes.length === 0 || bytes.length > MAX_INLINE_ICON_BYTES) return undefined
  return `data:${mime};base64,${bytes.toString('base64')}`
}

function resolveIcon(sourceDir, relativeDir, pkg, source) {
  if (source.icon === false) return undefined
  const candidates = []
  if (typeof source.icon === 'string') candidates.push(source.icon)
  else if (typeof pkg.icon === 'string') candidates.push(pkg.icon)
  candidates.push('icon.svg', 'icon.png', 'icon.jpg', 'icon.jpeg', 'icon.webp')
  for (const candidate of candidates) {
    const absolute = resolve(sourceDir, candidate.replace(/^\.\//, ''))
    const inside = relative(sourceDir, absolute)
    if (inside.startsWith('..') || inside === '') continue
    const icon = inlineIcon(absolute)
    if (icon) return icon
  }
  if (typeof source.fallbackIcon === 'string') {
    const absolute = resolve(scriptDir, source.fallbackIcon)
    const inside = relative(scriptDir, absolute)
    if (!inside.startsWith('..') && inside !== '') {
      const icon = inlineIcon(absolute)
      if (icon) return icon
    }
  }
  return undefined
}

function localizedText(value, label) {
  if (typeof value !== 'object' || value === null || typeof value.zh !== 'string' || typeof value.en !== 'string') {
    throw new Error(`${label} must provide zh and en text`)
  }
  return { zh: value.zh, en: value.en }
}

async function npmMetadata(name) {
  if (npmCache.has(name)) return npmCache.get(name)
  const registry = normalizeRepoUrl(config.registry ?? 'https://registry.npmjs.org')
  const url = `${registry}/${encodeURIComponent(name)}`
  let response
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'dafeiyu-dsh-index-builder' },
      signal: AbortSignal.timeout(30000),
    })
  } catch (error) {
    throw new Error(`cannot fetch npm metadata for ${name} from ${url}: ${error.message}`)
  }
  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status} for ${name} at ${url}`)
  const metadata = await response.json()
  npmCache.set(name, metadata)
  return metadata
}

async function npmPlugin(source) {
  if (typeof source.package !== 'string' || source.package === '') throw new Error('npm source requires a package name')
  const metadata = await npmMetadata(source.package)
  const pinnedVersion = typeof source.version === 'string' ? source.version : undefined
  const published = []
  for (const [version, pkg] of Object.entries(metadata.versions ?? {})) {
    if (pinnedVersion !== undefined && version !== pinnedVersion) continue
    if (!pkg || typeof pkg.version !== 'string' || pkg.version !== version) continue
    if (!SEMVER.test(version) || !pkg.dsh || !pkg.dsh.bundle) continue
    const publishTimestamp = Math.floor(Date.parse(metadata.time?.[version]) / 1000)
    if (!Number.isInteger(publishTimestamp) || publishTimestamp <= 0) continue
    published.push({ version, publishTimestamp, pkg })
  }
  if (published.length === 0) {
    throw new Error(`npm package ${source.package}@${pinnedVersion ?? 'latest'} has no valid DSH bundle versions`)
  }
  published.sort((left, right) => compareSemver(right.version, left.version))
  const latestTag = metadata['dist-tags']?.latest
  const pkg = (latestTag !== undefined && published.find(entry => entry.version === latestTag)?.pkg) || published[0].pkg
  const version = published[0].version
  const repoUrl = normalizeRepoUrl(source.repository ?? config.repositoryUrl)
  const directory = typeof source.directory === 'string' ? source.directory.replace(/^\/+|\/+$/g, '') : ''
  const icon = resolveIcon(scriptDir, '', pkg, source)
  const description = localizedText(source.description ?? pkg.description, `${pkg.name}.description`)
  const keywords = Array.isArray(pkg.keywords)
    ? [...new Set(pkg.keywords.filter(keyword => typeof keyword === 'string' && keyword.trim() !== ''))]
    : []
  const author = typeof source.author === 'string' ? source.author : config.author
  const plugin = {
    name: pkg.name,
    title: localizedText(source.title ?? pkg.name, `${pkg.name}.title`),
    description,
    ...(icon ? { icon } : {}),
    ...(author ? { author } : {}),
    homepage: directory ? `${repoUrl}/tree/main/${directory}#readme` : `${repoUrl}#readme`,
    repository: directory ? { url: repoUrl, directory } : { url: repoUrl },
    metadata: {
      ...(source.category ? { category: source.category } : {}),
      keywords,
    },
    versions: published.map((entry) => ({
      version: entry.version,
      publishTimestamp: entry.publishTimestamp,
      source: { type: 'npm' },
      ...(typeof entry.pkg.engines?.dsh === 'string' && entry.pkg.engines.dsh !== '' ? { engines: { dsh: entry.pkg.engines.dsh } } : {}),
    })),
  }
  console.log(`indexed npm ${pkg.name}@${version} with ${published.length} versions from npm history`)
  return plugin
}

const tempRoot = mkdtempSync(join(tmpdir(), 'dafeiyu-dsh-index-'))
const plugins = []

try {
  for (const [index, source] of config.sources.entries()) {
    if (source.type === 'npm') {
      plugins.push(await npmPlugin(source))
      continue
    }
    const repoUrl = normalizeRepoUrl(source.repo)
    const branch = typeof source.branch === 'string' && source.branch !== '' ? source.branch : 'main'
    const checkout = join(tempRoot, `source-${index}`)
    try {
      execFileSync('git', ['clone', '--quiet', '--depth', '1', '--single-branch', '--branch', branch, '--', repoUrl, checkout], {
        stdio: ['ignore', 'ignore', 'pipe'],
      })
    } catch (error) {
      const detail = error && error.stderr ? error.stderr.toString('utf8').trim() : String(error)
      throw new Error(`cannot clone ${repoUrl} (${branch}): ${detail}`)
    }

    const commit = runGit(checkout, ['rev-parse', 'HEAD'])
    const publishTimestamp = Number(runGit(checkout, ['show', '-s', '--format=%ct', 'HEAD']))
    if (!/^[0-9a-f]{40}$/.test(commit) || !Number.isInteger(publishTimestamp) || publishTimestamp <= 0) {
      throw new Error(`invalid Git pin for ${repoUrl}: commit=${commit} timestamp=${publishTimestamp}`)
    }

    const pkg = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
    if (typeof pkg.name !== 'string' || typeof pkg.version !== 'string' || !pkg.dsh || !pkg.dsh.bundle) {
      throw new Error(`${repoUrl} root package.json is not a DSH bundle`)
    }
    const relativeDir = basename(checkout)
    const icon = resolveIcon(checkout, relativeDir, pkg, source)
    const description = localizedText(source.description ?? pkg.description, `${pkg.name}.description`)
    const keywords = Array.isArray(pkg.keywords)
      ? [...new Set(pkg.keywords.filter(keyword => typeof keyword === 'string' && keyword.trim() !== ''))]
      : []
    const author = typeof source.author === 'string'
      ? source.author
      : typeof pkg.author === 'string'
        ? pkg.author
        : typeof pkg.author === 'object' && pkg.author !== null && typeof pkg.author.name === 'string'
          ? pkg.author.name
          : config.author

    plugins.push({
      name: pkg.name,
      title: localizedText(source.title ?? pkg.name, `${pkg.name}.title`),
      description,
      ...(icon ? { icon } : {}),
      ...(author ? { author } : {}),
      homepage: `${repoUrl}#readme`,
      repository: { url: repoUrl },
      metadata: {
        ...(source.category ? { category: source.category } : {}),
        keywords,
      },
      versions: [{
        version: pkg.version,
        publishTimestamp,
        source: { type: 'git', url: repoUrl, commit },
        ...(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh !== '' ? { engines: { dsh: pkg.engines.dsh } } : {}),
      }],
    })
    console.log(`pinned ${pkg.name}@${pkg.version} ${repoUrl} ${commit}`)
  }

  const index = {
    format: 1,
    title: localizedText(config.title, 'title'),
    description: localizedText(config.description, 'description'),
    metadata: config.metadata ?? {},
    plugins,
  }
  writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  console.log(`wrote ${relative(root, indexPath)} with ${plugins.length} plugins`)
} finally {
  removeTree(tempRoot)
}
