/**
 * 离线自检：不联网、不写工作区，只验证纯逻辑与沙箱行为。
 *
 * 覆盖：模版四张表渲染（含语法可解析性）、请求折叠、MP3/FLAC/M4A 时长解析、
 * zip 中央目录读取与路径过滤、vm 沙箱的能力采集与原型隔离。
 *
 * 最后一条隐式断言：脚本里留的 setInterval 如果没被清理，进程不会退出 ——
 * 这个文件跑完能自然结束，就说明定时器清理生效了。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { buildSourceFile, backendsFromProbes, buildReportMarkdown, foldRequest } from '../lib/render.js'
import { probeScript } from '../lib/probe.js'
import { mp3Seconds, flacSeconds, m4aSeconds } from '../lib/health.js'
import { readZip } from '../lib/zip.js'
import { todayString } from '../lib/pipeline.js'

let passed = 0
const check = async (label, fn) => {
  await fn()
  passed++
  console.log('  ok  ' + label)
}

const probe = {
  source: 'lxmusic',
  group: '优质',
  file: '澜音.js',
  loaded: true,
  error: '',
  platforms: { wy: ['320k'] },
  attempts: [{
    platform: 'wy',
    quality: '320k',
    track: '259138',
    ok: true,
    url: 'https://cdn.example.com/audio/x.mp3?sign=1',
    requests: [{
      url: 'https://api.example.com/api/v1/song/url?id=259138&level=320k&key=abc123',
      status: 200,
      method: 'GET',
    }],
  }],
}

function storedZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.from(content, 'latin1')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)

    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x800, 8)
    cen.writeUInt16LE(0, 10)
    cen.writeUInt32LE(data.length, 20)
    cen.writeUInt32LE(data.length, 24)
    cen.writeUInt16LE(nameBuf.length, 28)
    cen.writeUInt32LE(offset, 42)
    centrals.push(cen, nameBuf)

    offset += local.length + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, eocd])
}

// ── 渲染 ────────────────────────────────────────────────────────────────
const templateText = await readFile(fileURLToPath(new URL('../assets/template.js', import.meta.url)), 'utf8')

await check('backendsFromProbes 折出一条后端', () => {
  const backends = backendsFromProbes([probe])
  assert.equal(backends.length, 1)
  const b = backends[0]
  assert.equal(b.base, 'https://api.example.com')
  assert.equal(b.path, '/api/v1/song/url')
  assert.deepEqual(b.query, { id: '<id>', level: '<quality>', key: '<key>' })
  assert.deepEqual(b.qualityMap, { '320k': '320k' })
  assert.equal(b.keyParam, 'key')
  assert.equal(b.keyValue, 'abc123')
})

await check('foldRequest 丢弃参数全在 body 的 POST', () => {
  assert.equal(foldRequest('https://api.example.com/song', { method: 'POST' }), null)
})

await check('内置模版本身可解析', () => {
  new vm.Script(templateText)
})

await check('四张表按括号配平替换且产物可解析', () => {  const backends = backendsFromProbes([probe])
  const out = buildSourceFile({
    templateText,
    backends,
    name: '我的音源',
    date: '2026.01.01',
    releases: { lxmusic: { tag: 'V261208', count: 3 } },
    total: 3,
  })
  new vm.Script(out) // 语法解析，不执行
  assert.match(out, /const SERVERS = \{\n {2}"api_example_com_wy_0": "https:\/\/api\.example\.com",\n\}/)
  assert.match(out, /const BACKENDS = \[\n {2}\{\n {4}id: "api_example_com_wy_0"/)
  assert.match(out, /const DEFAULT_TIERS = \{\n {2}wy: \[\["api_example_com_wy_0"\]\],\n\}/)
  assert.match(out, /@version 2026\.01\.01/)
  assert.match(out, /@description 自动合成：从 lxmusic@V261208 采集 3 个音源脚本/)
})

await check('报告表格挨过转义', () => {
  const backends = backendsFromProbes([{ ...probe, file: 'a|b\nc.js' }])
  const md = buildReportMarkdown({
    probes: [probe],
    backends,
    date: '2026.01.01',
    releases: {},
    failures: [{ source: 'lxsource', message: 'HTTP 403' }],
  })
  assert.match(md, /a\\\|b c\.js/)
  assert.match(md, /采集失败：lxsource（HTTP 403）/)
})

// ── 时长解析 ────────────────────────────────────────────────────────────
await check('MP3 按比特率折算时长', () => {
  const head = Buffer.alloc(4)
  head.writeUInt8(0xff, 0)
  head.writeUInt8(0xfb, 1) // MPEG1 Layer3
  head.writeUInt8(0x90, 2) // bitrate index 9 → 128kbps, 44100Hz
  head.writeUInt8(0x00, 3)
  assert.equal(mp3Seconds(head, 4_800_000), 300)
  assert.equal(mp3Seconds(Buffer.alloc(4), 4_800_000), 0)
})

await check('FLAC 读 STREAMINFO 总采样数', () => {
  const buf = Buffer.alloc(64)
  buf.write('fLaC', 0, 'latin1')
  buf.writeUInt8(0, 4) // 最后一个 metadata block + 类型 0
  const p = 8
  const sampleRate = 44100
  buf.writeUInt8((sampleRate >> 12) & 0xff, p + 10)
  buf.writeUInt8((sampleRate >> 4) & 0xff, p + 11)
  buf.writeUInt8((sampleRate & 0x0f) << 4, p + 12)
  buf.writeUInt32BE(44100 * 200, p + 14)
  assert.equal(flacSeconds(buf), 200)
})

await check('M4A 读 mvhd 的 timescale/duration', () => {
  const buf = Buffer.alloc(64)
  buf.write('mvhd', 0, 'latin1')
  buf.writeUInt8(0, 4) // version 0
  buf.writeUInt32BE(1000, 16)
  buf.writeUInt32BE(300_000, 20)
  assert.equal(m4aSeconds(buf), 300)
})

// ── zip ────────────────────────────────────────────────────────────────
await check('zip 读出条目并跳过越界路径', () => {
  const zip = storedZip([['V261208/优质/a.js', 'lx'], ['../evil.js', 'x']])
  const entries = readZip(zip)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, 'V261208/优质/a.js')
  assert.equal(entries[0].data.toString('latin1'), 'lx')
})

await check('zip 拒绝截断的档案', () => {
  assert.throws(() => readZip(Buffer.alloc(10)), /不是有效的 zip/)
})

// ── 沙箱 ────────────────────────────────────────────────────────────────
await check('沙箱采集能力清单与直链', async () => {
  const script = `
    const { EVENT_NAMES, on, send } = globalThis.lx
    on(EVENT_NAMES.request, () => 'https://cdn.example.com/x.mp3')
    send(EVENT_NAMES.inited, { sources: { wy: { type: 'music', qualitys: ['320k', 'flac'] } } })
    setInterval(() => {}, 5)
  `
  const result = await probeScript({ file: 'fake.js' }, { text: script, tracks: { wy: [{ songmid: '1', name: 'a', singer: 'b' }] } })
  assert.equal(result.loaded, true, result.error)
  assert.deepEqual(result.platforms, { wy: ['320k', 'flac'] })
  assert.equal(result.attempts.length, 1)
  assert.equal(result.attempts[0].ok, true)
  assert.equal(result.attempts[0].url, 'https://cdn.example.com/x.mp3')
})

await check('沙箱提供 currentScriptInfo', async () => {
  const script = `
    const info = globalThis.lx.currentScriptInfo
    if (!info || !info.name || !info.version || !info.author || !info.description || !info.homepage) {
      throw new Error('currentScriptInfo 字段不全')
    }
    globalThis.lx.on('request', () => 'https://a.example.com/b.mp3')
  `
  const meta = { name: 'X', version: 'v1', author: 'A', description: 'D', homepage: 'H' }
  const result = await probeScript({ file: 'info.js', meta }, { text: script, tracks: {} })
  assert.equal(result.loaded, true, result.error)
})

await check('沙箱断开 lx 的原型链', async () => {
  const script = `
    if (globalThis.lx.constructor !== undefined) throw new Error('lx 原型未断开')
    if (globalThis.lx.on.constructor !== undefined) throw new Error('lx.on 原型未断开')
    globalThis.lx.on('request', () => 'https://a.example.com/b.mp3')
  `
  const result = await probeScript({ file: 'hardened.js' }, { text: script, tracks: {} })
  assert.equal(result.loaded, true, result.error)
})

await check('脚本没有 request 处理器时如实报错', async () => {
  const result = await probeScript({ file: 'empty.js' }, { text: 'void 0', tracks: {} })
  assert.equal(result.loaded, true)
  assert.equal(result.error, '没有注册 request 处理器')
})

await check('todayString 补零', () => {
  assert.equal(todayString(new Date(2026, 0, 5)), '2026.01.05')
})

console.log(`\n${passed} 项自检通过`)
