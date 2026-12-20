/**
 * 修稿 · 版本存储（每章一个版本索引 + 不可变快照 + AI 改稿候选）
 *
 * 数据落在：<作品>/.dsh-novel-studio/修稿/第N章/
 *   index.json             版本索引（当前版本、初始版本、定稿标记、版本列表）
 *   快照/<versionId>.txt   每个版本一份完整正文快照（写后不改）
 *   候选/<candidateId>.json  AI 改稿候选（独立存放；采用前绝不改正文）
 *
 * 安全约束：
 * - 所有正式正文写入都必须带上当前版本号（baseRevisionId），版本对不上就报冲突、不写；
 * - 写正式正文之前，先把旧正文写进「备份/」并留下新版本快照；写后用原子替换更新正文；
 * - 同一章的版本操作串行执行（enqueueWrite 复用 text.js 的写队列）；
 * - 若正文被别的入口（章节页保存、合稿、回收站恢复、外部编辑器）改过，
 *   下次打开修稿会把当前正文记成「外部修改」版本，而不是悄悄覆盖历史。
 */
import { join } from 'node:path'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import * as W from '../core/workspace.js'
import { charCount, enqueueWrite, writeAtomic } from '../core/text.js'
import { revisionKindLabel, isSameRevision } from '../core/revision.js'

const norm = (text) => String(text === undefined || text === null ? '' : text).replace(/\r\n?/gu, '\n')
const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex')
const nowIso = () => new Date().toISOString()
const ID_RE = /^[A-Za-z0-9_-]+$/u

