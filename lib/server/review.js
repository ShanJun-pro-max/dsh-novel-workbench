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

  return { root, list, save, get }
}
