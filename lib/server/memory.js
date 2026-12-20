/**
 * 总数据库存储：跨书共用的经验条目 + 学习总结。
 *
 * 默认位置：<HOME>/.dsh/novel-studio-memory/
 *   entries.json              { version, updatedAt, entries: [...] }
 *   summaries/<stamp>-学习总结.md
 *
 * 与偏好档案分开：这里不自动注入任何书；作者可在界面「写入偏好档案」或只留在这里。
 * 可用 DSH_NOVEL_MEMORY_DIR 覆盖位置（测试隔离用）。
 */
import { join, dirname } from 'node:path'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { writeAtomic, readJsonSafe, readTextSafe } from '../core/text.js'
import { MEMORY_CATEGORIES, MEMORY_SOURCES } from '../core/memory.js'

export function memoryRoot() {
  const custom = String(process.env.DSH_NOVEL_MEMORY_DIR || '').trim()
  if (custom !== '') return custom
  return join(homedir(), '.dsh', 'novel-studio-memory')
}

const entriesPath = () => join(memoryRoot(), 'entries.json')
const summariesDir = () => join(memoryRoot(), 'summaries')

export async function readMemoryEntries() {
  const data = await readJsonSafe(entriesPath())
  let list = []
  if (Array.isArray(data)) list = data
  else if (data !== null && typeof data === 'object' && Array.isArray(data.entries)) list = data.entries
  return list.filter((e) => e !== null && typeof e === 'object' && typeof e.id === 'string').map((e) => ({ ...e }))
}

async function writeMemoryEntries(entries) {
  await mkdir(memoryRoot(), { recursive: true })
  const body = { version: 1, updatedAt: new Date().toISOString(), entries: [...entries].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) }
  await writeAtomic(entriesPath(), JSON.stringify(body, null, 2) + '\n')
}

const normText = (x) => (typeof x === 'string' ? x.trim() : x === undefined || x === null ? '' : String(x).trim())
const normTags = (x) =>
  Array.isArray(x)
    ? [...new Set(x.map((t) => normText(t).slice(0, 24)).filter((t) => t !== ''))].slice(0, 12)
    : []

function normEntryFields(input) {
  const title = normText(input.title).slice(0, 160)
  if (title === '') throw new Error('经验条目标题不能为空')
  const content = normText(input.content)
  if (content === '') throw new Error('经验条目内容不能为空')
  if (content.length > 40000) throw new Error('经验条目太长（上限 40000 字）')
  const category = MEMORY_CATEGORIES.includes(normText(input.category)) ? normText(input.category) : '其他'
  const source = MEMORY_SOURCES.includes(normText(input.source)) ? normText(input.source) : '其他'
  return {
    title,
    content,
    category,
    source,
    book: normText(input.book).slice(0, 100),
    bookType: normText(input.bookType).slice(0, 40),
    tags: normTags(input.tags),
  }
}

/** 新增一条；标题+内容完全相同时跳过（不重复入库）。返回 { entry, skipped } */
export async function addMemoryEntry(input) {
  const fields = normEntryFields(input === null || typeof input !== 'object' ? {} : input)
  const list = await readMemoryEntries()
  const same = list.find((e) => e.title === fields.title && e.content === fields.content)
  if (same !== undefined) return { entry: same, skipped: true }
  const id = 'm-' + Date.now().toString(36) + '-' + randomBytes(2).toString('hex')
  const now = new Date().toISOString()
  const entry = { id, createdAt: now, updatedAt: now, learnedAt: '', ...fields }
  list.push(entry)
  await writeMemoryEntries(list)
  return { entry, skipped: false }
}