export function createRevisionStore({ projectDir, stateDirOf, chapter }) {
  const ch = Number(chapter)
  if (!Number.isInteger(ch) || ch <= 0) throw new Error('章号不合法')
  const projectRoot = String(projectDir)
  const stateDir = String(stateDirOf(projectRoot))
  const root = join(stateDir, '修稿', '第' + ch + '章')
  const indexPath = join(root, 'index.json')
  const snapshotDir = join(root, '快照')
  const candidateDir = join(root, '候选')
  const backupDir = join(stateDir, '备份')
  const withLock = (task) => enqueueWrite(indexPath, task)

  const seqOf = (idx, id) => {
    const v = idx.versions.find((x) => x.id === id)
    return v === undefined ? 0 : v.seq
  }

  const conflictError = (idx, baseRevisionId) => {
    const cur = seqOf(idx, idx.currentRevisionId)
    const base = seqOf(idx, baseRevisionId)
    const e = new Error(
      '版本冲突：第' + ch + '章在你编辑期间已被修改（当前是 v' + cur + '，你编辑时基于 v' + (base === 0 ? '?' : String(base)) +
        '）。你的修改没有被写入；请先复制你的稿件，点「刷新」载入最新正文后再合并修改。',
    )
    e.code = 'REVISION_CONFLICT'
    return e
  }

  const readOfficial = async () => {
    const detail = await W.readChapter(projectRoot, ch)
    if (!detail.found) throw new Error('没有第' + ch + '章的正文')
    return detail
  }

  const loadIndex = async () => {
    if (!existsSync(indexPath)) return null
    let idx
    try {
      idx = JSON.parse(await readFile(indexPath, 'utf8'))
    } catch (e) {
      throw new Error('修稿版本索引损坏：' + indexPath + '（' + (e instanceof Error ? e.message : String(e)) + '）')
    }
    if (idx === null || typeof idx !== 'object' || !Array.isArray(idx.versions) || typeof idx.currentRevisionId !== 'string') {
      throw new Error('修稿版本索引格式不对：' + indexPath)
    }
    return idx
  }

  const writeIndex = async (idx) => {
    idx.updatedAt = nowIso()
    await writeAtomic(indexPath, JSON.stringify(idx, null, 2) + '\n')
  }

  const readSnapshot = async (v) => {
    const file = join(snapshotDir, v.file)
    if (!existsSync(file)) throw new Error('修稿快照文件缺失：' + file)
    return norm(await readFile(file, 'utf8'))
  }

  const appendVersion = async (idx, text, opts) => {
    const o = opts === undefined || opts === null ? {} : opts
    const seq = (Number(idx.seq) || 0) + 1
    const id = 'v' + String(seq).padStart(4, '0') + '-' + Date.now().toString(36)
    const rec = {
      id,
      seq,
      kind: o.kind || 'manual',
      label: o.label || revisionKindLabel(o.kind || 'manual'),
      createdAt: nowIso(),
      file: id + '.txt',
      chars: charCount(text),
      hash: sha256(text),
      parentId: o.parentId === undefined ? null : o.parentId,
    }
    if (o.note !== undefined && o.note !== null && String(o.note).trim() !== '') rec.note = String(o.note).trim()
    if (o.instruction !== undefined && o.instruction !== null && String(o.instruction).trim() !== '') rec.instruction = String(o.instruction).trim()
    if (o.targetRevisionId !== undefined && o.targetRevisionId !== null) rec.targetRevisionId = o.targetRevisionId
    if (o.candidateId !== undefined && o.candidateId !== null) rec.candidateId = o.candidateId
    await mkdir(snapshotDir, { recursive: true })
    await writeAtomic(join(snapshotDir, rec.file), text)
    idx.seq = seq
    idx.versions.push(rec)
    return rec
  }

  /**
   * 确保索引存在，并把「正式正文」与当前 head 对齐。
   * 若正式正文不在我们的历史里（被其他入口改了），追加一个版本记录。
   */
  const syncIndex = async (officialText, opts) => {
    const o = opts === undefined || opts === null ? {} : opts
    let idx = await loadIndex()
    if (idx === null) {
      idx = {
        version: 1,
        chapter: ch,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        seq: 0,
        initialRevisionId: '',
        currentRevisionId: '',
        finalRevisionId: null,
        finalizedAt: '',
        versions: [],
      }
      const v = await appendVersion(idx, officialText, {
        kind: o.kind || 'initial',
        label: o.label || '初始稿',
        parentId: null,
      })
      idx.initialRevisionId = v.id
      idx.currentRevisionId = v.id
      await writeIndex(idx)
      return idx
    }
    const head = idx.versions.find((x) => x.id === idx.currentRevisionId)
    if (head === undefined) throw new Error('修稿版本索引缺少当前版本记录：' + indexPath)
    const snapText = await readSnapshot(head)
    if (sha256(snapText) !== sha256(officialText)) {
      const v = await appendVersion(idx, officialText, {
        kind: o.kind || 'external',
        label: o.label || '检测到外部修改',
        parentId: head.id,
      })
      idx.currentRevisionId = v.id
      await writeIndex(idx)
    }
    return idx
  }

  const readCandidate = async (id) => {
    const key = String(id === undefined || id === null ? '' : id)
    if (!ID_RE.test(key)) throw new Error('候选编号不合法')
    const file = join(candidateDir, key + '.json')
    if (!existsSync(file)) throw new Error('候选不存在（可能已经清理）：' + key)
    let c
    try {
      c = JSON.parse(await readFile(file, 'utf8'))
    } catch (e) {
      throw new Error('候选文件损坏：' + file + '（' + (e instanceof Error ? e.message : String(e)) + '）')
    }
    if (c === null || typeof c !== 'object' || typeof c.id !== 'string' || typeof c.text !== 'string') {
      throw new Error('候选文件格式不对：' + file)
    }
    if (c.status === undefined) c.status = 'pending'
    return c
  }

  const writeCandidate = async (c) => {
    await mkdir(candidateDir, { recursive: true })
    await writeAtomic(join(candidateDir, c.id + '.json'), JSON.stringify(c, null, 2) + '\n')
  }

  const rawCandidates = async () => {
    let names = []
    try {
      names = (await readdir(candidateDir)).filter((n) => n.endsWith('.json'))
    } catch {
      return []
    }
    const out = []
    for (const name of names) {
      try {
        const c = JSON.parse(await readFile(join(candidateDir, name), 'utf8'))
        if (c !== null && typeof c === 'object' && typeof c.id === 'string' && typeof c.text === 'string') {
          if (c.status === undefined) c.status = 'pending'
          out.push(c)
        }
      } catch {
        // 单个候选文件坏了不挡住其它候选
      }
    }
    return out
  }

  const candidateMeta = (c, idx) => ({
    id: c.id,
    createdAt: c.createdAt || '',
    baseRevisionId: c.baseRevisionId || '',
    baseSeq: seqOf(idx, c.baseRevisionId || ''),
    instruction: c.instruction || '',
    chars: c.chars === undefined ? charCount(c.text) : c.chars,
    status: c.status || 'pending',
    appliedRevisionId: c.appliedRevisionId || '',
    appliedAt: c.appliedAt || '',
    provider: c.provider || '',
    model: c.model || '',
    stale: (c.status || 'pending') === 'pending' && c.baseRevisionId !== idx.currentRevisionId,
  })

  const payload = async (detail, text, idx) => {
    const versions = [...idx.versions]
      .sort((a, b) => b.seq - a.seq)
      .map((v) => ({
        id: v.id,
        seq: v.seq,
        kind: v.kind,
        kindLabel: revisionKindLabel(v.kind),
        label: v.label || revisionKindLabel(v.kind),
        createdAt: v.createdAt,
        chars: v.chars,
        hash: v.hash,
        parentId: v.parentId === undefined ? null : v.parentId,
        ...(v.note === undefined ? {} : { note: v.note }),
        ...(v.instruction === undefined ? {} : { instruction: v.instruction }),
        ...(v.targetRevisionId === undefined ? {} : { targetRevisionId: v.targetRevisionId }),
        ...(v.candidateId === undefined ? {} : { candidateId: v.candidateId }),
        isCurrent: v.id === idx.currentRevisionId,
        isFinal: v.id === idx.finalRevisionId,
      }))
    const candidates = (await rawCandidates())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((c) => candidateMeta(c, idx))
    const finalRevisionId = idx.finalRevisionId === undefined || idx.finalRevisionId === '' ? null : idx.finalRevisionId
    return {
      ok: true,
      chapter: ch,
      title: detail.title || '',
      path: detail.path || '',
      file: detail.file || '',
      text,
      chars: charCount(text),
      currentRevisionId: idx.currentRevisionId,
      initialRevisionId: idx.initialRevisionId,
      finalRevisionId,
      finalizedAt: idx.finalizedAt || '',
      isFinal: finalRevisionId !== null && finalRevisionId === idx.currentRevisionId,
      finalStale: finalRevisionId !== null && finalRevisionId !== idx.currentRevisionId,
      currentSeq: seqOf(idx, idx.currentRevisionId),
      finalSeq: finalRevisionId === null ? 0 : seqOf(idx, finalRevisionId),
      versions,
      candidates,
    }
  }

  const writeBackup = async (text, seq) => {
    try {
      await mkdir(backupDir, { recursive: true })
      const stamp = nowIso().replace(/[:.]/gu, '-').slice(0, 19)
      const stem = '第' + ch + '章 ' + stamp + ' 修稿-v' + String(seq).padStart(4, '0')
      let target = join(backupDir, stem + '.txt')
      let n = 2
      while (existsSync(target)) {
        target = join(backupDir, stem + '-' + n + '.txt')
        n += 1
      }
      await writeFile(target, text, 'utf8')
      return target
    } catch {
      return ''
    }
  }

  const writeOfficial = async (path, text) => {
    await enqueueWrite(path, () => writeAtomic(path, text))
  }

  return {
    root,

    /** 打开修稿：确保已保存初始稿、把外部修改对账进版本历史，返回整章修稿状态。 */
    state: () =>
      withLock(async () => {
        const detail = await readOfficial()
        const text = norm(detail.text)
        const idx = await syncIndex(text)
        return payload(detail, text, idx)
      }),

    /**
     * 保存人工修稿（或章节页保存）。baseRevisionId 对不上 → 版本冲突，不写正式正文。
     * @returns 与 state 相同的整章状态 + revision / backup / unchanged
     */
    save: ({ text, baseRevisionId, kind, label, note, requireBase }) =>
      withLock(async () => {
        if (typeof text !== 'string') throw new Error('正文必须是字符串')
        const next = norm(text)
        if (next.trim() === '') throw new Error('正文是空的，拒绝写入')
        const detail = await readOfficial()
        const currentText = norm(detail.text)
        const idx = await syncIndex(currentText)
        if (requireBase === true && String(baseRevisionId || '') !== idx.currentRevisionId) {
          throw conflictError(idx, baseRevisionId)
        }
        if (next === currentText) {
          return { ...(await payload(detail, currentText, idx)), unchanged: true, backup: '' }
        }
        const v = await appendVersion(idx, next, {
          kind: kind || 'manual',
          label: label || revisionKindLabel(kind || 'manual'),
          parentId: idx.currentRevisionId,
          note,
        })
        const backup = await writeBackup(currentText, v.seq)
        await writeOfficial(detail.path, next)
        idx.currentRevisionId = v.id
        await writeIndex(idx)
        return { ...(await payload(detail, next, idx)), revision: v, backup, unchanged: false }
      }),

    /** 合稿/回收站恢复/外部编辑器之后，把当前正式正文对齐进版本历史。 */
    recordCurrent: ({ kind, label } = {}) =>
      withLock(async () => {
        const detail = await readOfficial()
        const text = norm(detail.text)
        const idx = await syncIndex(text, { kind: kind || 'external', label: label || '检测到外部修改' })
        return { ok: true, currentRevisionId: idx.currentRevisionId, versions: idx.versions.length }
      }),

    /** 还原到任意历史版本（生成一个新版本节点，不删历史）。 */
    restore: ({ targetRevisionId, baseRevisionId }) =>
      withLock(async () => {
        const detail = await readOfficial()
        const currentText = norm(detail.text)
        const idx = await syncIndex(currentText)
        if (String(baseRevisionId || '') !== idx.currentRevisionId) throw conflictError(idx, baseRevisionId)
        const target = idx.versions.find((v) => v.id === String(targetRevisionId || ''))
        if (target === undefined) throw new Error('要还原的版本不存在（可能索引已变）')
        const targetText = await readSnapshot(target)
        if (targetText === currentText) {
          return { ...(await payload(detail, currentText, idx)), unchanged: true, backup: '' }
        }
        const v = await appendVersion(idx, targetText, {
          kind: 'restore',
          label: '还原到 v' + target.seq,
          parentId: idx.currentRevisionId,
          targetRevisionId: target.id,
        })
        const backup = await writeBackup(currentText, v.seq)
        await writeOfficial(detail.path, targetText)
        idx.currentRevisionId = v.id
        await writeIndex(idx)
        return { ...(await payload(detail, targetText, idx)), revision: v, backup, unchanged: false }
      }),

    /** 标记最终定稿 / 取消定稿。只有当前版本能被标记为最终定稿。 */
    setFinal: ({ final, revisionId }) =>
      withLock(async () => {
        const detail = await readOfficial()
        const text = norm(detail.text)
        const idx = await syncIndex(text)
        if (final === false) {
          idx.finalRevisionId = null
          idx.finalizedAt = ''
          await writeIndex(idx)
          return await payload(detail, text, idx)
        }
        if (String(revisionId || '') !== idx.currentRevisionId) {
          const e = new Error(
            '只能把当前版本标记为最终定稿（你现在点的 v' + seqOf(idx, revisionId) + ' 不是最新版本 v' + seqOf(idx, idx.currentRevisionId) + '）',
          )
          e.code = 'REVISION_CONFLICT'
          throw e
        }
        idx.finalRevisionId = idx.currentRevisionId
        idx.finalizedAt = nowIso()
        await writeIndex(idx)
        return await payload(detail, text, idx)
      }),

    /** 保存一份 AI 改稿候选（不改正式正文）。 */
    addCandidate: ({ baseRevisionId, instruction, provider, model, text }) =>
      withLock(async () => {
        const detail = await readOfficial()
        const officialText = norm(detail.text)
        const idx = await syncIndex(officialText)
        if (String(baseRevisionId || '') !== idx.currentRevisionId) throw conflictError(idx, baseRevisionId)
        if (typeof text !== 'string' || text.trim() === '') throw new Error('模型没有返回可用的正文')
        const next = norm(text).trim()
        if (next === '' || isSameRevision(next, officialText)) {
          throw new Error('模型没有改动正文（可能要求太宽泛或太克制），没有保存候选；请换个说法再试')
        }
        const id = 'c-' + Date.now().toString(36) + '-' + randomBytes(3).toString('hex')
        const candidate = {
          id,
          chapter: ch,
          createdAt: nowIso(),
          baseRevisionId: idx.currentRevisionId,
          baseSeq: seqOf(idx, idx.currentRevisionId),
          baseHash: sha256(officialText),
          instruction: String(instruction || '').trim(),
          provider: String(provider || ''),
          model: String(model || ''),
          chars: charCount(next),
          status: 'pending',
          text: next,
        }
        await writeCandidate(candidate)
        return { ...(await payload(detail, officialText, idx)), candidate }
      }),

    getCandidate: (id) =>
      withLock(async () => {
        const detail = await readOfficial()
        const text = norm(detail.text)
        const idx = await syncIndex(text)
        const c = await readCandidate(id)
        return { ok: true, candidate: { ...c, ...candidateMeta(c, idx) } }
      }),

    /** 采用 AI 候选：先核对基准版本/基准正文哈希，再备份→写快照→原子替换正式正文。 */
    applyCandidate: (id) =>
      withLock(async () => {
        const detail = await readOfficial()
        const officialText = norm(detail.text)
        const idx = await syncIndex(officialText)
        const c = await readCandidate(id)
        const status = c.status || 'pending'
        if (status !== 'pending') {
          const why = status === 'applied' ? '已经采用过了' : status === 'discarded' ? '已经放弃' : '已经过期（被后续正文变更替代）'
          throw new Error('这份候选' + why + '，不能再采用')
        }
        if (c.baseRevisionId !== idx.currentRevisionId || c.baseHash !== sha256(officialText)) {
          c.status = 'superseded'
          c.supersededAt = nowIso()
          await writeCandidate(c)
          const e = new Error(
            '版本冲突：这份 AI 候选基于 v' + (c.baseSeq || seqOf(idx, c.baseRevisionId)) + '，正文现在是 v' + seqOf(idx, idx.currentRevisionId) +
              '。候选已过期，没有写入；请放弃它，基于最新正文重新生成。',
          )
          e.code = 'REVISION_CONFLICT'
          throw e
        }
        const next = norm(c.text).trim()
        const v = await appendVersion(idx, next, {
          kind: 'ai',
          label: 'AI 改稿',
          parentId: idx.currentRevisionId,
          instruction: c.instruction || '',
          candidateId: c.id,
        })
        const backup = await writeBackup(officialText, v.seq)
        await writeOfficial(detail.path, next)
        idx.currentRevisionId = v.id
        await writeIndex(idx)
        c.status = 'applied'
        c.appliedAt = nowIso()
        c.appliedRevisionId = v.id
        await writeCandidate(c)
        // 其它还挂着的 pending 候选，基准已经不是新 head 的，一律标为被替代
        for (const other of await rawCandidates()) {
          if (other.id === c.id) continue
          if ((other.status || 'pending') === 'pending' && other.baseRevisionId !== v.id) {
            other.status = 'superseded'
            other.supersededAt = nowIso()
            await writeCandidate(other)
          }
        }
        return { ...(await payload(detail, next, idx)), revision: v, backup, appliedCandidateId: c.id }
      }),

    discardCandidate: (id) =>
      withLock(async () => {
        const detail = await readOfficial()
        const text = norm(detail.text)
        const idx = await syncIndex(text)
        const c = await readCandidate(id)
        const status = c.status || 'pending'
        if (status === 'pending' || status === 'superseded') {
          c.status = 'discarded'
          c.discardedAt = nowIso()
          await writeCandidate(c)
        } else if (status === 'applied') {
          throw new Error('这份候选已经采用并写入了正文；要退回去请用版本历史还原')
        }
        return await payload(detail, text, idx)
      }),

    /** 取某个历史版本的正文（只读；用于对比）。 */
    versionText: (id) =>
      withLock(async () => {
        const detail = await readOfficial()
        const text = norm(detail.text)
        const idx = await syncIndex(text)
        const v = idx.versions.find((x) => x.id === String(id || ''))
        if (v === undefined) throw new Error('版本不存在')
        const snapshot = await readSnapshot(v)
        return {
          ok: true,
          id: v.id,
          seq: v.seq,
          kind: v.kind,
          label: v.label || revisionKindLabel(v.kind),
          createdAt: v.createdAt,
          chars: v.chars,
          isCurrent: v.id === idx.currentRevisionId,
          text: snapshot,
        }
      }),
  }
}

