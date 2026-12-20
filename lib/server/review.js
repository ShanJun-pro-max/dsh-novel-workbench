/**
 * 审核报告存储：<作品>/.dsh-novel-studio/审稿/第N章/rv-<role>-<stamp>.json
 * 每份报告独立落盘；审核只写报告，不写正文，也不改修稿版本索引。
 */
import { join } from 'node:path'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { writeAtomic } from '../core/text.js'

export function createReviewStore({ projectDir, stateDirOf, chapter }) {
  const ch = Number(chapter)
  if (!Number.isInteger(ch) || ch <= 0) throw new Error('章号不合法')
  const root = join(String(stateDirOf(String(projectDir))), '审稿', '第' + ch + '章')

  const list = async () => {
    let names = []
    try {
      names = (await readdir(root)).filter((n) => n.endsWith('.json'))
    } catch {
      return []
    }
    const out = []
    for (const name of names) {
      try {
        const r = JSON.parse(await readFile(join(root, name), 'utf8'))
        if (r !== null && typeof r === 'object' && typeof r.id === 'string' && typeof r.role === 'string') out.push(r)
      } catch {
        // 单个坏报告不挡其它报告
      }
    }
    out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return out
  }

  const save = async (data) => {
    const role = String(data.role || '')
    if (!/^[a-z]+$/u.test(role)) throw new Error('审核角色不合法')
    const id = 'rv-' + role + '-' + Date.now().toString(36) + '-' + randomBytes(2).toString('hex')
    const report = {
      id,
      chapter: ch,
      createdAt: new Date().toISOString(),
      ...data,
      role,
    }
    await mkdir(root, { recursive: true })
    await writeAtomic(join(root, id + '.json'), JSON.stringify(report, null, 2) + '\n')
    return report
  }

  const get = async (id) => {
    const key = String(id || '')
    if (!/^[a-z0-9-]+$/u.test(key)) throw new Error('报告编号不合法')
    const file = join(root, key + '.json')
    if (!existsSync(file)) throw new Error('审核报告不存在')
    return JSON.parse(await readFile(file, 'utf8'))
  }

  /** 给某条问题记录/修改/清除作者反馈；feedback 为 null 表示清除。只改报告，不碰正文。 */
  const setFeedback = async (reportId, issueId, feedback) => {
    const report = await get(reportId)
    const issues = Array.isArray(report.issues) ? report.issues : []
    const issue = issues.find((it) => it !== null && typeof it === 'object' && String(it.id) === String(issueId))
    if (issue === undefined) throw new Error('找不到这条审稿问题')
    if (feedback === null || feedback === undefined) delete issue.feedback
    else issue.feedback = feedback
    report.feedbackUpdatedAt = new Date().toISOString()
    await writeAtomic(join(root, report.id + '.json'), JSON.stringify(report, null, 2) + '\n')
    return report
  }

  return { root, list, save, get, setFeedback }
}

/**
 * 读这本书所有章节报告里已保存的作者反馈（可按角色筛选），供后续审稿提示词学习。
 * 返回扁平记录：{ reportId, role, chapter, chapterTitle, issueId, title, category, quote, verdict, reason, updatedAt }。
 */
export async function listReviewFeedback(projectDir, options = {}) {
  const stateDirOf = options.stateDirOf
  if (typeof stateDirOf !== 'function') return []
  const base = join(String(stateDirOf(String(projectDir))), '审稿')
  let dirs = []
  try {
    dirs = await readdir(base, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue
    let names = []
    try {
      names = (await readdir(join(base, entry.name))).filter((n) => n.endsWith('.json'))
    } catch {
      continue
    }
    for (const name of names) {
      try {
        const r = JSON.parse(await readFile(join(base, entry.name, name), 'utf8'))
        if (r === null || typeof r !== 'object' || (options.role && r.role !== options.role)) continue
        for (const issue of Array.isArray(r.issues) ? r.issues : []) {
          const fb = issue !== null && typeof issue === 'object' ? issue.feedback : null
          if (fb === null || typeof fb !== 'object' || (fb.verdict !== 'correct' && fb.verdict !== 'wrong')) continue
          out.push({
            reportId: r.id,
            role: r.role,
            chapter: r.chapter,
            chapterTitle: r.chapterTitle || '',
            issueId: issue.id,
            title: issue.title || '',
            category: issue.category || '',
            quote: issue.quote || '',
            verdict: fb.verdict,
            reason: String(fb.reason || ''),
            entryId: typeof fb.entryId === 'string' ? fb.entryId : '',
            updatedAt: fb.updatedAt || '',
          })
        }
      } catch {
        // 单个坏报告不影响其它反馈
      }
    }
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  // 同一章同一问题可能在重新审核后出现多份报告；保留最新一次反馈，避免旧误报/旧确认同时喂给模型。
  const seen = new Set()
  const latest = []
  for (const f of out) {
    const key = [f.role, f.chapter, f.category, f.title, f.quote].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    latest.push(f)
  }
  return latest
}