export async function updateMemoryEntry(id, patch) {
  const key = normText(id)
  if (!/^m-[a-z0-9-]+$/u.test(key)) throw new Error('经验条目编号不合法')
  const list = await readMemoryEntries()
  const i = list.findIndex((e) => e.id === key)
  if (i < 0) throw new Error('找不到这条经验')
  const cur = list[i]
  const next = { ...cur, updatedAt: new Date().toISOString() }
  const p = patch !== null && typeof patch === 'object' ? patch : {}
  if (typeof p.title === 'string') next.title = p.title.trim().slice(0, 160)
  if (typeof p.content === 'string') next.content = p.content.trim()
  if (typeof p.category === 'string') next.category = MEMORY_CATEGORIES.includes(p.category) ? p.category : cur.category || '其他'
  if (typeof p.source === 'string') next.source = MEMORY_SOURCES.includes(p.source) ? p.source : cur.source || '其他'
  if (typeof p.book === 'string') next.book = p.book.trim().slice(0, 100)
  if (typeof p.bookType === 'string') next.bookType = p.bookType.trim().slice(0, 40)
  if (Array.isArray(p.tags)) next.tags = normTags(p.tags)
  if (p.learnedAt === null || p.learnedAt === '') next.learnedAt = ''
  else if (typeof p.learnedAt === 'string') next.learnedAt = p.learnedAt.trim().slice(0, 40)
  if (next.title === '') throw new Error('经验条目标题不能为空')
  if (next.content === '') throw new Error('经验条目内容不能为空')
  if (next.content.length > 40000) throw new Error('经验条目太长（上限 40000 字）')
  list[i] = next
  await writeMemoryEntries(list)
  return next
}

export async function removeMemoryEntry(id) {
  const key = normText(id)
  if (!/^m-[a-z0-9-]+$/u.test(key)) throw new Error('经验条目编号不合法')
  const list = await readMemoryEntries()
  const next = list.filter((e) => e.id !== key)
  if (next.length === list.length) throw new Error('找不到这条经验')
  await writeMemoryEntries(next)
  return { ok: true, id: key }
}

export async function listMemorySummaries(limit = 8) {
  let names = []
  try {
    names = (await readdir(summariesDir())).filter((n) => n.endsWith('.md'))
  } catch {
    return []
  }
  names.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
  const out = []
  for (const file of names.slice(0, Math.max(1, limit))) {
    const text = await readTextSafe(join(summariesDir(), file))
    if (text.trim() === '') continue
    const first = text.split(/\r?\n/u).find((x) => x.trim() !== '') || file
    out.push({ file, title: first.replace(/^#\s*/u, '').trim(), text, chars: text.length })
  }
  return out
}

/** 删除一份学习总结（只删总结文件；经验条目和它们的 learnedAt 不动）。 */
export async function removeMemorySummary(file) {
  const name = normText(file)
  if (!name.endsWith('.md') || name.includes('/') || name.includes('\\') || name.includes('..')) throw new Error('总结文件名不合法')
  const full = join(summariesDir(), name)
  if (!existsSync(full)) throw new Error('找不到这份学习总结')
  await rm(full, { force: true })
  return { ok: true, file: name }
}

/** 保存一份学习总结，并把 used 的条目标记为已总结（learnedAt）。 */
export async function saveMemorySummary(text, usedEntries) {
  const body = String(text === undefined || text === null ? '' : text).trim()
  if (body === '') throw new Error('学习总结是空的，没有保存')
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19)
  let file = stamp + '-学习总结.md'
  let n = 1
  while (existsSync(join(summariesDir(), file))) {
    n += 1
    file = stamp + '-' + String(n) + '-学习总结.md'
  }
  await mkdir(dirname(join(summariesDir(), file)), { recursive: true })
  await writeAtomic(join(summariesDir(), file), body + '\n')
  const ids = new Set((Array.isArray(usedEntries) ? usedEntries : []).map((e) => e.id))
  if (ids.size > 0) {
    const list = await readMemoryEntries()
    const now = new Date().toISOString()
    for (const e of list) {
      if (ids.has(e.id)) {
        e.learnedAt = now
        e.updatedAt = now
      }
    }
    await writeMemoryEntries(list)
  }
  const summary = { file, title: (body.split(/\r?\n/u).find((x) => x.trim() !== '') || '学习总结').replace(/^#\s*/u, '').trim(), text: body, chars: body.length }
  return { summary, entries: await readMemoryEntries() }
}

/** 给界面和测试用：一键读全量视图。 */
export async function readMemoryView() {
  const entries = await readMemoryEntries()
  const summaries = await listMemorySummaries()
  return {
    ok: true,
    dir: memoryRoot(),
    entries,
    summaries,
    stats: { total: entries.length, pending: entries.filter((e) => !e.learnedAt).length, learned: entries.filter((e) => e.learnedAt).length },
  }
}