/**
 * 书架/总览用：快速扫一遍一本作品的修稿状态（只读 index.json 与候选 json，不读正文快照）。
 * @returns {{chaptersWithHistory:number, finalChapters:number, staleFinalChapters:number, pendingCandidates:number, staleCandidates:number, pendingByChapter:Array<{chapter:number,count:number}>}}
 */
export async function scanRevisionStats({ projectDir, stateDirOf }) {
  const root = join(String(stateDirOf(String(projectDir))), '修稿')
  let dirs = []
  try {
    dirs = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return { chaptersWithHistory: 0, finalChapters: 0, staleFinalChapters: 0, pendingCandidates: 0, staleCandidates: 0, pendingByChapter: [] }
  }
  let chaptersWithHistory = 0
  let finalChapters = 0
  let staleFinalChapters = 0
  let pendingCandidates = 0
  let staleCandidates = 0
  const pendingByChapter = []
  for (const d of dirs) {
    const m = /第\s*([0-9]+)\s*章/u.exec(d)
    if (m === null) continue
    const chapter = Number(m[1])
    let idx = null
    try {
      idx = JSON.parse(await readFile(join(root, d, 'index.json'), 'utf8'))
    } catch {
      idx = null
    }
    const valid = idx !== null && typeof idx === 'object' && Array.isArray(idx.versions) && typeof idx.currentRevisionId === 'string'
    if (valid) {
      chaptersWithHistory += 1
      const finalId = typeof idx.finalRevisionId === 'string' && idx.finalRevisionId !== '' ? idx.finalRevisionId : null
      if (finalId !== null && finalId === idx.currentRevisionId) finalChapters += 1
      else if (finalId !== null) staleFinalChapters += 1
    }
    let names = []
    try {
      names = (await readdir(join(root, d, '候选'))).filter((n) => n.endsWith('.json'))
    } catch {
      names = []
    }
    let live = 0
    for (const n of names) {
      try {
        const c = JSON.parse(await readFile(join(root, d, '候选', n), 'utf8'))
        if (c === null || typeof c !== 'object') continue
        if ((c.status || 'pending') !== 'pending') continue
        if (valid && c.baseRevisionId === idx.currentRevisionId) {
          pendingCandidates += 1
          live += 1
        } else {
          staleCandidates += 1
        }
      } catch {
        // 单个候选文件坏了不挡总览
      }
    }
    if (live > 0) pendingByChapter.push({ chapter, count: live })
  }
  pendingByChapter.sort((a, b) => a.chapter - b.chapter)
  return { chaptersWithHistory, finalChapters, staleFinalChapters, pendingCandidates, staleCandidates, pendingByChapter }
}
