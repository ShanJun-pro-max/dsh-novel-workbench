/**
 * 审稿误判 / 纠错 总库（跨书共用，不只服务某一本书）
 *
 * 默认位置：<HOME>/.dsh/novel-studio-review-feedback/
 *   entries.json    { version, updatedAt, entries: [...] }
 *
 * 每条记录保留出处：哪本书、哪一章、角色、原文引用（哪段）、AI 原判标题/依据、作者原因、判断。
 * 可用 DSH_NOVEL_REVIEW_FEEDBACK_DIR 覆盖位置（测试隔离用）。
 */
import { join, dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { writeAtomic, readJsonSafe } from '../core/text.js'

export function reviewFeedbackRoot() {
  const custom = String(process.env.DSH_NOVEL_REVIEW_FEEDBACK_DIR || '').trim()
  if (custom !== '') return custom
  return join(homedir(), '.dsh', 'novel-studio-review-feedback')
}

const entriesPath = () => join(reviewFeedbackRoot(), 'entries.json')

export async function readFeedbackEntries() {
  const data = await readJsonSafe(entriesPath())
  const list = Array.isArray(data) ? data : data !== null && typeof data === 'object' && Array.isArray(data.entries) ? data.entries : []
  return list.filter((e) => e !== null && typeof e === 'object' && typeof e.id === 'string').map((e) => ({ ...e }))
}

async function writeFeedbackEntries(entries) {
  const file = entriesPath()
  await mkdir(dirname(file), { recursive: true })
  await writeAtomic(file, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries }, null, 2) + '\n')
}

/**
 * 新增或更新一条反馈。优先按显式 id；否则按「书+章+类别+标题+原文」合并
 * （同一问题重新审核后再次判定，不产生重复条目，最新一次判断/原因生效）。
 */
export async function upsertReviewFeedback(input) {
  const data = input !== null && typeof input === 'object' ? input : {}
  const verdict = String(data.verdict || '')
  if (verdict !== 'wrong' && verdict !== 'correct') throw new Error('反馈选项不合法（wrong / correct）')
  const list = await readFeedbackEntries()
  const now = new Date().toISOString()
  const book = String(data.book || '').trim()
  const bookDir = String(data.bookDir || '')
  const chapter = Number(data.chapter) || 0
  const chapterTitle = String(data.chapterTitle || '')
  const role = String(data.role || '')
  const roleLabel = String(data.roleLabel || '')
  const reportId = String(data.reportId || '')
  const issueId = data.issueId === undefined || data.issueId === null ? '' : String(data.issueId)
  const title = String(data.title || '')
  const category = String(data.category || '')
  const quote = String(data.quote || '')
  let idx = -1
  if (typeof data.id === 'string' && data.id !== '') idx = list.findIndex((e) => e.id === data.id)
  if (idx < 0 && reportId !== '' && issueId !== '') {
    idx = list.findIndex((e) => e.reportId === reportId && String(e.issueId) === issueId && e.book === book)
  }
  if (idx < 0 && book !== '' && title !== '') {
    idx = list.findIndex((e) => e.book === book && Number(e.chapter) === chapter && e.category === category && e.title === title && e.quote === quote)
  }
  const current =
    idx >= 0
      ? list[idx]
      : { id: typeof data.id === 'string' && data.id !== '' ? data.id : 'rf-' + Date.now().toString(36) + '-' + randomBytes(3).toString('hex'), createdAt: now }
  const entry = {
    ...current,
    id: current.id,
    book,
    bookDir,
    chapter,
    chapterTitle,
    role,
    roleLabel,
    reportId,
    issueId,
    title,
    category,
    quote,
    why: String(data.why || ''),
    suggestion: String(data.suggestion || ''),
    verdict,
    reason: String(data.reason || ''),
    createdAt: current.createdAt || now,
    updatedAt: now,
  }
  if (idx >= 0) list[idx] = entry
  else list.push(entry)
  await writeFeedbackEntries(list)
  return entry
}

/** 按 id 或报告+问题 移除反馈；返回 { ok, removed, entry? }。 */
export async function removeReviewFeedback(matcher) {
  const m = matcher !== null && typeof matcher === 'object' ? matcher : {}
  const list = await readFeedbackEntries()
  let idx = -1
  if (typeof m.id === 'string' && m.id !== '') idx = list.findIndex((e) => e.id === m.id)
  if (idx < 0 && m.reportId) idx = list.findIndex((e) => e.reportId === String(m.reportId) && String(e.issueId) === String(m.issueId))
  if (idx < 0) return { ok: true, removed: false }
  const [removed] = list.splice(idx, 1)
  await writeFeedbackEntries(list)
  return { ok: true, removed: true, entry: removed }
}

export async function readReviewFeedbackView() {
  const entries = await readFeedbackEntries()
  entries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  return {
    ok: true,
    dir: reviewFeedbackRoot(),
    entries,
    stats: {
      total: entries.length,
      wrong: entries.filter((e) => e.verdict === 'wrong').length,
      correct: entries.filter((e) => e.verdict === 'correct').length,
    },
  }
}
