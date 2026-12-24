/**
 * 业务 API：所有操作都挂在一个对象上，由入口按 `body.a` 分发。
 *
 * 为什么用单端点：原来的插件给每个动作注册一个 HTTP 路由，几十个路由散在各处，
 * 加一个功能就要多改一处。这里统一成 `POST /api` + `{ a: '模块.动作' }`，
 * 后端只注册一个路由，新增功能只加一个方法。
 */
import { join, dirname, extname, basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { readFile, writeFile, appendFile, mkdir, rename, rm, readdir, stat, realpath } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import * as W from '../core/workspace.js'
import * as DRAFT from '../core/draft.js'
import {
  DRAFT_QUALITY_CARD,
  QUALITY_AUDIT_SYSTEM,
  QUALITY_REVISE_SYSTEM,
  buildQualityAuditInput,
  buildQualityReviseInput,
  parseQualityAudit,
  summarizeQualityGate,
} from '../core/draft-quality.js'
import * as PACK from '../core/pack.js'
import * as PIPE from '../core/pipeline.js'
import * as PLOT from '../core/plot.js'
import * as RULES from '../core/rules.js'
import { readLedger } from '../core/ledger.js'
import { createRevisionStore, scanRevisionStats } from './revision.js'
import { revisionSystemPrompt, buildRevisionUserPrompt, cleanRevisionOutput, buildRevisionReferenceBlock } from '../core/revision.js'
import { createReviewStore, listReviewFeedback } from './review.js'
import { REVIEW_ROLES, reviewSystemPrompt, buildReviewUserPrompt, parseReviewOutput, buildReviewFeedbackBlock } from '../core/review.js'
import { readFeedbackEntries, upsertReviewFeedback, removeReviewFeedback, readReviewFeedbackView } from './review-feedback.js'
import { MEMORY_SUMMARY_SYSTEM, buildMemorySummaryInput } from '../core/memory.js'
import { readMemoryEntries, addMemoryEntry, updateMemoryEntry, removeMemoryEntry, saveMemorySummary, removeMemorySummary, readMemoryView, listMemorySummaries } from './memory.js'
import {
  ROLE_AUDIT_SYSTEM,
  buildRoleAuditInput,
  parseRoleAudit,
  ROLE_REPAIR_SYSTEM,
  buildRoleRepairInput,
  summarizeWorldAudit,
  pickAppearingRoles,
  pickChangedRoles,
} from '../core/world-audit.js'
import { CAST_PLAN_SYSTEM, buildCastPlanInput, parseCastPlan, buildRoleLifecycles } from '../core/world-cast.js'
import { assemblePack } from './pack-assemble.js'
import { readNovelFile, chunkNovel, outlineOf } from './novel-import.js'
import {
  SCAN_SYSTEM,
  SCAN_SYSTEM_TAIL,
  OPENING_SYSTEM,
  DIGEST_SYSTEM,
  SUMMARIZE_SYSTEM,
  buildScanInput,
  buildOpeningInput,
  buildDigestInput,
  parseScan,
  parseDigest,
  buildSummarizeInput,
  parseSummaryReport,
  WHOLE_BOOK_MAX_CHARS,
  WHOLE_SINGLE_MAX_CHARS,
  WHOLE_SEGMENT_CHARS,
  WHOLE_SYSTEM,
  WHOLE_SEGMENT_SYSTEM,
  WHOLE_SYNTHESIS_SYSTEM,
  buildWholeBookInput,
  splitWholeText,
  buildWholeSegmentInput,
  buildWholeNotesInput,
  dedupeProfile,
} from './novel-learn.js'
import { DIMS, CROSS_SYSTEM, buildCrossInput, parseCrossReport } from './cross-learn.js'
import { SUMMARY_SYSTEM, buildSummaryUser, cleanSummaryOutput, parseSummary, sectionList } from './summary.js'
import { callModel, resolveRoute, finishReason } from '../core/llm.js'
import {
  DISTILL_SYSTEM,
  DISTILL_LIMITS,
  parseDistillOutput,
  buildDistillInput,
  mergeRulesIntoProfile,
} from './distill.js'
import { charCount, splitSegments, readTextSafe, readJsonSafe, statSafe, clip } from '../core/text.js'
import { createWorkFolder, initWorkFolder, SETTING_TEMPLATES, SETTING_TEMPLATE_PATHS, WRITING_RULES_TEXT } from './work-create.js'
import { WORLD_EMERGENCE_TEXT } from './world-emergence.js'
import {
  TRACKING_SYSTEM,
  buildTrackingInput,
  parseTrackingOutput,
  upsertStateTable,
  upsertPropsTable,
  upsertTimeline,
  parseStateMarkdown,
  parseTimelineMarkdown,
} from './tracking.js'
import {
  PROFILE_FILE,
  BOOK_CONF,
  TRASH_DIR,
  TRASH_DRAFT_SUB,
  STATE_DIR,
  typesRoot,
  safeTypeName,
  safeFileName,
  stampNow,
  readdir as _readdir,
} from './context.js'

// 同一路径的写入串行化：连点保存时，后一次不会踩到前一次半写完的文件。
const writeQueues = new Map()
const enqueueWrite = (path, task) => {
  const key = String(path)
  const prev = writeQueues.get(key) ?? Promise.resolve()
  const next = prev.then(task, task)
  writeQueues.set(
    key,
    next.catch(() => {}),
  )
  next
    .finally(() => {
      if (writeQueues.get(key) === next) writeQueues.delete(key)
    })
    .catch(() => {})
  return next
}
/** 候选目录里那份标注文件 */
const marksPathOf = (dir) => join(dir, STATE_DIR, 'marks.json')

const readMarks = async (dir) => {
  const data = await readJsonSafe(marksPathOf(dir))
  return data !== null && typeof data === 'object' ? data : {}
}

const writeMarks = async (dir, marks) => {
  await mkdir(dirname(marksPathOf(dir)), { recursive: true })
  await writeFile(marksPathOf(dir), JSON.stringify(marks, null, 2) + '\n', 'utf8')
}

/**
 * 合稿勾选单独存一份。
 *
 * 以前 👍 一个动作管两件事：喂偏好档案 + 进合稿。但「这句写得漂亮」和
 * 「这段我要用」不是一回事——一句好句子可能来自一个不选它做本章的候选稿。
 * 所以勾选拆出来：picks.json 决定进不进合稿，👍/👎 只决定喂不喂偏好。
 *
 * 兼容：picks.json 不存在时，退回按 good 标注推导（老数据行为不变）。
 */
const picksPathOf = (dir) => join(dir, STATE_DIR, 'picks.json')

const readPicks = async (dir) => {
  const data = await readJsonSafe(picksPathOf(dir))
  return data !== null && typeof data === 'object' ? data : null
}

const writePicks = async (dir, picks) => {
  await mkdir(dirname(picksPathOf(dir)), { recursive: true })
  await writeFile(picksPathOf(dir), JSON.stringify(picks, null, 2) + '\n', 'utf8')
}

/**
 * 被勾选进合稿的段落，按稿件顺序。
 *
 * 只认 picks.json（勾选框）。**不再**从 👍 推导——
 * 作者明确：勾选才是合稿材料，👍/👎 只喂偏好档案。老数据里
 * 只有 marks 没有 picks 的章，合稿会提示「还没有勾选任何段落」，
 * 按提示勾一遍即可，不会静默把 👍 当成选中。
 */
const picksOf = async (dir, candidates) => {
  const picked = await readPicks(dir)
  const picks = []
  if (picked === null) return picks
  for (const c of candidates) {
    const listed = picked[c.name]
    if (!Array.isArray(listed)) continue
    const idxs = listed.filter((n) => Number.isInteger(n) && n >= 0).sort((a, b) => a - b)
    for (const i of idxs) {
      const text = c.segments[i]
      if (text === undefined) continue
      picks.push({ file: c.name, index: i, text })
    }
  }
  return picks
}

/** 读一整个候选目录：每篇的分段 + 标注 */
const readCandidateDir = async (dir) => {
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const marks = await readMarks(dir)
  const pickedData = await readPicks(dir)
  const out = []
  for (const e of entries) {
    if (!e.isFile() || extname(e.name).toLowerCase() !== '.txt') continue
    const text = await readTextSafe(join(dir, e.name))
    const segments = splitSegments(text)
    const entry = marks[e.name]
    const segMarks = segments.map((_, i) => {
      const v = entry !== null && entry !== undefined && typeof entry === 'object' ? entry[String(i)] : undefined
      return v === 'good' ? 'good' : v === 'bad' ? 'bad' : ''
    })
    // 合稿勾选：独立于 👍/👎，只认 picks.json。
    // 不再回退「👍 即勾选」——那会把标注和取材混成一件事。
    const listed = pickedData === null ? undefined : pickedData[e.name]
    let segPicks
    if (Array.isArray(listed)) {
      const set = new Set(listed)
      segPicks = segments.map((_, i) => set.has(i))
    } else {
      segPicks = segments.map(() => false)
    }
    const info = await statSafe(join(dir, e.name))
    out.push({
      name: e.name,
      path: join(dir, e.name),
      text,
      segments,
      segMarks,
      segPicks,
      picksMode: pickedData !== null,
      chars: charCount(text),
      bytes: info.bytes,
      mtime: info.mtime,
      goodCount: segMarks.filter((m) => m === 'good').length,
      badCount: segMarks.filter((m) => m === 'bad').length,
      pickCount: segPicks.filter(Boolean).length,
    })
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return out
}

/**
 * 建 API。
 * @param {object} cx createContext 的返回值
 */
export function createApi(cx, hostCtx) {
  const ensureProject = () => cx.requireProject()
  /** 修稿/版本存储：每章一个索引，落在 <作品>/.dsh-novel-studio/修稿/第N章/ */
  const revisionStoreOf = (projectDir, chapter) => createRevisionStore({ projectDir, stateDirOf: cx.stateDirOf, chapter })

  // ══════════════════════════════════════════════════════════
  // 全局状态
  // ══════════════════════════════════════════════════════════
  const state = async (body) => {
    // force=true 时丢掉 30 秒项目缓存——「刷新」按钮要真的重读磁盘，
    // 否则外部改过文件后点刷新看不出任何变化。
    if (body !== null && body !== undefined && body.force === true) cx.resetProject()
    const project = await cx.projectOf(false)
    const dir = cx.dirOf()
    const cfg = cx.cfg()
    if (project === null) {
      return {
        ok: true,
        project: null,
        candidateDir: dir,
        config: {
          candidateDir: cfg.candidateDir,
          projectDir: cfg.projectDir,
          targetChapterWords: cfg.targetChapterWords,
          readFontSize: cfg.readFontSize === undefined ? 13.5 : cfg.readFontSize,
          uiScale: cfg.uiScale === undefined ? 1 : cfg.uiScale,
          theme: cfg.theme === 'light' || cfg.theme === 'dark' ? cfg.theme : 'system',
          themeBrightness: typeof cfg.themeBrightness === 'number' ? Math.max(0.6, Math.min(1.1, cfg.themeBrightness)) : 0.9,
        },
        hint: dir === '' ? '先选一个候选目录，或在设置里填作品根' : '候选目录已设，但还没认出作品根',
        chapters: [],
        totals: { chapters: 0, chars: 0, words: 0 },
        profile: { text: '', path: '', chars: 0, type: '' },
        types: [],
      }
    }
    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const chapters = []
    for (const r of ws.chapters || []) {
      // 自己 stat 一次，别指望 workspace 一定带 summary 字段
      const sumInfo = await statSafe(join(project.projectDir, '剧情', '第' + String(r.chapter) + '章 剧情总结.md'))
      chapters.push({
        chapter: r.chapter,
        title: r.title,
        chars: r.chars,
        status: r.status,
        path: r.path,
        hasSummary: sumInfo.exists,
      })
    }
    const totalChars = chapters.reduce((s, c) => s + (Number(c.chars) || 0), 0)

    // 偏好档案 + 类型
    const profilePath = await cx.profilePath(project.projectDir)
    const prof = await cx.readProfile(profilePath)
    const conf = await cx.readBookConf(project.projectDir)
    const currentType = typeof conf.类型 === 'string' ? conf.类型 : ''
    const typeNames = await cx.listDirs(typesRoot())
    const types = []
    for (const name of typeNames) {
      if (name.startsWith('.')) continue
      const p = cx.typeProfilePath(name)
      const info = await cx.readProfile(p)
      types.push({ name, chars: info.chars, updatedAt: info.updatedAt })
    }
    types.sort((a, b) => (a.name < b.name ? -1 : 1))

    return {
      ok: true,
      project: { dir: project.projectDir, name: project.name, source: project.source },
      candidateDir: dir,
      config: {
        candidateDir: cfg.candidateDir,
        projectDir: cfg.projectDir,
        targetChapterWords: cfg.targetChapterWords,
        readFontSize: cfg.readFontSize === undefined ? 13.5 : cfg.readFontSize,
        uiScale: cfg.uiScale === undefined ? 1 : cfg.uiScale,
        theme: cfg.theme === 'light' || cfg.theme === 'dark' ? cfg.theme : 'system',
        themeBrightness: typeof cfg.themeBrightness === 'number' ? Math.max(0.6, Math.min(1.1, cfg.themeBrightness)) : 0.9,
      },
      chapters,
      totals: { chapters: chapters.length, chars: totalChars },
      profile: { text: prof.text, path: prof.path, chars: prof.chars, updatedAt: prof.updatedAt, type: currentType },
      types,
    }
  }

  // ══════════════════════════════════════════════════════════
  // 章节
  // ══════════════════════════════════════════════════════════
  const chapterGet = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const detail = await W.readChapter(project.projectDir, chapter)
    if (!detail.found) throw new Error(`没有第${chapter}章的正文`)
    return {
      ok: true,
      chapter,
      title: detail.title,
      file: detail.file,
      path: detail.path,
      text: detail.text,
      chars: charCount(detail.text),
      segments: splitSegments(detail.text).length,
    }
  }

  const chapterSave = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    if (typeof body.text !== 'string') throw new Error('正文必须是字符串')
    const next = body.text
    if (next.trim() === '') throw new Error('正文是空的，拒绝写入')
    // 章节页的人工保存也进版本历史：旧稿先进版本快照与「备份/」，再原子替换正文。
    // 章节页没有版本号（保持原来的“保存即覆盖”），所以 requireBase 为 false。
    const saved = await revisionStoreOf(project.projectDir, chapter).save({
      text: next,
      kind: 'manual',
      label: '章节页保存',
      requireBase: false,
    })
    const autoTracking = queueChapterTracking(project.projectDir, chapter, 'chapterSave')
    return { ok: true, chapter, chars: saved.chars, backup: saved.backup || '', autoTracking }
  }

  const chapterDelete = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const detail = await W.readChapter(project.projectDir, chapter)
    if (!detail.found) throw new Error(`没有第${chapter}章的正文`)
    const stamp = stampNow()
    const trash = cx.trashDir(project.projectDir)
    await mkdir(trash, { recursive: true })
    const dest = join(trash, `${stamp} 第${chapter}章 ${basename(detail.path)}`)
    await rename(detail.path, dest)
    // 剧情总结一起挪走，免得前情提要里留着一个已经不存在的章
    const sum = join(project.projectDir, '剧情', `第${chapter}章 剧情总结.md`)
    let summary = ''
    if (existsSync(sum)) {
      summary = join(trash, `${stamp} 第${chapter}章 剧情总结.md`)
      await rename(sum, summary)
    }
    return { ok: true, chapter, deleted: detail.file, trash: dest, summary }
  }

  // ══════════════════════════════════════════════════════════
  // 修稿 · 版本与 AI 改稿候选
  // ══════════════════════════════════════════════════════════
  const revisionTarget = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    return { project, chapter, rev: revisionStoreOf(project.projectDir, chapter) }
  }

  const revisionGet = async (body) => (await revisionTarget(body)).rev.state()

  const revisionSave = async (body) => {
    const { project, chapter, rev } = await revisionTarget(body)
    const saved = await rev.save({
      text: body.text,
      baseRevisionId: body.baseRevisionId,
      kind: 'manual',
      label: '人工修稿保存',
      note: typeof body.note === 'string' ? body.note : undefined,
      requireBase: true,
    })
    if (saved.unchanged === true) return saved
    return { ...saved, autoTracking: queueChapterTracking(project.projectDir, chapter, 'revisionSave') }
  }

  const revisionRestore = async (body) => {
    const { project, chapter, rev } = await revisionTarget(body)
    const restored = await rev.restore({
      targetRevisionId: body.targetRevisionId ?? body.revisionId,
      baseRevisionId: body.baseRevisionId,
    })
    if (restored.unchanged === true) return restored
    return { ...restored, autoTracking: queueChapterTracking(project.projectDir, chapter, 'revisionRestore') }
  }

  const revisionFinalize = async (body) => {
    const { rev } = await revisionTarget(body)
    return rev.setFinal({
      final: body.final !== false,
      revisionId: body.revisionId ?? body.targetRevisionId,
    })
  }

  const revisionVersionText = async (body) => {
    const { rev } = await revisionTarget(body)
    return rev.versionText(body.revisionId ?? body.id)
  }

  /**
   * 给 AI 改稿收集参考：全书写作包（设定/前情/大纲/人物卡/时间线/角色状态/追踪）+
   * 写作规则全文 + 世界涌现 + 总数据库学习总结。缺哪份跳过哪份，全部只读不改。
   * 改稿只知道“怎么写”不够，必须知道前因后果、人物状态和作者拍板事实，才能改对逻辑。
   */
  const revisionReferenceFor = async (project, chapter) => {
    const parts = {}
    const files = []
    try {
      const current = await packFor(project, chapter)
      parts.pack = String(current !== null && current !== undefined && current.pack && current.pack.text ? current.pack.text : '').trim()
      if (parts.pack !== '') files.push('写作包（全设定/前情/追踪）')
    } catch {
      // 写作包装配失败不影响只按写作规则改稿
    }
    try {
      const profilePath = await cx.profilePath(project.projectDir)
      const prof = await cx.readProfile(profilePath)
      parts.profile = String(prof.text || '').trim()
      if (parts.profile !== '') files.push('偏好档案')
    } catch {
      // 偏好档案读不到不影响改稿
    }
    try {
      const ownRules = (await readSettingByKey(project.projectDir, '写作规则')).trim()
      const rules = ownRules === '' ? WRITING_RULES_TEXT.trim() : ownRules
      parts.rules = rules
      if (rules !== '') files.push(ownRules === '' ? '写作规则（内置默认）' : '写作规则')
    } catch {
      // 写作规则缺失不影响改稿
    }
    try {
      const caliber = (await readSettingByKey(project.projectDir, '写作口径')).trim()
      parts.caliber = caliber
      if (caliber !== '') files.push('写作口径')
    } catch {
      // 写作口径缺失不影响改稿
    }
    try {
      const patterns = (await learnRefOf(project.projectDir)).trim()
      parts.learnRef = patterns
      if (patterns !== '') files.push('成品书库·对标写法')
    } catch {
      // 成品书库为空/读不到不影响改稿
    }
    try {
      const world = await worldEmergenceBlock(project.projectDir)
      parts.world = String(world || '').trim()
      if (parts.world !== '') files.push('世界涌现')
    } catch {
      // 世界涌现读不到不影响改稿
    }
    try {
      const summaries = await listMemorySummaries(2)
      parts.memorySummaries = summaries
      if (summaries.length > 0) files.push('总数据库·学习总结')
    } catch {
      // 总数据库读不到不影响改稿
    }
    return { text: buildRevisionReferenceBlock(parts), files }
  }

  const revisionCandidateCreate = async (body) => {
    const { project, rev } = await revisionTarget(body)
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : ''
    if (instruction === '') throw new Error('先写修改要求（或点一个快捷指令）')
    if (instruction.length > 2000) throw new Error('修改要求太长了（最多 2000 字），请精简一下')
    const before = await rev.state()
    if (String(body.baseRevisionId || '') !== before.currentRevisionId) {
      throw new Error('版本冲突：正文在你修稿期间已被修改，请先「刷新」载入最新正文，再让 AI 改稿。')
    }
    const reference = await revisionReferenceFor(project, before.chapter)
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: revisionSystemPrompt(),
      user: buildRevisionUserPrompt({
        chapter: before.chapter,
        title: before.title,
        text: before.text,
        instruction,
        reference: reference.text,
      }),
      maxTokens: 6000,
      timeoutMs: 300000,
      reasoningEffort: 'off',
    })
    const why = finishReason(answer.finish, answer.text)
    if (why !== '') throw new Error('AI 改稿没有完成：' + why + '，没有保存候选')
    const cleaned = cleanRevisionOutput(answer.text, before.text)
    if (cleaned.trim() === '') throw new Error('AI 没返回可用正文，没有保存候选')
    const saved = await rev.addCandidate({
      baseRevisionId: before.currentRevisionId,
      instruction,
      provider: route.provider,
      model: route.model,
      text: cleaned,
    })
    return { ...saved, revisionRef: { files: reference.files, chars: reference.text.length } }
  }

  const revisionCandidateGet = async (body) => (await revisionTarget(body)).rev.getCandidate(body.id)
  const revisionCandidateApply = async (body) => {
    const { project, chapter, rev } = await revisionTarget(body)
    const applied = await rev.applyCandidate(body.id)
    return { ...applied, autoTracking: queueChapterTracking(project.projectDir, chapter, 'candidateApply') }
  }
  const revisionCandidateDiscard = async (body) => (await revisionTarget(body)).rev.discardCandidate(body.id)

  // ══════════════════════════════════════════════════════════
  // 审稿 · 逻辑审核 + 责编审读（只出报告与建议，不改正文）
  // ══════════════════════════════════════════════════════════
  const reviewTarget = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    return { project, chapter, store: createReviewStore({ projectDir: project.projectDir, stateDirOf: cx.stateDirOf, chapter }) }
  }

  /** 读一章正文并返回审核页状态：当前正文哈希 + 该章全部报告（带 stale 标记）。 */
  const reviewPayload = async (project, chapter, store) => {
    const detail = await W.readChapter(project.projectDir, chapter)
    const text = detail.found ? detail.text : ''
    const hash = text === '' ? '' : createHash('sha256').update(text, 'utf8').digest('hex')
    const reports = (await store.list()).map((r) => ({
      ...r,
      stale: typeof r.chapterHash === 'string' && r.chapterHash !== '' && r.chapterHash !== hash,
    }))
    return {
      ok: true,
      chapter,
      title: detail.found ? detail.title : '',
      chars: charCount(text),
      textHash: hash,
      roles: Object.values(REVIEW_ROLES),
      reports,
    }
  }

  /**
   * 兼容 v3.18.0：把旧版只存在各书报告里的反馈补录进跨书误判总库（只补缺失，不覆盖总库已有更新）。
   * 新保存的反馈会同时写报告与总库；旧数据在打开审稿页/重新审稿时自动迁移。
   */
  const syncLegacyFeedbackForBook = async (project) => {
    let legacy = []
    try {
      legacy = await listReviewFeedback(project.projectDir, { stateDirOf: cx.stateDirOf })
    } catch {
      return
    }
    if (legacy.length === 0) return
    try {
      const existing = await readFeedbackEntries()
      const book = String(project.name || '')
      for (const f of legacy) {
        const exists = existing.some(
          (e) =>
            (f.entryId !== '' && e.id === f.entryId) ||
            (e.reportId === f.reportId && String(e.issueId) === String(f.issueId) && e.book === book) ||
            (e.book === book && Number(e.chapter) === Number(f.chapter) && e.category === f.category && e.title === f.title && e.quote === f.quote),
        )
        if (exists) continue
        const entry = await upsertReviewFeedback({
          id: f.entryId || '',
          book,
          bookDir: String(project.projectDir || ''),
          chapter: f.chapter,
          chapterTitle: f.chapterTitle || '',
          role: f.role,
          roleLabel: REVIEW_ROLES[f.role] ? REVIEW_ROLES[f.role].label : f.role,
          reportId: f.reportId,
          issueId: f.issueId,
          title: f.title,
          category: f.category,
          quote: f.quote,
          why: '',
          suggestion: '',
          verdict: f.verdict,
          reason: f.reason,
        })
        existing.push(entry)
      }
    } catch {
      // 迁移失败不影响正常审稿；反馈仍在报告里
    }
  }

  const reviewList = async (body) => {
    const { project, chapter, store } = await reviewTarget(body)
    await syncLegacyFeedbackForBook(project)
    return reviewPayload(project, chapter, store)
  }

  /**
   * 逻辑审核的「全书视野」资料：大纲/设定/追踪 + 人物卡 + 全书章节剧情总结 + 上一章/下一章正文。
   * 不再只看 1400 字节选：章节越长越要放回整个故事里判断行为是否合理。
   * 有长度上限并注明截断；读不到的资料跳过，不阻断审核。
   */
  const logicReviewContextFor = async (project, chapter, text, title) => {
    const dir = project.projectDir
    const parts = []
    const files = []
    const addRaw = (label, rel, raw, cap) => {
      const body = String(raw === undefined || raw === null ? '' : raw).trim()
      if (body === '') return
      const cut = clip(body, cap)
      parts.push('### ' + label + (rel === '' ? '' : '（' + rel + '）') + '\n' + cut + (cut.length < body.length ? '\n…（已截断）' : ''))
      if (rel !== '') files.push(rel)
    }

    // 1) 大纲与设定：比旧版 1400 字上限给得更多，尽量保留全书脉络和人物前史。
    const sources = [
      ['全书大纲', '大纲.md', 5000],
      ['分卷大纲', '设定/分卷大纲.md', 3000],
      ['立项', '设定/立项.md', 3500],
      ['核心设定', '设定/核心设定.md', 2500],
      ['世界观', '设定/世界观.md', 2500],
      ['写作口径（作者拍板）', '设定/_口径.md', 2000],
      ['时间线', '追踪/时间线.md', 2500],
      ['角色状态', '追踪/角色状态.md', 2000],
      ['道具与伏笔', '设定/道具与伏笔.md', 1500],
    ]
    for (const [label, rel, cap] of sources) {
      addRaw(label, rel, await readTextSafe(join(dir, rel)), cap)
    }
    try {
      for (const f of await extraSettingTexts(dir)) {
        addRaw('其他设定·' + f.name, '设定/' + f.name, f.text, 2500)
      }
    } catch {
      // 额外设定读不到不影响审核
    }

    // 2) 上一章 / 下一章正文（放在后面一起取，也用来判断人物卡谁更相关）。
    const neighbor = {}
    for (const [key, num] of [['prev', chapter - 1], ['next', chapter + 1]]) {
      if (num <= 0) continue
      try {
        const d = await W.readChapter(dir, num)
        if (d.found && String(d.text || '').trim() !== '') neighbor[key] = d
      } catch {
        // 相邻章节读不到就不给
      }
    }

    // 3) 全部章节剧情总结，用来补足全书前因后果。
    let summaryEntries = []
    try {
      const summaryFiles = await cx.listFiles(join(dir, '剧情'), ['.md'])
      for (const f of summaryFiles) {
        const m = /第\s*([0-9]+)\s*章/u.exec(f.name)
        if (m === null) continue
        const t = (await readTextSafe(f.path)).trim()
        if (t === '') continue
        summaryEntries.push({ chapter: Number(m[1]), name: f.name, text: t })
      }
      summaryEntries.sort((a, b) => a.chapter - b.chapter)
    } catch {
      summaryEntries = []
    }
    const findSummary = (num) => summaryEntries.find((s) => s.chapter === num)

    // 4) 人物卡：全部带上（优先本章/上下章出现的人），前史、性格、定位、人物关系、备注都可能解释行为。
    let people = []
    try {
      people = await W.readPeople(dir)
    } catch {
      people = []
    }
    if (people.length > 0) {
      const nearText = [text, neighbor.prev ? neighbor.prev.text : '', neighbor.next ? neighbor.next.text : ''].join('\n')
      const scored = people.map((p, i) => ({
        p,
        i,
        score: (String(text).includes(p.name) ? 4 : 0) + (String(title).includes(p.name) ? 2 : 0) + (nearText.includes(p.name) ? 1 : 0),
      }))
      scored.sort((a, b) => b.score - a.score || a.i - b.i)
      const lines = []
      let used = 0
      for (const { p } of scored) {
        const raw = p.raw !== null && typeof p.raw === 'object' ? p.raw : {}
        const bits = []
        for (const [k, v] of Object.entries(raw)) {
          if (k === '姓名' || k === 'name' || k === '头像' || k === '立绘' || k === '图片') continue
          if (v === null || v === undefined || v === '') continue
          let s = ''
          if (typeof v === 'string') s = v.replace(/\s+/gu, ' ').trim()
          else if (typeof v === 'number' || typeof v === 'boolean') s = String(v)
          else if (Array.isArray(v)) s = v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).filter((x) => x !== '').join('、')
          else if (typeof v === 'object') s = JSON.stringify(v)
          if (s === '') continue
          bits.push(k + '：' + clip(s, 160))
        }
        const line = clip('- ' + p.name + (bits.length > 0 ? '｜' + bits.join('｜') : '（无更多字段）'), 520)
        if (lines.length > 0 && used + line.length > 5000) break
        lines.push(line)
        used += line.length + 1
      }
      if (lines.length > 0) {
        parts.push(
          '### 人物卡（共 ' + String(people.length) + ' 张；优先列本章/上下章出现的人；过长截断）\n' + lines.join('\n') +
            (lines.length < people.length ? '\n…（还有 ' + String(people.length - lines.length) + ' 张人物卡因长度上限未列出）' : ''),
        )
        files.push('人物卡（' + String(lines.length) + ' 张）')
      }
    }

    // 5) 全书章节剧情总结（除当前章与上下章外的其他章节，压缩后按顺序列出）。
    const adjacent = new Set([chapter - 1, chapter, chapter + 1])
    const restSummaries = summaryEntries.filter((s) => !adjacent.has(s.chapter))
    if (restSummaries.length > 0) {
      const perCap = Math.max(60, Math.min(220, Math.floor(13000 / restSummaries.length)))
      const lines = []
      let used = 0
      for (const s of restSummaries) {
        const compact = String(s.text).replace(/\r\n?/gu, '\n').replace(/\s+/gu, ' ').trim()
        const line = '第' + String(s.chapter) + '章：' + clip(compact, perCap)
        if (used + line.length + 1 > 14000) {
          lines.push('…（其余章节总结因长度上限未全部列出）')
          break
        }
        lines.push(line)
        used += line.length + 1
      }
      if (lines.length > 0) {
        parts.push('### 全书章节剧情总结（按章节顺序压缩；用于了解前因后果与后续走向）\n' + lines.join('\n'))
        files.push('全书章节剧情总结')
      }
    }

    // 6) 上一章 / 下一章正文（含各自的剧情总结）。正文过长时：上一章保留结尾、下一章保留开头。
    const addNeighbor = (key, num, label) => {
      const d = neighbor[key]
      if (d !== undefined) {
        const raw = String(d.text || '').trim()
        const cap = 6000
        const cut = raw.length <= cap ? raw : key === 'prev' ? '…（前略，仅显示靠近本章的结尾）\n' + raw.slice(-cap) : raw.slice(0, cap) + '\n…（后略）'
        parts.push('### ' + label + '正文（第' + String(num) + '章' + (d.title ? ' ' + String(d.title) : '') + '）\n' + cut)
        files.push(label + '正文')
      }
      const sm = findSummary(num)
      if (sm !== undefined) {
        parts.push('### ' + label + '剧情总结（第' + String(num) + '章）\n' + clip(sm.text.trim(), 700))
        files.push('剧情/' + sm.name)
      }
    }
    if (chapter > 1) addNeighbor('prev', chapter - 1, '上一章')
    addNeighbor('next', chapter + 1, '下一章')

    return { text: parts.join('\n\n'), files }
  }

  const reviewRun = async (body) => {
    const { project, chapter, store } = await reviewTarget(body)
    const role = String(body.role || '')
    if (REVIEW_ROLES[role] === undefined) throw new Error('审核角色不合法（logic / editor）')
    const detail = await W.readChapter(project.projectDir, chapter)
    if (!detail.found) throw new Error('没有第' + String(chapter) + '章的正文')
    const text = detail.text
    const contextParts = []
    const contextFiles = []
    if (role === 'logic') {
      const logicCtx = await logicReviewContextFor(project, chapter, text, detail.title || '')
      if (logicCtx.text !== '') {
        contextParts.push(logicCtx.text)
        contextFiles.push(...logicCtx.files)
      }
    } else {
      // 责编审读不能只看两句写作口号：把作者压板设定、角色状态、时间线、前情大纲与完整写作规则都带上。
      // 先放最高优先级底线卡，再放写作包与规则全文；这样审读能抓到“缺主语/反生活逻辑/书面腔”等硬伤。
      contextParts.push('### 写稿底线卡（最高优先级）\n' + DRAFT_QUALITY_CARD)
      contextFiles.push('写稿底线卡')
      try {
        const current = await packFor(project, chapter)
        const packText = String(current !== null && current !== undefined && current.pack && current.pack.text ? current.pack.text : '').trim()
        if (packText !== '') {
          contextParts.push('### 写作包（全部设定 / 前情 / 大纲 / 人物卡 / 时间线 / 角色状态 / 当前追踪）\n' + clip(packText, 18000))
          contextFiles.push('写作包（全设定/前情/追踪）')
        }
      } catch {
        // 写作包装配失败不影响只按写作规则审稿
      }
      try {
        const own = (await readSettingByKey(project.projectDir, '写作规则')).trim()
        const rulesText = own === '' ? WRITING_RULES_TEXT.trim() : own
        if (rulesText !== '') {
          contextParts.push('### 写作规则（' + (own === '' ? '内置默认' : '本书') + '，全文）\n' + clip(rulesText, 9000))
          contextFiles.push(own === '' ? '写作规则（内置默认）' : '写作规则')
        }
      } catch {
        // 写作规则读不到不影响审稿
      }
    }
    const context = contextParts.join('\n\n')
    // 作者对过往审稿的反馈：跨书共用的「误判库」进入本次提示词（误报优先，最多 20 条）。
    // 所有书、所有审核角色都参考同一份作者纠错；只读反馈，不改原文或历史报告。
    let feedback = []
    try {
      await syncLegacyFeedbackForBook(project)
      feedback = await readFeedbackEntries()
    } catch {
      feedback = []
    }
    const feedbackBlock = buildReviewFeedbackBlock(feedback)
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: reviewSystemPrompt(role),
      user: buildReviewUserPrompt({ role, chapter, title: detail.title, text, context, feedback: feedbackBlock }),
      maxTokens: 3600,
      timeoutMs: 300000,
      reasoningEffort: 'off',
    })
    const why = finishReason(answer.finish, answer.text)
    if (why !== '') throw new Error('审核没有完成：' + why + '，没有保存报告')
    const parsed = parseReviewOutput(answer.text, { text })
    const report = await store.save({
      role,
      roleLabel: REVIEW_ROLES[role].label,
      chapterTitle: detail.title || '',
      chapterChars: charCount(text),
      chapterHash: createHash('sha256').update(text, 'utf8').digest('hex'),
      provider: route.provider,
      model: route.model,
      contextFiles,
      contextChars: context.length,
      feedbackUsed: feedback.length,
      parseOk: parsed.parseOk,
      summary: parsed.summary,
      strengths: parsed.strengths,
      issues: parsed.issues,
      ...(parsed.raw === undefined ? {} : { raw: parsed.raw }),
    })
    const payload = await reviewPayload(project, chapter, store)
    return { ...payload, report }
  }

  /**
   * 记录作者对某条审稿意见的反馈：判断正确（correct）/ 判断有误是误报（wrong）/ 清空（''）。
   * 同时写进对应报告的 issue.feedback（供该报告回显/修改/收起）和跨书共用的「误判库」总库；
   * 不碰正文。后续任何书的任何审核都会参考总库里的作者纠错。
   */
  const reviewFeedback = async (body) => {
    const { project, chapter, store } = await reviewTarget(body)
    const role = String(body.role || '')
    if (REVIEW_ROLES[role] === undefined) throw new Error('审核角色不合法（logic / editor）')
    const verdict = String(body.verdict || '')
    if (verdict !== '' && verdict !== 'correct' && verdict !== 'wrong') throw new Error('反馈选项不合法（correct / wrong）')
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length > 600) throw new Error('原因太长了（最多 600 字），请精简一下')
    const reportId = String(body.reportId || '')
    if (reportId === '') throw new Error('缺少报告编号')
    const issueId = body.issueId
    if (issueId === undefined || issueId === null || String(issueId).trim() === '') throw new Error('缺少问题编号')
    const report = await store.get(reportId)
    if (report.role !== role) throw new Error('审核角色与报告不匹配')
    const issues = Array.isArray(report.issues) ? report.issues : []
    const issue = issues.find((it) => it !== null && typeof it === 'object' && String(it.id) === String(issueId))
    if (issue === undefined) throw new Error('找不到这条审稿问题')
    const oldFb = issue.feedback !== null && typeof issue.feedback === 'object' ? issue.feedback : null
    if (verdict === '') {
      await removeReviewFeedback({ id: oldFb !== null && oldFb.entryId ? oldFb.entryId : '', reportId, issueId })
      await store.setFeedback(reportId, issueId, null)
    } else {
      const entry = await upsertReviewFeedback({
        id: oldFb !== null && oldFb.entryId ? oldFb.entryId : '',
        book: String(project.name || ''),
        bookDir: String(project.projectDir || ''),
        chapter,
        chapterTitle: report.chapterTitle || '',
        role,
        roleLabel: REVIEW_ROLES[role].label,
        reportId,
        issueId,
        title: issue.title || '',
        category: issue.category || '',
        quote: issue.quote || '',
        why: issue.why || '',
        suggestion: issue.suggestion || '',
        verdict,
        reason,
      })
      await store.setFeedback(reportId, issueId, { verdict, reason, updatedAt: new Date().toISOString(), entryId: entry.id })
    }
    const payload = await reviewPayload(project, chapter, store)
    const view = await readReviewFeedbackView()
    return { ...payload, feedbackCount: view.stats.total, feedbackView: view }
  }

  /** 跨书误判总库：所有作者反馈 + 出处（书/章/原文/原因）。 */
  const reviewFeedbackList = async () => readReviewFeedbackView()

  /** 从总库删除一条反馈，并尽量同步清除原报告里的 issue.feedback（报告/书已不存在也能删总库）。 */
  const reviewFeedbackRemove = async (body) => {
    const id = String(body.id || '')
    if (id === '') throw new Error('缺少反馈编号')
    const removed = await removeReviewFeedback({ id })
    if (removed.removed === true && removed.entry !== undefined) {
      const e = removed.entry
      if (e.bookDir && e.reportId) {
        try {
          const st = createReviewStore({ projectDir: e.bookDir, stateDirOf: cx.stateDirOf, chapter: e.chapter })
          const rep = await st.get(e.reportId)
          const iss = Array.isArray(rep.issues) ? rep.issues.find((it) => String(it.id) === String(e.issueId)) : undefined
          if (iss !== undefined && iss.feedback !== null && typeof iss.feedback === 'object' && (!iss.feedback.entryId || iss.feedback.entryId === id)) {
            await st.setFeedback(e.reportId, e.issueId, null)
          }
        } catch {
          // 报告/书已不存在：只删总库条目即可
        }
      }
    }
    return readReviewFeedbackView()
  }

  // ══════════════════════════════════════════════════════════
  // 🗄 总数据库：跨书经验条目 + 学习总结（不自动写入任何偏好档案）
  // ══════════════════════════════════════════════════════════
  const memoryList = async () => readMemoryView()

  const memoryAdd = async (body) => {
    const r = await addMemoryEntry(body === null || typeof body !== 'object' ? {} : body)
    return { ok: true, entry: r.entry, skipped: r.skipped }
  }

  const memoryUpdate = async (body) => {
    const entry = await updateMemoryEntry(body.id, body.patch === undefined ? body : body.patch)
    return { ok: true, entry }
  }

  const memoryRemove = async (body) => removeMemoryEntry(body.id)
  const memorySummaryRemove = async (body) => removeMemorySummary(body.file)

  const memorySummarize = async (body) => {
    const all = await readMemoryEntries()
    if (all.length === 0) throw new Error('总数据库还是空的，先收入一些经验')
    const ids = Array.isArray(body.ids) ? new Set(body.ids.map((x) => String(x))) : null
    const picked = ids === null ? all : all.filter((e) => ids.has(e.id))
    if (picked.length === 0) throw new Error('没有选中的经验条目')
    const sorted = [...picked].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    const built = buildMemorySummaryInput(sorted)
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: MEMORY_SUMMARY_SYSTEM,
      user: built.text,
      maxTokens: 3000,
      timeoutMs: 240000,
      reasoningEffort: 'off',
    })
    const why = finishReason(answer.finish, answer.text)
    if (why !== '') throw new Error('学习总结没有完成：' + why + '，没有保存')
    const text = String(answer.text === undefined || answer.text === null ? '' : answer.text).trim()
    if (text === '') throw new Error('模型没有返回学习总结')
    const saved = await saveMemorySummary(text, built.used)
    return {
      ok: true,
      summary: saved.summary,
      entries: saved.entries,
      omitted: built.omitted,
      used: built.used.length,
      model: route.provider + '/' + route.model,
    }
  }

  // ══════════════════════════════════════════════════════════
  // 总览 / 书架
  // ══════════════════════════════════════════════════════════
  const isDirPath = async (p) => {
    try {
      return (await stat(p)).isDirectory()
    } catch {
      return false
    }
  }

  /** 看一个目录像不像作品根（只读目录项，不读正文）。 */
  const looksLikeBookDir = async (dir) => {
    const marks = []
    if ((await isDirPath(join(dir, '正文'))) || (await isDirPath(join(dir, '章节')))) marks.push('正文')
    if (await isDirPath(join(dir, '剧情'))) marks.push('剧情')
    if (await isDirPath(join(dir, '设定'))) marks.push('设定')
    if (await isDirPath(join(dir, '人物'))) marks.push('人物')
    if (existsSync(join(dir, '大纲.md'))) marks.push('大纲')
    if ((await isDirPath(join(dir, '.dsh-novel-studio'))) || (await isDirPath(join(dir, '.dsh-novel-craft')))) marks.push('工坊')
    const strong = marks.includes('正文') || marks.includes('大纲')
    if (strong) return marks
    if (marks.includes('工坊') && (marks.includes('设定') || marks.includes('人物') || marks.includes('剧情'))) return marks
    return []
  }

  /**
   * 总览 / 书架：以当前作品所在目录为「书架」，一层的兄弟目录里所有像作品的书。
   * 全部从真实目录统计：章数、字数、最近写入、缺总结、待审 AI 改稿、已定稿、下一步。
   */
  const overviewShelf = async () => {
    const project = await cx.projectOf(false)
    if (project === null) {
      return {
        ok: true,
        current: null,
        shelfRoot: '',
        books: [],
        totals: { books: 0, chapters: 0, chars: 0, pendingCandidates: 0, missingSummaries: 0, finalChapters: 0, staleFinalChapters: 0 },
        hint: '还没有绑定作品：点右上角「选择 / 添加作品」，或到设置里填作品根。',
      }
    }
    const currentDir = resolve(project.projectDir)
    const shelfRoot = dirname(currentDir)
    let entries = []
    try {
      entries = await readdir(shelfRoot, { withFileTypes: true })
    } catch {
      entries = []
    }
    const candidateDirs = []
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('_')) continue
      if (!e.isDirectory()) continue
      candidateDirs.push(join(shelfRoot, e.name))
    }
    if (!candidateDirs.some((d) => resolve(d) === currentDir)) candidateDirs.push(currentDir)

    const books = []
    for (const dir of candidateDirs) {
      const isCurrent = resolve(dir) === currentDir
      const marks = await looksLikeBookDir(dir)
      if (!isCurrent && marks.length === 0) continue
      let rows = []
      try {
        rows = await W.chapterBriefList(dir)
      } catch {
        rows = []
      }
      const chapters = rows.length
      const chars = rows.reduce((sum, r) => sum + (Number(r.chars) || 0), 0)
      let lastModified = ''
      let maxChapter = 0
      for (const r of rows) {
        if (typeof r.mtime === 'string' && r.mtime > lastModified) lastModified = r.mtime
        if (Number.isInteger(r.chapter) && r.chapter > maxChapter) maxChapter = r.chapter
      }
      const summaryChapters = new Set()
      try {
        for (const e of await readdir(join(dir, '剧情'), { withFileTypes: true })) {
          if (!e.isFile()) continue
          const m = /第\s*([0-9]+)\s*章/u.exec(e.name)
          if (m !== null) summaryChapters.add(Number(m[1]))
        }
      } catch {
        // 没有剧情目录 = 所有章都缺总结
      }
      const missingSummaries = rows.filter((r) => !summaryChapters.has(r.chapter)).length
      let revision = { chaptersWithHistory: 0, finalChapters: 0, staleFinalChapters: 0, pendingCandidates: 0, staleCandidates: 0, pendingByChapter: [] }
      try {
        revision = await scanRevisionStats({ projectDir: dir, stateDirOf: cx.stateDirOf })
      } catch {
        // 统计失败不挡书架
      }
      let nextStep
      if (chapters === 0) nextStep = { page: 'drafts', label: '去「候选稿」开新章' }
      else if (revision.pendingCandidates > 0) nextStep = { page: 'revision', label: '审阅 ' + String(revision.pendingCandidates) + ' 份 AI 改稿候选' }
      else if (missingSummaries > 0) nextStep = { page: 'chapters', label: '补写 ' + String(missingSummaries) + ' 章剧情总结' }
      else nextStep = { page: 'drafts', label: '继续写第 ' + String(maxChapter + 1) + ' 章' }
      books.push({
        dir,
        name: basename(dir),
        isCurrent,
        marks,
        chapters,
        chars,
        lastModified,
        maxChapter,
        summaries: { have: chapters - missingSummaries, missing: missingSummaries },
        revision,
        nextStep,
      })
    }
    books.sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1
      return String(b.lastModified).localeCompare(String(a.lastModified))
    })
    const totals = {
      books: books.length,
      chapters: books.reduce((sum, b) => sum + b.chapters, 0),
      chars: books.reduce((sum, b) => sum + b.chars, 0),
      pendingCandidates: books.reduce((sum, b) => sum + b.revision.pendingCandidates, 0),
      missingSummaries: books.reduce((sum, b) => sum + b.summaries.missing, 0),
      finalChapters: books.reduce((sum, b) => sum + b.revision.finalChapters, 0),
      staleFinalChapters: books.reduce((sum, b) => sum + b.revision.staleFinalChapters, 0),
    }
    return {
      ok: true,
      current: books.find((b) => b.isCurrent) || null,
      shelfRoot,
      books,
      totals,
      generatedAt: new Date().toISOString(),
    }
  }

  // ══════════════════════════════════════════════════════════
  // 候选稿
  // ══════════════════════════════════════════════════════════
  /** 候选稿根：.dsh-novel-studio/候选稿/第N章/ */
  const draftsRoot = (projectDir) => join(cx.stateDirOf(projectDir), '候选稿')
  const draftChapterDir = (projectDir, chapter) => join(draftsRoot(projectDir), `第${chapter}章`)

  const draftsList = async () => {
    const project = await ensureProject()
    const root = draftsRoot(project.projectDir)
    const dirs = await cx.listDirs(root)
    const groups = []
    let totalFiles = 0
    let totalBytes = 0
    for (const d of dirs) {
      const m = /第\s*([0-9]+)\s*章/u.exec(d)
      if (m === null) continue
      const chapter = Number(m[1])
      const dir = join(root, d)
      const items = await readCandidateDir(dir)
      if (items.length === 0) continue
      const brief = items.map((x) => ({
        name: x.name,
        chapter,
        bytes: x.bytes,
        mtime: x.mtime,
        chars: x.chars,
        marked: x.goodCount + x.badCount,
        good: x.goodCount,
        bad: x.badCount,
      }))
      for (const b of brief) {
        const a = await readWorldAudit(project.projectDir, chapter, b.name)
        b.worldAudit = summarizeWorldAudit(a)
      }
      totalFiles += brief.length
      totalBytes += brief.reduce((s, x) => s + x.bytes, 0)
      groups.push({ chapter, dir, items: brief })
    }
    groups.sort((a, b) => a.chapter - b.chapter)
    return { ok: true, root, groups, totalFiles, totalBytes }
  }

  const draftRead = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const name = safeFileName(body.name)
    const dir = draftChapterDir(project.projectDir, chapter)
    const full = join(dir, name)
    const info = await statSafe(full)
    if (!info.exists) throw new Error('候选稿不存在：' + name)
    const items = await readCandidateDir(dir)
    const hit = items.find((x) => x.name === name)
    if (hit === undefined) throw new Error('候选稿读不出来：' + name)
    return {
      ok: true,
      chapter,
      name,
      path: full,
      text: hit.text,
      segments: hit.segments,
      segMarks: hit.segMarks,
      segPicks: hit.segPicks,
      pickCount: hit.pickCount,
      chars: hit.chars,
      goodCount: hit.goodCount,
      badCount: hit.badCount,
      worldAudit: await readWorldAudit(project.projectDir, chapter, name),
    }
  }

  /** 标段：index 单段；whole=true 整篇 */
  const draftMark = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const name = safeFileName(body.name)
    const dir = draftChapterDir(project.projectDir, chapter)
    const info = await statSafe(join(dir, name))
    if (!info.exists) throw new Error('候选稿不存在：' + name)
    const mark = body.mark === 'good' || body.mark === 'bad' ? body.mark : null
    const text = await readTextSafe(join(dir, name))
    const segments = splitSegments(text)
    let idxs
    if (body.whole === true) {
      idxs = segments.map((_, i) => i)
    } else {
      const i = Number(body.index)
      if (!Number.isInteger(i) || i < 0 || i >= segments.length) throw new Error('段落序号不合法')
      idxs = [i]
    }
    const marks = await readMarks(dir)
    const entry = marks[name] !== undefined && typeof marks[name] === 'object' ? marks[name] : {}
    for (const i of idxs) {
      if (mark === null) delete entry[String(i)]
      else entry[String(i)] = mark
    }
    if (Object.keys(entry).length === 0) delete marks[name]
    else marks[name] = entry
    await writeMarks(dir, marks)
    const segMarks = segments.map((_, i) => {
      const v = entry[String(i)]
      return v === 'good' ? 'good' : v === 'bad' ? 'bad' : ''
    })
    return { ok: true, chapter, name, segMarks, goodCount: segMarks.filter((x) => x === 'good').length, badCount: segMarks.filter((x) => x === 'bad').length }
  }

  /**
   * 切换一段的「进不进合稿」。
   * 和 👍/👎 完全分开：那个只管偏好档案，这个只管合稿。
   */
  const draftPick = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要指定候选稿')
    const dir = draftChapterDir(project.projectDir, chapter)
    const items = await readCandidateDir(dir)
    const cand = items.find((c) => c.name === name)
    if (cand === undefined) throw new Error('候选稿不存在：' + name)
    const idx = Number(body.index)
    if (!Number.isInteger(idx) || idx < 0 || idx >= cand.segments.length) throw new Error('段号越界')

    const cur = (await readPicks(dir)) || {}
    // 第一次动勾选时，先把老数据（good 即勾选）落实成显式列表，避免一改全空
    if (cur[name] === undefined && Object.keys(cur).length === 0) {
      for (const c of items) {
        if (c.picksMode === false) {
          cur[c.name] = c.segments.map((_, i) => i).filter((i) => c.segMarks[i] === 'good')
        }
      }
    }
    const list = new Set(Array.isArray(cur[name]) ? cur[name] : [])
    const want = body.picked === true
    if (want) list.add(idx)
    else list.delete(idx)
    cur[name] = [...list].sort((a, b) => a - b)
    await writePicks(dir, cur)
    const afterPick = await readCandidateDir(dir)
    const cPick = afterPick.find((c) => c.name === name)
    return {
      ok: true,
      name,
      index: idx,
      picked: want,
      count: cur[name].length,
      segPicks: cPick === undefined ? [] : cPick.segPicks,
      pickCount: cPick === undefined ? 0 : cPick.pickCount,
    }
  }

  /** 一篇候选稿的勾选：全勾 / 全不勾 */
  const draftPickAll = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要指定候选稿')
    const dir = draftChapterDir(project.projectDir, chapter)
    const items = await readCandidateDir(dir)
    const cand = items.find((c) => c.name === name)
    if (cand === undefined) throw new Error('候选稿不存在：' + name)
    const cur = (await readPicks(dir)) || {}
    if (cur[name] === undefined && Object.keys(cur).length === 0) {
      for (const c of items) {
        cur[c.name] = c.segments.map((_, i) => i).filter((i) => c.segMarks[i] === 'good')
      }
    }
    const want = body.picked === true
    cur[name] = want ? cand.segments.map((_, i) => i) : []
    await writePicks(dir, cur)
    const afterAll = await readCandidateDir(dir)
    const cAll = afterAll.find((c) => c.name === name)
    return {
      ok: true,
      name,
      picked: want,
      count: cur[name].length,
      segPicks: cAll === undefined ? [] : cAll.segPicks,
      pickCount: cAll === undefined ? 0 : cAll.pickCount,
    }
  }

  /** 合稿定稿：把这一章所有候选稿里标好的段拼起来，写进正文 */
  const draftMerge = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const dir = draftChapterDir(project.projectDir, chapter)
    const items = await readCandidateDir(dir)
    if (items.length === 0) throw new Error(`第${chapter}章还没有候选稿`)
    let picks = await picksOf(dir, items)
    if (picks.length === 0) throw new Error('这一章还没有勾选任何段落：先在候选稿里勾上要进合稿的段（左边那个方框）')
    // 世界涌现省钱版：角色审核延迟到「准备合稿」才做，只审被选中候选里出现的角色；
    // 有 high 自动修订一次并只复审受影响角色；仍不通过就拦住合稿。
    const usedFiles = [...new Set(picks.map((p) => String(p.file || '')))]
    const worldMeta = await readJsonSafe(worldPlayMetaPathOf(project.projectDir, chapter))
    if (worldMeta === null || !Array.isArray(worldMeta.agents) || worldMeta.agents.length === 0) {
      throw new Error('世界涌现硬规矩未通过：这一章还没有绑定角色智能体/角色预演记录，先在开新章向导里跑一次预演再合稿。')
    }
    const blocked = []
    let repairedAny = false
    const repairedFiles = new Set()
    for (const name of usedFiles) {
      const cand = items.find((c) => c.name === name)
      if (cand === undefined) continue
      const currentHash = sha256Hex(cand.text)
      let a = await readWorldAudit(project.projectDir, chapter, name)
      if (a === null || a.draftHash !== currentHash) {
        const res = await auditAndRepairDraft(project, chapter, cand.text, worldMeta)
        if (res.text !== cand.text) {
          await writeFile(join(dir, name), res.text, 'utf8')
          repairedAny = true
          repairedFiles.add(name)
        }
        a = {
          chapter,
          candidate: name,
          createdAt: new Date().toISOString(),
          draftHash: sha256Hex(res.text),
          ...res.audit,
        }
        const ap = worldAuditPathOf(project.projectDir, chapter, name)
        await mkdir(dirname(ap), { recursive: true })
        await writeFile(ap, JSON.stringify(a, null, 2) + '\n', 'utf8')
      }
      if (a.passed !== true) {
        const detail = []
        for (const r of Array.isArray(a.roles) ? a.roles : []) {
          for (const v of Array.isArray(r.violations) ? r.violations : []) {
            if (v.severity === 'high') detail.push(String(r.name || '角色') + '：' + String(v.rule || v.why || '高严重度违规'))
          }
        }
        blocked.push('「' + name + '」角色校验未通过（' + (detail.slice(0, 3).join('；') || '存在 high 违规') + '）')
      }
    }
    if (blocked.length > 0) {
      throw new Error('世界涌现硬规矩未通过，已拦住合稿：\n' + blocked.join('\n') + '\n\n只对准备合稿的候选做了角色审核（只审出现的角色；修订后只复审受影响角色，已自动修订一次）。请修改/重写未通过的候选，或取消勾选未通过的段落。')
    }
    if (repairedAny) {
      // 修订可能改变段落数：重新读候选与勾选；如果原来勾选的某些段落下标没了，请作者重新勾一遍（审核/修订不会重复收费）
      const freshItems = await readCandidateDir(dir)
      const freshPicks = await picksOf(dir, freshItems)
      if (freshPicks.length < picks.length) {
        const stored = (await readPicks(dir)) || {}
        for (const name of repairedFiles) stored[name] = []
        await writePicks(dir, stored)
        throw new Error('已对合稿候选自动修订并复审通过（' + [...repairedFiles].join('、') + '）；但修订改变了段落，请重新勾选它的段落再点「合稿定稿」。审核已通过，不会重复花审核调用。')
      }
      picks = freshPicks
    }
    const merged = DRAFT.mergeSelection({ picks })
    const detail = await W.readChapter(project.projectDir, chapter)
    const title = detail.found ? detail.title : ''
    const normalized = DRAFT.normalizeChapterText(merged.text, { chapter, title })
    // 备份原稿
    let backup = ''
    if (detail.found && detail.text.trim() !== '') {
      const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      backup = join(bakDir, `第${chapter}章 ${stampNow()}.txt`)
      await writeFile(backup, detail.text, 'utf8')
    }
    let target = detail.found ? detail.path : ''
    if (!detail.found) {
      // 新章落盘：文件名必须带「第」和章号，否则章节解析认不出来
      //（v2.21.1 及以前写成 `012章-未命名.txt`，结果合稿完在章节页「不见了」）。
      const head = String(normalized).split('\n')[0].replace(/^第\s*\d+\s*章/u, '').trim()
      const nameTitle = (head !== '' ? head : title !== '' ? title : '未命名').replace(/[\\/:*?"<>|]/gu, '').slice(0, 40)
      target = join(project.projectDir, '正文', `第${String(chapter).padStart(3, '0')}章-${nameTitle}.txt`)
    }
    await mkdir(dirname(target), { recursive: true })
    // 合稿写入也进修稿版本历史：写之前先确保旧正文已作为初始版本落盘，
    // 写完再补一个「合稿定稿」版本节点（失败也不影响已经完成的合稿）。
    const rev = revisionStoreOf(project.projectDir, chapter)
    if (detail.found) await rev.state()
    await writeFile(target, normalized, 'utf8')
    // 顺手留一份合并稿
    const versionDir = join(dir, '定稿候选')
    await mkdir(versionDir, { recursive: true })
    await writeFile(join(versionDir, `第${chapter}章-合并稿.txt`), normalized, 'utf8')
    let revisionWarning = ''
    try {
      await rev.recordCurrent({ kind: 'merge', label: detail.found ? '合稿定稿' : '合稿创建' })
    } catch (e) {
      revisionWarning = e instanceof Error ? e.message : String(e)
    }
    const autoTracking = queueChapterTracking(project.projectDir, chapter, 'draftMerge')
    return {
      ok: true,
      chapter,
      path: target,
      backup,
      chars: charCount(normalized),
      picked: picks.length,
      created: !detail.found,
      autoTracking,
      revisionWarning,
    }
  }

  const draftDelete = async (body) => {
    const project = await ensureProject()
    const list = Array.isArray(body.items) ? body.items : []
    if (list.length === 0) throw new Error('没有选中候选稿')
    const stamp = stampNow()
    const trash = cx.trashDraftDir(project.projectDir)
    await mkdir(trash, { recursive: true })
    const moved = []
    const failed = []
    for (const it of list) {
      const chapter = Number(it.chapter)
      const name = String(it.name ?? '')
      if (!Number.isInteger(chapter) || chapter <= 0 || name === '' || name.includes('/') || name.includes('\\') || name.includes('..')) {
        failed.push({ name, why: '参数不合法' })
        continue
      }
      const dir = draftChapterDir(project.projectDir, chapter)
      const src = join(dir, name)
      const info = await statSafe(src)
      if (!info.exists) {
        failed.push({ name, why: '文件不存在' })
        continue
      }
      try {
        await rename(src, join(trash, `${stamp} 第${chapter}章 ${name}`))
        const marks = await readMarks(dir)
        if (marks[name] !== undefined) {
          delete marks[name]
          await writeMarks(dir, marks)
        }
        moved.push({ chapter, name })
      } catch (e) {
        failed.push({ name, why: e instanceof Error ? e.message : String(e) })
      }
    }
    return { ok: true, moved, failed, movedCount: moved.length }
  }

  // ══════════════════════════════════════════════════════════
  // 回收站（章节 + 候选稿）
  // ══════════════════════════════════════════════════════════
  /** 解析回收站文件名：`2026-10-18T12-00-00 第12章 原名.txt` */
  const parseTrashName = (name, kind) => {
    const m = /^(\S+)\s+第\s*([0-9]+)\s*章\s*(.*)$/u.exec(name)
    const isSummary = extname(name).toLowerCase() === '.md'
    if (m === null) return { name, kind, stamp: '', chapter: null, title: name, isSummary }
    const raw = m[3]
    const title = kind === 'draft' ? raw.replace(/\.txt$/iu, '') : raw.replace(/^第\s*[0-9]+\s*章[-_ ]*/u, '').replace(/\.(txt|md)$/iu, '')
    return { name, kind, stamp: m[1], chapter: Number(m[2]), title, isSummary }
  }

  const scanTrash = async (dir, kind) => {
    const files = await cx.listFiles(dir, ['.txt', '.md'])
    return files.map((f) => {
      const base = parseTrashName(f.name, kind)
      return { ...base, path: f.path, bytes: f.bytes, mtime: f.mtime }
    })
  }

  const trashList = async () => {
    const project = await ensureProject()
    const texts = await scanTrash(cx.trashDir(project.projectDir), 'text')
    const drafts = await scanTrash(cx.trashDraftDir(project.projectDir), 'draft')
    const sortByTime = (a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : 0)
    texts.sort(sortByTime)
    drafts.sort(sortByTime)
    const files = await scanTrashFiles(project.projectDir)
    files.sort(sortByTime)
    return { ok: true, trash: cx.trashDir(project.projectDir), texts, drafts, files }
  }

  // ── 设定文件那一栏 ────────────────────────────────────────
  const trashFilesDirOf = (projectDir) => join(cx.stateDirOf(projectDir), '回收站', '设定文件')
  const trashFilesIndexOf = (projectDir) => join(trashFilesDirOf(projectDir), '索引.json')

  /** 读「回收站/设定文件/索引.json」：{ 回收站文件名: { rel, at } } */
  const readTrashFilesIndex = async (projectDir) => {
    const data = await readJsonSafe(trashFilesIndexOf(projectDir))
    return data !== null && typeof data === 'object' ? data : {}
  }

  const writeTrashFilesIndex = async (projectDir, index) => {
    await mkdir(trashFilesDirOf(projectDir), { recursive: true })
    await writeFile(trashFilesIndexOf(projectDir), JSON.stringify(index, null, 2) + '\n', 'utf8')
  }

  const scanTrashFiles = async (projectDir) => {
    const dir = trashFilesDirOf(projectDir)
    const index = await readTrashFilesIndex(projectDir)
    const list = await cx.listFiles(dir, ['.md', '.txt', '.json'])
    const out = []
    for (const f of list) {
      if (f.name === '索引.json') continue
      const hit = index[f.name]
      // 索引里没有历史记录（老版本删的）就从文件名反推：去掉时间戳，下划线还原成斜杠
      const rel = hit !== undefined && typeof hit.rel === 'string' ? hit.rel : String(f.name).replace(/^\S+\s+/u, '').replace(/_/gu, '/')
      out.push({
        kind: 'file',
        name: f.name,
        title: basename(rel),
        rel,
        path: f.path,
        bytes: f.bytes,
        mtime: f.mtime,
      })
    }
    return out
  }

  const trashBaseOf = (projectDir, kind) => (kind === 'draft' ? cx.trashDraftDir(projectDir) : cx.trashDir(projectDir))

  const trashRead = async (body) => {
    const project = await ensureProject()
    const name = safeFileName(body.name)
    const kind = String(body.kind ?? 'text') === 'draft' ? 'draft' : 'text'
    const full = join(trashBaseOf(project.projectDir, kind), name)
    const info = await statSafe(full)
    if (!info.exists) throw new Error('回收站里没有：' + name)
    const text = await readTextSafe(full)
    return { ok: true, name, kind, text, chars: charCount(text) }
  }

  const trashRestore = async (body) => {
    const project = await ensureProject()
    const name = safeFileName(body.name)
    const kind = String(body.kind ?? 'text') === 'draft' ? 'draft' : 'text'
    const src = join(trashBaseOf(project.projectDir, kind), name)
    const info = await statSafe(src)
    if (!info.exists) throw new Error('回收站里没有：' + name)
    const parsed = parseTrashName(name, kind)
    if (parsed.chapter === null) throw new Error('认不出这是第几章')

    // 候选稿：回 .dsh-novel-studio/候选稿/第N章/，同名加序号
    if (kind === 'draft') {
      const dir = draftChapterDir(project.projectDir, parsed.chapter)
      await mkdir(dir, { recursive: true })
      const original = String(/^(\S+)\s+第\s*[0-9]+\s*章\s*(.*)$/u.exec(name)?.[2] ?? name)
      let target = join(dir, original)
      let n = 2
      while (existsSync(target)) {
        const stem = original.replace(/\.txt$/iu, '')
        target = join(dir, `${stem}-恢复${n}.txt`)
        if (++n > 99) throw new Error('同名文件太多')
      }
      await rename(src, target)
      return { ok: true, kind, chapter: parsed.chapter, path: target }
    }

    // 正文 / 剧情总结
    if (parsed.isSummary) {
      const target = join(project.projectDir, '剧情', `第${parsed.chapter}章 剧情总结.md`)
      await mkdir(dirname(target), { recursive: true })
      await rename(src, target)
      return { ok: true, kind, chapter: parsed.chapter, path: target }
    }
    const detail = await W.readChapter(project.projectDir, parsed.chapter)
    if (detail.found) throw new Error(`第${parsed.chapter}章已经有正文了（${detail.file}）：先移除再恢复`)
    const title = String(/^(\S+)\s+第\s*[0-9]+\s*章\s*(.*)$/u.exec(name)?.[2] ?? '').replace(/^第\s*[0-9]+\s*章[-_ ]*/u, '').replace(/\.txt$/iu, '')
    const target = join(project.projectDir, '正文', `第${String(parsed.chapter).padStart(3, '0')}章-${title}.txt`)
    await mkdir(dirname(target), { recursive: true })
    await rename(src, target)
    try {
      await revisionStoreOf(project.projectDir, parsed.chapter).recordCurrent({ kind: 'restore', label: '从回收站恢复' })
    } catch {
      // 版本记录失败不影响恢复；下次打开修稿会对账成「外部修改」版本
    }
    return { ok: true, kind, chapter: parsed.chapter, path: target }
  }

  const trashPurge = async (body) => {
    const project = await ensureProject()
    const name = safeFileName(body.name)
    const kind = String(body.kind ?? 'text') === 'draft' ? 'draft' : 'text'
    const full = join(trashBaseOf(project.projectDir, kind), name)
    const info = await statSafe(full)
    if (!info.exists) throw new Error('回收站里没有：' + name)
    await rm(full, { force: true })
    return { ok: true, name, kind }
  }

  /** 把回收站里的设定文件还回原路径 */
  const trashRestoreFile = async (body) => {
    const project = await ensureProject()
    const name = safeFileName(body.name)
    const dir = trashFilesDirOf(project.projectDir)
    const src = join(dir, name)
    const info = await statSafe(src)
    if (!info.exists) throw new Error('回收站里没有：' + name)
    const index = await readTrashFilesIndex(project.projectDir)
    const hit = index[name]
    const rel = hit !== undefined && typeof hit.rel === 'string' ? hit.rel : String(name).replace(/^\S+\s+/u, '').replace(/_/gu, '/')
    if (rel === '' || rel.startsWith('..') || rel.includes('..')) throw new Error('这个文件的原路径不可用，只能手动取回：' + src)
    const target = join(project.projectDir, rel)
    if ((await statSafe(target)).exists) throw new Error('原位置已经有同名文件：' + rel + '（先改名或手动取回）')
    await mkdir(dirname(target), { recursive: true })
    await rename(src, target)
    delete index[name]
    await writeTrashFilesIndex(project.projectDir, index)
    return { ok: true, name, path: target, rel }
  }

  const trashPurgeFile = async (body) => {
    const project = await ensureProject()
    const name = safeFileName(body.name)
    const full = join(trashFilesDirOf(project.projectDir), name)
    const info = await statSafe(full)
    if (!info.exists) throw new Error('回收站里没有：' + name)
    await rm(full, { force: true })
    const index = await readTrashFilesIndex(project.projectDir)
    if (index[name] !== undefined) {
      delete index[name]
      await writeTrashFilesIndex(project.projectDir, index)
    }
    return { ok: true, name }
  }

  const trashPurgeAll = async () => {
    const project = await ensureProject()
    const removed = []
    const sweep = async (dir, kind) => {
      const files = await cx.listFiles(dir, ['.txt', '.md'])
      for (const f of files) {
        try {
          await rm(f.path, { force: true })
          removed.push({ kind, name: f.name })
        } catch {
          // 单个失败不影响其它
        }
      }
    }
    await sweep(cx.trashDir(project.projectDir), 'text')
    await sweep(cx.trashDraftDir(project.projectDir), 'draft')
    // 设定文件那一栏也一起清（索引文件最后删）
    const fileDir = trashFilesDirOf(project.projectDir)
    const fileList = await cx.listFiles(fileDir, ['.md', '.txt', '.json'])
    for (const f of fileList) {
      if (f.name === '索引.json') continue
      try {
        await rm(f.path, { force: true })
        removed.push({ kind: 'file', name: f.name })
      } catch {
        /* 单个失败不影响其它 */
      }
    }
    await rm(trashFilesIndexOf(project.projectDir), { force: true })
    return { ok: true, removedCount: removed.length, removed }
  }

  // ══════════════════════════════════════════════════════════
  // 偏好档案 + 类型库
  // ══════════════════════════════════════════════════════════
  const profileGet = async () => {
    const project = await ensureProject()
    const path = await cx.profilePath(project.projectDir)
    const prof = await cx.readProfile(path)
    const conf = await cx.readBookConf(project.projectDir)
    return { ok: true, text: prof.text, path, chars: prof.chars, updatedAt: prof.updatedAt, type: typeof conf.类型 === 'string' ? conf.类型 : '' }
  }

  const profileSave = async (body) => {
    const project = await ensureProject()
    if (typeof body.text !== 'string') throw new Error('档案必须是字符串')
    if (body.text.length > 1024 * 1024) throw new Error('档案太大（上限 1MB）')

    // dedupe=true 时，保存前把「- 」条目里重复的删掉。
    // 只动列表项，标题、引用、正文一概不碰。
    let text = body.text
    let removed = []
    if (body.dedupe === true) {
      const r = dedupeProfile(text)
      text = r.text
      removed = r.removed
    }

    const path = await cx.profilePath(project.projectDir)
    await mkdir(dirname(path), { recursive: true })
    // 覆盖前备份，万一去重删错了还能找回
    const cur = await cx.readProfile(path)
    if (cur.text.trim() !== '' && cur.text !== text) {
      const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      await writeFile(join(bakDir, '作者偏好档案 ' + stampNow() + '.md'), cur.text, 'utf8')
    }
    await writeFile(path, text, 'utf8')
    return { ok: true, path, chars: charCount(text), removed }
  }

  /**
   * 往档案末尾追加一段内容并立即落盘。
   *
   * 为什么不前端拼好再调 profile.save：那样只改了编辑框，文件没变。
   * 接着如果用「提炼规律」写入（它读文件、合并、写回），编辑框里还没保存的
   * 那部分就被覆盖掉了——表现就是「先加的小说分析，下次提炼后消失了」。
   */
  const profileAppend = async (body) => {
    const project = await ensureProject()
    const block = typeof body.text === 'string' ? body.text.trim() : ''
    if (block === '') throw new Error('要追加的内容是空的')

    const path = await cx.profilePath(project.projectDir)
    const cur = await cx.readProfile(path)
    let base = cur.text

    // 第一次追加时给个标题，避免内容悬空
    if (base.trim() === '') {
      base = '# 作者偏好档案\n'
    }

    // 已经包含同一段就不重复加
    if (base.includes(block)) {
      return { ok: true, path, chars: charCount(base), skipped: true }
    }

    const separator = base.endsWith('\n') ? '\n' : '\n\n'
    const next = base.replace(/\s+$/u, '') + separator + block + '\n'

    const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    if (cur.text.trim() !== '') {
      await writeFile(join(bakDir, '作者偏好档案 ' + stampNow() + '.md'), cur.text, 'utf8')
    }
    await writeFile(path, next, 'utf8')
    return { ok: true, path, chars: charCount(next), added: block.length }
  }

  const profileClear = async () => {
    const project = await ensureProject()
    const path = await cx.profilePath(project.projectDir)
    const cur = await cx.readProfile(path)
    let backup = ''
    if (cur.text.trim() !== '') {
      const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      backup = join(bakDir, `作者偏好档案 ${stampNow()}.md`)
      await writeFile(backup, cur.text, 'utf8')
    }
    const conf = await cx.readBookConf(project.projectDir)
    const typeName = typeof conf.类型 === 'string' ? conf.类型.trim() : ''
    const title = typeName === '' ? '作者偏好档案' : `作者偏好档案 · ${typeName}`
    const template = [
      `# ${title}`,
      '',
      '> 这里只放**能复用的写作规律**，不放原文摘录。',
      '> 写稿时读这一份就够。',
      '',
      '## 已验证偏好（作者喜欢什么）',
      '',
      '## 避免的写法（作者不喜欢什么）',
      '',
    ].join('\n')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, template, 'utf8')
    return { ok: true, path, backup, chars: charCount(template), text: template }
  }

  const typesList = async () => {
    const project = await cx.projectOf(false)
    const conf = project === null ? {} : await cx.readBookConf(project.projectDir)
    const current = typeof conf.类型 === 'string' ? conf.类型 : ''
    const names = await cx.listDirs(typesRoot())
    const types = []
    for (const name of names) {
      if (name.startsWith('.')) continue
      const info = await cx.readProfile(cx.typeProfilePath(name))
      types.push({ name, chars: info.chars, updatedAt: info.updatedAt })
    }
    types.sort((a, b) => (a.name < b.name ? -1 : 1))
    return { ok: true, root: typesRoot(), current, types }
  }

  const typesCreate = async (body) => {
    const project = await ensureProject()
    const name = safeTypeName(body.name)
    if (name === '') throw new Error('类型名不能为空')
    const path = cx.typeProfilePath(name)
    if (existsSync(path)) throw new Error('已经有这个类型了：' + name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `# 作者偏好档案 · ${name}\n\n## 已验证偏好（作者喜欢什么）\n\n## 避免的写法（作者不喜欢什么）\n`, 'utf8')
    const conf = await cx.readBookConf(project.projectDir)
    await cx.writeBookConf(project.projectDir, { ...conf, 类型: name })
    return { ok: true, name, path }
  }

  const typesBind = async (body) => {
    const project = await ensureProject()
    const name = safeTypeName(body.name)
    const conf = await cx.readBookConf(project.projectDir)
    // 换绑前把当前档案写回原处，不丢东西
    const before = await cx.profilePath(project.projectDir)
    const prof = await cx.readProfile(before)
    if (prof.text.trim() !== '' && before !== '') {
      await mkdir(dirname(before), { recursive: true })
      await writeFile(before, prof.text, 'utf8')
    }
    if (name === '') {
      delete conf.类型
      await cx.writeBookConf(project.projectDir, conf)
      return { ok: true, type: '' }
    }
    if (!existsSync(cx.typeProfilePath(name))) throw new Error('没有这个类型：' + name)
    await cx.writeBookConf(project.projectDir, { ...conf, 类型: name })
    const after = await cx.readProfile(cx.typeProfilePath(name))
    return { ok: true, type: name, chars: after.chars }
  }

  const typesSaveAs = async (body) => {
    const project = await ensureProject()
    const name = safeTypeName(body.name)
    if (name === '') throw new Error('类型名不能为空')
    const cur = await cx.readProfile(await cx.profilePath(project.projectDir))
    if (cur.text.trim() === '') throw new Error('当前档案是空的')
    const path = cx.typeProfilePath(name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, cur.text, 'utf8')
    return { ok: true, name, path, chars: cur.chars }
  }

  const typesDelete = async (body) => {
    const project = await ensureProject()
    const name = safeTypeName(body.name)
    const dir = join(typesRoot(), name)
    if (!existsSync(dir)) throw new Error('没有这个类型：' + name)
    const trash = cx.typesTrashDir()
    await mkdir(trash, { recursive: true })
    const dest = join(trash, `${stampNow()} ${name}`)
    await rename(dir, dest)
    const conf = await cx.readBookConf(project.projectDir)
    if (conf.类型 === name) {
      delete conf.类型
      await cx.writeBookConf(project.projectDir, conf)
    }
    return { ok: true, name, trash: dest }
  }

  const typesTrashList = async () => {
    const trash = cx.typesTrashDir()
    const dirs = await cx.listDirs(trash)
    const items = []
    for (const d of dirs) {
      const m = /^(\S+)\s+(.+)$/u.exec(d)
      const info = await cx.readProfile(join(trash, d, PROFILE_FILE))
      items.push({
        dirName: d,
        typeName: m === null ? d : String(m[2]).trim(),
        stamp: m === null ? '' : m[1],
        path: join(trash, d),
        chars: info.chars,
      })
    }
    items.sort((a, b) => (a.dirName < b.dirName ? 1 : -1))
    return { ok: true, trash, items }
  }

  const typesTrashRestore = async (body) => {
    const dirName = safeFileName(body.name)
    const src = join(cx.typesTrashDir(), dirName)
    if (!existsSync(src)) throw new Error('回收站里没有：' + dirName)
    const m = /^(\S+)\s+(.+)$/u.exec(dirName)
    const name = safeTypeName(m === null ? dirName : String(m[2]))
    if (name === '') throw new Error('认不出类型名')
    const dest = join(typesRoot(), name)
    if (existsSync(dest)) throw new Error('已经有一个叫「' + name + '」的类型了')
    await rename(src, dest)
    return { ok: true, typeName: name, path: dest }
  }

  const typesTrashPurge = async (body) => {
    const dirName = safeFileName(body.name)
    const full = join(cx.typesTrashDir(), dirName)
    if (!existsSync(full)) throw new Error('回收站里没有：' + dirName)
    await rm(full, { recursive: true, force: true })
    return { ok: true, name: dirName }
  }

  const typesTrashPurgeAll = async () => {
    const trash = cx.typesTrashDir()
    const dirs = await cx.listDirs(trash)
    let n = 0
    for (const d of dirs) {
      try {
        await rm(join(trash, d), { recursive: true, force: true })
        n += 1
      } catch {
        // 单个失败跳过
      }
    }
    return { ok: true, removedCount: n }
  }

  // ══════════════════════════════════════════════════════════
  // 开新章：本章设定 → 模型给方向 → 逐篇写候选
  // ══════════════════════════════════════════════════════════
  const setupPathOf = (projectDir, chapter) => join(cx.stateDirOf(projectDir), '章节设定', `第${chapter}章.md`)

  const SETUP_TEMPLATE = (chapter) =>
    [
      `# 第${chapter}章 本章设定`,
      '',
      '> 这里写「这一章要干什么」。写作包会把它放在最前面，写稿会话第一眼就看它。',
      '> 下面四节可以留空，留空的节不会进包。',
      '',
      '## 本章目标（必须发生）',
      '- ',
      '',
      '## 禁止发生',
      '- ',
      '',
      '## 出场人物',
      '- ',
      '',
      '## 本章要求',
      '- 字数：',
      '',
    ].join('\n')

  const setupGet = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const path = setupPathOf(project.projectDir, chapter)
    const text = await readTextSafe(path)
    return { ok: true, chapter, path, text: text === '' ? SETUP_TEMPLATE(chapter) : text, exists: text !== '' }
  }

  const setupSave = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    if (typeof body.text !== 'string') throw new Error('设定必须是字符串')
    const path = setupPathOf(project.projectDir, chapter)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body.text, 'utf8')
    return { ok: true, chapter, path, chars: charCount(body.text) }
  }

  /**
   * 清空本章设定：删掉落盘的那份，回到最初的空模板。
   * 必须连文件一起删——开章体检与写作包读的是文件，只清输入框的话它们还会说"你写了"。
   */
  const setupReset = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const path = setupPathOf(project.projectDir, chapter)
    let removed = false
    try {
      await rm(path, { force: true })
      removed = true
    } catch {
      removed = false
    }
    return { ok: true, chapter, text: SETUP_TEMPLATE(chapter), removed }
  }

  /** 组装写作包：给模型看的那一份。缺什么就少给什么，不抛错。 */
  /**
   * 成品书库里的「对标写法」：给写作包第 ⑭ 节用。
   *
   * 取两样东西：
   * - 最近一份跨书融合报告（几本书融成的一套写法，最像「照着写」的规范）；
   * - 各书报告里的「风格 / 水准」两段（单本的细节，作为补充）。
   * 都不含任何正文原文——只喂结论，避免把别人的原句搬进上下文。
   */
  const learnRefOf = async (projectDir) => {
    const dir = await learnDirOf()
    const parts = []

    // 1) 最近一份融合报告
    const crossDir = join(dir, '跨书分析')
    let crossFiles = []
    try {
      crossFiles = (await readdir(crossDir)).filter((n) => n.endsWith('.md')).sort()
    } catch {
      crossFiles = []
    }
    if (crossFiles.length > 0) {
      const latest = await readTextSafe(join(crossDir, crossFiles[crossFiles.length - 1]))
      if (latest.trim() !== '') parts.push('### 几本书融合出来的写法', clip(latest, 1600))
    }

    // 2) 各书报告的风格/水准两段（最多 3 本，每本 400 字）
    let books = []
    try {
      books = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
    } catch {
      books = []
    }
    let used = 0
    for (const b of books.sort()) {
      if (used >= 3) break
      if (b === '跨书分析' || b === '.uploads') continue
      const meta = await readJsonSafe(join(dir, b, 'meta.json'))
      if (meta === null) continue
      const report = await readTextSafe(join(dir, b, '报告.md'))
      if (report.trim() === '') continue
      const picked = []
      const lines = report.split(/\r?\n/u)
      let keep = false
      for (const line of lines) {
        if (/^##\s*(风格|水准)/u.test(line)) {
          keep = true
          picked.push(line)
          continue
        }
        if (/^##\s/u.test(line) && keep === true) {
          keep = false
          continue
        }
        if (keep === true) picked.push(line)
      }
      const body = picked.join('\n').trim()
      if (body === '') continue
      parts.push('### ' + String(meta.name) + ' 的写法', clip(body, 500))
      used += 1
    }

    if (parts.length === 0) return ''
    return ['下面这些是从成品书库里学来的写法，只用来说明「怎么写」；与本书设定冲突时以本书设定为准。', '', ...parts].join('\n')
  }
  const packFor = async (project, chapter, setupText) => {
    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => a.chapter - b.chapter)

    // 上一章正文
    const prevRow = rows.filter((r) => r.chapter < chapter).pop()
    const previousChapterText = prevRow === undefined ? '' : await readTextSafe(prevRow.path)

    // 剧情总结
    const summaries = []
    for (const r of rows) {
      if (r.chapter >= chapter) continue
      const p = join(project.projectDir, '剧情', `第${r.chapter}章 剧情总结.md`)
      const t = await readTextSafe(p)
      if (t !== '') summaries.push({ chapter: r.chapter, title: r.title, text: t })
    }

    // 大纲节点
    const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
    let outlineNodes = []
    try {
      outlineNodes = outlineText === '' ? [] : PIPE.parseOutlineNodes(outlineText)
    } catch {
      outlineNodes = []
    }

    // 人物卡（带别称，供 pickPeople 认小名）
    let people = []
    try {
      people = enrichPeople(await W.readPeople(project.projectDir))
    } catch {
      people = []
    }

    const setup = typeof setupText === 'string' ? setupText : await readTextSafe(setupPathOf(project.projectDir, chapter))

    // ── 情节体检的结论也带进包 ──
    // 伏笔：从大纲「埋/收」配对里算出还欠着的
    let debts = []
    try {
      debts = PLOT.foreshadowDebts({ outline: outlineText, chapters: rows, summaries })
    } catch {
      debts = []
    }

    // 无卡角色：在总结里出现过、但人物卡里没有的
    const cardNames = new Set(people.map((x) => String(x.name).trim()))
    const aliasNames = new Set()
    for (const x of people) for (const a of x.aliases) aliasNames.add(a)
    const seenNames = new Set()
    for (const s of summaries) {
      let parsed
      try {
        parsed = parseSummary(s.chapter, s.text)
      } catch {
        continue
      }
      for (const c of parsed.characters || []) {
        const nm = String(c).trim()
        if (nm !== '') seenNames.add(nm)
      }
    }
    const missingCards = [...seenNames].filter((n) => !cardNames.has(n) && !aliasNames.has(n))

    // ── 节奏简报：把情节体检的结论带进包 ──
    // 不然模型每章都从零开始，前面写得再平它也不知道。
    let pacing = []
    try {
      // 张力必须喂带正文的 chapters，否则每章都估成 1 分
      const pi = await plotInputs(project)
      const series = PLOT.buildTensionSeries({
        chapters: pi.chapters,
        outline: pi.outline,
        summaries: pi.summaries,
      })
      const real = (series || []).filter((s) => s !== null && typeof s === 'object' && Number.isFinite(Number(s.value)))
      const before = real.filter((s) => Number(s.chapter) < chapter)
      const recent = before.slice(-6)
      const lines = []

      if (recent.length >= 3) {
        const last3 = recent.slice(-3).map((s) => Number(s.value))
        const avg = last3.reduce((a, b) => a + b, 0) / last3.length
        if (avg <= 2) {
          lines.push(
            '- 最近三章张力只有 ' +
              last3.join('/') +
              '，偏低。这一章别再靠对话和铺垫推进——安排一个当场就炸的冲突，或者让某个一直在忍的人翻脸。',
          )
        } else if (avg >= 3.5) {
          lines.push('- 最近三章张力 ' + last3.join('/') + '，一直很高。这一章可以稍微缓一口气，但别彻底松掉，留个钩子。')
        }
      }

      if (real.length >= 10) {
        const maxAll = Math.max(...real.map((s) => Number(s.value)))
        if (maxAll <= 3) {
          lines.push(
            '- 全书还没有一章张力到 4（最高 ' +
              String(maxAll) +
              ' 分）。读者容易觉得「一直在铺垫」，这一章挑最该爆的那个点明显加码。',
          )
        }
      }

      if (recent.length > 0) {
        lines.push('- 最近章节张力：' + recent.map((s) => '第' + String(s.chapter) + '章 ' + String(s.value) + '分').join('，'))
      }

      pacing = lines
    } catch {
      pacing = []
    }

    // 走按需取材：近10章全文 / 早期摘要 / 配角回查升级 / 大纲窗口
    const learnRef = await learnRefOf(project.projectDir)

    // 台账：以前这一层没把它递给写作包，导致第 ⑥ 节永远空着
    let ledgerItems = []
    let ledgerFile = ''
    try {
      const ledger = await readLedger(project.projectDir)
      ledgerItems = Array.isArray(ledger.items) ? ledger.items : []
      ledgerFile = typeof ledger.path === 'string' ? ledger.path : ''
    } catch {
      ledgerItems = []
      ledgerFile = ''
    }

    // ⑧ 设定口径：作者已经定死的，直接进包（以前只有「让模型去书里找」读得到）
    const canonText = await canonForPack(project.projectDir)

    const built = await assemblePack({
      chapter,
      learnRef,
      setupText: setup,
      outlineNodes,
      summaries,
      previousChapterText,
      previousChapter: chapter - 1,
      people,
      buildPack: PACK.buildPack,
      targetChapterWords: cx.cfg().targetChapterWords,
      projectDir: project.projectDir,
      debts,
      missingCards,
      pacing,
      ledgerItems,
      ledgerPath: ledgerFile === '' ? join(project.projectDir, '设定', '道具与伏笔.md') : ledgerFile,
      canonText,
    })
    return { pack: built.pack, setup, info: built.info }
  }

  /**
   * 预览写作包：不调模型，只装配。
   * 给作者看「这一章到底读了什么」，也方便排查取材问题。
   */
  const packPreview = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const setupText = typeof body.setupText === 'string' ? body.setupText : undefined
    const built = await packFor(project, chapter, setupText)
    const out = {
      ok: true,
      chapter,
      chars: built.pack.chars === undefined ? 0 : built.pack.chars,
      info: built.info === undefined ? null : built.info,
      sections: Array.isArray(built.pack.sections) ? built.pack.sections : [],
    }
    if (body.full === true) {
      const worldRules = await worldEmergenceBlock(project.projectDir)
      const writingRules = await writingRulesBlock(project.projectDir)
      const worldPlay = (await readTextSafe(worldPlayPathOf(project.projectDir, chapter))).trim()
      const extras = [
        { key: 'worldRules', label: '世界涌现（写稿总纲，必读）', text: worldRules },
        ...(worldPlay === '' ? [] : [{ key: 'worldPlay', label: '本章角色预演（素材，不是正文底稿）', text: '【世界涌现 · 本章角色预演（人物素材，不是正文底稿；禁止照抄）】\n' + worldPlay }]),
        { key: 'writingRules', label: '写作规则（最高优先级）', text: writingRules },
      ]
        .filter((x) => String(x.text || '').trim() !== '')
        .map((x) => ({ ...x, chars: charCount(x.text) }))
      out.text = built.pack.text
      out.extras = extras
      out.fullText = [built.pack.text, ...extras.map((x) => x.text)].join('\n\n')
      out.fullChars = charCount(out.fullText)
    }
    return out
  }

  /** 拿模型路由 + llm 服务 */
  const modelRoute = () => {
    if (hostCtx === undefined || hostCtx === null) throw new Error('宿主上下文缺失')
    const llm = hostCtx.get('llm')
    if (llm === undefined || typeof llm.stream !== 'function') throw new Error('这个 dsh 没挂 LLM 服务，这一步要模型')
    const route = resolveRoute(hostCtx, {
      provider: String(cx.cfg().distillProvider ?? ''),
      model: String(cx.cfg().distillModel ?? ''),
    })
    if (route === null) throw new Error('没有可用的模型路由：在设置里填 distillProvider / distillModel，或先选默认模型')
    return { llm, route }
  }

  const newchapterStatus = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const detail = await W.readChapter(project.projectDir, chapter)
    const dir = draftChapterDir(project.projectDir, chapter)
    const items = await readCandidateDir(dir)
    const setupText = await readTextSafe(setupPathOf(project.projectDir, chapter))
    return {
      ok: true,
      chapter,
      hasChapter: detail.found,
      chapterChars: detail.found ? charCount(detail.text) : 0,
      candidates: items.length,
      candidateNames: items.map((x) => x.name),
      setupExists: setupText !== '',
      setupText: setupText === '' ? SETUP_TEMPLATE(chapter) : setupText,
    }
  }

  const newchapterDirections = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const count = Number.isInteger(body.count) ? Math.min(Math.max(body.count, DRAFT.MIN_DIRECTIONS), DRAFT.MAX_DIRECTIONS) : DRAFT.DEFAULT_DIRECTION_COUNT
    const extra = typeof body.extra === 'string' ? body.extra : ''
    // 设定先落盘，写作包与之后的写稿都用同一份
    if (typeof body.setupText === 'string' && body.setupText.trim() !== '') {
      const path = setupPathOf(project.projectDir, chapter)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, body.setupText, 'utf8')
    }

    const { pack } = await packFor(project, chapter)
    const prompt = DRAFT.buildDirectionsPrompt({ pack: pack.text, extra, count, chapter })
    const worldRules = await worldEmergenceBlock(project.projectDir)
    const writingRules = await writingRulesBlock(project.projectDir)
    const directionUser = [prompt.text, worldRules, writingRules].filter((x) => x !== '').join('\n')
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: DRAFT.directionsSystemPrompt(),
      user: directionUser,
      maxTokens: 1800,
      timeoutMs: 120000,
    })

    // 原始输出留档：解析失败时作者能看原话
    const rawPath = join(cx.stateDirOf(project.projectDir), '开新章原始输出', `第${chapter}章-方向.md`)
    await mkdir(dirname(rawPath), { recursive: true })
    await writeFile(
      rawPath,
      [`# 第${chapter}章 方向 · 原始输出`, '', `> 模型：${route.provider}/${route.model} · 结束原因：${answer.finish}`, '', answer.text === '' ? '（模型没有输出正文）' : answer.text, ''].join('\n'),
      'utf8',
    )

    // 作者要几个就只给几个：模型常常多给（要 3 个给 6 个），多出来的会让
    // 开新章步骤 2 全部自动勾上，最后多写好幾篇候选稿。这里硬截断。
    const directions = DRAFT.parseDirections(answer.text).slice(0, count)
    if (directions.length === 0) {
      throw new Error('没解析出方向（' + (finishReason(answer.finish, answer.text) || '格式没对上') + '）：原话见 ' + rawPath)
    }
    return {
      ok: true,
      chapter,
      directions,
      model: route.provider + '/' + route.model,
      packChars: charCount(pack.text || ''),
      rawPath,
      warnings: Array.isArray(pack.warnings) ? pack.warnings : [],
    }
  }

  /**
   * 开章体检：开新章弹窗右侧那一栏。
   * 纯本地统计，不调模型、不花钱——所以随开窗自动加载。
   */
  const newchapterBrief = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')

    const collect = async () => {
      const pi = await plotInputs(project)
      const series = PLOT.buildTensionSeries({ chapters: pi.chapters, outline: pi.outline, summaries: pi.summaries })
      let debts = []
      let issues = []
      try {
        debts = PLOT.foreshadowDebts({ outline: pi.outline, chapters: pi.chapters, summaries: pi.summaries })
      } catch {
        debts = []
      }
      try {
        const diag = PLOT.detectPlotIssues({ chapters: pi.chapters, outline: pi.outline, summaries: pi.summaries, tensions: series })
        issues = Array.isArray(diag.findings) ? diag.findings : []
      } catch {
        issues = []
      }
      // 本章人物从上一章的总结头部来：开新章时作者最常写的就是接着上一章的人往下走
      let planted = []
      let previousText = ''
      try {
        const prev = chapter - 1
        if (prev > 0) {
          const text = await readTextSafe(summaryPathOf(project.projectDir, prev))
          if (text !== '') planted = parseSummary(prev, text).planted
          const detail = await W.readChapter(project.projectDir, prev)
          if (detail.found) previousText = String(detail.text || '').slice(-200)
        }
      } catch {
        planted = []
      }
      const setupText = typeof body.setupText === 'string' ? body.setupText : await readTextSafe(setupPathOf(project.projectDir, chapter))
      return PLOT.chapterBrief({
        chapter,
        series,
        debts,
        issues,
        planted,
        previousText,
        setupText,
        targetWords: cx.cfg().targetChapterWords,
      })
    }

    try {
      return { ok: true, ...(await collect()) }
    } catch (e) {
      // 全书读不完时别让开新章弹窗整块空着：退化成「没有前面材料」的体检
      const setupText = typeof body.setupText === 'string' ? body.setupText : ''
      const fallback = PLOT.chapterBrief({ chapter, series: [], debts: [], issues: [], planted: [], setupText, targetWords: cx.cfg().targetChapterWords })
      fallback.issues = [{ level: 'info', text: '全书材料这次没读全：' + String(e.message || e).slice(0, 120), evidence: '' }]
      return { ok: true, partial: true, ...fallback }
    }
  }

  const NEXT_MOVES_SYSTEM = [
    '你是中文网文的责编。作者刚写完一章，正要开下一章，需要你告诉他接下来能往哪写。',
    '',
    '只输出下面几行，不要开场白，不要解释，不要代码围栏：',
    'A｜一句话的走向名（不超过 14 字）｜具体怎么写（两到三句，说清谁做什么、这章结束时局面变成什么样）',
    'B｜……',
    'C｜……',
    '',
    '规则：',
    '1. 正好三条，分别用 A｜B｜C｜ 开头。',
    '2. 只写一件事：下一章。不要规划更远的章节。',
    '3. 三条要明显不同：可以是推进主线、收一条欠账、把矛盾推到明面上。',
    '4. 必须接得住上一章的结尾，别跳时间、别换视角人物。',
    '4.1 材料里的大纲、人物卡、设定是硬事实：不许改人物关系、不许改已经发生的事、不许冒出设定里没有的新角色或新能力。',
    '4.2 材料里有「本章目标」「禁止发生」时，三条都必须落在目标之内、不碰禁止项。',
    '5. 用最普通的口语写，不要书面词、不要「值得一提」「在此基础之上」这类腔调。',
    '6. 不要写评价（「这样写会很精彩」），只写发生什么。',
  ].join('\n')

  /**
   * 预判下一章走向：让模型读大纲后几章 + 还没收的欠账 + 上一章结尾，给三条。
   * 只有作者点了按钮才会调用——这一步要花钱。
   */
  const readSettingByKey = async (projectDir, key, cap) => {
    const spec = CHECK_SPEC.find((x) => x.key === key)
    if (spec === undefined || spec.multi === true) return ''
    const map = await readFileMap(projectDir)
    const bound = Array.isArray(map[key]) ? map[key] : []
    for (const rel of [...bound, spec.def, ...(spec.alts === undefined ? [] : spec.alts)]) {
      const text = await readTextSafe(join(projectDir, String(rel)))
      if (text.trim() === '') continue
      return cap === undefined || text.length <= cap ? text : text.slice(0, cap) + '\n（后略）'
    }
    return ''
  }

  const digestText = (text, cap) => {
    const lines = []
    for (const raw of String(text === undefined || text === null ? '' : text).split(/\r?\n/)) {
      const line = raw.trim()
      if (line === '') continue
      if (line.startsWith('#')) lines.push(line)
      else if (line.startsWith('|') && !/^\|[\s|:\-]+\|?$/u.test(line)) {
        const cells = line.split('|').map((c) => c.trim()).filter((c) => c !== '')
        if (cells.length >= 2) lines.push('· ' + cells.slice(0, 2).join(' ｜ '))
      } else if (/^[-*] /u.test(line)) lines.push(line)
    }
    const joined = lines.join('\n')
    return joined.length <= cap ? joined : joined.slice(0, cap) + '\n（后略）'
  }

  /** 本书写作规则原文；文件缺失/为空时退回插件内置默认写法（作者可在「设定」页改）。 */
  const readWritingRulesText = async (projectDir) => {
    const text = (await readSettingByKey(projectDir, '写作规则')).trim()
    return text === '' ? WRITING_RULES_TEXT.trim() : text
  }

  /** 写稿规则：正文优先，其次写作规则，再是设定。 */
  const writingRulesBlock = async (projectDir) => {
    const text = await readWritingRulesText(projectDir)
    if (text === '') return ''
    return ['【写作规则（最高优先级）】', text].join('\n')
  }

  /**
   * 世界涌现总纲：写每一章、每一次给方向/整理本章设定都要带上。
   * 作品里没有这个文件时退回内置模板，保证旧作品也按这套世界观写作。
   */
  const worldEmergenceBlock = async (projectDir) => {
    const text = await readSettingByKey(projectDir, '世界涌现', 5000)
    const body = text.trim() === '' ? WORLD_EMERGENCE_TEXT.trim() : text.trim()
    return ['【世界涌现（写稿总纲，必读）】', body].join('\n')
  }

  const worldPlayPathOf = (projectDir, chapter) =>
    join(cx.stateDirOf(projectDir), '世界涌现', `第${chapter}章 角色预演.md`)

  const worldPlayMetaPathOf = (projectDir, chapter) =>
    join(cx.stateDirOf(projectDir), '世界涌现', `第${chapter}章 角色预演.meta.json`)
  const roleAgentsDirOf = (projectDir) => join(cx.stateDirOf(projectDir), '世界涌现', '角色智能体')
  const worldAuditDirOf = (projectDir, chapter) => join(cx.stateDirOf(projectDir), '世界涌现', '角色校验', `第${chapter}章`)
  const worldAuditPathOf = (projectDir, chapter, draftName) =>
    join(worldAuditDirOf(projectDir, chapter), String(draftName || '').replace(/\.txt$/iu, '') + '.json')
  const sha256Hex = (text) => createHash('sha256').update(String(text || ''), 'utf8').digest('hex')

  const settingDigestFor = async (projectDir) => {
    const parts = []
    const add = (title, text) => {
      if (text.trim() !== '') parts.push(title, text.trim())
    }
    add('### 设定/_口径.md（作者拍板）', await readSettingByKey(projectDir, '写作口径', 5000))
    add('### 核心设定（要点）', digestText(await readSettingByKey(projectDir, '核心设定'), 1200))
    add('### 世界观（要点）', digestText(await readSettingByKey(projectDir, '世界观'), 1500))
    add('### 立项（要点）', digestText(await readSettingByKey(projectDir, '立项'), 900))
    add('### 分卷大纲（要点）', digestText(await readSettingByKey(projectDir, '分卷大纲'), 1200))
    add('### 追踪/时间线（要点）', digestText(await readSettingByKey(projectDir, '时间线'), 1200))
    add('### 追踪/角色状态（要点）', digestText(await readSettingByKey(projectDir, '角色状态'), 1200))
    add('### 道具与伏笔（要点）', digestText(await readSettingByKey(projectDir, '道具与伏笔'), 800))
    if (parts.length === 0) return ''
    return ['## 这本书的设定（正文里已经发生的事优先级最高；其次是写作规则；设定之间冲突时以口径/核心设定为准）', ...parts].join('\n')
  }

  /**
   * 写作包第 ⑧ 节用：作者拍板的设定（口径整份 + 核心设定/世界观/追踪要点）。
   */
  const CANON_CORE_FILES = new Set([
    '立项.md', '_口径.md', '口径.md', '写作口径.md',
    '核心设定.md', '核心设定与钩子.md',
    '世界观.md', '世界观设定.md', '世界观设定集.md',
    '分卷大纲.md', '道具与增益台账.md', '道具与伏笔.md', '道具与台账.md', '道具与伏笔台账.md',
    '时间线.md', '角色状态.md', '写作规则.md', '_写作规则.md', '世界涌现.md', '世界涌现与角色扮演.md',
  ])

  /**
   * 「设定」目录里除了核心文件以外的其他 .md（例如角色外观参考、势力设定）
   * 也属于作者拍板的设定：全部进写作包，不能只活在目录里。
   */
  const extraSettingTexts = async (projectDir) => {
    const out = []
    let list = []
    try {
      list = await cx.listFiles(join(projectDir, '设定'), ['.md'])
    } catch {
      list = []
    }
    for (const f of list) {
      const rel = relative(projectDir, f.path).replace(/\\/gu, '/')
      if (CANON_CORE_FILES.has(f.name) || isLegacySpecFile(rel, f.name)) continue
      const text = (await readTextSafe(f.path)).trim()
      if (text === '') continue
      out.push({ name: f.name.replace(/\.md$/iu, ''), rel, text: charCount(text) > 3500 ? text.slice(0, 3500) + '\n…（后略）' : text })
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    return out
  }

  const canonForPack = async (projectDir) => {
    const parts = []
    const add = (title, text) => {
      if (text.trim() !== '') parts.push('《' + title + '》\n' + text.trim())
    }
    add('写作口径', await readSettingByKey(projectDir, '写作口径', 3200))
    add('立项', await readSettingByKey(projectDir, '立项', 5000))
    add('核心设定', digestText(await readSettingByKey(projectDir, '核心设定'), 1200))
    add('世界观', digestText(await readSettingByKey(projectDir, '世界观'), 900))
    add('分卷大纲', digestText(await readSettingByKey(projectDir, '分卷大纲'), 900))
    add('追踪·时间线', digestText(await readSettingByKey(projectDir, '时间线'), 1000))
    add('追踪·角色状态', digestText(await readSettingByKey(projectDir, '角色状态'), 1000))
    add('道具与伏笔', digestText(await readSettingByKey(projectDir, '道具与伏笔'), 700))
    for (const f of await extraSettingTexts(projectDir)) add('设定·' + f.name, f.text)
    return parts.join('\n\n')
  }

  /**
   * 开新章第一步：「让模型去书里找」。
   *
   * 作者点一下按钮，这里把书里跟这一章有关的东西全翻出来——大纲这一章的原样字段、
   * 前后各一章、设定（口径 + 世界观/立项要点）、人物卡（含人物关系）、
   * 台账里可能用到的道具、上一章发生了什么——拼成一份材料，让模型写成「本章设定」。
   *
   * 与 newchapterNextMoves 的分工：那边是「往后怎么走」（给三条走向），这边是
   * 「手上已经有什么」（只搬运、不规划）。所以这里明确禁止它编剧情：
   * 材料里没有的就不写，宁可少一条。
   */
  const SETUP_DRAFT_SYSTEM = [
    '你是这本书的责编。作者要开新章，你先把这一章「要干什么」整理成一份可以直接用的本章设定。',
    '',
    '规矩（违反就等于白写）：',
    '1. 只写材料里有的事实。材料里没写的，一律不编——宁可少写一条，也不要替作者定剧情。',
    '2. 材料冲突时按这个优先级：正文里已经发生的事 → 写作规则.md → 设定/_口径.md → 核心设定/世界观 → 人物卡（含人物关系） → 全书大纲/分卷大纲 → 前情总结。',
    '3. 「出场人物」只列材料里点得出的名字，写他这一章干什么；材料里没有的人名，一个都不许自己加。',
    '4. 「字数/视角/伏笔」这些要求，材料里有依据才写，没有就省掉那一项。',
    '5. 不要开场白、不要解释、不要代码围栏，直接从「# 」开始。',
    '',
    '输出格式（小标题一个字都别改）：',
    '',
    '# 第N章 本章设定',
    '',
    '> 一句话：这一章要干什么（40 字以内）。',
    '',
    '## 本章目标（必须发生）',
    '- 3—5 条，一条一件具体的事，按发生顺序。',
    '',
    '## 禁止发生',
    '- 1—3 条：这一章不许出现的人、崩掉的性格、提前揭的底。',
    '',
    '## 出场人物',
    '- 姓名（身份/关系）：这一章他干什么。',
    '',
    '## 本章要求',
    '- 字数：2500 字上下',
    '- （有依据才写：视角、落点、要回收的伏笔）',
  ].join('\n')

  const newchapterSetupDraft = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')

    const sources = []

    // ① 大纲：本章节点（原样），加上前后各一章（只给衔接，不许写进这一章）
    const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
    let nodes = []
    try {
      nodes = outlineText === '' ? [] : PLOT.parseOutline(outlineText).chapters
    } catch {
      nodes = []
    }
    const self = nodes.find((n) => Number(n.chapter) === chapter)
    const near = nodes.filter((n) => Number.isInteger(Number(n.chapter)) && Math.abs(Number(n.chapter) - chapter) === 1)
    const nodeLine = (n) =>
      '- 第' + String(n.chapter) + '章' + (n.title === '' ? '' : ' ' + n.title) + '：' +
      [n.goal, n.conflict, n.turn].filter((x) => typeof x === 'string' && x.trim() !== '').join(' / ')
    if (self !== undefined) sources.push('大纲·本章')
    if (near.length > 0) sources.push('大纲·前后章')

    // ② 设定：口径整份 + 世界观/立项要点（老规矩：这两样是硬事实）
    const settingDigest = await settingDigestFor(project.projectDir)
    if (settingDigest.trim() !== '') sources.push('设定')

    // ③ 人物卡：这一章可能出场的人（任务/大纲/前情里被点名的优先；卡里带人物关系）
    let people = []
    try {
      people = await W.readPeople(project.projectDir)
    } catch {
      people = []
    }
    let prevSummary = ''
    if (chapter > 1) prevSummary = await readTextSafe(summaryPathOf(project.projectDir, chapter - 1))
    const keyText = [self === undefined ? '' : self.raw, prevSummary].join(' ')
    // 只认「材料里点到名的人」：pickCast 会把高重要性角色一并补进来，放在这里反而会误导模型
    // 往「出场人物」里塞这一章根本不该出现的人（第 1 章会捞出一堆后文角色）。
    const named = people.filter((p) => p.name !== undefined && p.name !== '' && keyText.includes(p.name))
    const cast = named.length === 0 ? PACK.pickCast(people, keyText, chapter, 4) : named.slice(0, 10)
    const castLines = cast.map((p) => {
      const raw = p.raw === undefined || p.raw === null ? {} : p.raw
      const bits = []
      for (const k of ['定位', '性别', '性格', '种族', '职业', '身份', '剧情重要性', '状态']) {
        if (typeof raw[k] === 'string' && raw[k].trim() !== '') bits.push(k + '：' + raw[k].trim())
      }
      const rel = raw['人物关系'] !== null && typeof raw['人物关系'] === 'object' && !Array.isArray(raw['人物关系'])
        ? Object.keys(raw['人物关系']).slice(0, 8).join('、')
        : ''
      const note = typeof raw['备注'] === 'string' ? raw['备注'].trim().slice(0, 140) : ''
      return '- ' + p.name + '｜' + bits.join('；') + (rel === '' ? '' : '｜和谁有关：' + rel) + (note === '' ? '' : '｜' + note)
    })
    if (castLines.length > 0) sources.push('人物卡 ' + String(castLines.length) + ' 张')

    // ⑤ 台账：这一章可能用到的道具
    let ledgerItems = []
    let ledgerFile = ''
    try {
      const ledger = await readLedger(project.projectDir)
      ledgerItems = Array.isArray(ledger.items) ? ledger.items : []
      ledgerFile = typeof ledger.path === 'string' ? ledger.path : ''
    } catch {
      ledgerItems = []
      ledgerFile = ''
    }
    const ledgerLines = PACK.pickLedger(ledgerItems, keyText, chapter, 8).map((i) => {
      const bits = []
      if (typeof i.status === 'string' && i.status !== '') bits.push('状态：' + i.status)
      if (typeof i.firstSeen === 'string' && i.firstSeen !== '') bits.push('首现：' + i.firstSeen)
      if (typeof i.effect === 'string' && i.effect !== '') bits.push('用途：' + i.effect.slice(0, 60))
      return '- ' + String(i.name) + (bits.length === 0 ? '' : '（' + bits.join('；') + '）')
    })
    // 台账表头五花八门（「物件」「信物」「钩子」都不在解析器的列名清单里），
    // 解析不出条目时退回按行找：只留提到这一章的那些行，够模型知道"这一章有哪些东西要管"。
    if (ledgerLines.length === 0) {
      const raw = ledgerFile === '' ? '' : await readTextSafe(ledgerFile)
      const want = new RegExp('第\\s*' + String(chapter) + '\\s*章')
      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim()
        if (t.startsWith('|') === false || /^\|[\s|:\-]+\|?$/u.test(t)) continue
        if (want.test(t) === false) continue
        ledgerLines.push('- ' + t.replace(/^\|/u, '').replace(/\|$/u, '').replace(/\s*\|\s*/gu, '｜').trim())
        if (ledgerLines.length >= 8) break
      }
    }
    if (ledgerLines.length > 0) sources.push('台账 ' + String(ledgerLines.length) + ' 条')

    // ⑥ 前情
    if (prevSummary.trim() !== '') sources.push('前情（第' + String(chapter - 1) + '章总结）')

    if (sources.length === 0) {
      throw new Error('这本书里还没有可翻的材料：先写大纲、设定，或者直接手写这一章的设定')
    }

    const draftingRules = await writingRulesBlock(project.projectDir)
    const worldRules = await worldEmergenceBlock(project.projectDir)
    const material = [
      '这本书要写第' + String(chapter) + '章。下面是书里现有的材料，请按格式整理成这一章的「本章设定」。',
      '',
      '## 大纲里这一章的原样字段',
      self === undefined ? '（大纲里没有第' + String(chapter) + '章）' : String(self.raw || '').trim() === '' ? nodeLine(self) : String(self.raw).trim(),
      '',
      '## 前后各一章（只用来衔接，不要写进这一章）',
      near.length === 0 ? '（没有相邻章节）' : near.sort((a, b) => a.chapter - b.chapter).map(nodeLine).join('\n'),
      '',
      '## 设定（作者拍板，改动一律算错）',
      settingDigest.trim() === '' ? '（这本书还没有设定文件）' : settingDigest.trim(),
      '',
      '## 人物卡（材料里点到的人；没点到的不用列）',
      castLines.length === 0 ? '（没有人物卡）' : castLines.join('\n'),
      '',
      '## 台账里可能用到的道具',
      ledgerLines.length === 0 ? '（没有相关道具）' : ledgerLines.join('\n'),
      '',
      '## 上一章发生了什么',
      prevSummary.trim() === '' ? '（没有上一章总结，别自己编前情）' : prevSummary.trim().slice(0, 2500),
      '',
      '按格式写第' + String(chapter) + '章的「本章设定」。',
      ...(draftingRules === '' ? [] : ['', draftingRules]),
      ...(worldRules === '' ? [] : ['', worldRules]),
    ].join('\n')

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, { system: SETUP_DRAFT_SYSTEM, user: material, maxTokens: 1800, timeoutMs: 120000 })

    // 只去掉模型偶尔包上的代码围栏；这里不是剧情总结，别套 cleanSummaryOutput
    // （它的签名是 (chapter, raw)，单参数调用会把整段吃掉，症状就是"模型没有给出可用内容"）。
    const text = String(answer.text || '')
      .replace(/^\s*```[a-zA-Z]*\s*/u, '')
      .replace(/```\s*$/u, '')
      .trim()

    // 原始输出先留档再判空：模型没吐正文时，作者和我都能看到它到底想了什么
    const rawPath = join(cx.stateDirOf(project.projectDir), '开新章原始输出', `第${chapter}章-本章设定.md`)
    await mkdir(dirname(rawPath), { recursive: true })
    await writeFile(
      rawPath,
      ['# 第' + String(chapter) + '章 本章设定 · 原始输出', '', '> 模型：' + route.provider + '/' + route.model + ' · 结束原因：' + answer.finish + ' · 材料来源：' + sources.join(' + ') + ' · 材料 ' + String(charCount(material)) + ' 字', '', text === '' ? '（模型没有输出正文）' : text, ''].join('\n'),
      'utf8',
    )
    if (text === '') {
      const why = finishReason(answer.finish, text)
      throw new Error('模型这次没给出正文' + (why === '' ? '' : '（' + why + '）') + '，原始输出见：' + rawPath)
    }

    const merged = /^#\s/u.test(text) ? text : '# 第' + String(chapter) + '章 本章设定\n\n' + text
    const withTail = /##\s*本章要求/u.test(merged) ? merged : merged + '\n\n## 本章要求\n- 字数：2500 字上下\n'
    const setupText = withTail.endsWith('\n') ? withTail : withTail + '\n'

    // 直接落盘：开章体检与写作包读的都是这个文件（不是输入框），不写下去界面还会说"本章设定是空的"
    const setupPath = setupPathOf(project.projectDir, chapter)
    await mkdir(dirname(setupPath), { recursive: true })
    await writeFile(setupPath, setupText, 'utf8')

    return {
      ok: true,
      chapter,
      text: setupText,
      model: route.provider + '/' + route.model,
      sources,
      materialChars: charCount(material),
      notice: '已翻过：' + sources.join(' + ') + '（材料 ' + String(charCount(material)) + ' 字，来自 ' + route.provider + '/' + route.model + '）· 已写入本章设定',
    }
  }

  const newchapterNextMoves = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')

    const pi = await plotInputs(project)
    const target = chapter
    const nodeOf = (n) => [n.goal, n.conflict, n.turn].filter((x) => typeof x === 'string' && x.trim() !== '').map((x) => String(x).trim()).join(' / ')
    const upNext = pi.outline
      .filter((n) => {
        const c = Number(n.chapter)
        return Number.isInteger(c) && c >= target && c <= target + 2
      })
      .map((n) => '- 第' + String(n.chapter) + '章大纲：' + (nodeOf(n) || '（大纲里没写这三项）'))
    let debts = []
    try {
      debts = PLOT.foreshadowDebts({ outline: pi.outline, chapters: pi.chapters, summaries: pi.summaries })
    } catch {
      debts = []
    }
    const owed = debts
      .filter((d) => d.paidChapter === null)
      .sort((a, b) => b.openChapters - a.openChapters)
      .slice(0, 8)
      .map((d) => '- 「' + String(d.name) + '」第' + String(d.plantedChapter) + '章埋下，已经 ' + String(d.openChapters) + ' 章没收')
    let prevSummary = ''
    let prevText = ''
    if (target > 1) {
      prevSummary = await readTextSafe(summaryPathOf(project.projectDir, target - 1))
      const detail = await W.readChapter(project.projectDir, target - 1)
      if (detail.found) prevText = String(detail.text || '').slice(-1200)
    }
    const setupText = typeof body.setupText === 'string' ? body.setupText : await readTextSafe(setupPathOf(project.projectDir, target))

    // 写作包的全文：大纲、前文、剧情总结、人物卡、设定、指令都在里面，
    // 比手工拼的几段全得多。给模型走向建议时以它为底，不然容易写出和设定打架的东西。
    // 包太大（作者调大过字号或章节很长）就退回到手工摘要那一套。
    let packText = ''
    let packInfo = null
    let packChars = 0
    try {
      const built = await packFor(project, target, setupText)
      packChars = built.pack.chars === undefined ? 0 : built.pack.chars
      packInfo = built.info === undefined ? null : built.info
      if (packChars <= 26000) packText = built.pack.text
    } catch {
      packText = ''
    }
    // 写作包里没有世界观/口径这类「设定正文」，但走向建议最容易被设定打脸（名字、兽族、身份、
    // 不能发生的事），所以这里单独补一份精简设定：口径总表 + 世界观要点，只取标题与条目标签，
    // 不整篇塞进去（世界观 19KB，全塞会挤掉大纲和前情）。
    const settingDigest = await settingDigestFor(project.projectDir)
    const moveRules = await RULES.readRules(project.projectDir)
    const moveRuleBlock = RULES.rulesBlock(moveRules.items)
    const writingRuleBlock = await writingRulesBlock(project.projectDir)
    const worldRuleBlock = await worldEmergenceBlock(project.projectDir)

    const userText = packText !== ''
      ? [
          '这本书现在要写第' + String(target) + '章。',
          '',
          settingDigest === '' ? '' : settingDigest,
          '',
          '## 写作包（作者这一章要用的全部材料：大纲窗口、前文片段、剧情总结、人物卡、欠账）',
          packText,
          '',
          moveRuleBlock === '' ? '' : moveRuleBlock,
          '',
          writingRuleBlock === '' ? '' : writingRuleBlock,
          '',
          worldRuleBlock === '' ? '' : worldRuleBlock,
          '',
          '按格式给三条走向。',
        ].filter((x) => x !== '').join('\n')
      : [
          '这本书现在要写第' + String(target) + '章。',
      '',
      settingDigest === '' ? '' : settingDigest,
      '',
      '## 上一章（第' + String(target - 1) + '章）的剧情总结',
      prevSummary === '' ? '（没有）' : prevSummary,
      '',
      '## 上一章结尾原文',
      prevText === '' ? '（没有）' : prevText,
      '',
      '## 作者给这一章写的设定',
      typeof setupText === 'string' && setupText.trim() !== '' ? setupText : '（还没写）',
      '',
      '## 大纲里接下来几章的计划',
      upNext.length === 0 ? '（大纲没有后面几章）' : upNext.join('\n'),
      '',
      '## 还没收的欠账（旧的在上面）',
      owed.length === 0 ? '（没有）' : owed.join('\n'),
      '',
      moveRuleBlock === '' ? '' : moveRuleBlock,
      '',
      writingRuleBlock === '' ? '' : writingRuleBlock,
      '',
      worldRuleBlock === '' ? '' : worldRuleBlock,
      '',
      '按格式给三条走向。',
        ].filter((x) => x !== '').join('\n')

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, { system: NEXT_MOVES_SYSTEM, user: userText, maxTokens: 1200, timeoutMs: 120000 })
    const rawPath = join(cx.stateDirOf(project.projectDir), '开新章原始输出', `第${target}章-走向.md`)
    await mkdir(dirname(rawPath), { recursive: true })
    await writeFile(
      rawPath,
      ['# 第' + String(target) + '章 走向 · 原始输出', '', '> 模型：' + route.provider + '/' + route.model + ' · 结束原因：' + answer.finish, '', answer.text === '' ? '（模型没有输出正文）' : answer.text, ''].join('\n'),
      'utf8',
    )

    const moves = []
    for (const line of String(answer.text || '').split('\n')) {
      const m = /^\s*[-*]?\s*\**([ABC])\**\s*[｜|]\s*(.+)$/u.exec(line)
      if (m === null) continue
      const rest = m[2].split(/[｜|]/)
      const name = String(rest[0] || '').replace(/\*\*/g, '').trim()
      const detail = rest.slice(1).join('｜').replace(/\*\*/g, '').trim()
      if (name === '' || detail === '') continue
      moves.push({ letter: m[1], name, detail })
      if (moves.length >= 3) break
    }
    if (moves.length === 0) throw new Error('没解析出走向（' + (finishReason(answer.finish, answer.text) || '格式没对上') + '）：原话见 ' + rawPath)
    return {
      ok: true,
      chapter,
      moves,
      model: route.provider + '/' + route.model,
      rawPath,
      // 取材说明：作者看得见模型到底读了什么，才能判断这三条靠不靠得住
      source: packText === ''
        ? { pack: false, chars: 0, note: '写作包太大或装配失败，这次只喂了上一章总结、结尾原文、接下来两章大纲和欠账。' }
        : { pack: true, chars: packChars, note: '读了完整写作包（' + String(packChars) + ' 字）：大纲窗口、前文片段、剧情总结、人物卡、设定、欠账。' },
    }
  }

  const newchapterDraft = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const direction = body.direction
    if (direction === null || typeof direction !== 'object' || typeof direction.detail !== 'string') {
      throw new Error('要指定这一篇的写法方向')
    }
    const index = Number.isInteger(body.index) ? body.index : 0

    // 世界涌现硬规矩：开写前必须已经跑过「每个出场角色一个子智能体」的预演；
    // 没跑过/设定变了就这里自动跑；没有可扮演角色直接拦住，不能再静默跳过。
    const worldReady = await ensureWorldPlayForDraft(project, chapter, typeof body.setupText === 'string' ? body.setupText : undefined)

    const { pack } = await packFor(project, chapter)
    const prompt = DRAFT.buildDraftPrompt({
      pack: pack.text,
      direction,
      others: Array.isArray(body.others) ? body.others : [],
      chapter,
      extra: typeof body.extra === 'string' ? body.extra : '',
      tail: false,
    })
    // 指令是硬约束：放在提示词最末尾（紧挨「请写出…」），优先级高于写作包
    const rules = await RULES.readRules(project.projectDir)
    const block = RULES.rulesBlock(rules.items)
    const writingRules = await writingRulesBlock(project.projectDir)
    const worldRules = await worldEmergenceBlock(project.projectDir)
    const worldPlay = worldReady.play
    const worldPlayBlock = worldPlay.trim() === ''
      ? ''
      : [
          '【世界涌现 · 本章角色预演（人物素材，不是正文底稿；禁止照抄）】',
          worldPlay.trim(),
          '',
          '使用规则（预演只是素材，优先级低于写作规则）：',
          '1. 只吸收人物在那一刻会怎么反应、会说什么话的性格逻辑；正文由主笔重新剪辑、重排成自然小说，不按预演顺序抄一遍。',
          '2. 禁止照抄预演的开头句/第一段/动作链；禁止照抄“今天本来在忙……最在意……”这类背景独白，也禁止把“动作说明 + 台词”的剧本格式直接搬进正文。',
          '3. 预演内容若有时点不对、逻辑不对、用词/性别不对或像机器模板的地方，一律不采用；以写作规则和作者拍板设定为准。',
          '4. 每个角色只能按人物卡和本章时点说话，不能 OOC；写完系统会逐角色校验，未通过不能合稿。',
        ].join('\n')
    const draftFinal = [
      '【最后提醒（按优先级检查）】',
      DRAFT_QUALITY_CARD,
      '- 先遵守作者本轮额外要求、上述底线卡、写作规则和作者拍板设定；规则全文与此卡冲突时，以底线卡和作者本轮要求为准。世界涌现预演只是人物素材，不是正文底稿。',
      '- 开篇直接进入动作、对话、声音、异常或冲突；禁止流程化小动作模板，禁止照抄预演开头。',
      `请写出第${chapter}章这一篇的完整正文。`,
    ].join('\n')
    // 写作规则放到预演之后、最后提醒之前：模型最容易受末尾材料影响，不能让预演压倒规则。
    const userText = [prompt.text, block, worldRules, worldPlayBlock, writingRules, draftFinal].filter((x) => x !== '').join('\n')
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: DRAFT.draftSystemPrompt(),
      user: userText,
      maxTokens: 6000,
      timeoutMs: 300000,
    })
    const cleaned = DRAFT.cleanDraftText(answer.text)
    if (cleaned.trim() === '') {
      throw new Error('这一篇没写出正文（' + (finishReason(answer.finish, answer.text) || '模型空输出') + '）')
    }

    const dir = draftChapterDir(project.projectDir, chapter)
    await mkdir(dir, { recursive: true })
    const fileName = DRAFT.candidateFileName({ chapter, index, name: direction.name })
    const target = join(dir, fileName)
    const recordDir = join(cx.stateDirOf(project.projectDir), '候选稿审校', '第' + String(chapter) + '章')
    const recordPath = join(recordDir, fileName.replace(/\.txt$/u, '.json'))
    const writeRecord = async (payload) => {
      try {
        await mkdir(recordDir, { recursive: true })
        await writeFile(recordPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
      } catch {
        // 审校记录只用于排查，写不了不影响候选稿本身
      }
    }

    // 发布前必须过两道门：① 审校底线卡 → 修订 → 复检；② 逐角色一致性校验（有硬伤自动修订一次）。
    // 未通过就不写进候选列表，避免作者先读到一堆不能看的半成品。
    let quality
    try {
      quality = await runQualityGate(llm, route, chapter, cleaned, pack.text)
    } catch (e) {
      await writeRecord({
        chapter,
        candidate: fileName,
        createdAt: new Date().toISOString(),
        model: route.provider + '/' + route.model,
        stage: 'quality-gate',
        error: e instanceof Error ? e.message : String(e),
        quality: e !== null && typeof e === 'object' && e.quality ? e.quality : null,
        rawText: cleaned,
      })
      throw e
    }
    const roleGate = await auditAndRepairDraft(project, chapter, quality.text, worldReady.meta)
    const finalText = roleGate.text
    roleGate.audit.reviewMode = 'pre-publish'
    await writeRecord({
      chapter,
      candidate: fileName,
      createdAt: new Date().toISOString(),
      model: route.provider + '/' + route.model,
      stage: roleGate.audit.passed === true ? 'passed' : 'role-audit',
      quality: quality.summary,
      roleAudit: roleGate.audit,
      rawText: cleaned,
      finalText,
    })
    if (roleGate.audit.passed !== true) {
      const detail = []
      for (const r of Array.isArray(roleGate.audit.roles) ? roleGate.audit.roles : []) {
        for (const v of Array.isArray(r.violations) ? r.violations : []) {
          if (v.severity === 'high') detail.push(String(r.name || '角色') + '：' + String(v.rule || v.why || '高严重度违规'))
        }
      }
      throw new Error('自动角色校验修订后仍未通过，未写入候选稿：' + (detail.slice(0, 2).join('；') || '存在 high 违规'))
    }
    await writeFile(target, finalText, 'utf8')
    const roleAuditOnDisk = {
      chapter,
      candidate: fileName,
      createdAt: new Date().toISOString(),
      draftHash: sha256Hex(finalText),
      ...roleGate.audit,
    }
    const worldAuditPath = worldAuditPathOf(project.projectDir, chapter, fileName)
    await mkdir(dirname(worldAuditPath), { recursive: true })
    await writeFile(worldAuditPath, JSON.stringify(roleAuditOnDisk, null, 2) + '\n', 'utf8')

    return {
      ok: true,
      chapter,
      index,
      name: fileName,
      path: target,
      chars: charCount(finalText),
      auditDeferred: false,
      audit: roleGate.audit,
      quality: {
        passed: quality.audit.passed === true,
        revisions: quality.revisions,
        rounds: quality.rounds.length,
        high: quality.audit.high,
        medium: quality.audit.medium,
        issues: quality.audit.issues,
      },
      auditRecord: recordPath,
      model: route.provider + '/' + route.model,
    }
  }

  /** 从「## 出场人物」里按行取名字；没有这一节就返回空数组。 */
  const castNamesFromSetup = (setupText) => {
    const out = []
    const lines = String(setupText == null ? '' : setupText).replace(/\r\n?/gu, '\n').split('\n')
    let on = false
    for (const raw of lines) {
      const line = raw.trim()
      if (/^#{1,6}\s*出场人物/u.test(line)) {
        on = true
        continue
      }
      if (on && /^#{1,6}\s/u.test(line)) break
      if (!on) continue
      const m = /^[-*]\s*(.+)$/u.exec(line)
      if (m === null) continue
      const head = m[1].split(/[（(：:]/u)[0].trim()
      for (const piece of head.split(/[、，,]/u)) {
        const name = piece.trim()
        if (name === '' || name.length > 20) continue
        if (['无', '暂无', '主角', '配角', '反派', '出场人物', '众人', '大家', '所有人', '几个人', '一群人'].includes(name)) continue
        if (!out.includes(name)) out.push(name)
      }
    }
    return out
  }

  /** 人物卡压成一段给角色子智能体看的文字。 */
  const roleCardText = (p) => {
    const raw = p !== null && p !== undefined && p.raw !== null && typeof p.raw === 'object' ? p.raw : {}
    const lines = []
    const seen = new Set()
    const keys = ['姓名', '定位', '性别', '年龄', '种族', '身份', '职业', '性格', '外貌', '目标', '深层欲望', '核心恐惧', '底线', '人物关系', '背景', '状态', '备注']
    const addField = (k, v) => {
      if (v === undefined || v === null || v === '') return
      if (seen.has(k)) return
      seen.add(k)
      if (typeof v === 'string' || typeof v === 'number') {
        const t = String(v).trim()
        if (t !== '') lines.push(k + '：' + t)
      } else if (typeof v === 'object') {
        lines.push(k + '：' + JSON.stringify(v))
      }
    }
    for (const k of keys) addField(k, raw[k])
    for (const [k, v] of Object.entries(raw)) {
      if (k === '立绘' || k === '头像') continue
      addField(k, v)
    }
    if (lines.length === 0) {
      const fallback = [p.identity, p.importance, p.status].filter((x) => typeof x === 'string' && x.trim() !== '').join('；')
      if (fallback !== '') lines.push(fallback)
      if (typeof p.name === 'string' && p.name.trim() !== '') lines.push('姓名：' + p.name.trim())
      if (lines.length === 0) lines.push('（人物卡未建：按本章设定里的身份和关系来演，别自己编新设定。）')
    }
    return clip(lines.join('\n'), 1600)
  }

  /** 给角色看场景时去掉作者的技术性要求，只留发生了什么。 */
  const stripSetupForRole = (setupText) => {
    const raw = String(setupText == null ? '' : setupText).replace(/\r\n?/gu, '\n')
    const parts = raw.split(/\n(?=##\s)/u)
    const kept = parts.filter((sec) => !/^##\s*(本章目标|禁止发生|本章要求)/u.test(sec.trim()))
    const text = kept.join('\n').trim()
    return text === '' ? raw.trim() : text
  }

  /**
   * 世界涌现 · 角色预演：给每个要出场的角色跑独立的一次扮演，
   * 后面的角色会看到前面的角色已经说的话/做的事，形成一场有来有往的对话。
   * 结果落到 .dsh-novel-studio/世界涌现/第N章 角色预演.md，写候选稿时自动带入。
   */
  /** 角色预演提示词版本：提示词有实质修正时 +1，旧的预演会在下次写稿前自动重跑。 */
  const WORLD_PLAY_PROMPT_VERSION = 2
  const newchapterWorldPlay = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const rawSetup = typeof body.setupText === 'string' ? body.setupText : await readTextSafe(setupPathOf(project.projectDir, chapter))
    if (typeof body.setupText === 'string' && body.setupText.trim() !== '') {
      const setupPath = setupPathOf(project.projectDir, chapter)
      await mkdir(dirname(setupPath), { recursive: true })
      await writeFile(setupPath, body.setupText, 'utf8')
    }
    const setupText = rawSetup.trim() === '' ? SETUP_TEMPLATE(chapter) : rawSetup

    let people = []
    try {
      people = enrichPeople(await W.readPeople(project.projectDir))
    } catch {
      people = []
    }

    const roles = []
    const pushRole = (p) => {
      if (p === null || p === undefined) return
      const name = String(p.name == null ? '' : p.name).trim()
      if (name === '' || roles.some((x) => x.name === name)) return
      roles.push({
        name,
        identity: typeof p.identity === 'string' ? p.identity : '',
        importance: typeof p.importance === 'string' ? p.importance : '',
        card: roleCardText(p),
      })
    }

    const byName = new Map()
    for (const p of people) {
      const names = Array.isArray(p.allNames) && p.allNames.length > 0 ? p.allNames : [p.name]
      for (const n of names) {
        if (typeof n === 'string' && n !== '' && !byName.has(n)) byName.set(n, p)
      }
    }
    for (const nm of castNamesFromSetup(setupText)) {
      if (byName.has(nm)) pushRole(byName.get(nm))
      else pushRole({ name: nm, identity: '', importance: '', raw: {}, allNames: [nm] })
    }

    if (roles.length === 0) {
      const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
      let nodes = []
      try {
        nodes = outlineText === '' ? [] : PIPE.parseOutlineNodes(outlineText)
      } catch {
        nodes = []
      }
      const node = nodes.find((n) => Number(n.chapter) === chapter)
      const nodeText = node === undefined ? '' : [node.goal, node.conflict, node.turn].filter((x) => typeof x === 'string' && x.trim() !== '').join(' ')
      const scan = [setupText, nodeText].join('\n')
      for (const p of people) {
        const names = Array.isArray(p.allNames) && p.allNames.length > 0 ? p.allNames : [p.name]
        if (names.some((n) => String(n).length >= 2 && scan.includes(String(n)))) pushRole(p)
      }
      if (roles.length === 0) {
        for (const p of PACK.pickCast(people, scan, chapter, 4)) pushRole(p)
      }
    }

    if (roles.length === 0) {
      const mp = worldPlayMetaPathOf(project.projectDir, chapter)
      await mkdir(dirname(mp), { recursive: true })
      await writeFile(
        mp,
        JSON.stringify({ chapter, createdAt: new Date().toISOString(), setupHash: sha256Hex(setupText), cast: [], agents: [], skipped: true }, null, 2) + '\n',
        'utf8',
      )
      return {
        ok: true,
        chapter,
        roles: [],
        skipped: true,
        notice: '这一章还没有列出可扮演的角色：先在人物卡或本章设定里写清出场人物。',
      }
    }

    // 让配角先动、主角后动：世界不是从主角开始转的。
    const isLead = (r) => /主角|男主|女主/.test(String(r.importance) + ' ' + String(r.identity))
    roles.sort((a, b) => Number(isLead(a)) - Number(isLead(b)))
    const cast = roles.slice(0, 8)

    const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
    let nodes = []
    try {
      nodes = outlineText === '' ? [] : PIPE.parseOutlineNodes(outlineText)
    } catch {
      nodes = []
    }
    const node = nodes.find((n) => Number(n.chapter) === chapter)
    const nodeLine = node === undefined
      ? ''
      : [node.goal, node.conflict, node.turn].filter((x) => typeof x === 'string' && x.trim() !== '').join(' / ')
    const prevSummary = chapter > 1 ? await readTextSafe(summaryPathOf(project.projectDir, chapter - 1)) : ''
    let prevTail = ''
    if (chapter > 1) {
      const prevDetail = await W.readChapter(project.projectDir, chapter - 1)
      if (prevDetail !== null && prevDetail !== undefined && prevDetail.found) prevTail = String(prevDetail.text || '').slice(-1200)
    }
    const scene = stripSetupForRole(setupText)
    const othersLine = cast.map((r) => '- ' + r.name + (r.identity === '' ? '' : '（' + r.identity + '）')).join('\n')
    const { llm, route } = modelRoute()
    const castNameList = cast.map((r) => r.name)

    // 按章绑定：只给「这一章会出现的角色」临时绑定角色子智能体。
    // 先由调度子智能体排出分场戏份（失败则退回一场包含所有人），再按场次轮流扮演；
    // 某个角色演完自己最后一场（后面没有他的戏份）就标记 ended / 释放，再轮到其他人。
    let scenes
    let schedulerError = ''
    try {
      const planAnswer = await callModel(llm, route, {
        system: CAST_PLAN_SYSTEM,
        user: buildCastPlanInput({ chapter, setup: scene, nodeLine, cast: cast.map((r) => ({ name: r.name, identity: r.identity || '' })), prevSummary }),
        maxTokens: 900,
        timeoutMs: 120000,
        reasoningEffort: 'off',
      })
      scenes = parseCastPlan(planAnswer.text, castNameList)
    } catch (e) {
      schedulerError = e instanceof Error ? e.message : String(e)
      scenes = parseCastPlan('', castNameList)
    }
    const lifecycles = buildRoleLifecycles(scenes, castNameList)
    const lcByName = new Map(lifecycles.map((l) => [l.name, l]))

    // 角色智能体定义（人物卡快照）；每章是临时绑定，不养长期实体
    const agentsDir = roleAgentsDirOf(project.projectDir)
    await mkdir(agentsDir, { recursive: true })
    const agentMeta = []
    for (const role of cast) {
      const safe = String(role.name).replace(/[\\/:*?"<>|]/gu, '_').slice(0, 40)
      const cardHash = sha256Hex(role.card).slice(0, 16)
      const agent = {
        name: role.name,
        card: role.card,
        cardHash,
        identity: role.identity || '',
        hardRules: ['每章只给本章出场角色临时绑定角色智能体', '严格按人物卡，不能 OOC', '只按自己的视角说/做，不替别的角色说话', '只知道自己知道的事', '没有后续戏份即结束/释放，再轮到其他角色', '行动最终要能沿关系链回到主角/主线'],
        updatedAt: new Date().toISOString(),
      }
      await writeFile(join(agentsDir, safe + '.json'), JSON.stringify(agent, null, 2) + '\n', 'utf8')
      agentMeta.push({ name: role.name, card: role.card, cardHash, file: '世界涌现/角色智能体/' + safe + '.json', safe })
    }
    const bindings = cast.map((role) => {
      const lc = lcByName.get(role.name)
      return {
        name: role.name,
        boundChapter: chapter,
        status: 'waiting',
        scenes: lc === undefined ? [] : lc.scenes.map((i) => i + 1),
        lastScene: lc === undefined ? -1 : lc.lastScene + 1,
        endedAtScene: null,
        endedAt: '',
        agentFile: '世界涌现/角色智能体/' + (agentMeta.find((a) => a.name === role.name) || { safe: '' }).safe + '.json',
      }
    })
    const bindingPath = join(cx.stateDirOf(project.projectDir), '世界涌现', '角色绑定', `第${chapter}章 角色绑定.json`)
    const writeBindings = async () => {
      await mkdir(dirname(bindingPath), { recursive: true })
      await writeFile(
        bindingPath,
        JSON.stringify(
          {
            chapter,
            boundAt: new Date().toISOString(),
            policy: '按章临时绑定：只绑定本章出场角色；演完自己最后一场（无后续戏份）即结束/释放，再轮到其他角色；下一章重新绑定',
            bindings,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
    }
    await writeBindings()

    const transcript = []
    const sceneLog = []
    for (let si = 0; si < scenes.length; si += 1) {
      const sc = scenes[si]
      transcript.push('## 场景 ' + String(si + 1) + '：' + sc.title + (sc.beat === '' ? '' : '\n（' + sc.beat + '）'))
      sceneLog.push({ index: si + 1, title: sc.title, beat: sc.beat, present: sc.present, turns: [] })
      for (const nm of sc.present) {
        const role = cast.find((r) => r.name === nm)
        if (role === undefined) continue
        const binding = bindings.find((b) => b.name === nm)
        if (binding) {
          binding.status = 'playing'
          await writeBindings()
        }
        const lcNow = lcByName.get(nm)
        const lastTurn = lcNow === undefined || lcNow.lastScene === si
        const prior = transcript.join('\n\n')
        const presentLine = sc.present
          .filter((x) => x !== nm)
          .map((x) => '- ' + x + (cast.find((r) => r.name === x)?.identity ? '（' + cast.find((r) => r.name === x).identity + '）' : ''))
          .join('\n')
        const system = [
          `你是小说《${project.name}》里的角色「${role.name}」的独立子智能体（角色智能体）。`,
          '你是这一章临时绑定给这个角色的，不是作者，也不是旁白。你就是这个人，只能以他的身份说话、行动和思考。',
          '严格按人物卡来：性别、年龄、职业、性格、说话方式、人物关系、当前处境和已知信息，不能 OOC。',
          '你只知道自己知道的事；不要写别人的台词，不要替作者总结主题，不要直接念出作者的剧情安排。',
          '你有自己的日子、目标和难处。你的行动可以直接影响主线，也可以先影响你身边的人，再由他们间接影响主线；不要为了出场硬凑和主角的关系，也不要另起一条跟这个人物网无关的线。',
          '',
          '【世界涌现 · 角色扮演硬规矩（精简）】',
          '1. 只以本角色身份说话行动；不是作者，不是旁白。',
          '2. 严格按人物卡：性别、年龄、职业、性格、说话方式、人物关系、当前处境、已知信息，不 OOC。',
          '3. 只知道自己知道的事；不替别人说话，不替作者总结主题或念剧情安排。',
          '4. 有自己的日子、目标和难处；行动可推进主线，或先影响身边人；不硬凑和主角的关系，不另起无关支线。',
          '5. 只演当前这一场；按提示判断是待命还是你的最后一场（最后一场后这个角色子智能体结束/释放）。',
          '6. 本章时点优先：只使用此时已经成立的信息、能力、身体特征和人际关系。人物卡里属于后文的经历、能力、关系只能当背景，不能提前知道或演出来；如果人物在本章才觉醒/获得某能力，觉醒之前不得出现相关身体特征（例如兽耳、尾巴、兽形），也不得提前用出能力。',
          '7. 人物卡没写性别时不要靠名字猜代词；能确认性别才用“他/她”，不能确认就多用名字，不要一会儿“他”一会儿“她”。',
        ].join('\n')
        const user = [
          '【角色卡】\n' + role.card,
          '【当前场景（第' + String(si + 1) + '场 / 共' + String(scenes.length) + '场）】\n' + sc.title + (sc.beat === '' ? '' : '\n这一场的事：' + sc.beat),
          '【本章整体设定（节选，只作背景，不一定是此刻）】\n' + clip(scene, 1200),
          '【这一场也在场的人】\n' + (presentLine === '' ? '（只有你）' : presentLine),
          prevSummary.trim() === '' ? '' : '【上一章发生了什么】\n' + clip(prevSummary.trim(), 1200),
          prevTail === '' ? '' : '【上一章结尾】\n' + prevTail,
          nodeLine === '' ? '' : '【本章大致走向（只作处境参考，不要直接说出来）】\n' + nodeLine,
          prior === '' ? '' : '【在你之前，场上其他人已经这样说了/做了】\n' + prior,
          [
            `现在轮到你。请以「${role.name}」的身份，写出你在这一场此刻的反应。`,
            '只写这一场。写成自然的第一人称短段（1—2 段，约 60—180 字）：动作、台词、必要的心声连在一起，不要用“动作说明 + 台词”的剧本格式。',
            '直接从当下的一句台词、一个动作或一个身体反应开始；不要每场都用“今天本来在忙什么/最在意什么”“今天下班路上……”来开场，也不要复述背景。',
            '只写你自己的动作、神态和台词；不替别人说话，不替作者推进下一场，不解释为什么这么写。',
            '只使用本章此刻已经成立的信息、能力和身体状态：此刻还没有觉醒/获得的能力、身体特征（如兽耳、尾、兽形）和后面才知道的事，一个字都不能提前出现。',
            lastTurn ? '这是你在本章的最后一场戏（后面没有你的戏份了）；演完这一场，你的角色子智能体就结束/释放。' : '演完这一场先待命；后面还有你的戏份。',
          ].join('\n'),
        ]
          .filter((x) => x !== '')
          .join('\n\n')
        const answer = await callModel(llm, route, { system, user, maxTokens: 500, timeoutMs: 120000 })
        const text = String(answer.text || '').trim()
        if (text === '') {
          const why = finishReason(answer.finish, text)
          throw new Error('角色「' + role.name + '」没有给出预演内容' + (why === '' ? '' : '（' + why + '）'))
        }
        transcript.push('### ' + role.name + '\n' + text)
        sceneLog[si].turns.push(role.name)
        if (binding) {
          if (lastTurn) {
            binding.status = 'ended'
            binding.endedAtScene = si + 1
            binding.endedAt = new Date().toISOString()
          } else {
            binding.status = 'idle'
            binding.nextScenes = lcNow.scenes.filter((x) => x > si).map((x) => x + 1)
          }
          await writeBindings()
        }
      }
    }

    const lifecycleLine = lifecycles
      .map((l) => l.name + '：第' + l.scenes.map((i) => i + 1).join('、') + '场' + (l.lastScene >= 0 ? '，第' + String(l.lastScene + 1) + '场后结束' : ''))
      .join('；')
    const header = [
      `# 第${chapter}章 世界涌现 · 角色预演`,
      '',
      '> 按章临时绑定：只绑定本章会出现的角色；按分场戏份轮流扮演，演完自己最后一场（没有后续戏份）即结束/释放，再轮到其他角色。',
      `> 本章绑定角色：${castNameList.join('、')}`,
      `> 戏份：${lifecycleLine}`,
      `> 分场：${scenes.map((s, i) => '第' + String(i + 1) + '场「' + s.title + '」(' + s.present.join('、') + ')').join(' → ')}`,
      `> 模型：${route.provider}/${route.model} · 生成时间：${new Date().toISOString()}`,
      '',
    ].join('\n')
    const text = header + '\n' + transcript.join('\n\n') + '\n'
    const path = worldPlayPathOf(project.projectDir, chapter)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text, 'utf8')
    const metaPath = worldPlayMetaPathOf(project.projectDir, chapter)
    const finalBindings = bindings.map((b) => ({ ...b }))
    await writeFile(
      metaPath,
      JSON.stringify(
        {
          chapter,
          createdAt: new Date().toISOString(),
          setupHash: sha256Hex(setupText),
          cast: castNameList,
          agents: agentMeta.map((a) => ({ name: a.name, card: a.card, cardHash: a.cardHash, file: a.file })),
          scenes: sceneLog,
          bindings: finalBindings,
          bindingPath: '世界涌现/角色绑定/' + `第${chapter}章 角色绑定.json`,
          schedulerError,
          promptVersion: WORLD_PLAY_PROMPT_VERSION,
          model: route.provider + '/' + route.model,
          skipped: false,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    const rel = relative(project.projectDir, path).replace(/\\/gu, '/')
    return {
      ok: true,
      chapter,
      roles: cast.map((r) => r.name),
      path,
      metaPath,
      bindingPath,
      rel,
      text,
      chars: charCount(text),
      agents: agentMeta.map((a) => a.name),
      scenes: sceneLog,
      bindings: finalBindings.map((b) => ({ name: b.name, status: b.status, endedAtScene: b.endedAtScene, lastScene: b.lastScene, scenes: b.scenes })),
      model: route.provider + '/' + route.model,
      notice: '本章临时绑定 ' + String(cast.length) + ' 个角色子智能体，按 ' + String(scenes.length) + ' 场戏份轮流扮演，各自最后一场后结束释放（记录见 ' + rel + '）',
    }
  }

  const readWorldAudit = async (projectDir, chapter, draftName) => {
    const a = await readJsonSafe(worldAuditPathOf(projectDir, chapter, draftName))
    return a !== null && typeof a === 'object' ? a : null
  }

  /** 保证写稿前世界涌现预演已就绪（角色智能体齐、对应当前本章设定）；缺失/过期时自动补跑 */
  const ensureWorldPlayForDraft = async (project, chapter, setupFromBody) => {
    const setupPath = setupPathOf(project.projectDir, chapter)
    if (typeof setupFromBody === 'string' && setupFromBody.trim() !== '') {
      const curSetup = await readTextSafe(setupPath)
      if (curSetup !== setupFromBody) {
        await mkdir(dirname(setupPath), { recursive: true })
        await writeFile(setupPath, setupFromBody, 'utf8')
      }
    }
    let setupNow = await readTextSafe(setupPath)
    if (setupNow.trim() === '') setupNow = SETUP_TEMPLATE(chapter)
    const setupHash = sha256Hex(setupNow)
    let play = await readTextSafe(worldPlayPathOf(project.projectDir, chapter))
    let meta = await readJsonSafe(worldPlayMetaPathOf(project.projectDir, chapter))
    if (
      play.trim() === '' ||
      meta === null ||
      typeof meta !== 'object' ||
      meta.setupHash !== setupHash ||
      meta.promptVersion !== WORLD_PLAY_PROMPT_VERSION ||
      !Array.isArray(meta.agents) ||
      meta.agents.length === 0
    ) {
      const wp = await newchapterWorldPlay({
        chapter,
        setupText: typeof setupFromBody === 'string' && setupFromBody.trim() !== '' ? setupFromBody : setupNow,
      })
      if (wp.skipped === true) {
        throw new Error('世界涌现硬规矩未通过：' + String(wp.notice || '没有可扮演的角色') + '。先在人物卡或「本章设定 · 出场人物」里写清出场角色，再写稿。')
      }
      play = wp.text
      meta = await readJsonSafe(worldPlayMetaPathOf(project.projectDir, chapter))
    }
    if (meta === null || !Array.isArray(meta.agents) || meta.agents.length === 0) {
      throw new Error('世界涌现角色智能体没有准备好（缺少角色预演记录），已停止写稿')
    }
    return { play, meta }
  }

  /** 逐角色审核子智能体：只审传入的角色（只用自己的人物卡 + 整篇候选稿，互不串联） */
  const auditDraftRoles = async (project, chapter, text, meta, onlyNames) => {
    const { llm, route } = modelRoute()
    const targets = Array.isArray(onlyNames) ? meta.agents.filter((a) => onlyNames.includes(a.name)) : meta.agents
    const roles = []
    for (const a of targets) {
      let parsed
      try {
        const answer = await callModel(llm, route, {
          system: ROLE_AUDIT_SYSTEM,
          user: buildRoleAuditInput({ name: a.name, card: a.card, draft: text }),
          maxTokens: 900,
          timeoutMs: 120000,
          reasoningEffort: 'off',
        })
        const why = finishReason(answer.finish, answer.text)
        if (why !== '') {
          parsed = {
            name: a.name,
            passed: false,
            parseOk: false,
            violations: [{ severity: 'high', rule: '审核未完成', quote: '', quoteVerified: false, why }],
            high: 1,
            medium: 0,
            low: 0,
            notes: '',
          }
        } else {
          parsed = parseRoleAudit(answer.text, { name: a.name, draft: text })
        }
      } catch (e) {
        parsed = {
          name: a.name,
          passed: false,
          parseOk: false,
          violations: [{ severity: 'high', rule: '审核调用失败', quote: '', quoteVerified: false, why: e instanceof Error ? e.message : String(e) }],
          high: 1,
          medium: 0,
          low: 0,
          notes: '',
        }
      }
      roles.push(parsed)
    }
    const high = roles.reduce((s, r) => s + (Number(r.high) || 0), 0)
    const medium = roles.reduce((s, r) => s + (Number(r.medium) || 0), 0)
    const low = roles.reduce((s, r) => s + (Number(r.low) || 0), 0)
    return {
      passed: high === 0 && roles.every((r) => r.parseOk !== false),
      high,
      medium,
      low,
      roles,
      model: route.provider + '/' + route.model,
      checkedAt: new Date().toISOString(),
    }
  }

  /**
   * 省钱版审核：只在「准备合稿」时对选中的候选调用。
   * - 只审正文里实际出现（名字/别名）的角色；没出现的不花调用
   * - 有 high 违规 → 自动修订一次 → 只复审受影响角色（违规角色 + 改动段落里出现的角色）
   * - 仍不通过 / 审核输出无法解析 → passed:false，合稿处硬拦
   */
  const auditAndRepairDraft = async (project, chapter, text, meta) => {
    const agents = Array.isArray(meta.agents) ? meta.agents : []
    const appearing = pickAppearingRoles(agents, text)
    const appearingNames = appearing.map((a) => a.name)
    const skippedNoAppearance = agents.filter((a) => !appearingNames.includes(a.name)).map((a) => a.name)
    let current = text
    let audit =
      appearing.length === 0
        ? { passed: true, high: 0, medium: 0, low: 0, roles: [], model: '', checkedAt: new Date().toISOString() }
        : await auditDraftRoles(project, chapter, current, meta, appearingNames)
    let repaired = false
    let repairError = ''
    let reauditedRoles = []
    if (!audit.passed && audit.high > 0) {
      try {
        const { llm, route } = modelRoute()
        const answer = await callModel(llm, route, {
          system: ROLE_REPAIR_SYSTEM,
          user: buildRoleRepairInput({ draft: current, audits: audit.roles }),
          maxTokens: 6000,
          timeoutMs: 300000,
          reasoningEffort: 'off',
        })
        const why = finishReason(answer.finish, answer.text)
        if (why !== '') throw new Error('修订子智能体没有完成：' + why)
        const fixed = DRAFT.cleanDraftText(answer.text)
        if (fixed.trim() === '') throw new Error('修订子智能体返回空正文')
        current = fixed
        repaired = true
        const highNames = audit.roles.filter((r) => r.high > 0).map((r) => r.name)
        const changedNames = pickChangedRoles(agents, text, current, highNames).filter((n) => appearingNames.includes(n))
        const reNames = changedNames.length > 0 ? changedNames : highNames.filter((n) => appearingNames.includes(n))
        reauditedRoles = reNames
        if (reNames.length > 0) {
          const re = await auditDraftRoles(project, chapter, current, meta, reNames)
          const byName = new Map(audit.roles.map((r) => [r.name, r]))
          for (const r of re.roles) byName.set(r.name, r)
          const mergedRoles = appearingNames.map((n) => byName.get(n)).filter((r) => r !== undefined)
          const high = mergedRoles.reduce((s, r) => s + (Number(r.high) || 0), 0)
          const medium = mergedRoles.reduce((s, r) => s + (Number(r.medium) || 0), 0)
          const low = mergedRoles.reduce((s, r) => s + (Number(r.low) || 0), 0)
          audit = {
            ...audit,
            roles: mergedRoles,
            high,
            medium,
            low,
            passed: high === 0 && mergedRoles.every((r) => r.parseOk !== false),
          }
        }
      } catch (e) {
        repairError = e instanceof Error ? e.message : String(e)
      }
    }
    audit.repaired = repaired
    if (repairError !== '') audit.repairError = repairError
    audit.auditScope = appearingNames
    audit.skippedNoAppearance = skippedNoAppearance
    audit.reauditedRoles = reauditedRoles
    audit.reviewMode = 'lazy-merge'
    return { text: current, audit }
  }

  /**
   * 候选稿写出前的审校门：读底线卡 → 审校找硬伤 → 修订 → 再复检。
   * 最多修订 2 轮；仍未通过就抛出错误，不把读不了的稿子写进候选列表。
   */
  const QUALITY_GATE_MAX_REVISIONS = 2
  const runQualityGate = async (llm, route, chapter, rawText, context) => {
    let current = rawText
    let lastAudit = null
    const rounds = []
    let revisions = 0
    for (let attempt = 0; attempt <= QUALITY_GATE_MAX_REVISIONS; attempt += 1) {
      const auditAnswer = await callModel(llm, route, {
        system: QUALITY_AUDIT_SYSTEM,
        user: buildQualityAuditInput({ chapter, draft: current, context }),
        maxTokens: 2200,
        timeoutMs: 180000,
      })
      const whyAudit = finishReason(auditAnswer.finish, auditAnswer.text)
      if (whyAudit !== '') throw new Error('自动审校没有完成：' + whyAudit)
      lastAudit = parseQualityAudit(auditAnswer.text)
      rounds.push({ round: attempt + 1, verdict: lastAudit.verdict, high: lastAudit.high, medium: lastAudit.medium, summary: lastAudit.summary, issues: lastAudit.issues })
      // 有 medium（书面腔、拖沓、过度修饰等）也先修；只有通过且没有 medium 才提前结束。
      // 全部修订预算用完时，只要没有 high 仍可放行；有 high 才阻止写入候选。
      if (lastAudit.passed && (Number(lastAudit.medium) || 0) === 0) break
      if (attempt >= QUALITY_GATE_MAX_REVISIONS) break
      const reviseAnswer = await callModel(llm, route, {
        system: QUALITY_REVISE_SYSTEM,
        user: buildQualityReviseInput({ chapter, draft: current, audit: lastAudit, context }),
        maxTokens: 6000,
        timeoutMs: 300000,
      })
      const whyRevise = finishReason(reviseAnswer.finish, reviseAnswer.text)
      if (whyRevise !== '') throw new Error('自动审校后的修订没有完成：' + whyRevise)
      const fixed = DRAFT.cleanDraftText(reviseAnswer.text)
      if (fixed.trim() === '') throw new Error('自动审校后的修订返回空正文')
      current = fixed
      revisions += 1
    }
    if (lastAudit === null || lastAudit.passed !== true) {
      const top = lastAudit !== null && Array.isArray(lastAudit.issues) ? lastAudit.issues.slice(0, 2).map((x) => x.category + '：' + (x.quote || x.why)).join('；') : ''
      const e = new Error('自动审校 ' + String(revisions) + ' 轮后仍有严重问题，未写入候选稿' + (top === '' ? '' : '（' + top + '）'))
      e.quality = summarizeQualityGate(lastAudit, rounds, revisions)
      throw e
    }
    return { text: current, audit: lastAudit, rounds, revisions, summary: summarizeQualityGate(lastAudit, rounds, revisions) }
  }

  // ══════════════════════════════════════════════════════════
  // 剧情总结：读正文 → 模型写总结 → 落到 剧情/第N章 剧情总结.md
  // ══════════════════════════════════════════════════════════
  const summaryPathOf = (projectDir, chapter) => join(projectDir, '剧情', '第' + String(chapter) + '章 剧情总结.md')

  /** 缺失清单：哪些章有正文却没有总结 */
  /**
   * 角色出场索引：扫全书剧情总结，统计每个角色出现在哪几章。
   * 这是「他上次出场是什么时候」的唯一可靠来源——比翻正文快，比翻大纲准。
   */
  const peopleIndex = async () => {
    const project = await ensureProject()
    const dir = join(project.projectDir, '剧情')
    const files = await cx.listFiles(dir, ['.md'])
    const rows = []
    for (const f of files) {
      const m = /第\s*([0-9]+)\s*章/u.exec(f.name)
      if (m === null) continue
      const chapter = Number(m[1])
      const text = await readTextSafe(f.path)
      const parsed = parseSummary(chapter, text)
      rows.push(parsed)
    }
    rows.sort((a, b) => a.chapter - b.chapter)

    // 手上有卡的（带别称）
    let people = []
    try {
      people = enrichPeople(await W.readPeople(project.projectDir))
    } catch {
      people = []
    }
    // 别称 → 正式名。总结里写「萧先生」，索引要归到萧烬名下。
    const aliasToName = new Map()
    for (const p of people) {
      for (const a of p.aliases) {
        if (!aliasToName.has(a)) aliasToName.set(a, p.name)
      }
    }
    const cardNames = new Set(people.map((p) => String(p.name).trim()))

    // 人物 → 章节列表
    const map = new Map()
    for (const s of rows) {
      for (const raw of s.characters) {
        const trimmed = String(raw).trim()
        if (trimmed === '') continue
        // 别称归一到正式名；认不出就原样记
        const key = aliasToName.get(trimmed) || trimmed
        if (!map.has(key)) map.set(key, [])
        map.get(key).push(s.chapter)
      }
    }

    const characters = []
    for (const [name, chapters] of map) {
      const sorted = [...new Set(chapters)].sort((a, b) => a - b)
      const card = people.find((p) => String(p.name).trim() === name)
      characters.push({
        name,
        chapters: sorted,
        first: sorted[0],
        last: sorted[sorted.length - 1],
        count: sorted.length,
        hasCard: cardNames.has(name),
        aliases: card === undefined ? [] : card.aliases,
      })
    }
    characters.sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))

    // 有卡但从没在总结里出现过（可能是还没登场的人物）
    const silent = [...cardNames].filter((n) => n !== '' && !map.has(n))

    // 出现了但没卡的（模型容易瞎编的人）
    const unknown = characters.filter((c) => c.hasCard !== true).map((c) => c.name)

    const headCount = rows.filter((r) => r.hasHead === true).length
    return {
      ok: true,
      summaryCount: rows.length,
      headCoverage: rows.length === 0 ? 0 : headCount / rows.length,
      characters,
      unknown,
      silent,
      missingSummary: (await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })).chapters.length - rows.length,
    }
  }

  /** 数一个词在文本里出现几次（不重叠，够用且不引入正则复杂度）。 */
  const countOccurrences = (text, needle) => {
    const hay = String(text == null ? '' : text)
    const n = String(needle == null ? '' : needle)
    if (n === '') return 0
    let count = 0
    let from = 0
    while (from < hay.length) {
      const at = hay.indexOf(n, from)
      if (at === -1) break
      count += 1
      from = at + n.length
    }
    return count
  }

  const relationLabelOf = (value) => {
    let text = ''
    if (typeof value === 'string') text = value
    else if (value !== null && typeof value === 'object') {
      text = String(value['关系'] ?? value['label'] ?? value['说明'] ?? JSON.stringify(value))
    }
    const first = String(text).split(/[，,。；;（(]/u)[0].trim()
    return clip(first === '' ? text : first, 30)
  }

  const roleOfImportance = (importance) => {
    const t = String(importance == null ? '' : importance)
    if (/主角|男主|女主/u.test(t)) return 'protagonist'
    if (/反派/u.test(t)) return 'villain'
    if (/配角|主要|核心|关键/u.test(t)) return 'support'
    return 'extra'
  }

  /**
   * 角色关系网：把正文里出现的角色连成一张网。
   *
   * 节点来源：人物卡 + 剧情总结索引（含未建卡人物）+ 人物关系里提到的人。
   * 边来源：
   * - 人物卡的「人物关系」；
   * - 同一章正文里同时出现（同章共现）；
   * - 为满足“一张大网”，互不相连的分量会补一条虚线“间接”边（UI 会标明）。
   */
  const relationsNetwork = async () => {
    const project = await ensureProject()
    const projectDir = project.projectDir

    let people = []
    try {
      people = enrichPeople(await W.readPeople(projectDir))
    } catch {
      people = []
    }
    let index = null
    try {
      index = await peopleIndex()
    } catch {
      index = null
    }

    const ws = await W.readWorkspace(projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => Number(a.chapter) - Number(b.chapter))
    const chapters = []
    for (const r of rows) {
      const text = await readTextSafe(r.path)
      if (text.trim() === '') continue
      chapters.push({ chapter: Number(r.chapter), text })
    }

    const nodes = new Map()
    const ensureNode = (rawName) => {
      const name = String(rawName == null ? '' : rawName).trim()
      if (name === '') return null
      let n = nodes.get(name)
      if (n === undefined) {
        n = {
          id: name,
          name,
          aliases: [],
          hasCard: false,
          importance: '',
          identity: '',
          chapters: [],
          summaryChapters: [],
          textChapters: [],
          mentions: 0,
          appeared: false,
        }
        nodes.set(name, n)
      }
      return n
    }
    const addAlias = (node, alias) => {
      const a = String(alias == null ? '' : alias).trim()
      if (a === '' || a === node.name) return
      if (!node.aliases.includes(a)) node.aliases.push(a)
    }

    for (const p of people) {
      const n = ensureNode(p.name)
      if (n === null) continue
      n.hasCard = true
      n.importance = String(p.importance || '').trim()
      n.identity = String(p.identity || '').trim()
      for (const a of p.aliases || []) addAlias(n, a)
    }
    if (index !== null && Array.isArray(index.characters)) {
      for (const c of index.characters) {
        const n = ensureNode(c.name)
        if (n === null) continue
        if (c.hasCard === true) n.hasCard = true
        if (Array.isArray(c.aliases)) for (const a of c.aliases) addAlias(n, a)
        for (const ch of c.chapters || []) {
          const num = Number(ch)
          if (Number.isFinite(num) && !n.summaryChapters.includes(num)) n.summaryChapters.push(num)
        }
      }
    }

    const aliasToId = new Map()
    const rebuildAliasMap = () => {
      aliasToId.clear()
      for (const n of nodes.values()) {
        for (const a of [n.name, ...n.aliases]) {
          if (typeof a === 'string' && a !== '' && !aliasToId.has(a)) aliasToId.set(a, n.id)
        }
      }
    }
    rebuildAliasMap()

    const resolveName = (raw) => {
      const key = String(raw == null ? '' : raw).trim()
      if (key === '') return null
      if (aliasToId.has(key)) return aliasToId.get(key)
      let best = null
      for (const [alias, id] of aliasToId) {
        if (alias.length >= 2 && key.includes(alias) && (best === null || alias.length > best.length)) {
          best = { alias, id, length: alias.length }
        }
      }
      if (best !== null) return best.id
      if (key.length <= 30 && chapters.some((c) => c.text.includes(key))) {
        const n = ensureNode(key)
        rebuildAliasMap()
        return n === null ? null : n.id
      }
      return null
    }

    const edgeMap = new Map()
    const addEdge = (a, b, type, amount) => {
      if (a === null || b === null || a === b) return null
      const [s, t] = a < b ? [a, b] : [b, a]
      const key = s + '\u0001' + t
      let e = edgeMap.get(key)
      if (e === undefined) {
        e = { id: key, source: s, target: t, types: [], weight: 0, cardRelations: [], cooccurCount: 0, cooccurChapters: [] }
        edgeMap.set(key, e)
      }
      if (!e.types.includes(type)) e.types.push(type)
      const amountN = Number.isFinite(Number(amount)) ? Number(amount) : 1
      if (type === 'card') e.weight += 3 * amountN
      else if (type === 'cooccur') e.weight += amountN
      else if (type === 'inferred') e.weight += 0.5 * amountN
      return e
    }

    // 人物卡的人物关系 → 实线边
    for (const p of people) {
      const owner = ensureNode(p.name)
      if (owner === null) continue
      const raw = p.raw !== null && typeof p.raw === 'object' ? p.raw : {}
      const rel = raw['人物关系']
      if (rel === null || typeof rel !== 'object' || Array.isArray(rel)) continue
      for (const [otherRaw, detail] of Object.entries(rel)) {
        const targetId = resolveName(otherRaw)
        if (targetId === null || targetId === owner.id) continue
        const e = addEdge(owner.id, targetId, 'card', 1)
        if (e === null) continue
        const detailText = typeof detail === 'string'
          ? detail.trim()
          : detail !== null && typeof detail === 'object'
            ? String(detail['关系'] ?? detail['说明'] ?? JSON.stringify(detail))
            : String(detail == null ? '' : detail)
        const detailClip = clip(detailText, 160)
        if (!e.cardRelations.some((r) => r.from === owner.id && r.to === targetId && r.detail === detailClip)) {
          e.cardRelations.push({
            from: owner.id,
            to: targetId,
            label: relationLabelOf(detail),
            detail: detailClip,
          })
        }
      }
    }

    // 正文扫描：每个人物落在哪几章、出现多少次
    for (const n of nodes.values()) {
      const names = [...new Set([n.name, ...n.aliases])].filter((a) => typeof a === 'string' && a.length >= 2)
      const textChapters = []
      let mentions = 0
      for (const c of chapters) {
        let hits = 0
        for (const a of names) hits += countOccurrences(c.text, a)
        if (hits > 0) {
          textChapters.push(c.chapter)
          mentions += hits
        }
      }
      const all = new Set([...textChapters, ...n.summaryChapters])
      n.chapters = [...all].filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
      n.textChapters = textChapters
      n.mentions = mentions
      n.appeared = n.chapters.length > 0
    }

    // 同章共现 → 虚线边
    const allNodes = [...nodes.values()]
    for (const c of chapters) {
      const present = allNodes.filter((n) => n.chapters.includes(c.chapter)).map((n) => n.id)
      for (let i = 0; i < present.length; i += 1) {
        for (let j = i + 1; j < present.length; j += 1) {
          const e = addEdge(present[i], present[j], 'cooccur', 1)
          if (e === null) continue
          e.cooccurCount += 1
          if (!e.cooccurChapters.includes(c.chapter)) e.cooccurChapters.push(c.chapter)
        }
      }
    }

    // 中心：优先人物卡里的主角/男主/女主；否则按度数、出现次数挑一个
    const degreeOf = (id) => {
      let d = 0
      for (const e of edgeMap.values()) {
        if (e.source !== id && e.target !== id) continue
        d += e.types.includes('card') ? 3 : 1
      }
      return d
    }
    let center = ''
    const leads = allNodes.filter((n) => /主角|男主|女主/u.test(String(n.importance)))
    if (leads.length > 0) {
      center = leads.slice().sort((a, b) => b.mentions - a.mentions || degreeOf(b.id) - degreeOf(a.id) || a.name.localeCompare(b.name, 'zh'))[0].id
    } else if (allNodes.length > 0) {
      center = allNodes.slice().sort((a, b) => degreeOf(b.id) - degreeOf(a.id) || b.mentions - a.mentions || a.name.localeCompare(b.name, 'zh'))[0].id
    }

    // 让整张网连成一张：每个不含中心的分量，挑一个节点补一条“间接”边到中心
    if (center !== '') {
      const adjacency = new Map(allNodes.map((n) => [n.id, new Set()]))
      for (const e of edgeMap.values()) {
        adjacency.get(e.source)?.add(e.target)
        adjacency.get(e.target)?.add(e.source)
      }
      const seen = new Set()
      for (const n of allNodes) {
        if (seen.has(n.id)) continue
        const stack = [n.id]
        const comp = []
        seen.add(n.id)
        while (stack.length > 0) {
          const id = stack.pop()
          comp.push(id)
          for (const next of adjacency.get(id) || []) {
            if (seen.has(next)) continue
            seen.add(next)
            stack.push(next)
          }
        }
        if (comp.includes(center)) continue
        let anchor = comp[0]
        for (const id of comp) {
          if (degreeOf(id) > degreeOf(anchor) || (degreeOf(id) === degreeOf(anchor) && (nodes.get(id)?.mentions || 0) > (nodes.get(anchor)?.mentions || 0))) anchor = id
        }
        addEdge(anchor, center, 'inferred', 1)
      }
    }

    const edges = [...edgeMap.values()].map((e) => {
      const labels = []
      for (const r of e.cardRelations) {
        if (r.label !== '' && !labels.includes(r.label)) labels.push(r.label)
      }
      let label = labels.slice(0, 2).join(' / ')
      if (e.types.includes('cooccur')) {
        const co = '同章' + (e.cooccurCount > 1 ? ' ×' + String(e.cooccurCount) : '')
        label = label === '' ? co : label + ' · ' + co
      }
      if (e.types.includes('inferred') && label === '') label = '间接'
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        types: e.types,
        label,
        weight: Math.round(e.weight * 10) / 10,
        cardRelations: e.cardRelations,
        cooccurCount: e.cooccurCount,
        cooccurChapters: e.cooccurChapters,
        inferred: e.types.includes('inferred'),
      }
    })

    const nodeOut = allNodes
      .map((n) => ({
        id: n.id,
        name: n.name,
        aliases: n.aliases,
        hasCard: n.hasCard,
        importance: n.importance,
        identity: n.identity,
        chapters: n.chapters,
        textChapters: n.textChapters,
        summaryChapters: n.summaryChapters,
        mentions: n.mentions,
        appeared: n.appeared,
        textAppeared: n.textChapters.length > 0,
        role: roleOfImportance(n.importance),
      }))
      .sort((a, b) => {
        const pa = a.role === 'protagonist' ? 1 : 0
        const pb = b.role === 'protagonist' ? 1 : 0
        return pb - pa || b.mentions - a.mentions || a.name.localeCompare(b.name, 'zh')
      })

    return {
      ok: true,
      project: { name: project.name, dir: projectDir },
      center,
      nodes: nodeOut,
      edges,
      stats: {
        nodes: nodeOut.length,
        appeared: nodeOut.filter((n) => n.appeared).length,
        textAppeared: nodeOut.filter((n) => n.textAppeared).length,
        chapters: chapters.length,
        cards: nodeOut.filter((n) => n.hasCard).length,
        edges: edges.length,
        inferred: edges.filter((e) => e.inferred).length,
      },
    }
  }

  const summaryMissing = async () => {
    const project = await ensureProject()
    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => a.chapter - b.chapter)
    const missing = []
    let done = 0
    for (const r of rows) {
      const info = await statSafe(summaryPathOf(project.projectDir, r.chapter))
      if (info.exists) done += 1
      else missing.push({ chapter: r.chapter, title: r.title, chars: r.chars })
    }
    return { ok: true, total: rows.length, doneCount: done, missing }
  }

  /** 读某一章的剧情总结 */
  const summaryGet = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const path = summaryPathOf(project.projectDir, chapter)
    const info = await statSafe(path)
    if (!info.exists) return { ok: true, chapter, exists: false, text: '', path }
    const text = await readTextSafe(path)
    return { ok: true, chapter, exists: true, text, path, chars: charCount(text), mtime: info.mtime }
  }

  /** 手改剧情总结后保存 */
  const summarySave = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    if (typeof body.text !== 'string') throw new Error('总结必须是字符串')
    if (body.text.trim() === '') throw new Error('总结是空的，拒绝写入')
    const path = summaryPathOf(project.projectDir, chapter)
    const existed = await statSafe(path)
    if (existed.exists) {
      const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      await writeFile(join(bakDir, '第' + String(chapter) + '章 剧情总结 ' + stampNow() + '.md'), await readTextSafe(path), 'utf8')
    }
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body.text, 'utf8')
    return { ok: true, chapter, path, chars: charCount(body.text) }
  }

  const HEAD_SYSTEM = [
    '你是小说资料整理员。作者有一份已经写好的章节剧情总结，但缺结构化头部。',
    '你的活：只从这份总结里提取头部字段，不要改写、不要补充总结里没有的内容。',
    '',
    '只输出下面这几行，不要别的内容，不要代码围栏：',
    '---',
    'chapter: N',
    'characters: [总结里出现的人物名字，逗号分隔]',
    'location: [主要地点；没有就写 无]',
    'planted: [总结里提到的、还没收的伏笔或线索；没有就写 无]',
    'paid: [总结里明确回收的旧伏笔；没有就写 无]',
    '---',
    '',
    '规则：',
    '1. characters 只写名字，不要「主角」「他」，不要括号说明。',
    '2. 只提取总结里明确写了的人和事，不要推测。',
    '3. 拿不准的字段留空数组 []。',
  ].join('\n')

  /**
   * 给一份已有总结补结构化头部（不重写正文）。
   *
   * 纯规则，不调模型：
   * - characters ← 扫这一章正文里出现了哪些「已知角色名 + 别称」
   * - planted    ← 抄总结正文「本章埋点」节
   * - paid       ← 抄明确写了「回收/兑现」的那几条
   * - location   ← 留空（规则猜不准，宁可空着）
   *
   * 比模型准：模型会把「提到」的人也算成出场，还会漏；规则只认卡里有的名字，宁缺勿滥。
   */
  const summaryFillHead = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    const path = summaryPathOf(project.projectDir, chapter)
    const info = await statSafe(path)
    if (!info.exists) throw new Error('第' + String(chapter) + '章还没有剧情总结')
    const text = await readTextSafe(path)
    const parsed = parseSummary(chapter, text)
    if (parsed.hasHead && body.overwrite !== true) {
      return { ok: true, chapter, skipped: true, reason: '已经有头部了' }
    }

    let people = []
    try {
      people = enrichPeople(await W.readPeople(project.projectDir))
    } catch {
      people = []
    }
    const detail = await W.readChapter(project.projectDir, chapter)
    const bodyText = detail.found ? detail.text : ''
    const chars = []
    for (const p of people) {
      const hit = p.allNames.some((n) => String(n).length >= 2 && bodyText.includes(String(n)))
      if (hit) {
        const nm = String(p.name).trim()
        if (nm !== '' && !chars.includes(nm)) chars.push(nm)
      }
    }
    if (chars.length === 0) {
      const fromSum = sectionList(text, /出场人物/u)
      for (const line of fromSum) {
        const nm = String(line).replace(/[（(].*$/u, '').trim()
        if (nm !== '' && nm.length <= 12 && !chars.includes(nm)) chars.push(nm)
      }
    }
    if (chars.length === 0) {
      throw new Error('第' + String(chapter) + '章正文里没有出现任何已知角色，规则认不出来——先给新角色建卡，或手动补这一章的头部')
    }

    const planted = sectionList(text, /埋点|伏笔/u).filter((x) => x !== '无')
    const paid = sectionList(text, /埋点|伏笔|回收/u).filter((x) => /回收|收线|兑现|还了/u.test(String(x)))

    const headLines = [
      '---',
      'chapter: ' + String(chapter),
      'characters: [' + chars.join(', ') + ']',
      'location: []',
      'planted: [' + planted.map((x) => String(x).replace(/\n/gu, ' ')).join(', ') + ']',
      'paid: [' + paid.map((x) => String(x).replace(/\n/gu, ' ')).join(', ') + ']',
      '---',
    ]
    let bodyOnly = text
    if (text.trim().startsWith('---')) {
      const tl = text.split('\n')
      let s2 = -1
      let e2 = -1
      for (let i = 0; i < tl.length; i += 1) {
        if (tl[i].trim() === '---') {
          if (s2 === -1) { s2 = i; continue }
          e2 = i
          break
        }
      }
      if (s2 !== -1 && e2 !== -1) bodyOnly = tl.slice(e2 + 1).join('\n').trim()
    }
    const next = headLines.join('\n') + '\n\n' + bodyOnly + '\n'

    const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    await writeFile(join(bakDir, '第' + String(chapter) + '章 剧情总结 ' + stampNow() + '.md'), text, 'utf8')
    await writeFile(path, next, 'utf8')

    return { ok: true, chapter, characters: chars, plantedCount: planted.length, paidCount: paid.length, byRule: true }
  }
  /** 找出所有缺头部的总结 */
  const summaryHeadsMissing = async () => {
    const project = await ensureProject()
    const dir = join(project.projectDir, '剧情')
    const files = await cx.listFiles(dir, ['.md'])
    const missing = []
    const okList = []
    for (const f of files) {
      const m = /第\s*([0-9]+)\s*章/u.exec(f.name)
      if (m === null) continue
      const chapter = Number(m[1])
      const text = await readTextSafe(f.path)
      const parsed = parseSummary(chapter, text)
      if (parsed.hasHead) okList.push(chapter)
      else missing.push({ chapter, name: f.name, chars: charCount(text) })
    }
    missing.sort((a, b) => a.chapter - b.chapter)
    return { ok: true, missing, doneCount: okList.length }
  }

  /**
   * 生成/覆盖一章的剧情总结。手动按钮和正文自动追踪共用这一条路径，
   * 保证两边的格式、备份和长度校验一致。
   */
  const generateSummaryFile = async (projectDir, chapter, options) => {
    const opts = options === undefined || options === null ? {} : options
    const detail = await W.readChapter(projectDir, chapter)
    if (!detail.found) throw new Error('第' + String(chapter) + '章还没有正文，没法总结')
    if (charCount(detail.text) < 200) throw new Error('第' + String(chapter) + '章正文太短（不到 200 字），先写完再总结')

    const target = summaryPathOf(projectDir, chapter)
    const existed = await statSafe(target)
    if (existed.exists && opts.overwrite !== true) {
      throw new Error('第' + String(chapter) + '章已经有剧情总结；要重写请先删掉，或带上覆盖标记')
    }

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: SUMMARY_SYSTEM,
      user: buildSummaryUser(chapter, detail.text),
      maxTokens: 2000,
      timeoutMs: 120000,
    })
    const clean = cleanSummaryOutput(chapter, answer.text)
    if (clean.trim() === '' || clean.split('\n').length < 3) {
      throw new Error('模型没有给出可用总结（' + (finishReason(answer.finish, answer.text) || '空输出') + '）')
    }

    // 覆盖前备份旧的
    let backup = ''
    if (existed.exists) {
      const bakDir = join(cx.stateDirOf(projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      backup = join(bakDir, '第' + String(chapter) + '章 剧情总结 ' + stampNow() + '.md')
      await writeFile(backup, await readTextSafe(target), 'utf8')
    }
    await mkdir(dirname(target), { recursive: true })
    await enqueueWrite(target, () => writeFile(target, clean + '\n', 'utf8'))

    return { ok: true, chapter, path: target, chars: charCount(clean), backup, model: route.provider + '/' + route.model, text: clean }
  }

  const summaryGenerate = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    return await generateSummaryFile(project.projectDir, chapter, { overwrite: body.overwrite === true })
  }
  // ══════════════════════════════════════════════════════════
  // 自动追踪：正文合稿 / 保存后，随正文自动更新
  //   剧情总结、角色状态、道具与伏笔、时间线、人物卡
  //   大纲 / 写作规则 / 世界观 / 核心设定 / 世界涌现 / 写作口径不自动改
  // ══════════════════════════════════════════════════════════
  const AUTO_TRACKING_FILE = '自动追踪.json'
  const autoTrackingPathOf = (projectDir) => join(cx.stateDirOf(projectDir), AUTO_TRACKING_FILE)
  const chapterHashOf = (text) => createHash('sha256').update(String(text)).digest('hex')

  const readAutoTrackingState = async (projectDir) => {
    const data = await readJsonSafe(autoTrackingPathOf(projectDir))
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return { version: 1, chapters: {} }
    }
    const chapters = data.chapters !== null && typeof data.chapters === 'object' && !Array.isArray(data.chapters) ? data.chapters : {}
    return { version: 1, ...data, chapters }
  }

  /** 读-改-写自动追踪状态；用同一文件锁避免多个章节互相覆盖。 */
  const updateAutoTrackingState = async (projectDir, mutate) => {
    const path = autoTrackingPathOf(projectDir)
    return await enqueueWrite(path, async () => {
      const state = await readAutoTrackingState(projectDir)
      const next = mutate(state)
      const final = next !== null && typeof next === 'object' ? next : state
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify(final, null, 2) + '\n', 'utf8')
      return final
    })
  }

  /** 按清单键找正在用的文件；找不到就返回默认路径和模板，自动创建。 */
  const resolveSettingFileForUpdate = async (projectDir, key) => {
    const spec = CHECK_SPEC.find((x) => x.key === key)
    if (spec === undefined || spec.multi === true) throw new Error('这个设定项不能自动更新：' + key)
    const map = await readFileMap(projectDir)
    const bound = Array.isArray(map[key]) ? map[key] : []
    const rels = [...bound, spec.def, ...(spec.alts === undefined ? [] : spec.alts)]
    for (const rel of rels) {
      const full = join(projectDir, String(rel))
      const info = await statSafe(full)
      if (info.exists) {
        return { key, rel: String(rel), full, text: await readTextSafe(full), existed: true }
      }
    }
    const rel = String(SETTING_TEMPLATE_PATHS[key] || spec.def)
    return { key, rel, full: join(projectDir, rel), text: SETTING_TEMPLATES[key] || '', existed: false }
  }

  const backupBeforeTrackingWrite = async (projectDir, full, label) => {
    const info = await statSafe(full)
    if (!info.exists) return ''
    const bakDir = join(cx.stateDirOf(projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    const bak = join(bakDir, label + ' ' + stampNow() + extname(full))
    await writeFile(bak, await readTextSafe(full), 'utf8')
    return bak
  }

  const writeTrackingFile = async (projectDir, file, next, label) => {
    const normalized = next.endsWith('\n') ? next : next + '\n'
    const before = file.existed === false ? '' : await readTextSafe(file.full)
    if (before === normalized) return { changed: false, backup: '' }
    const backup = file.existed === false ? '' : await backupBeforeTrackingWrite(projectDir, file.full, label)
    await mkdir(dirname(file.full), { recursive: true })
    await enqueueWrite(file.full, () => writeFile(file.full, normalized, 'utf8'))
    return { changed: true, backup }
  }

  const CARD_STABLE_FIELDS = new Set(['姓名', '名字', '性别', '种族', '性格', '背景', '核心恐惧', '外形'])
  const mergeCardRelations = (target, patch) => {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return
    const relations = target['人物关系'] !== null && typeof target['人物关系'] === 'object' && !Array.isArray(target['人物关系']) ? target['人物关系'] : {}
    for (const [name, relation] of Object.entries(patch)) {
      const key = String(name).trim()
      const value = String(relation === undefined || relation === null ? '' : relation).trim()
      if (key === '' || value === '') continue
      relations[key] = value
    }
    target['人物关系'] = relations
  }

  const mergeExistingCard = (raw, patch) => {
    const next = JSON.parse(JSON.stringify(raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}))
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return next
    for (const [key, rawValue] of Object.entries(patch)) {
      if (key === '姓名' || key === '名字' || CARD_STABLE_FIELDS.has(key)) continue
      if (key === '人物关系') {
        mergeCardRelations(next, rawValue)
        continue
      }
      if (rawValue === undefined || rawValue === null) continue
      if (typeof rawValue === 'string' && rawValue.trim() === '') continue
      let targetKey = key
      if (key === '定位' || key === '剧情重要性') {
        if (Object.prototype.hasOwnProperty.call(next, '定位')) targetKey = '定位'
        else if (Object.prototype.hasOwnProperty.call(next, '剧情重要性')) targetKey = '剧情重要性'
      }
      next[targetKey] = rawValue
    }
    return next
  }

  const cardForPrompt = (raw) => {
    const source = raw !== null && typeof raw === 'object' ? raw : {}
    const out = {}
    for (const key of ['姓名', '定位', '剧情重要性', '性别', '年龄', '种族', '职业', '身份', '性格', '目标', '状态', '人物关系', '备注']) {
      if (source[key] !== undefined) out[key] = source[key]
    }
    return out
  }

  /** 把模型给的追踪结果落盘；返回各类更新数量。 */
  const applyTrackingResult = async (projectDir, chapter, parsed, context) => {
    const counts = { cardsCreated: 0, cardsUpdated: 0, states: 0, props: 0, timeline: 0 }
    const chapterText = String(context.text || '')
    const summaryText = String(context.summary || '')
    const people = await W.readPeople(projectDir)
    const byName = new Map(people.map((p) => [String(p.name).trim(), p]))
    const cardDir = join(projectDir, '人物')

    for (const character of parsed.characters) {
      const name = String(character.name || '').trim()
      if (name === '' || name.length > 30) continue
      const hasEvidence = chapterText.includes(name) || summaryText.includes(name)
      const existing = byName.get(name)
      const patch = character.card && typeof character.card === 'object' && !Array.isArray(character.card) ? character.card : {}
      if (!hasEvidence && existing === undefined) continue
      if (existing !== undefined) {
        if (Object.keys(patch).length === 0) continue
        const next = mergeExistingCard(existing.raw, patch)
        if (JSON.stringify(next) === JSON.stringify(existing.raw)) continue
        const full = join(cardDir, existing.file)
        await backupBeforeTrackingWrite(projectDir, full, '人物卡')
        await enqueueWrite(full, () => writeFile(full, JSON.stringify(next, null, 2) + '\n', 'utf8'))
        counts.cardsUpdated += 1
        continue
      }
      const full = join(cardDir, safeFileName(name) + '.json')
      const existsInfo = await statSafe(full)
      if (existsInfo.exists) {
        const already = await readJsonSafe(full)
        if (already !== null && typeof already === 'object') {
          const next = mergeExistingCard(already, patch)
          if (JSON.stringify(next) !== JSON.stringify(already)) {
            await backupBeforeTrackingWrite(projectDir, full, '人物卡')
            await enqueueWrite(full, () => writeFile(full, JSON.stringify(next, null, 2) + '\n', 'utf8'))
            counts.cardsUpdated += 1
          }
          continue
        }
      }
      const card = { ...(patch !== null && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}), 姓名: name }
      if (card['定位'] === undefined && card['剧情重要性'] === undefined) card['定位'] = '配角'
      if (card['人物关系'] === undefined) card['人物关系'] = {}
      await mkdir(cardDir, { recursive: true })
      await writeFile(full, JSON.stringify(card, null, 2) + '\n', 'utf8')
      counts.cardsCreated += 1
    }

    const stateRows = []
    for (const character of parsed.characters) {
      const name = String(character.name || '').trim()
      if (name === '') continue
      const state = character.state && typeof character.state === 'object' && !Array.isArray(character.state) ? character.state : {}
      const fields = {}
      for (const key of ['位置', '身体', '情绪', '目标', '已知信息']) {
        if (Object.prototype.hasOwnProperty.call(state, key)) fields[key] = state[key]
      }
      if (Object.keys(fields).length === 0 && character.isNew !== true) continue
      stateRows.push({ 角色: name, ...fields })
    }
    if (stateRows.length > 0) {
      const file = await resolveSettingFileForUpdate(projectDir, '角色状态')
      const next = upsertStateTable(file.text, stateRows)
      const wrote = await writeTrackingFile(projectDir, file, next, '角色状态')
      if (wrote.changed) counts.states = stateRows.length
    }

    const propRows = []
    for (const item of parsed.props) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
      const name = String(item['名称'] ?? item.name ?? item['道具'] ?? '').trim()
      if (name === '') continue
      const row = { 名称: name }
      for (const key of ['类型', '首次出现', '状态/位置', '用途/回收计划']) {
        if (Object.prototype.hasOwnProperty.call(item, key)) row[key] = item[key]
      }
      propRows.push(row)
    }
    if (propRows.length > 0) {
      const file = await resolveSettingFileForUpdate(projectDir, '道具与伏笔')
      const next = upsertPropsTable(file.text, propRows, chapter)
      const wrote = await writeTrackingFile(projectDir, file, next, '道具与伏笔')
      if (wrote.changed) counts.props = propRows.length
    }

    if (parsed.timeline.length > 0) {
      const file = await resolveSettingFileForUpdate(projectDir, '时间线')
      const next = upsertTimeline(file.text, chapter, parsed.timeline)
      const wrote = await writeTrackingFile(projectDir, file, next, '时间线')
      if (wrote.changed) counts.timeline = parsed.timeline.length
    }

    return counts
  }

  const syncChapterTracking = async (projectDir, chapter, options) => {
    const opts = options === undefined || options === null ? {} : options
    const detail = await W.readChapter(projectDir, chapter)
    if (!detail.found) throw new Error('第' + String(chapter) + '章还没有正文，没法自动追踪')
    const hash = chapterHashOf(detail.text)
    const summaryPath = summaryPathOf(projectDir, chapter)
    const summaryInfo = await statSafe(summaryPath)
    const state = await readAutoTrackingState(projectDir)
    const prev = state.chapters[String(chapter)]
    if (opts.force !== true && prev !== undefined && prev !== null && prev.ok === true && prev.hash === hash && prev.summaryOk === true && summaryInfo.exists) {
      return { ok: true, skipped: true, chapter, reason: '本章没有新变化' }
    }
    const runAt = new Date().toISOString()
    try {
      if (charCount(detail.text) < 200) throw new Error('第' + String(chapter) + '章正文太短（不到 200 字），暂不自动更新追踪')
      let summaryResult = null
      let summaryError = ''
      try {
        summaryResult = await generateSummaryFile(projectDir, chapter, { overwrite: true })
      } catch (e) {
        summaryError = String(e.message || e)
      }
      const summaryText = summaryResult !== null ? summaryResult.text : await readTextSafe(summaryPath)
      const stateFile = await resolveSettingFileForUpdate(projectDir, '角色状态')
      const propsFile = await resolveSettingFileForUpdate(projectDir, '道具与伏笔')
      const timelineFile = await resolveSettingFileForUpdate(projectDir, '时间线')
      const people = await W.readPeople(projectDir)
      const existingNames = people.map((p) => String(p.name).trim()).filter((x) => x !== '')
      const relevantCards = people
        .filter((p) => summaryText.includes(p.name) || detail.text.includes(p.name))
        .map((p) => cardForPrompt(p.raw))
      const input = buildTrackingInput({
        chapter,
        text: detail.text,
        summary: summaryText,
        stateText: stateFile.text,
        propsText: propsFile.text,
        timelineText: timelineFile.text,
        existingNames,
        cards: relevantCards,
      })
      const { llm, route } = modelRoute()
      const answer = await callModel(llm, route, {
        system: TRACKING_SYSTEM,
        user: input,
        maxTokens: 4000,
        timeoutMs: 180000,
      })
      const rawPath = join(cx.stateDirOf(projectDir), '自动追踪原始输出', '第' + String(chapter) + '章.txt')
      await mkdir(dirname(rawPath), { recursive: true })
      await writeFile(
        rawPath,
        ['# 第' + String(chapter) + '章 自动追踪 · 原始输出', '', '> 模型：' + route.provider + '/' + route.model, '> 总结生成：' + (summaryResult === null ? '失败：' + summaryError : '成功'), '', String(answer.text || '')].join('\n') + '\n',
        'utf8',
      )
      const parsed = parseTrackingOutput(answer.text)
      const counts = await applyTrackingResult(projectDir, chapter, parsed, { text: detail.text, summary: summaryText })
      const entry = {
        hash,
        ok: true,
        summaryOk: summaryResult !== null,
        summaryError,
        syncedAt: runAt,
        model: route.provider + '/' + route.model,
        ...counts,
      }
      await updateAutoTrackingState(projectDir, (s) => ({ ...s, chapters: { ...s.chapters, [String(chapter)]: entry } }))
      return { ok: true, skipped: false, chapter, summaryGenerated: summaryResult !== null, summaryError, ...counts }
    } catch (e) {
      const message = String(e.message || e)
      await updateAutoTrackingState(projectDir, (s) => ({
        ...s,
        chapters: { ...s.chapters, [String(chapter)]: { ...(prev === undefined || prev === null ? {} : prev), hash, ok: false, error: message, lastAttemptAt: runAt } },
      }))
      if (opts.throwOnError === true) throw e
      return { ok: false, chapter, error: message }
    }
  }

  const trackingQueues = new Map()
  /** 把一章的自动追踪排进项目队列；同一项目串行，防止两章同时改同一个表。 */
  const queueChapterTracking = (projectDir, chapter, reason) => {
    const key = String(projectDir)
    let runner = trackingQueues.get(key)
    if (runner === undefined) {
      runner = { busy: false, pending: new Map() }
      trackingQueues.set(key, runner)
    }
    runner.pending.set(String(chapter), String(reason || 'chapter'))
    if (runner.busy) return { queued: true, running: true }
    runner.busy = true
    void (async () => {
      try {
        while (runner.pending.size > 0) {
          const first = runner.pending.entries().next().value
          runner.pending.delete(first[0])
          try {
            await syncChapterTracking(projectDir, Number(first[0]), { reason: first[1] })
          } catch (e) {
            console.error('[novel-studio] 自动追踪失败：' + String(e && e.message ? e.message : e))
          }
        }
      } finally {
        runner.busy = false
        if (runner.pending.size === 0) trackingQueues.delete(key)
      }
    })()
    return { queued: true, running: true }
  }

  const trackingStatus = async () => {
    const project = await ensureProject()
    const state = await readAutoTrackingState(project.projectDir)
    const runner = trackingQueues.get(String(project.projectDir))
    return {
      ok: true,
      chapters: state.chapters,
      running: runner !== undefined && runner.busy === true,
      pending: runner === undefined ? [] : [...runner.pending.keys()],
    }
  }

  const trackingSync = async (body) => {
    const project = await ensureProject()
    const chapter = Number(body.chapter)
    if (!Number.isInteger(chapter) || chapter <= 0) throw new Error('章号不合法')
    return await syncChapterTracking(project.projectDir, chapter, { force: body.force === true, throwOnError: true, reason: 'manual' })
  }

  /** 角色状态 + 时间线的独立查看数据：自动追踪记录、结构化表格、网状时间线事件。 */
  const trackingOverview = async () => {
    const project = await ensureProject()
    const auto = await readAutoTrackingState(project.projectDir)
    const runner = trackingQueues.get(String(project.projectDir))
    const stateFile = await resolveSettingFileForUpdate(project.projectDir, '角色状态')
    const timelineFile = await resolveSettingFileForUpdate(project.projectDir, '时间线')
    const timeline = parseTimelineMarkdown(timelineFile.text)
    return {
      ok: true,
      chapters: auto.chapters,
      running: runner !== undefined && runner.busy === true,
      pending: runner === undefined ? [] : [...runner.pending.keys()],
      state: {
        rel: stateFile.rel,
        exists: stateFile.existed,
        text: stateFile.text,
        rows: parseStateMarkdown(stateFile.text),
      },
      timeline: {
        rel: timelineFile.rel,
        exists: timelineFile.existed,
        text: timelineFile.text,
        events: timeline.events,
        threads: timeline.threads,
        chapters: timeline.chapters,
      },
    }
  }

  /** 手工修正角色状态 / 时间线记录；文件缺失时按模板创建。 */
  const trackingSave = async (body) => {
    const project = await ensureProject()
    const kind = String(body.kind ?? 'state')
    if (kind !== 'state' && kind !== 'timeline') throw new Error('只能保存角色状态或时间线')
    if (typeof body.text !== 'string' || body.text.trim() === '') throw new Error('记录不能保存为空')
    const key = kind === 'timeline' ? '时间线' : '角色状态'
    const file = await resolveSettingFileForUpdate(project.projectDir, key)
    const wrote = await writeTrackingFile(project.projectDir, file, body.text, key)
    return { ok: true, changed: wrote.changed, backup: wrote.backup, rel: file.rel }
  }

  // ══════════════════════════════════════════════════════════
  // 一致性检查：纯规则，不调模型
  // ══════════════════════════════════════════════════════════
  const consistencyCheck = async () => {
    const project = await ensureProject()
    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => a.chapter - b.chapter)

    // 人物卡
    let people = []
    try {
      people = await W.readPeople(project.projectDir)
    } catch {
      people = []
    }
    // 用「姓名 + 别称」去匹配正文：只认全名的话，写「李哥」就查不出来
    const armed = enrichPeople(people)
    const cardNames = armed.map((p) => String(p.name).trim()).filter((n) => n !== '')
    const checkPairs = []
    for (const p of armed) {
      for (const n of p.allNames) {
        if (String(n).length >= 2) checkPairs.push({ name: p.name, token: String(n) })
      }
    }

    const issues = []

    for (const r of rows) {
      const text = await readTextSafe(r.path)
      if (text === '') continue
      const sumPath = summaryPathOf(project.projectDir, r.chapter)
      const sumInfo = await statSafe(sumPath)
      const sumText = sumInfo.exists ? await readTextSafe(sumPath) : ''
      const parsed = sumInfo.exists ? parseSummary(r.chapter, sumText) : { characters: [], hasHead: false }
      const recorded = new Set(parsed.characters.map((x) => String(x).trim()))

      // ① 正文里出现、总结却没记
      // 只在总结「有结构化头部」时才查：老总结没有 characters 字段，
      // 拿它比对必然全报漏记——那是索引没建起来，不是总结写漏了。
      if (sumInfo.exists && parsed.hasHead === true) {
        const missed = [...new Set(checkPairs.filter((p) => text.includes(p.token) && !recorded.has(p.name)).map((p) => p.name))]
        if (missed.length > 0) {
          issues.push({
            level: 'info',
            code: '总结漏记',
            chapter: r.chapter,
            message: '第' + String(r.chapter) + '章正文出现了「' + missed.join('、') + '」，但该章总结的出场人物里没有。要么总结该补，要么这个名字只是碰巧同字。',
          })
        }
      }

      // ② 有卡的角色在正文出现，但这一章没有总结
      if (!sumInfo.exists) {
        const appeared = [...new Set(checkPairs.filter((p) => text.includes(p.token)).map((p) => p.name))]
        if (appeared.length > 0) {
          issues.push({
            level: 'warn',
            code: '缺总结',
            chapter: r.chapter,
            message: '第' + String(r.chapter) + '章还没写剧情总结，这一章的出场人物与伏笔都没进索引。',
          })
        }
      }
    }

    // ③ 总结里出现但没卡的人
    const index = await peopleIndex()
    const unknown = index.unknown
    if (unknown.length > 0) {
      issues.push({
        level: 'info',
        code: '无卡角色',
        names: unknown.slice(0, 20),
        message: '这些人在剧情总结里反复出现，但没有角色卡：' + unknown.slice(0, 12).join('、') + (unknown.length > 12 ? ' 等 ' + String(unknown.length) + ' 人' : '') + '。开新章时模型没有他们的资料，容易前后编得不一样。',
      })
    }

    // ④ 有卡但从没在总结里出场
    // 索引不完整时这条必然是误报（人都没被索引到，当然显示"未登场"），
    // 等头部补齐到六成以上再报。
    if (index.silent.length > 0 && index.headCoverage > 0.6) {
      issues.push({
        level: 'info',
        code: '未登场',
        message: '这些角色有卡，但在已有总结里一次都没出场：' + index.silent.slice(0, 12).join('、') + (index.silent.length > 12 ? ' 等' : '') + '。',
      })
    }

    // ⑤ 总结缺头部（索引不全的直接原因）
    const headMissing = await summaryHeadsMissing()
    if (headMissing.missing.length > 0) {
      issues.push({
        level: 'warn',
        code: '总结缺索引头',
        message: '有 ' + String(headMissing.missing.length) + ' 章总结没有结构化头部（第 ' + headMissing.missing.map((x) => x.chapter).slice(0, 10).join('、') + (headMissing.missing.length > 10 ? '…' : '') + ' 章），这些章的人物与伏笔索引不到。用「补全索引头」可以只补头部、不重写正文。',
      })
    }

    return {
      ok: true,
      issues,
      names: unknown,
      peopleCount: cardNames.length,
      chapterCount: rows.length,
    }
  }

  // ══════════════════════════════════════════════════════════
  // 情节体检：张力曲线 / 伏笔欠账 / 结构问题
  // ══════════════════════════════════════════════════════════
  /** 把全书材料读成 plot 模块要的形状 */
  const plotInputs = async (project) => {
    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => a.chapter - b.chapter)
    const chapters = []
    let totalChars = 0
    for (const r of rows) {
      if (totalChars > 3_000_000) break
      const text = await readTextSafe(r.path)
      totalChars += charCount(text)
      chapters.push({ chapter: r.chapter, title: r.title, text })
    }
    const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
    // parseOutline 返回 { chapters }，不是数组
    let outline = []
    try {
      const parsed = outlineText === '' ? { chapters: [] } : PLOT.parseOutline(outlineText)
      outline = Array.isArray(parsed.chapters) ? parsed.chapters : []
    } catch {
      outline = []
    }
    const summaries = []
    for (const r of rows) {
      const t = await readTextSafe(join(project.projectDir, '剧情', '第' + String(r.chapter) + '章 剧情总结.md'))
      if (t !== '') summaries.push({ chapter: r.chapter, text: t })
    }
    return { chapters, outline, summaries, outlineChars: charCount(outlineText) }
  }

  const plotAnalysis = async () => {
    const project = await ensureProject()
    const input = await plotInputs(project)
    const tensions = PLOT.buildTensionSeries({
      chapters: input.chapters,
      outline: input.outline,
      summaries: input.summaries,
    })
    let debts = []
    let issues = []
    try {
      debts = PLOT.foreshadowDebts({ outline: input.outline, chapters: input.chapters, summaries: input.summaries })
    } catch {
      debts = []
    }
    // 伏笔名字清洗：大纲里「埋：」后面往往是一整句，解析器会按标点切碎，
    // 切出来的碎片（半个括号、只有右引号）对作者没用，这里过滤掉。
    const tidyDebts = (raw) => {
      const out = []
      const seen = new Set()
      for (const d of raw) {
        if (d === null || typeof d !== 'object') continue
        let name = String(d.name ?? '')
          .replace(/^["'“”‘’\s]+/u, '')
          .replace(/["'“”‘’\s]+$/u, '')
          .replace(/[，。；、,;]+$/u, '')
          .trim()
        // 括号必须成对，否则是切碎的残片
        const left = (name.match(/[（(]/gu) || []).length
        const right = (name.match(/[）)]/gu) || []).length
        if (left !== right) continue
        if (name.length < 2 || name.length > 24) continue
        if (seen.has(name)) continue
        seen.add(name)
        out.push({ ...d, name })
      }
      // 超期的排前面，同状态按埋下的章号
      out.sort((a, b) => {
        if (a.overdue !== b.overdue) return a.overdue ? -1 : 1
        return (a.plantedChapter || 0) - (b.plantedChapter || 0)
      })
      return out
    }

    let metrics = null
    try {
      // detectPlotIssues 返回 { findings, metrics }
      const diag = PLOT.detectPlotIssues({
        chapters: input.chapters,
        outline: input.outline,
        summaries: input.summaries,
        tensions,
      })
      issues = Array.isArray(diag.findings) ? diag.findings : []
      metrics = diag.metrics === undefined ? null : diag.metrics
    } catch {
      issues = []
    }
    const cleanDebts = tidyDebts(debts)

    // 结构问题分两类：
    // - 「伏笔超期」原本是一条伏笔一个问题，几百条会淹掉真正重要的（中段塌陷、全程平缓），
    //   这里合并成一条汇总，细目交给下面的伏笔清单。
    // - 其余问题原样保留，按严重程度排序。
    const overdue = cleanDebts.filter((d) => d.overdue === true)
    const others = issues.filter((x) => x !== null && typeof x === 'object' && x.code !== '伏笔超期')
    const rank = (lv) => (lv === 'warn' ? 0 : lv === 'info' ? 1 : 2)
    others.sort((a, b) => rank(a.level) - rank(b.level))
    const summary =
      overdue.length === 0
        ? []
        : [
            {
              level: 'warn',
              code: '伏笔超期',
              chapter: overdue[0].plantedChapter === undefined ? null : overdue[0].plantedChapter,
              message:
                '有 ' +
                String(overdue.length) +
                ' 条伏笔还没收，最早的一条在第 ' +
                String(overdue[0].plantedChapter) +
                ' 章埋下。在下方「伏笔」清单里逐条看。',
            },
          ]
    return {
      ok: true,
      tensions,
      debts: cleanDebts,
      overdueCount: overdue.length,
      rawDebtCount: debts.length,
      issues: [...summary, ...others],
      metrics,
      stats: {
        chapters: input.chapters.length,
        summaries: input.summaries.length,
        outlineChars: input.outlineChars,
        outlineNodes: input.outline.length,
      },
    }
  }

  // ══════════════════════════════════════════════════════════
  // 提炼规律：标注 → 模型压成规律 → 采纳进档案
  // ══════════════════════════════════════════════════════════
  const DISTILL_FILE = 'distill.json'
  const distillPathOf = (projectDir) => join(cx.stateDirOf(projectDir), DISTILL_FILE)

  const markKeyOf = (chapter, file, index) => String(chapter) + '|' + String(file) + '|' + String(index)

  const readDistilled = async (projectDir) => {
    const data = await readJsonSafe(distillPathOf(projectDir))
    const marks = data !== null && Array.isArray(data.marks) ? data.marks : []
    return { marks, history: data !== null && Array.isArray(data.history) ? data.history : [] }
  }

  /** 全书所有候选稿上的好/坏标注，按章序、稿件名、段序排列 */
  const collectMarked = async (projectDir) => {
    const root = draftsRoot(projectDir)
    const dirs = await cx.listDirs(root)
    const out = []
    const chapters = []
    for (const d of dirs) {
      const m = /第\s*([0-9]+)\s*章/u.exec(d)
      if (m !== null) chapters.push({ chapter: Number(m[1]), dirName: d })
    }
    chapters.sort((a, b) => a.chapter - b.chapter)
    for (const c of chapters) {
      const items = await readCandidateDir(join(root, c.dirName))
      for (const it of items) {
        for (let i = 0; i < it.segments.length; i += 1) {
          const mk = it.segMarks[i]
          if (mk !== 'good' && mk !== 'bad') continue
          out.push({ file: it.name, chapter: c.chapter, index: i, mark: mk, text: it.segments[i] })
        }
      }
    }
    return out
  }

  const distillPending = async () => {
    const project = await ensureProject()
    const all = await collectMarked(project.projectDir)
    const { marks, history } = await readDistilled(project.projectDir)
    const done = new Set(marks.map((x) => String(x)))
    const pending = all.filter((x) => !done.has(markKeyOf(x.chapter, x.file, x.index)))
    return {
      ok: true,
      total: all.length,
      good: all.filter((x) => x.mark === 'good').length,
      bad: all.filter((x) => x.mark === 'bad').length,
      pending: pending.length,
      pendingGood: pending.filter((x) => x.mark === 'good').length,
      pendingBad: pending.filter((x) => x.mark === 'bad').length,
      lastRun: history.length === 0 ? '' : history[history.length - 1].at,
    }
  }

  const distillRun = async () => {
    const project = await ensureProject()
    const all = await collectMarked(project.projectDir)
    if (all.length === 0) throw new Error('全书还没有标注：先在候选稿里逐段点 👍 / 👎')
    const { marks } = await readDistilled(project.projectDir)
    const done = new Set(marks.map((x) => String(x)))
    const pending = all.filter((x) => !done.has(markKeyOf(x.chapter, x.file, x.index)))
    // 没有新标注时，退回用全部标注重来一次（作者可能想换个说法重提）
    const source = pending.length > 0 ? pending : all

    const input = buildDistillInput(source)
    if (input.text.trim() === '') throw new Error('没有可提炼的段落')

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: DISTILL_SYSTEM,
      user: '以下是作者标注的段落，请压成规律：\n\n' + input.text,
      maxTokens: DISTILL_LIMITS.maxOutputTokens,
      timeoutMs: DISTILL_LIMITS.timeoutMs,
    })

    const rawPath = join(cx.stateDirOf(project.projectDir), '开新章原始输出', '提炼规律.md')
    await mkdir(dirname(rawPath), { recursive: true })
    await writeFile(rawPath, ['# 提炼规律 · 原始输出', '', '> 模型：' + route.provider + '/' + route.model + ' · 结束原因：' + answer.finish, '', answer.text === '' ? '（模型没有输出）' : answer.text, ''].join('\n'), 'utf8')

    const items = parseDistillOutput(answer.text)
    if (items.length === 0) {
      throw new Error('没解析出规律（' + (finishReason(answer.finish, answer.text) || '格式没对上') + '）：原话见 ' + rawPath)
    }
    // 把「（来自 3、7）」的编号翻译成具体段落，作者能回看
    const withEvidence = items.map((it, i) => ({
      id: 'r' + String(i),
      mark: it.mark,
      text: it.text,
      evidence: it.sources
        .map((n) => input.refs[n - 1])
        .filter((x) => x !== undefined)
        .map((x) => ({ chapter: x.chapter, file: x.file, index: x.index, text: x.text })),
    }))
    // 把这次用到的标注记为已提炼，下次只提新的
    const usedKeys = input.refs.map((x) => markKeyOf(x.chapter, x.file, x.index))
    const nextMarks = [...new Set([...marks, ...usedKeys])]
    const prev = await readDistilled(project.projectDir)
    await writeFile(
      distillPathOf(project.projectDir),
      JSON.stringify({ marks: nextMarks, history: [...prev.history, { at: new Date().toISOString(), model: route.provider + '/' + route.model, used: input.refs.length, produced: items.length }] }, null, 2) + '\n',
      'utf8',
    )

    return {
      ok: true,
      rules: withEvidence,
      model: route.provider + '/' + route.model,
      usedSegments: input.used,
      totalSegments: input.total,
      rawPath,
    }
  }

  const distillApply = async (body) => {
    const project = await ensureProject()
    const picked = Array.isArray(body.rules) ? body.rules : []
    const items = picked.filter((x) => x !== null && typeof x === 'object' && typeof x.text === 'string' && (x.mark === 'good' || x.mark === 'bad'))
    if (items.length === 0) throw new Error('没有勾选任何规律')

    const path = await cx.profilePath(project.projectDir)
    const prof = await cx.readProfile(path)
    const merged = mergeRulesIntoProfile(prof.text, items)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, merged.text, 'utf8')

    return { ok: true, path, added: merged.added, addedGood: merged.addedGood, addedBad: merged.addedBad, chars: charCount(merged.text) }
  }
  // ══════════════════════════════════════════════════════════
  // 设定文件（大纲 / 设定 / 人物 / 剧情总结）
  // ══════════════════════════════════════════════════════════

  // ── 文件归属：把清单项绑到具体文件上 ──
  const FILE_MAP = '文件归属.json'
  const fileMapPathOf = (projectDir) => join(cx.stateDirOf(projectDir), FILE_MAP)

  const readFileMap = async (projectDir) => {
    const data = await readJsonSafe(fileMapPathOf(projectDir))
    return data !== null && typeof data === 'object' ? data : {}
  }

  const writeFileMap = async (projectDir, map) => {
    const p = fileMapPathOf(projectDir)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, JSON.stringify(map, null, 2) + '\n', 'utf8')
    return p
  }

  // ══════════════════════════════════════════════════════════
  // 角色别称：一个小名认不出，整条索引就漏人
  // ══════════════════════════════════════════════════════════
  /** 角色卡里可能写别称的字段名 */
  const ALIAS_KEYS = ['别称', '别名', '小名', '曾用名', '外号', '称呼', 'aliases', 'alias', 'nickname']

  /** 从一张卡里抽出别称列表 */
  const aliasesOf = (raw) => {
    const out = []
    if (raw === null || typeof raw !== 'object') return out
    for (const k of ALIAS_KEYS) {
      const v = raw[k]
      if (typeof v === 'string') {
        out.push(...v.split(/[,，、/|；;\s]+/u))
      } else if (Array.isArray(v)) {
        for (const x of v) if (typeof x === 'string') out.push(x)
      }
    }
    return [...new Set(out.map((x) => x.trim()).filter((x) => x !== '' && x.length <= 12))]
  }

  /**
   * 给人物列表补上 aliases / allNames。
   * allNames = 姓名 + 别称，所有「这个名字出现了吗」的判断都用它。
   */
  const enrichPeople = (people) => {
    return (Array.isArray(people) ? people : []).map((p) => {
      const aliases = aliasesOf(p.raw)
      const name = String(p.name == null ? '' : p.name).trim()
      const allNames = [...new Set([name, ...aliases].filter((x) => x !== ''))]
      return { ...p, aliases, allNames }
    })
  }

  /**
   * 从正文里猜别称。
   * 做法保守：只试几种中文里最常见的称呼构词，且要求出现达到阈值，
   * 结果一律作为「建议」交给作者确认，不自动写进卡。
   */
  const peopleSuggestAliases = async (body) => {
    const project = await ensureProject()
    const minHits = Number.isInteger(body.minHits) ? body.minHits : 3
    const people = enrichPeople(await W.readPeople(project.projectDir))
    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const texts = []
    for (const r of ws.chapters || []) {
      const t = await readTextSafe(r.path)
      if (t !== '') texts.push({ chapter: r.chapter, text: t })
    }
    if (texts.length === 0) return { ok: true, candidates: [], scanned: 0 }

    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const SUFFIXES = ['公子', '少爷', '先生', '小姐', '老师', '总', '哥', '姐', '爷', '叔', '姨', '老板', '夫人']
    const existing = new Set()
    for (const p of people) for (const n of p.allNames) existing.add(n)

    const found = []
    for (const p of people) {
      const name = String(p.name)
      if (name.length < 2) continue
      const surname = name.slice(0, 1)
      const given = name.slice(1)
      const tries = new Set()
      for (const suf of SUFFIXES) tries.add(surname + suf)
      tries.add('小' + surname)
      tries.add('老' + surname)
      if (given.length >= 1 && given !== name) tries.add(given)
      if (given.length >= 2) tries.add('小' + given)

      for (const t of tries) {
        if (existing.has(t)) continue
        if (t.length < 2) continue
        const re = new RegExp(escapeRe(t), 'gu')
        let hits = 0
        const where = []
        for (const c of texts) {
          const n = (c.text.match(re) || []).length
          if (n > 0) {
            hits += n
            where.push(c.chapter)
          }
        }
        if (hits < minHits) continue

        // 光看构词不够：「萧先生」同姓两个人都可能。
        // 这里把每次出现的前后文抓出来，再统计这段窗口里还出现过谁——
        // 作者看一眼上下文就知道指的是哪一个。
        const allNames = []
        for (const q of people) for (const n2 of q.allNames) allNames.push(n2)
        const contexts = []
        for (const c of texts) {
          if (contexts.length >= 3) break
          let from = 0
          for (;;) {
            if (contexts.length >= 3) break
            const idx = c.text.indexOf(t, from)
            if (idx === -1) break
            const winStart = Math.max(0, idx - 50)
            const winEnd = Math.min(c.text.length, idx + t.length + 50)
            const win = c.text.slice(winStart, winEnd)
            const nearNames = [...new Set(allNames.filter((n2) => n2 !== t && n2.length >= 2 && win.includes(n2)))]
            contexts.push({
              chapter: c.chapter,
              alias: t,
              before: c.text.slice(Math.max(0, idx - 26), idx).replace(/\s+/gu, ''),
              after: c.text.slice(idx + t.length, idx + t.length + 26).replace(/\s+/gu, ''),
              nearNames,
            })
            from = idx + t.length
          }
        }
        // 共现投票：这段窗口里最常一起出现的角色，很可能就是这个称呼指的人
        const vote = new Map()
        for (const ctx of contexts) {
          for (const n2 of ctx.nearNames) vote.set(n2, (vote.get(n2) || 0) + 1)
        }
        const ranked = [...vote.entries()].sort((a, b) => b[1] - a[1])
        const guess = ranked.length === 0 ? null : ranked[0][0]
        found.push({
          name,
          alias: t,
          hits,
          chapters: where.slice(0, 10),
          contexts,
          guess,
          guessHits: ranked.length === 0 ? 0 : ranked[0][1],
        })
      }
    }
    // 同一个称呼命中多个人（同姓父子最常见）：标出来，让作者自己定
    const byAlias = new Map()
    for (const f of found) {
      if (!byAlias.has(f.alias)) byAlias.set(f.alias, [])
      byAlias.get(f.alias).push(f.name)
    }
    for (const f of found) {
      const owners = byAlias.get(f.alias)
      if (owners.length > 1) {
        f.conflict = true
        f.owners = owners
        // 如果上下文共现已经明确指向某一个人，把它标成「建议」
        f.suggested = f.guess === f.name && f.guessHits >= 2
      }
    }
    found.sort((a, b) => {
      if (a.conflict !== b.conflict) return a.conflict ? 1 : -1
      return b.hits - a.hits
    })
    return { ok: true, candidates: found, scanned: texts.length, peopleCount: people.length }
  }

  /**
   * 给一个还没建卡的角色生成卡片草稿。
   *
   * 不写盘：先生成、给作者看、确认了再存。
   * 材料来自：正文里提到他的段落、大纲里提到他的行。
   */
  const peopleCardDraft = async (body) => {
    const project = await ensureProject()
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要指定角色名')

    const people = await W.readPeople(project.projectDir)
    const hit = people.find((x) => String(x.name).trim() === name)
    if (hit !== undefined) throw new Error('已经有这个角色的卡了：' + name)

    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => a.chapter - b.chapter)

    // 1) 正文里提到他的段落
    const evidence = []
    for (const r of rows) {
      const t = await readTextSafe(r.path)
      if (!t.includes(name)) continue
      const paras = t
        .split(/\n+/u)
        .map((x) => x.trim())
        .filter((x) => x !== '' && x.includes(name))
      if (paras.length === 0) continue
      evidence.push({ chapter: r.chapter, paras: paras.slice(0, 3) })
    }
    if (evidence.length === 0) {
      throw new Error('正文里找不到「' + name + '」，没法凭空造一张卡')
    }

    // 2) 大纲里提到他的行
    const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
    const outlineHits = outlineText
      .split(/\n+/u)
      .map((x) => x.trim())
      .filter((x) => x !== '' && x.includes(name))
      .slice(0, 6)

    // 2b) 设定类文件里提到他的行：世界观、主要人物列表、写作口径、原始设定案、立项。
    // 只靠正文推卡片，容易漏掉「世界观里写死的种族规则」「主要人物列表里的关系」「口径里的名字禁忌」。
    const settingRel = ['人物/主要人物列表.json']
    for (const key of ['世界观', '核心设定', '世界涌现', '写作规则', '写作口径', '立项', '分卷大纲', '时间线', '角色状态', '道具与伏笔']) {
      const spec = CHECK_SPEC.find((x) => x.key === key)
      if (spec === undefined || spec.multi === true) continue
      settingRel.push(String(spec.def), ...(spec.alts === undefined ? [] : spec.alts.map(String)))
    }
    const settingHits = []
    for (const rel of settingRel) {
      const text = await readTextSafe(join(project.projectDir, rel))
      if (text === '') continue
      const lines = text
        .split(/\n+/u)
        .map((x) => x.trim())
        .filter((x) => x !== '' && x.includes(name))
      if (lines.length === 0) continue
      settingHits.push({ rel, lines: lines.slice(0, 4) })
    }

    // 3) 已有的卡当格式样例
    const sample = people.find((x) => String(x.importance == null ? '' : x.importance).includes('配角')) || people[0]
    // 只给字段名，不给内容：既不浪费 token，也避免模型照着抄别人的设定
    const sampleKeys = sample === undefined ? [] : Object.keys(sample.raw || {})
    const sampleJson = sampleKeys.length === 0 ? '' : JSON.stringify(sampleKeys)

    const material = [
      '【这个角色在正文里出现过的段落】',
      ...evidence.map((e) => '· 第' + String(e.chapter) + '章：' + e.paras.join(' / ')),
      '',
      '【大纲里提到他的地方】',
      outlineHits.length === 0 ? '（没有）' : outlineHits.map((x) => '· ' + x).join('\n'),
      '',
      '【设定资料里提到他的地方】',
      settingHits.length === 0
        ? '（没有）'
        : settingHits.map((s) => '《' + s.rel + '》\n' + s.lines.map((x) => '· ' + x).join('\n')).join('\n'),
      '',
      '【这本书已有角色卡用的字段名】',
      sampleJson === '' ? '（这本书还没有别的卡，你按人物卡该有的字段自己定）' : sampleJson,
    ].join('\n')

    const system = [
      '你在给一部小说补一张人物卡。',
      '这个角色在正文里出现过，但作者还没给他建卡。',
      '',
      '规则：',
      '1. **人物卡至少包含：姓名、定位（主角/配角/反派）、性别、性格、种族、职业、人物关系；**',
      '   再按这本书的类型补充有用字段（兽人要「兽族」，仙侠要「境界」，都市可加「年龄」，悬疑可写「可疑之处」），',
      '   只保留对这部书有用、能防止前后写矛盾的字段。',
      '2. 如果材料里给了「已有角色卡用的字段名」，照它来，保持全书一致；',
      '   没给样例就自己定。',
      '3. 无论什么类型，「姓名」必须有；「备注」建议留着，写容易忘的点',
      '   （怎么称呼他、和谁有关系、有什么特征）。',
      '4. 材料里有「设定资料里提到他的地方」：与正文冲突时，以正文里已经发生的事为准；',
      '   正文没写到的细节，再参考世界观、人物关系、写作口径里的称呼与禁忌。',
      '5. 只写材料里能看出来的东西。看不出来的字段留空字符串，不要编。',
      '6. 只输出 JSON 对象，不要解释，不要 markdown 代码围栏。',
    ].join('\n')

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system,
      user: '角色名：' + name + '\n\n' + material,
      maxTokens: 1600,
      timeoutMs: 120000,
    })

    // 原始输出留档
    const rawPath = join(cx.stateDirOf(project.projectDir), '建卡原始输出', name + '.md')
    await mkdir(dirname(rawPath), { recursive: true })
    await writeFile(
      rawPath,
      ['# ' + name + ' 建卡 · 原始输出', '', '> 模型：' + route.provider + '/' + route.model, '', answer.text, ''].join('\n'),
      'utf8',
    )

    // 4) 解析 JSON（模型可能带围栏）
    let text = String(answer.text == null ? '' : answer.text).trim()
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/u)
    if (fence !== null) text = fence[1].trim()
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('模型没有输出 JSON，原始输出见：' + rawPath)
    let card = null
    try {
      card = JSON.parse(text.slice(start, end + 1))
    } catch (e) {
      throw new Error('模型输出的 JSON 解析失败：' + String(e.message) + '　原始输出见：' + rawPath)
    }
    if (card === null || typeof card !== 'object') throw new Error('模型返回的不是对象')
    card['姓名'] = name

    return {
      ok: true,
      name,
      card,
      evidence: {
        chapters: evidence.map((e) => e.chapter),
        paragraphs: evidence.reduce((n, e) => n + e.paras.length, 0),
        outlineHits: outlineHits.length,
        settingFiles: settingHits.map((s) => s.rel),
        settingHits: settingHits.reduce((n, s) => n + s.lines.length, 0),
      },
      model: route.provider + '/' + route.model,
    }
  }

  /**
   * 只猜一个字段。
   *
   * 「兽族不知道填什么」「职业想不出来」——整张卡重生成太重，
   * 这里只针对一个字段，把它填上。材料照旧来自正文与大纲，
   * 但还会参考「同书其他角色这个字段是怎么填的」，保持全书一致。
   */
  const peopleFieldGuess = async (body) => {
    const project = await ensureProject()
    const name = String(body.name == null ? '' : body.name).trim()
    const field = String(body.field == null ? '' : body.field).trim()
    if (name === '') throw new Error('要指定角色名')
    if (field === '') throw new Error('要指定字段名')
    const current = String(body.current == null ? '' : body.current).trim()

    const ws = await W.readWorkspace(project.projectDir, { name: project.name, runsRoot: project.runsRoot })
    const rows = (ws.chapters || []).slice().sort((a, b) => a.chapter - b.chapter)

    // 这个角色出现过的段落
    const evidence = []
    for (const r of rows) {
      const t = await readTextSafe(r.path)
      if (!t.includes(name)) continue
      const paras = t
        .split(/\n+/u)
        .map((x) => x.trim())
        .filter((x) => x !== '' && x.includes(name))
      if (paras.length === 0) continue
      evidence.push({ chapter: r.chapter, paras: paras.slice(0, 2) })
      if (evidence.length >= 4) break
    }
    if (evidence.length === 0) throw new Error('正文里找不到「' + name + '」，没法猜')

    // 大纲里提到他的
    const outlineText = await readTextSafe(join(project.projectDir, '大纲.md'))
    const outlineHits = outlineText
      .split(/\n+/u)
      .map((x) => x.trim())
      .filter((x) => x !== '' && x.includes(name))
      .slice(0, 4)

    // 同书其他角色这个字段填了什么（保持风格一致的关键）
    const people = await enrichPeople(await W.readPeople(project.projectDir))
    const samples = []
    for (const q of people) {
      if (String(q.name).trim() === name) continue
      const v = q.raw === null || q.raw === undefined ? undefined : q.raw[field]
      const s = typeof v === 'string' ? v.trim() : ''
      if (s === '') continue
      samples.push(String(q.name) + '：' + s.slice(0, 40))
      if (samples.length >= 8) break
    }

    // 设定资料里提到他的地方（世界观常直接写着兽族/势力/境界，比正文更权威）
    const settingRel = ['设定/世界观.md', '人物/主要人物列表.json', '设定/_口径.md']
    const settingHits = []
    for (const rel of settingRel) {
      const text = await readTextSafe(join(project.projectDir, rel))
      if (text === '') continue
      const lines = text
        .split(/\n+/u)
        .map((x) => x.trim())
        .filter((x) => x !== '' && x.includes(name))
      if (lines.length > 0) settingHits.push({ rel, lines: lines.slice(0, 3) })
    }

    const material = [
      '【这个角色在正文里出现过的段落】',
      ...evidence.map((e) => '· 第' + String(e.chapter) + '章：' + e.paras.join(' / ')),
      '',
      '【大纲里提到他的地方】',
      outlineHits.length === 0 ? '（没有）' : outlineHits.map((x) => '· ' + x).join('\n'),
      '',
      '【设定资料里提到他的地方】',
      settingHits.length === 0
        ? '（没有）'
        : settingHits.map((s) => '《' + s.rel + '》\n' + s.lines.map((x) => '· ' + x).join('\n')).join('\n'),
      '',
      '【同书其他角色的「' + field + '」是怎么填的】',
      samples.length === 0 ? '（暂无参考）' : samples.map((x) => '· ' + x).join('\n'),
    ].join('\n')

    const system = [
      '你在帮作者填小说人物卡的某一个字段。',
      '',
      '规则：',
      '1. 材料里有依据就照实说；没有依据但同书其他角色这个字段有规律，就按规律给一个合理的值。',
      '2. **设定资料里的写法比正文更权威**：世界观写死的种族/势力/境界、口径里的称呼，照它来；',
      '   正文里顺口提的和设定冲突时，以设定为准。',
      '3. 只输出这个字段的值本身，不要字段名，不要解释，不要引号，不要句号。',
      '4. 尽量短：一个词或一个短语（不超过 20 字）。',
      '5. 完全没有任何线索时，给一个最普通、不抢戏的设定。',
    ].join('\n')

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system,
      user: '角色名：' + name + '\n字段名：' + field + '\n当前值：' + (current === '' ? '（空）' : current) + '\n\n' + material,
      maxTokens: 200,
      timeoutMs: 60000,
    })

    let value = String(answer.text == null ? '' : answer.text).trim()
    // 模型偶尔会带前缀或引号，清一下
    value = value.replace(/^["「『'"']/u, '').replace(/["」』'"']$/u, '').trim()
    value = value.replace(new RegExp('^' + field + '\\s*[:：]\\s*', 'u'), '').trim()
    if (value === '') throw new Error('模型没给出内容，再点一次试试')
    if (value.length > 60) value = value.slice(0, 60)

    return { ok: true, name, field, value, model: route.provider + '/' + route.model }
  }

  /** 写入一张角色卡（新卡或覆盖） */
  const peopleCardSave = async (body) => {
    const project = await ensureProject()
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要指定角色名')
    const card = body.card
    if (card === null || typeof card !== 'object' || Array.isArray(card)) throw new Error('卡片内容不合法')

    const dir = join(project.projectDir, '人物')
    await mkdir(dir, { recursive: true })
    const file = safeFileName(name) + '.json'
    const full = join(dir, file)
    const info = await statSafe(full)
    if (info.exists && body.overwrite !== true) throw new Error('已经有这个角色的卡了：' + file)

    if (info.exists) {
      const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      await writeFile(join(bakDir, file + ' ' + stampNow() + '.json'), await readTextSafe(full), 'utf8')
    }

    const finalCard = { ...card, 姓名: name }
    await writeFile(full, JSON.stringify(finalCard, null, 2) + '\n', 'utf8')
    return { ok: true, name, file, overwritten: info.exists === true }
  }

  /** 把确认的别称写进角色卡 */
  const peopleSetAliases = async (body) => {
    const project = await ensureProject()
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要指定角色')
    const aliases = Array.isArray(body.aliases) ? body.aliases.map((x) => String(x).trim()).filter((x) => x !== '') : []
    // 找到对应的卡文件
    const people = await W.readPeople(project.projectDir)
    const hit = people.find((p) => String(p.name).trim() === name)
    if (hit === undefined) throw new Error('没有这个角色的卡：' + name)
    const full = join(project.projectDir, '人物', hit.file)
    const info = await statSafe(full)
    if (!info.exists) throw new Error('卡文件不存在：' + hit.file)
    const raw = await readJsonSafe(full)
    if (raw === null || typeof raw !== 'object') throw new Error('卡文件不是合法 JSON：' + hit.file)
    // 备份
    const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    await writeFile(join(bakDir, hit.file + ' ' + stampNow() + '.json'), JSON.stringify(raw, null, 2), 'utf8')
    // 支持两种写法：给 aliases 就整体覆盖，给 add 就在原基础上追加
    const prevAliases = aliasesOf(raw)
    const toAdd = Array.isArray(body.add) ? body.add.map((x) => String(x).trim()).filter((x) => x !== '') : []
    const finalAliases = aliases.length > 0 ? aliases : [...new Set([...prevAliases, ...toAdd])]
    const next = { ...raw, 别称: finalAliases }
    await writeFile(full, JSON.stringify(next, null, 2) + '\n', 'utf8')
    return { ok: true, name, aliases: finalAliases, file: hit.file }
  }

  /** 这本书需要的资料类别 */
  /**
   * 设定文件清单。
   *
   * `def` 只是「默认该放哪」，不是唯一合法位置——作者的习惯千差万别，
   * 把大纲放进 设定/ 完全是合理做法。所以单文件项可以给一组 `alts`，
   * 按顺序找，谁在就用谁；多文件项可以给 `match`，名字对得上就算这一类。
   *
   * 「人物设定」「细纲」已从清单移除：人物关系由角色卡（人物/*.json）承担，
   * 旧书里残留的 设定/人物设定.md、细纲/ 不再展示，也不再读进写作流程。
   */
  const CHECK_SPEC = [
    {
      key: '全书大纲',
      def: '大纲.md',
      alts: ['设定/全书大纲.md', '设定/大纲.md', '设定/00-大纲.md', '设定/大纲/全书大纲.md', '设定/大纲/大纲.md'],
      note: '整本书的章节骨架，情节体检与开新章都读它',
    },
    {
      key: '分卷大纲',
      def: '设定/分卷大纲.md',
      alts: ['分卷大纲.md', '设定/分卷大纲/分卷大纲.md', '大纲/分卷大纲.md'],
      note: '每一卷的目标、起止章节与卷末钩子',
    },
    { key: '立项', def: '设定/立项.md', alts: ['立项.md', '设定/设定案.md'], note: '这本书要写什么、给谁看' },
    {
      key: '核心设定',
      def: '设定/核心设定.md',
      alts: ['核心设定.md', '设定/核心设定与钩子.md'],
      note: '核心冲突、钩子、卖点与主线',
    },
    {
      key: '世界涌现',
      def: '世界涌现.md',
      alts: ['设定/世界涌现.md', '设定/世界涌现与角色扮演.md'],
      note: '写稿总纲：把故事演出来，一角色一子智能体，不 OOC；主角是中心，支线连回主线',
      builtinReady: true,
    },
    { key: '世界观', def: '设定/世界观.md', alts: ['世界观.md', '设定/世界观设定.md', '设定/世界观设定集.md'], note: '世界背景、种族、势力、地点、规则' },
    {
      key: '时间线',
      def: '追踪/时间线.md',
      alts: ['设定/时间线.md', '时间线.md', '设定/追踪/时间线.md'],
      note: '所有人发生的故事都围绕这一条时间线，与主角们串在一起',
    },
    {
      key: '角色状态',
      def: '追踪/角色状态.md',
      alts: ['设定/角色状态.md', '角色状态.md', '设定/追踪/角色状态.md'],
      note: '每个角色当前的位置、身体、情绪、目标与已知信息',
    },
    {
      key: '人物卡',
      def: '人物/',
      alts: ['设定/人物/'],
      createHint: { dir: '人物', name: '' },
      exts: ['.json'],
      note: '主角、配角、反派；性别、性格、种族、职业与角色关系',
      multi: true,
    },
    { key: '写作口径', def: '设定/_口径.md', alts: ['设定/口径.md', '口径.md', '设定/写作口径.md'], note: '名字表、学校、称呼、禁忌与写作技法' },
    {
      key: '道具与伏笔',
      def: '设定/道具与伏笔.md',
      alts: ['设定/道具与增益台账.md', '设定/道具与台账.md', '道具与增益台账.md', '设定/道具与伏笔台账.md', '道具与伏笔.md'],
      note: '道具、钱、伏笔与回收',
    },
    { key: '项目说明', def: '说明.md', note: '作品结构、目录约定、给接手的人看的', builtinReady: true },
    { key: '写作规则', def: '写作规则.md', alts: ['设定/写作规则.md', '设定/_写作规则.md'], note: '写稿硬规则：优先级、资料读取、节奏、角色扮演与文风', builtinReady: true },
    {
      key: '剧情总结',
      def: '剧情/',
      createHint: { dir: '剧情', name: '' },
      exts: ['.md'],
      note: '每写完一章就写一份，写下一章时自动带进前情',
      multi: true,
    },
  ]

  /**
   * 已移除的旧资料（“人物设定”与“细纲”）。
   *
   * 文件留在磁盘上不动，但不再出现在设定清单 / 其他文件里，也不参与扫描和写作流程：
   * - 人物设定：人物关系已经写在角色卡（人物/*.json）的「人物关系」字段里；
   * - 细纲：写作包与开新章都不再读它。
   */
  const isLegacySpecFile = (rel, name) => {
    const low = String(rel === undefined || rel === null ? '' : rel).replace(/\\/gu, '/')
    const base = String(name === undefined || name === null ? '' : name)
    if (/细纲/u.test(low) || /细纲/u.test(base)) return true
    if (/(^|\/)(人物设定|人物总表)\.md$/u.test(low) || /人物设定/u.test(base) || /人物总表/u.test(base)) return true
    if (low === '人物.md' || low === '设定/人物.md') return true
    if (/(^|\/)(00-原始设定案)\.md$/u.test(low) || /原始设定案/u.test(base)) return true
    return false
  }

  // ══════════════════════════════════════════════════════════
  // 目录浏览：设置里不该靠手打路径
  // ══════════════════════════════════════════════════════════

  /**
   * 看一个目录像什么。
   * 只读目录项，不读文件内容，所以很快也很安全。
   */
  const probeDir = async (fullPath) => {
    let entries
    try {
      entries = await readdir(fullPath, { withFileTypes: true })
    } catch {
      return null
    }
    const dirs = []
    const files = []
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      if (e.isDirectory()) dirs.push(e.name)
      else if (e.isFile()) files.push(e.name)
    }
    const dset = new Set(dirs)
    const fset = new Set(files)

    const marks = []
    if (dset.has('正文') || dset.has('章节')) marks.push('正文')
    if (dset.has('剧情')) marks.push('剧情')
    if (dset.has('设定')) marks.push('设定')
    if (dset.has('人物')) marks.push('人物')
    if (fset.has('大纲.md')) marks.push('大纲')

    // 判断这个目录本身是什么
    let kind = null
    let kindLabel = ''
    const isCandidateDeep = fullPath.split(/[\\/]/u).includes('候选稿')
    if (marks.includes('正文') || marks.includes('剧情') || marks.includes('大纲')) {
      kind = 'project'
      kindLabel = '作品根'
    } else if (isCandidateDeep && /第\s*\d+\s*章/u.test(basename(fullPath))) {
      kind = 'candidates'
      kindLabel = '候选目录'
    } else if (isCandidateDeep) {
      kind = 'candidates'
      kindLabel = '候选稿文件夹'
    }

    // 有 .dsh-novel-studio 说明里面还有东西
    const hasPluginData = entries.some((e) => e.name === '.dsh-novel-studio')

    return {
      path: fullPath,
      name: basename(fullPath),
      kind,
      kindLabel,
      marks,
      hasPluginData,
      dirs: dirs.slice(0, 200),
      fileCount: files.length,
    }
  }

  /**
   * 扫描起点。
   *
   * 不能从「当前作品」开始扫——那样只能看到这本书内部，
   * 隔壁的兄弟作品（比如 novels/ 下的另一本）根本扫不到。
   * 所以从当前作品的父目录起，并再往上兜一层，取一个能覆盖兄弟目录的位置。
   */
  const defaultBrowseRoot = async () => {
    try {
      const project = await ensureProject()
      // 当前作品的父目录：兄弟作品就在这一层或再下一层
      return dirname(project.projectDir)
    } catch {
      /* 没配作品就从用户目录找 */
    }
    const home = process.env.USERPROFILE || process.env.HOME || ''
    const docs = join(home, 'Documents')
    try {
      await readdir(docs)
      return docs
    } catch {
      return home
    }
  }

  /**
   * 列一个目录下的子文件夹，顺带标出哪些像作品/候选稿。
   * 设置页的「浏览」用它。
   */
  /** 新建作品：在当前目录下按约定搭好骨架（正文/剧情/人物/设定 + 大纲.md） */
  const workCreate = async (body) =>
    createWorkFolder({
      parent: body.parent,
      name: body.name,
      probeDir,
      defaultBrowseRoot,
    })

  /** 把选中的已有目录直接当作品：缺的骨架补齐，已有的不动 */
  const workInit = async (body) => initWorkFolder({ path: body.path })

  const dirList = async (body) => {
    const raw = String(body.path == null ? '' : body.path).trim()
    const target = raw === '' ? await defaultBrowseRoot() : raw
    const self = await probeDir(target)
    if (self === null) {
      // 可能是「刚在对话框里输入的新名字还没落盘」，也可能是打错了。
      // 父目录能读就告诉界面「这个文件夹还不存在」，让它问一句要不要建。
      const parentDir = dirname(target)
      const parentProbe = parentDir === target ? null : await probeDir(parentDir)
      if (parentProbe !== null) {
        return {
          ok: true,
          missing: true,
          path: target,
          name: basename(target),
          parent: parentDir,
          items: [],
        }
      }
      throw new Error('读不到这个目录：' + target)
    }

    const items = []
    for (const name of self.dirs) {
      const child = await probeDir(join(target, name))
      if (child === null) continue
      items.push({
        name: child.name,
        path: child.path,
        kind: child.kind,
        kindLabel: child.kindLabel,
        marks: child.marks,
        hasPluginData: child.hasPluginData,
      })
    }
    // 识别出来的排前面
    items.sort((a, b) => {
      const rank = (x) => (x.kind === 'project' ? 0 : x.kind === 'candidates' ? 1 : 2)
      const d = rank(a) - rank(b)
      return d !== 0 ? d : a.name.localeCompare(b.name, 'zh')
    })

    return {
      ok: true,
      path: target,
      name: self.name,
      parent: dirname(target) === target ? '' : dirname(target),
      self: {
        kind: self.kind,
        kindLabel: self.kindLabel,
        marks: self.marks,
        fileCount: self.fileCount,
      },
      items,
    }
  }

  /**
   * 从某个起点往下扫，把像作品的、像候选目录的都揪出来。
   * 深度限制 3 层，命中数上限 60，避免在大盘上漫游。
   */
  const dirDiscover = async (body) => {
    const raw = String(body.from == null ? '' : body.from).trim()
    // 深度 4：够到 Documents/分类/作品集/某本书 这种四层结构
    const maxDepth = Number.isInteger(body.depth) ? body.depth : 4
    const found = []
    const seen = new Set()

    // 起点不能只有一个：只从「当前作品的父目录」扫，切进深目录后
    // 上一层的那本书就看不见了。所以固定把用户文档目录也扫一遍，
    // 再补当前作品的父与祖父，三者取并集。
    let starts
    if (raw !== '') {
      starts = [raw]
    } else {
      const roots = []
      // 从当前作品往上爬 3 级：作品常放在 盘:\某目录\某目录\书 这种位置，
      // 爬两级到不了能看见兄弟作品的层级，爬太多又会扫整个盘。
      try {
        const project = await ensureProject()
        let cur = project.projectDir
        for (let i = 0; i < 3; i += 1) {
          const up = dirname(cur)
          if (up === cur) break
          // 到盘符根（D:\ 这种）就别再往上了，扫整盘太慢
          if (up.replace(/[\\/]+$/u, '').length <= 2) break
          roots.push(up)
          cur = up
        }
      } catch {
        /* 没配作品 */
      }
      // 用户文档目录兜底（作品可能不在同一块盘上）
      const home = process.env.USERPROFILE || process.env.HOME || ''
      if (home !== '') {
        const docs = join(home, 'Documents')
        try {
          await readdir(docs)
          roots.push(docs)
        } catch {
          /* 没有文档目录就跳过 */
        }
      }
      starts = [...new Set(roots)]
    }

    const walk = async (dir, depth) => {
      if (depth > maxDepth || found.length >= 60) return
      if (seen.has(dir)) return
      seen.add(dir)

      const info = await probeDir(dir)
      if (info === null) return
      if (info.kind !== null && !found.some((x) => x.path === info.path)) {
        found.push({
          path: info.path,
          name: info.name,
          kind: info.kind,
          kindLabel: info.kindLabel,
          marks: info.marks,
        })
        // 认出作品根就不再往里挖，它内部结构不是用户要选的
        if (info.kind === 'project') return
      }
      for (const name of info.dirs) {
        if (found.length >= 60) break
        await walk(join(dir, name), depth + 1)
      }
    }

    if (starts.length === 0) starts = [await defaultBrowseRoot()]
    for (const start of starts) {
      if (found.length >= 60) break
      await walk(start, 0)
    }

    // 标出哪一个是当前正在写的
    let currentPath = ''
    try {
      const project = await ensureProject()
      currentPath = project.projectDir
    } catch {
      currentPath = ''
    }
    for (const f of found) f.current = f.path === currentPath

    found.sort((a, b) => {
      // 当前作品排最前，然后按作品根优先
      if (a.current !== b.current) return a.current ? -1 : 1
      const rank = (x) => (x.kind === 'project' ? 0 : 1)
      const d = rank(a) - rank(b)
      return d !== 0 ? d : a.path.localeCompare(b.path)
    })
    return { ok: true, from: starts.join(' | '), starts, found, truncated: found.length >= 60 }
  }

  const filesList = async () => {
    const project = await ensureProject()
    const out = []
    const rootFiles = await cx.listFiles(project.projectDir, ['.md'])
    for (const f of rootFiles) out.push({ scope: '根目录', name: f.name, path: f.path, bytes: f.bytes, mtime: f.mtime })
    for (const d of ['设定', '人物', '剧情', '追踪']) {
      const list = await cx.listFiles(join(project.projectDir, d), ['.md', '.json'])
      for (const f of list) out.push({ scope: d, name: f.name, path: f.path, bytes: f.bytes, mtime: f.mtime })
    }
    return { ok: true, files: out }
  }

  const filesChecklist = async () => {
    const project = await ensureProject()
    const map = await readFileMap(project.projectDir)
    const items = []
    const covered = new Set()

    // 内容指纹：硬链接/重复文件路径不同但大小和内容一样，
    // 只按路径去重会把 根目录/大纲.md（设定/00-大纲.md 的硬链接）又列成「其他文件」
    const coveredMark = new Map()
    // 内容指纹：硬链接/副本名字不同但内容一致。
    // 用「大小 + 前 200 字」当签名，比单看大小可靠，也不会误伤同大小无关文件。
    // 同一个文件的「身份」用它解析后的真实路径。
    // 作品里 人物/ 常常是指向 设定/人物/ 的目录链接（junction），
    // 同一个文件会以两条不同路径出现，只比字符串就会重复列出。
    const realKey = async (full) => {
      try {
        return (await realpath(full)).replace(/\\/gu, '/').toLowerCase()
      } catch {
        return String(full).replace(/\\/gu, '/').toLowerCase()
      }
    }
    const mark = async (full, bytes) => {
      covered.add(await realKey(full))
      coveredMark.set(String(bytes), { full, sig: null })
    }
    // 惰性算内容签名：只在 others 里遇到同大小文件时才去读，省 IO
    const signatureOf = async (full, bytes) => {
      const key = String(bytes)
      const hit = coveredMark.get(key)
      if (hit === undefined) return null
      if (hit.sig === null) hit.sig = (await readTextSafe(hit.full)).slice(0, 200)
      return hit.sig
    }
    const looksSame = async (full, bytes) => {
      const sig = await signatureOf(full, bytes)
      if (sig === null) return false
      const mine = (await readTextSafe(full)).slice(0, 200)
      return sig === mine
    }

    for (const spec of CHECK_SPEC) {
      if (spec.multi === true) {
        // 多文件项：默认目录 + 备选目录 + 按名字匹配
        const exts = spec.exts === undefined ? ['.md'] : spec.exts
        const seen = new Set()
        const merged = []
        const take = async (dirPath) => {
          const list = await cx.listFiles(dirPath, exts)
          for (const f of list) {
            // 用真实路径去重：人物/ 常是指向 设定/人物/ 的目录链接，
            // 两个目录会列出同一批文件，只比路径字符串就会每人出现两次。
            const k = await realKey(f.path)
            if (seen.has(k)) continue
            seen.add(k)
            merged.push(f)
          }
        }
        for (const rel of [spec.def, ...(spec.alts === undefined ? [] : spec.alts)]) {
          await take(join(project.projectDir, String(rel)))
        }
        if (spec.match instanceof RegExp) {
          for (const sub of ['', '设定', '剧情', '人物']) {
            await take(sub === '' ? project.projectDir : join(project.projectDir, sub))
          }
          for (let i = merged.length - 1; i >= 0; i -= 1) {
            if (!spec.match.test(merged[i].name)) merged.splice(i, 1)
          }
        }
        // 去重：同一个文件只属于一个类别，不重复出现。
        const list = []
        for (const f of merged) {
          if (covered.has(await realKey(f.path))) continue
          list.push(f)
        }
        for (const f of list) await mark(f.path, f.bytes)
        if (spec.key === '剧情总结') {
          list.sort((a, b) => {
            const ca = Number((/第\s*([0-9]+)\s*章/u.exec(a.name) || [])[1] || 0)
            const cb = Number((/第\s*([0-9]+)\s*章/u.exec(b.name) || [])[1] || 0)
            return ca - cb
          })
        }
        items.push({
          key: spec.key,
          note: spec.note,
          path: spec.def,
          multi: true,
          exists: list.length > 0,
          createHint: spec.createHint === undefined ? null : spec.createHint,
          files: list.map((f) => ({ name: f.name, path: f.path, rel: relative(project.projectDir, f.path).replace(/\\/gu, '/') })),
        })
        // 多文件类里每一个都要标记，否则第二个文件会漏到「其他文件」
        for (const f of list) await mark(f.path, f.bytes)
        continue
      }

      // 单文件类：先看归属表，再看默认路径与备选路径
      const bound = Array.isArray(map[spec.key]) ? map[spec.key] : []
      // 归属表里绑了几个就全标记成「已覆盖」，避免它们又出现在「其他文件」
      for (const rel of bound) {
        const full = join(project.projectDir, String(rel))
        const info = await statSafe(full)
        if (info.exists) await mark(full, info.bytes)
      }
      const candidates = [...bound, spec.def, ...(spec.alts === undefined ? [] : spec.alts)]
      let found = null
      for (const rel of candidates) {
        const full = join(project.projectDir, String(rel))
        const info = await statSafe(full)
        if (info.exists) {
          found = { rel: String(rel).replace(/\\/gu, '/'), full, bytes: info.bytes }
          break
        }
      }
      if (found !== null) await mark(found.full, found.bytes)
      let placeholder = false
      let builtinDefault = false
      if (found !== null) {
        const text = await readTextSafe(found.full)
        const template = SETTING_TEMPLATES[spec.key] === undefined ? '' : String(SETTING_TEMPLATES[spec.key])
        const norm = (s) => String(s == null ? '' : s).replace(/\r\n?/gu, '\n').trim()
        placeholder = norm(text) === '' || (template.trim() !== '' && norm(text) === norm(template))
        // 世界涌现/写作规则/项目说明的模板本身就是完整可用的内置内容：
        // 刚建的新书虽然还是默认内容，也应显示 ✓「内置默认」，不要误标成未填写。
        if (placeholder && spec.builtinReady === true && norm(text) !== '') {
          builtinDefault = true
          placeholder = false
        }
      }
      items.push({
        key: spec.key,
        note: spec.note,
        path: found === null ? spec.def : found.rel,
        multi: false,
        exists: found !== null && !placeholder,
        placeholder,
        builtinDefault,
        template: SETTING_TEMPLATES[spec.key] === undefined ? '' : SETTING_TEMPLATES[spec.key],
        files:
          found === null
            ? []
            : [{ name: basename(found.full), path: found.full, rel: found.rel.replace(/\\/gu, '/') }],
      })
    }

    const others = []
    const scanDirs = [
      { dir: project.projectDir, scope: '根目录' },
      { dir: join(project.projectDir, '设定'), scope: '设定' },
      { dir: join(project.projectDir, '人物'), scope: '人物' },
      { dir: join(project.projectDir, '剧情'), scope: '剧情' },
      { dir: join(project.projectDir, '追踪'), scope: '追踪' },
    ]
    for (const d of scanDirs) {
      const list = await cx.listFiles(d.dir, ['.md', '.json'])
      for (const f of list) {
        const rel = relative(project.projectDir, f.path).replace(/\\/gu, '/')
        // 已移除的旧资料（人物设定 / 细纲）不再列为「其他文件」
        if (isLegacySpecFile(rel, f.name)) continue
        if (covered.has(f.path.replace(/\\/gu, '/').toLowerCase())) continue
        // 同名同大小视为同一份内容（硬链接、或复制出来的副本）
        if (await looksSame(f.path, f.bytes)) continue
        others.push({ name: f.name, path: f.path, rel, scope: d.scope, bytes: f.bytes })
      }
    }
    return { ok: true, items, others, projectDir: project.projectDir }
  }

  /** 读一个设定文件 */
  const fileRead = async (body) => {
    const project = await ensureProject()
    const raw = String(body.path ?? '')
    if (raw === '') throw new Error('要指定文件')
    const full = isAbsolute(raw) ? raw : join(project.projectDir, raw)
    const rel = relative(project.projectDir, full)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('只能读作品目录里的文件')
    const info = await statSafe(full)
    if (!info.exists) throw new Error('文件不存在：' + rel)
    const text = await readTextSafe(full)
    return { ok: true, path: full, rel, name: basename(full), text, chars: charCount(text) }
  }

  // ══════════════════════════════════════════════════════════
  // 角色立绘：卡片同目录的 立绘/ 放图，卡片「立绘」字段自动同步
  //
  // 为什么图片走 data URL：插件只有一个 RPC 端点，不另开静态路由，
  // 少一处可能撞车的注册；单张图几 MB，本地读一次够用。
  // ══════════════════════════════════════════════════════════
  const PORTRAIT_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']
  const PORTRAIT_MIME = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
  }

  /** 角色卡路径校验：必须在作品目录里，且是 .json */
  const cardTargetOf = async (raw) => {
    const project = await ensureProject()
    const p = String(raw === undefined || raw === null ? '' : raw).trim()
    if (p === '') throw new Error('要指定角色卡')
    const full = isAbsolute(p) ? p : join(project.projectDir, p)
    const rel = relative(project.projectDir, full)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('只能操作作品目录里的文件')
    if (extname(full).toLowerCase() !== '.json') throw new Error('角色卡是 .json 文件')
    const info = await statSafe(full)
    if (!info.exists) throw new Error('角色卡不存在：' + rel)
    return { project, full, rel }
  }

  const portraitDirOf = (cardFull) => join(dirname(cardFull), '立绘')

  const portraitCardJson = async (full) => {
    const text = await readTextSafe(full)
    let v = null
    try {
      v = JSON.parse(text)
    } catch {
      throw new Error('这张卡不是合法 JSON，先修好再挂图')
    }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('角色卡应该是一个 JSON 对象')
    return v
  }

  /** 写回卡片：先备份，再串行写，避免连点挂图时踩到半写文件 */
  const portraitWriteCard = async (project, full, rel, card) => {
    const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    const bak = join(bakDir, rel.replace(/[\\/]/gu, '_') + ' ' + stampNow() + '.json')
    await writeFile(bak, await readTextSafe(full), 'utf8')
    await enqueueWrite(full, () => writeFile(full, JSON.stringify(card, null, 2) + '\n', 'utf8'))
    return bak
  }

  const portraitItemsOf = async (dir) => {
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const out = []
    for (const e of entries) {
      if (!e.isFile()) continue
      const low = extname(e.name).toLowerCase()
      if (!PORTRAIT_EXT.includes(low)) continue
      try {
        const buf = await readFile(join(dir, e.name))
        const mime = PORTRAIT_MIME[low] || 'image/png'
        out.push({ file: e.name, bytes: buf.length, mime, dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64') })
      } catch {
        /* 单张读失败不影响其它 */
      }
    }
    out.sort((a, b) => a.file.localeCompare(b.file, 'zh'))
    return out
  }

  /** 卡片「立绘」字段：以；分隔，允许每段后面带括号说明 */
  const portraitFieldParts = (card) =>
    (typeof card.立绘 === 'string' ? card.立绘 : '')
      .split(/[；;]/u)
      .map((s) => s.trim())
      .filter((s) => s !== '')

  const portraitsList = async (body) => {
    const { project, full, rel } = await cardTargetOf(body.path)
    const dir = portraitDirOf(full)
    const card = await portraitCardJson(full)
    const all = await portraitItemsOf(dir)
    const parts = portraitFieldParts(card)
    // 立绘目录常常是一个角色一张卡共用同一个目录（本项目就是），
    // 所以「这张卡的图」= 卡片「立绘」字段里点到的那几张，而不是目录里的全部。
    const items = all.filter((it) => parts.some((s) => s.includes(it.file)))
    return {
      ok: true,
      rel,
      card: basename(full),
      name: String(card.姓名 === undefined || card.姓名 === null ? basename(full, extname(full)) : card.姓名),
      dir: relative(project.projectDir, dir).replace(/[\\/]/gu, '/'),
      field: parts.join('；'),
      items,
      othersCount: all.length - items.length,
    }
  }

  const portraitsAdd = async (body) => {
    const { project, full, rel } = await cardTargetOf(body.path)
    const data = String(body.data === undefined || body.data === null ? '' : body.data)
    const m = /^data:([^;,]+);base64,(.+)$/u.exec(data)
    if (m === null) throw new Error('图片数据不合法（要 dataURL）')
    const mime = String(m[1]).toLowerCase()
    const buf = Buffer.from(m[2], 'base64')
    if (buf.length === 0) throw new Error('图片是空的')
    if (buf.length > 12 * 1024 * 1024) throw new Error('图片太大（上限 12MB）')
    const byMime = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/webp': '.webp',
      'image/gif': '.gif',
      'image/avif': '.avif',
    }
    const nameExt = extname(String(body.name === undefined ? '' : body.name)).toLowerCase()
    const outExt = PORTRAIT_EXT.includes(nameExt) ? nameExt : byMime[mime] || ''
    if (outExt === '') throw new Error('只支持 png / jpg / webp / gif / avif')

    const card = await portraitCardJson(full)
    const who = String(card.姓名 === undefined || card.姓名 === null ? '' : card.姓名).trim()
    const baseWho = (who === '' ? basename(full, extname(full)) : who).replace(/[\\/:*?"<>|\s]+/gu, '')
    const rawName = basename(String(body.name === undefined ? '' : body.name))
      .replace(/\.[^.]+$/u, '')
      .replace(/[\\/:*?"<>|\s]+/gu, '')
    const dir = portraitDirOf(full)
    await mkdir(dir, { recursive: true })

    let file = baseWho + '-' + (rawName === '' ? '立绘' : rawName) + outExt
    let n = 2
    for (;;) {
      const exists = await statSafe(join(dir, file))
      if (!exists.exists) break
      file = baseWho + '-' + (rawName === '' ? '立绘' : rawName) + '-' + String(n) + outExt
      n += 1
      if (n > 999) throw new Error('同名图片太多了，先清一清')
    }
    await writeFile(join(dir, file), buf)

    const relPic = '立绘/' + file
    const parts = portraitFieldParts(card)
    if (!parts.some((s) => s.includes(file))) parts.push(relPic)
    card.立绘 = parts.join('；')
    const backup = await portraitWriteCard(project, full, rel, card)
    const all = await portraitItemsOf(dir)
    const parts2 = portraitFieldParts(card)
    const mine = all.filter((it) => parts2.some((s) => s.includes(it.file)))
    return { ok: true, file, rel: relPic, backup, items: mine, othersCount: all.length - mine.length }
  }

  const portraitsRemove = async (body) => {
    const { project, full, rel } = await cardTargetOf(body.path)
    const file = basename(String(body.file === undefined || body.file === null ? '' : body.file))
    if (file === '') throw new Error('要指定删哪张图')
    if (file.includes('..')) throw new Error('文件名不合法')
    if (!PORTRAIT_EXT.includes(extname(file).toLowerCase())) throw new Error('只能删图片')
    const dir = portraitDirOf(full)
    const target = join(dir, file)
    const back = relative(dir, target)
    if (back === '' || back.startsWith('..') || isAbsolute(back)) throw new Error('只能删 立绘/ 里的图')
    const info = await statSafe(target)
    if (!info.exists) throw new Error('这张图已经不在了：' + file)

    // 不是真删：移进作品的 备份/立绘/，误删能拿回来
    const bakDir = join(cx.stateDirOf(project.projectDir), '备份', '立绘')
    await mkdir(bakDir, { recursive: true })
    const stamp = stampNow().replace(/[\\/:*?"<>|\s]+/gu, '-')
    const bakName = basename(file, extname(file)) + ' ' + stamp + extname(file)
    await rename(target, join(bakDir, bakName))

    const card = await portraitCardJson(full)
    if (typeof card.立绘 === 'string') {
      card.立绘 = portraitFieldParts(card)
        .filter((s) => !s.includes(file))
        .join('；')
      await portraitWriteCard(project, full, rel, card)
    }
    const all = await portraitItemsOf(dir)
    const parts2 = portraitFieldParts(card)
    const mine = all.filter((it) => parts2.some((s) => s.includes(it.file)))
    return { ok: true, file, backup: join(bakDir, bakName), items: mine, othersCount: all.length - mine.length }
  }

  /** 写回一个设定文件（先备份） */
  const fileSave = async (body) => {
    const project = await ensureProject()
    const raw = String(body.path ?? '')
    if (raw === '') throw new Error('要指定文件')
    if (typeof body.text !== 'string') throw new Error('内容必须是字符串')
    const full = isAbsolute(raw) ? raw : join(project.projectDir, raw)
    const rel = relative(project.projectDir, full)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('只能写作品目录里的文件')
    const low = extname(full).toLowerCase()
    if (!['.md', '.txt', '.json'].includes(low)) throw new Error('只能编辑 .md / .txt / .json 文件')
    if (body.text.length > 4 * 1024 * 1024) throw new Error('文件太大（上限 4MB）')
    const info = await statSafe(full)
    if (!info.exists) throw new Error('文件不存在：' + rel)
    const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    const backup = join(bakDir, rel.replace(/[\\/]/gu, '_') + ' ' + stampNow() + (low === '.json' ? '.json' : '.md'))
    await writeFile(backup, await readTextSafe(full), 'utf8')
    await enqueueWrite(full, () => writeFile(full, body.text, 'utf8'))
    return { ok: true, path: full, rel, chars: charCount(body.text), backup }
  }

  /** 读「世界涌现」：没文件时给模板，给 UI 用。 */
  const worldGet = async () => {
    const project = await ensureProject()
    const spec = CHECK_SPEC.find((x) => x.key === '世界涌现')
    const map = await readFileMap(project.projectDir)
    const bound = Array.isArray(map['世界涌现']) ? map['世界涌现'] : []
    const candidates = [...bound, spec.def, ...(spec.alts === undefined ? [] : spec.alts)]
    for (const rel of candidates) {
      const full = join(project.projectDir, String(rel))
      const text = await readTextSafe(full)
      if (text.trim() !== '') {
        return {
          ok: true,
          exists: true,
          path: full,
          rel: relative(project.projectDir, full).replace(/\\/gu, '/'),
          text,
          chars: charCount(text),
        }
      }
    }
    return {
      ok: true,
      exists: false,
      path: join(project.projectDir, spec.def),
      rel: spec.def,
      text: WORLD_EMERGENCE_TEXT,
      chars: charCount(WORLD_EMERGENCE_TEXT),
    }
  }

  /** 写「世界涌现」：有旧文件先备份，没有就新建；保存后写稿立刻生效。 */
  const worldSave = async (body) => {
    const project = await ensureProject()
    if (typeof body.text !== 'string') throw new Error('内容必须是字符串')
    if (body.text.trim() === '') throw new Error('世界涌现不能保存为空文件')
    const spec = CHECK_SPEC.find((x) => x.key === '世界涌现')
    const map = await readFileMap(project.projectDir)
    const bound = Array.isArray(map['世界涌现']) ? map['世界涌现'] : []
    let targetFull = ''
    let rel = spec.def
    for (const r of [...bound, spec.def, ...(spec.alts === undefined ? [] : spec.alts)]) {
      const full = join(project.projectDir, String(r))
      const info = await statSafe(full)
      if (info.exists) {
        targetFull = full
        rel = relative(project.projectDir, full).replace(/\\/gu, '/')
        break
      }
    }
    if (targetFull === '') targetFull = join(project.projectDir, spec.def)
    const info = await statSafe(targetFull)
    let backup = ''
    if (info.exists) {
      const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
      await mkdir(bakDir, { recursive: true })
      backup = join(bakDir, rel.replace(/[\\/]/gu, '_') + ' ' + stampNow() + '.md')
      await writeFile(backup, await readTextSafe(targetFull), 'utf8')
    }
    await mkdir(dirname(targetFull), { recursive: true })
    await enqueueWrite(targetFull, () => writeFile(targetFull, body.text, 'utf8'))
    return { ok: true, path: targetFull, rel, chars: charCount(body.text), backup, created: !info.exists }
  }

  /**
   * 新建文件的目标路径校验。
   *
   * 以前只允许 根目录/设定/人物/剧情 四个位置，太死了——作者想建个
   * 设定/势力/ 或 人物/ 都建不了。现在只要在作品目录内部、不是隐藏目录
   * （含插件自己的 .dsh-novel-studio）就行，目录不存在会顺手建出来。
   */
  const normalizeNewPath = (raw) => {
    const p = String(raw == null ? '' : raw).replace(/\\/gu, '/').trim()
    if (p === '') throw new Error('要填文件名')
    if (p.startsWith('/') || p.includes('..')) throw new Error('文件名不合法')
    const low = extname(p).toLowerCase()
    if (!['.md', '.txt', '.json'].includes(low)) throw new Error('只能建 .md / .txt / .json 文件')
    const dir = dirname(p) === '.' ? '' : dirname(p)
    for (const seg of dir === '' ? [] : dir.split('/')) {
      if (seg.startsWith('.')) throw new Error('不能建在隐藏目录里')
    }
    return p
  }

  const fileCreate = async (body) => {    const project = await ensureProject()
    const rel = normalizeNewPath(body.path)
    const full = join(project.projectDir, rel)
    const info = await statSafe(full)
    if (info.exists) throw new Error('已经存在同名文件：' + rel)
    const text = typeof body.text === 'string' ? body.text : ''
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, text, 'utf8')
    return { ok: true, path: full, rel, chars: charCount(text) }
  }

  /**
   * 作品里现有的目录（相对路径），给「新建文件 → 放在哪儿」当选项。
   * 比写死四个目录好：设定/势力/、设定/人物/ 这类自定义目录也能直接选。
   */
  const filesDirs = async () => {
    const project = await ensureProject()
    const root = project.projectDir
    const out = [{ rel: '', label: '根目录' }]
    const walk = async (rel, depth) => {
      let entries = []
      try {
        entries = await readdir(rel === '' ? root : join(root, rel), { withFileTypes: true })
      } catch {
        return
      }
      const names = entries
        // 下划线开头的是插件自己的归档/备份目录，不给选
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_'))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b, 'zh'))
      for (const name of names) {
        const childRel = rel === '' ? name : rel + '/' + name
        out.push({ rel: childRel, label: childRel + '/' })
        if (depth > 1) await walk(childRel, depth - 1)
      }
    }
    await walk('', 2)
    return { ok: true, dirs: out }
  }

  /**
   * 删一个设定文件：移进回收站的「设定文件」分区，不是物理删除。
   * 顺手把它从「文件归属.json」里摘掉，否则清单会指着一个已经不存在的路径。
   */
  const fileDelete = async (body) => {
    const project = await ensureProject()
    const raw = String(body.path ?? '')
    if (raw === '') throw new Error('要指定文件')
    const full = isAbsolute(raw) ? raw : join(project.projectDir, raw)
    const rel = relative(project.projectDir, full).replace(/\\/gu, '/')
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('只能删作品目录里的文件')
    const low = extname(full).toLowerCase()
    if (!['.md', '.txt', '.json'].includes(low)) throw new Error('只能删 .md / .txt / .json 文件')
    const info = await statSafe(full)
    if (!info.exists) throw new Error('文件不存在：' + rel)
    const trashDir = join(cx.stateDirOf(project.projectDir), '回收站', '设定文件')
    await mkdir(trashDir, { recursive: true })
    const flat = rel.replace(/[\\/]/gu, '_')
    const target = join(trashDir, `${stampNow()} ${flat}`)
    await rename(full, target)
    // 记下原路径，回收站里才能原样还回去（文件名里的下划线还原不了斜杠）
    const index = await readTrashFilesIndex(project.projectDir)
    index[basename(target)] = { rel, at: stampNow() }
    await writeTrashFilesIndex(project.projectDir, index)
    // 归属表里指向它的条目一并清掉
    const map = await readFileMap(project.projectDir)
    let touched = false
    for (const key of Object.keys(map)) {
      const list = Array.isArray(map[key]) ? map[key] : []
      const next = list.filter((x) => String(x).replace(/\\/gu, '/') !== rel)
      if (next.length !== list.length) {
        touched = true
        if (next.length === 0) delete map[key]
        else map[key] = next
      }
    }
    if (touched) await writeFileMap(project.projectDir, map)
    return { ok: true, rel, trashPath: target }
  }

  const fileAppend = async (body) => {
    const project = await ensureProject()
    const raw = String(body.path ?? '')
    if (raw === '') throw new Error('要指定文件')
    const full = isAbsolute(raw) ? raw : join(project.projectDir, raw)
    const rel = relative(project.projectDir, full)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('只能写作品目录里的文件')
    const info = await statSafe(full)
    if (!info.exists) throw new Error('文件不存在：' + rel)
    if (typeof body.text !== 'string' || body.text.trim() === '') throw new Error('要追加的内容是空的')
    const bakDir = join(cx.stateDirOf(project.projectDir), '备份')
    await mkdir(bakDir, { recursive: true })
    await writeFile(join(bakDir, rel.replace(/[\\/]/gu, '_') + ' ' + stampNow() + '.md'), await readTextSafe(full), 'utf8')
    const before = await readTextSafe(full)
    const sep = before.endsWith('\n') ? '\n' : '\n\n'
    const next = before + sep + body.text + (body.text.endsWith('\n') ? '' : '\n')
    await enqueueWrite(full, () => writeFile(full, next, 'utf8'))
    return { ok: true, path: full, rel, addedChars: charCount(body.text), totalChars: charCount(next) }
  }

  const CLASSIFY_SYSTEM = [
    '你是小说项目的资料管理员。作者给你一段文本，你要判断它该放进这本书的哪个文件。',
    '',
    '这本书现有的资料结构：',
    '- 大纲.md —— 全书大纲，章节骨架',
    '- 设定/分卷大纲.md —— 分卷大纲',
    '- 设定/立项.md —— 这本书要写什么、给谁看',
    '- 设定/核心设定.md —— 核心冲突、钩子、卖点、主线',
    '- 世界涌现.md —— 写稿总纲：把故事演出来，一角色一子智能体，不 OOC，主角是中心',
    '- 设定/世界观.md —— 世界背景、种族、势力、地点、规则',
    '- 追踪/时间线.md —— 全书时间线',
    '- 追踪/角色状态.md —— 每个角色的位置、身体、情绪、目标与已知信息',
    '- 设定/_口径.md —— 名字表、称呼、禁忌、写作技法',
    '- 设定/道具与伏笔.md —— 道具、钱、伏笔与回收',
    '- 人物/ —— 一人一张 JSON 卡（主角/配角/反派，人物关系写卡里的「人物关系」字段）',
    '- 写作规则.md —— 写稿硬规则',
    '- 剧情/ —— 每章剧情总结',
    '',
    '只输出一个 JSON 对象，不要别的内容，不要代码围栏：',
    '{"target":"文件路径","mode":"append 或 create","reason":"一句话说明","note":"人物卡建议文件名，否则留空"}',
    '',
    '判断规则：',
    '1. 讲人物长相/性格/性别/种族/职业/关系 → 人物/ 下建卡（create，note 填「姓名.json」）',
    '2. 讲世界背景、势力、地点、种族规则 → 设定/世界观.md（append）',
    '2.1 讲世界涌现：把故事演出来、一角色一子智能体、不 OOC、主角是关系网中心、支线间接连回主线 → 世界涌现.md（append）',
    '3. 讲某章发生什么 → 大纲.md（append）；讲整卷计划 → 设定/分卷大纲.md（append）',
    '4. 讲道具、钱、伏笔与回收 → 设定/道具与伏笔.md（append）',
    '5. 讲写作要求、名字禁忌、称呼 → 设定/_口径.md（append）',
    '6. 讲写作硬规则 → 写作规则.md（append）',
    '7. 讲角色现在的位置/身体/情绪/目标/已知信息 → 追踪/角色状态.md（append）',
    '8. 讲某个时间点发生的事 → 追踪/时间线.md（append）',
    '9. 拿不准 → 设定/世界观.md（append），reason 里说明拿不准',
  ].join('\n')

  const fileClassify = async (body) => {
    const project = await ensureProject()
    const text = String(body.text == null ? '' : body.text).trim()
    if (text === '') throw new Error('先把要归档的内容贴进来')
    if (text.length > 20000) throw new Error('一次最多归档 2 万字')
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: CLASSIFY_SYSTEM,
      user: '要归档的内容：\n\n' + text,
      maxTokens: 400,
      timeoutMs: 60000,
    })
    let raw = String(answer.text || '').trim()
    const fence = String.fromCharCode(96, 96, 96)
    if (raw.startsWith(fence)) {
      const i = raw.indexOf('\n')
      raw = i === -1 ? '' : raw.slice(i + 1)
    }
    const j = raw.lastIndexOf(fence)
    if (j !== -1) raw = raw.slice(0, j)
    const l = raw.indexOf('{')
    const r = raw.lastIndexOf('}')
    if (l === -1 || r === -1 || r <= l) throw new Error('模型没给出可用的判断：' + raw.slice(0, 120))
    let parsed = null
    try {
      parsed = JSON.parse(raw.slice(l, r + 1))
    } catch {
      throw new Error('模型输出不是合法 JSON：' + raw.slice(0, 120))
    }
    const target = String(parsed.target == null ? '' : parsed.target).replace(/\\/gu, '/').trim()
    if (target === '') throw new Error('模型没给出目标文件')
    const mode = String(parsed.mode == null ? 'append' : parsed.mode).trim() === 'create' ? 'create' : 'append'
    return {
      ok: true,
      target,
      mode,
      reason: String(parsed.reason == null ? '' : parsed.reason),
      note: String(parsed.note == null ? '' : parsed.note),
      model: route.provider + '/' + route.model,
      textChars: charCount(text),
    }
  }

  // ── 扫描文件夹，让模型认领文件 ──
  /**
   * 「识别」用的提示词。
   *
   * 以前这里是写死的八个类别，结果 CHECK_SPEC 后来加的「项目说明」
   * 「原始设定案」模型根本不知道，永远认不出来。现在直接按 CHECK_SPEC 生成，
   * 清单加一项，这里自动跟着加。
   */
  const classifyFilesPrompt = () => {
    const lines = CHECK_SPEC.map((s) => {
      let where = ''
      if (s.multi === true) {
        const byName = s.match instanceof RegExp ? '，或文件名含「' + s.match.source + '」' : ''
        where = '（目录 ' + s.def + byName + '）'
      } else {
        const alts = s.alts === undefined || s.alts.length === 0 ? '' : '，也可能叫 ' + s.alts.join(' / ')
        where = '（一般叫 ' + s.def + alts + '）'
      }
      return '- ' + s.key + '：' + s.note + where
    })
    return [
      '你是小说项目的资料管理员。作者把这本书的资料放在一个文件夹里，命名各式各样。',
      '你的活是：判断每个文件属于下面哪一类资料。',
      '',
      '类别（key 必须严格用下面这些之一）：',
      CHECK_SPEC.map((s) => s.key).join(' / '),
      '',
      '含义：',
      ...lines,
      '',
      '只输出一个 JSON 数组，不要别的内容，不要代码围栏：',
      '[{"index":1,"key":"世界观"},{"index":2,"key":""}]',
      '',
      '规则：',
      '1. 判断不了就留空字符串，不要硬塞。',
      '2. 只按文件名和所在目录判断。',
      '3. 每个 index 都要出现一次。',
      '4. 名字里带「总大纲」「全书大纲」的算全书大纲，带「分卷」的算分卷大纲。',
    ].join('\n')
  }

  const filesScan = async () => {
    const project = await ensureProject()
    const map = await readFileMap(project.projectDir)
    const known = new Set()
    for (const list of Object.values(map)) {
      for (const rel of Array.isArray(list) ? list : []) known.add(String(rel).replace(/\\/gu, '/').toLowerCase())
    }
    // 多文件类（角色卡、剧情总结）整目录都算「已知」，
    // 不然 人物/ 下的每一张卡都会被抓去让模型分类——它们本来就是角色卡。
    const knownDirs = []
    const matchSpecs = []
    for (const spec of CHECK_SPEC) {
      const alts = spec.alts === undefined ? [] : spec.alts
      for (const p of [spec.def, ...alts]) {
        const rel = String(p).replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase()
        if (spec.multi === true) knownDirs.push(rel)
        else known.add(rel)
      }
      if (spec.match instanceof RegExp) matchSpecs.push(spec.match)
    }

    const candidates = []
    const scanDirs = [
      { dir: project.projectDir, scope: '根目录' },
      { dir: join(project.projectDir, '设定'), scope: '设定' },
      { dir: join(project.projectDir, '人物'), scope: '人物' },
      { dir: join(project.projectDir, '剧情'), scope: '剧情' },
      { dir: join(project.projectDir, '追踪'), scope: '追踪' },
    ]
    for (const d of scanDirs) {
      const list = await cx.listFiles(d.dir, ['.md', '.json'])
      for (const f of list) {
        const rel = relative(project.projectDir, f.path).replace(/\\/gu, '/')
        const low = rel.toLowerCase()
        if (isLegacySpecFile(rel, f.name)) continue
        if (known.has(low)) continue
        // 已经在多文件类的目录里就不必再问模型。
        // 注意「人物」是「设定/人物」的目录链接，同一个文件会以两条路径出现，
        // 所以除了 人物/xxx 还要认 设定/人物/xxx。
        const inMultiDir = knownDirs.some((kd) => {
          if (low.startsWith(kd + '/')) return true
          // 目录链接：多文件类的 def 也许挂在另一个目录下（如 设定/人物）
          if (kd.includes('/')) return low.startsWith(kd + '/')
          return low.startsWith('设定/' + kd + '/') || low.startsWith('剧情/' + kd + '/')
        })
        if (inMultiDir) continue
        // 名字能对上某个多文件类的模式也算已归位
        if (matchSpecs.some((re) => re.test(f.name))) continue
        candidates.push({ rel, scope: d.scope, name: f.name, bytes: f.bytes })
      }
    }
    if (candidates.length === 0) return { ok: true, assignments: [], scanned: 0 }

    const lines = candidates.map((c, i) => String(i + 1) + '. [' + c.scope + '] ' + c.name)
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: classifyFilesPrompt(),
      user: '文件清单：\n' + lines.join('\n'),
      maxTokens: 1200,
      timeoutMs: 90000,
    })
    let raw = String(answer.text || '').trim()
    const fence = String.fromCharCode(96, 96, 96)
    if (raw.startsWith(fence)) {
      const i = raw.indexOf('\n')
      raw = i === -1 ? '' : raw.slice(i + 1)
    }
    const j = raw.lastIndexOf(fence)
    if (j !== -1) raw = raw.slice(0, j)
    const l = raw.indexOf('[')
    const r = raw.lastIndexOf(']')
    if (l === -1 || r === -1 || r <= l) throw new Error('模型没给出可用的判断：' + raw.slice(0, 120))
    let parsed = null
    try {
      parsed = JSON.parse(raw.slice(l, r + 1))
    } catch {
      throw new Error('模型输出不是合法数组：' + raw.slice(0, 120))
    }
    const validKeys = new Set(CHECK_SPEC.map((x) => x.key))
    const assignments = []
    // 同一个文件只认一次：模型偶尔会把一个文件同时算进两类，
    // 这里按「先出现的类别」留下，后面的丢掉，并标记 duplicateOf 方便界面提示。
    const taken = new Map()
    for (const item of Array.isArray(parsed) ? parsed : []) {
      const idx = Number(item == null ? NaN : item.index)
      const key = String(item == null ? '' : item.key == null ? '' : item.key).trim()
      if (!Number.isInteger(idx) || idx < 1 || idx > candidates.length) continue
      if (!validKeys.has(key)) continue
      const c = candidates[idx - 1]
      const hit = taken.get(c.rel)
      if (hit !== undefined) {
        if (hit !== key) assignments.push({ key, rel: c.rel, name: c.name, scope: c.scope, duplicateOf: hit, skip: true })
        continue
      }
      taken.set(c.rel, key)
      assignments.push({ key, rel: c.rel, name: c.name, scope: c.scope })
    }
    return { ok: true, assignments, scanned: candidates.length, model: route.provider + '/' + route.model }
  }

  const filesBind = async (body) => {
    const project = await ensureProject()
    const list = Array.isArray(body.assignments) ? body.assignments : []
    if (list.length === 0) throw new Error('没有要保存的归属')
    const map = await readFileMap(project.projectDir)
    const validKeys = new Set(CHECK_SPEC.map((x) => x.key))
    let n = 0
    for (const a of list) {
      const key = String(a == null ? '' : a.key)
      const rel = String(a == null ? '' : a.rel == null ? '' : a.rel).replace(/\\/gu, '/')
      if (!validKeys.has(key) || rel === '' || rel.includes('..')) continue
      const arr = Array.isArray(map[key]) ? map[key] : []
      if (!arr.includes(rel)) arr.push(rel)
      map[key] = arr
      n += 1
    }
    if (n === 0) throw new Error('没有有效的归属')
    await writeFileMap(project.projectDir, map)
    return { ok: true, saved: n, map }
  }

  /**
   * 把一个文件从原来的类别挪到另一个类别（界面里拖拽用）。
   * 一个文件只属于一个类别，所以先把它从所有类别里摘掉再绑。
   */
  const filesMove = async (body) => {
    const project = await ensureProject()
    const key = String(body.key == null ? '' : body.key)
    const rel = String(body.rel == null ? '' : body.rel).replace(/\\/gu, '/')
    if (rel === '' || rel.includes('..')) throw new Error('文件路径不合法')
    const validKeys = new Set(CHECK_SPEC.map((x) => x.key))
    if (!validKeys.has(key)) throw new Error('没有这个类别：' + key)
    const map = await readFileMap(project.projectDir)
    let from = ''
    for (const k of Object.keys(map)) {
      const arr = Array.isArray(map[k]) ? map[k] : []
      const idx = arr.findIndex((x) => String(x).replace(/\\/gu, '/') === rel)
      if (idx === -1) continue
      from = k
      arr.splice(idx, 1)
      if (arr.length === 0) delete map[k]
      else map[k] = arr
    }
    const arr = Array.isArray(map[key]) ? map[key] : []
    if (!arr.includes(rel)) arr.push(rel)
    map[key] = arr
    await writeFileMap(project.projectDir, map)
    return { ok: true, from, to: key, rel, map }
  }

  // ══════════════════════════════════════════════════════════
  // 配置
  // ══════════════════════════════════════════════════════════
  /**
   * 只推导、不保存：给某个作品算它的候选目录。
   *
   * 选候选目录时，作者看到的多半是「作品根」——直接点它应该自动落到
   * 该作品下的 候选稿/第{下一章}章，而不是逼他自己往下翻三层。
   */
  const dirCandidateOf = async (body) => {
    const target = String(body.projectDir == null ? '' : body.projectDir).trim()
    if (target === '') throw new Error('要指定作品目录')
    const probe = await probeDir(target)
    if (probe === null) throw new Error('读不到这个目录：' + target)
    if (probe.kind !== 'project') {
      throw new Error('这个目录不像作品根——里面要有 正文/ 或 剧情/ 或 大纲.md')
    }
    let nextChapter = 1
    let chapterCount = 0
    try {
      const ws = await W.readWorkspace(target, { name: probe.name, runsRoot: '' })
      const list = (ws.chapters || []).map((c) => c.chapter).filter((n) => Number.isInteger(n))
      chapterCount = list.length
      nextChapter = list.length === 0 ? 1 : Math.max(...list) + 1
    } catch {
      /* 读不出来就按第1章 */
    }
    return {
      ok: true,
      projectDir: target,
      name: probe.name,
      candidateDir: join(target, '.dsh-novel-studio', '候选稿', '第' + String(nextChapter) + '章'),
      nextChapter,
      chapterCount,
    }
  }

  /**
   * 切换作品。
   *
   * 不能只改 projectDir：候选目录还指着旧书的话，下一章会写错地方。
   * 所以这里连候选目录一起推导——新作品下 .dsh-novel-studio/候选稿/第{下一章}章。
   */
  const bookSwitch = async (body) => {
    const target = String(body.projectDir == null ? '' : body.projectDir).trim()
    if (target === '') throw new Error('要指定作品目录')
    const probe = await probeDir(target)
    if (probe === null) throw new Error('读不到这个目录：' + target)
    if (probe.kind !== 'project') {
      throw new Error('这个目录不像作品根——里面要有 正文/ 或 剧情/ 或 大纲.md')
    }
    // 数一下已有章节，推导下一章的候选目录
    let nextChapter = 1
    let chapterCount = 0
    try {
      const ws = await W.readWorkspace(target, { name: probe.name, runsRoot: '' })
      const list = (ws.chapters || []).map((c) => c.chapter).filter((n) => Number.isInteger(n))
      chapterCount = list.length
      nextChapter = list.length === 0 ? 1 : Math.max(...list) + 1
    } catch {
      /* 读不出来就按第1章 */
    }
    const candidateDir = join(target, '.dsh-novel-studio', '候选稿', '第' + String(nextChapter) + '章')
    await cx.saveConfig({ projectDir: target, candidateDir })
    cx.resetProject()
    return {
      ok: true,
      projectDir: target,
      candidateDir,
      nextChapter,
      chapterCount,
      name: probe.name,
    }
  }

  // ══════════════════════════════════════════════════════════
  // 从成品小说学习：上传 → 切块 → 粗扫 → 精读 → 汇总
  // ══════════════════════════════════════════════════════════

  /** 学习任务的存档目录 */
  const learnDirOf = async () => {
    const home = process.env.USERPROFILE || process.env.HOME || '.'
    const dir = join(home, '.dsh', 'novel-learn')
    await mkdir(dir, { recursive: true })
    return dir
  }

  /**
   * 解析入库：把一份 buffer 变成「切好块的任务」。
   * 抽出来是因为要支持大文件分片上传——分片收齐后走的还是这一套。
   */
  const importFromBuffer = async (name, buf, targetCharsRaw) => {
    if (buf.length === 0) throw new Error('文件是空的')
    if (buf.length > 40 * 1024 * 1024) throw new Error('文件太大（上限 40MB）')

    const { text, format } = readNovelFile(name, buf)
    const targetChars = Number.isInteger(targetCharsRaw) ? Math.min(Math.max(targetCharsRaw, 2000), 20000) : 8000
    const chunks = chunkNovel(text, { targetChars })

    const dir = await learnDirOf()
    const taskId = stampNow().replace(/[^0-9]/gu, '') + '-' + String(Math.abs(name.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 10000)
    const taskDir = join(dir, taskId)
    await mkdir(taskDir, { recursive: true })
    await writeFile(join(taskDir, '全书.txt'), text, 'utf8')
    await writeFile(join(taskDir, 'meta.json'), JSON.stringify({ name, format, chars: text.length, chunks: chunks.length, targetChars, createdAt: new Date().toISOString() }, null, 2) + '\n', 'utf8')
    await writeFile(join(taskDir, 'chunks.json'), JSON.stringify(chunks.map((c) => ({ index: c.index, title: c.title, chars: c.chars })), null, 2) + '\n', 'utf8')
    // 每块单独存，精读时按需读，避免整本反复进内存
    const cdir = join(taskDir, '块')
    await mkdir(cdir, { recursive: true })
    for (const c of chunks) {
      await writeFile(join(cdir, String(c.index) + '.txt'), c.text, 'utf8')
    }

    return {
      ok: true,
      taskId,
      name,
      format,
      chars: text.length,
      chunks: chunks.length,
      preview: chunks.slice(0, 5).map((c) => ({ index: c.index, title: c.title, chars: c.chars })),
    }
  }

  /** 上传（单片）：小文件走这里，直接 base64 一次发完 */
  const learnImport = async (body) => {
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要带文件名')
    const b64 = String(body.data == null ? '' : body.data)
    if (b64 === '') throw new Error('文件是空的')
    let buf
    try {
      buf = Buffer.from(b64, 'base64')
    } catch {
      throw new Error('文件数据不是有效的 base64')
    }
    return importFromBuffer(name, buf, body.targetChars)
  }

  /**
   * 大文件分片上传。
   *
   * 为什么要有这套：一次把整本 base64 塞进一个请求，几 MB 的书就会撑爆 RPC 的请求体上限，
   * 浏览器那边只显示一句「Failed to fetch」，用户完全不知道发生了什么。
   * 现在按 2MB 一片发，最后一片收齐后再走 importFromBuffer 统一解析入库。
   */
  const uploadDirOf = async () => {
    const dir = join(await learnDirOf(), '.uploads')
    await mkdir(dir, { recursive: true })
    return dir
  }

  const learnUploadBegin = async (body) => {
    const name = String(body.name == null ? '' : body.name).trim()
    if (name === '') throw new Error('要带文件名')
    const size = Number(body.size)
    if (!Number.isFinite(size) || size <= 0) throw new Error('文件大小不合法')
    if (size > 40 * 1024 * 1024) throw new Error('文件太大（上限 40MB）')
    const dir = await uploadDirOf()
    const uploadId = stampNow().replace(/[^0-9]/gu, '') + '-' + String(Math.floor(Math.random() * 100000))
    await writeFile(join(dir, uploadId + '.json'), JSON.stringify({ uploadId, name, size, received: 0, createdAt: new Date().toISOString() }, null, 2) + '\n', 'utf8')
    await writeFile(join(dir, uploadId + '.b64'), '', 'utf8')
    return { ok: true, uploadId, name, size }
  }

  const learnUploadChunk = async (body) => {
    const uploadId = String(body.uploadId == null ? '' : body.uploadId).replace(/[^0-9-]/gu, '')
    if (uploadId === '') throw new Error('要带 uploadId')
    const data = String(body.data == null ? '' : body.data)
    if (data === '') throw new Error('这一片是空的')
    const dir = await uploadDirOf()
    const metaPath = join(dir, uploadId + '.json')
    const meta = await readJsonSafe(metaPath)
    if (meta === null) throw new Error('这个上传会话不存在（可能超时了，重新选一次文件）')
    await appendFile(join(dir, uploadId + '.b64'), data, 'utf8')
    meta.received = Number(meta.received || 0) + Math.floor((data.length * 3) / 4)
    await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8')
    return { ok: true, uploadId, received: meta.received, size: meta.size }
  }

  const learnUploadFinish = async (body) => {
    const uploadId = String(body.uploadId == null ? '' : body.uploadId).replace(/[^0-9-]/gu, '')
    if (uploadId === '') throw new Error('要带 uploadId')
    const dir = await uploadDirOf()
    const metaPath = join(dir, uploadId + '.json')
    const meta = await readJsonSafe(metaPath)
    if (meta === null) throw new Error('这个上传会话不存在（可能超时了，重新选一次文件）')
    const b64 = await readTextSafe(join(dir, uploadId + '.b64'))
    if (b64 === '') throw new Error('收上来的数据是空的')
    const buf = Buffer.from(b64, 'base64')
    // 收完就清掉临时文件，别让它一直占着盘
    try {
      await rm(join(dir, uploadId + '.b64'), { force: true })
      await rm(metaPath, { force: true })
    } catch {
      /* 删不掉无所谓 */
    }
    return importFromBuffer(meta.name, buf, body.targetChars)
  }

  /** 粗扫一批块：模型判断哪些值得精读（不花钱就先别调） */
  const learnScan = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务：' + taskId)

    const allChunks = await readJsonSafe(join(dir, 'chunks.json'))
    if (!Array.isArray(allChunks)) throw new Error('任务数据坏了')

    const batchSize = Number.isInteger(body.batchSize) ? Math.min(Math.max(body.batchSize, 10), 80) : 40
    const from = Number.isInteger(body.from) ? Math.max(body.from, 0) : 0
    const to = Math.min(from + batchSize, allChunks.length)
    if (from >= allChunks.length) throw new Error('已经扫完了')

    // 读这批块的正文
    const batch = []
    for (let i = from; i < to; i += 1) {
      const t = await readTextSafe(join(dir, '块', String(i) + '.txt'))
      batch.push({ index: i, title: allChunks[i].title, text: t, chars: t.length })
    }

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: SCAN_SYSTEM.replace('这次给你的是第 X 块到第 Y 块。', SCAN_SYSTEM_TAIL.replace('{from}', String(from + 1)).replace('{to}', String(to)).replace('{total}', String(allChunks.length))),
      user: buildScanInput(batch, outlineOf, 600, 400),
      maxTokens: 3000,
      timeoutMs: 180000,
    })

    const verdicts = parseScan(answer.text)
    // 存下来（断点续扫）
    const scanPath = join(dir, 'scan.json')
    const prev = (await readJsonSafe(scanPath)) || {}
    for (const v of verdicts) prev[String(v.i)] = v
    await writeFile(scanPath, JSON.stringify(prev, null, 2) + '\n', 'utf8')

    // covered = 这批里判定到的最远块 + 1
    let covered = from
    for (const v of verdicts) {
      if (v.i + 1 > covered) covered = v.i + 1
    }
    // 进度推进规则（两个坑都要躲开）：
    // 1) 模型少回几条时不能原地不动 → 用「这一批处理到的位置」当基准；
    // 2) 模型一条都没回（调用失败/格式全错）时不能往前推 → 那一段会永久漏判，
    //    这时只前进一格并让上层重试，实在不行下一轮会再遇到。
    let next
    if (verdicts.length === 0) {
      next = Math.min(from + 1, allChunks.length)
    } else {
      next = Math.max(to, covered)
    }

    // 记下「已经扫到哪」：判定过的块数不等于扫过的块数（模型可能少回），
    // 进度必须按处理过的范围算，否则会反复重扫同一批。
    await writeFile(join(dir, 'scan-progress.json'), JSON.stringify({ to: next, updatedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8')
    await writeFile(
      join(dir, 'scan-meta.json'),
      JSON.stringify({ version: 2, previewChars: 1000, head: 600, tail: 400, updatedAt: new Date().toISOString() }, null, 2) + '\n',
      'utf8',
    )
    return {
      ok: true,
      taskId,
      from,
      to: next,
      batchEnd: to,
      total: allChunks.length,
      got: verdicts.length,
      scanned: Object.keys(prev).length,
      done: next >= allChunks.length,
      previewChars: 1000,
      model: route.provider + '/' + route.model,
    }
  }

  /** 拆解前三章开篇：独立于粗扫/精读的一次专门分析，结果存 开篇拆解.md */
  const learnOpening = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务：' + taskId)
    const chunks = await readJsonSafe(join(dir, 'chunks.json'))
    if (!Array.isArray(chunks) || chunks.length === 0) throw new Error('任务数据坏了')
    const first = []
    for (let i = 0; i < Math.min(3, chunks.length); i += 1) {
      const t = await readTextSafe(join(dir, '块', String(i) + '.txt'))
      if (t === '') break
      first.push({ ...chunks[i], text: t, chars: t.length })
    }
    if (first.length === 0) throw new Error('找不到开篇正文')
    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: OPENING_SYSTEM,
      user: buildOpeningInput(first),
      maxTokens: 3200,
      timeoutMs: 240000,
      reasoningEffort: 'off',
    })
    const why = finishReason(answer.finish, answer.text)
    if (why !== '') throw new Error('开篇拆解没有完成：' + why)
    const text = String(answer.text === undefined || answer.text === null ? '' : answer.text).trim()
    if (text === '') throw new Error('模型没有返回开篇拆解')
    await writeFile(join(dir, '开篇拆解.md'), text + '\n', 'utf8')
    await writeFile(
      join(dir, '开篇拆解.json'),
      JSON.stringify({ createdAt: new Date().toISOString(), model: route.provider + '/' + route.model, used: first.length, raw: text }, null, 2) + '\n',
      'utf8',
    )
    return { ok: true, taskId, openingMd: text, chunks: first.length, model: route.provider + '/' + route.model }
  }

  /** 精读一块 */
  const learnDigest = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const index = Number(body.index)
    if (!Number.isInteger(index) || index < 0) throw new Error('块号不合法')

    const dir = join(await learnDirOf(), taskId)
    const text = await readTextSafe(join(dir, '块', String(index) + '.txt'))
    if (text === '') throw new Error('找不到第 ' + String(index + 1) + ' 块')
    const scan = (await readJsonSafe(join(dir, 'scan.json'))) || {}
    const verdict = scan[String(index)]
    const focus = verdict !== null && typeof verdict === 'object' && typeof verdict.key === 'string' ? verdict.key : ''

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: DIGEST_SYSTEM,
      user: buildDigestInput(text, focus),
      maxTokens: 1800,
      timeoutMs: 180000,
    })

    const d = parseDigest(answer.text)
    const digestPath = join(dir, 'digest.json')
    const prev = (await readJsonSafe(digestPath)) || {}
    prev[String(index)] = d
    await writeFile(digestPath, JSON.stringify(prev, null, 2) + '\n', 'utf8')

    return { ok: true, taskId, index, digest: d, prefer: d.prefer.length, avoid: d.avoid.length, model: route.provider + '/' + route.model }
  }

  /** 汇总成报告 */
  const learnSummarize = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务')

    const digestMap = (await readJsonSafe(join(dir, 'digest.json'))) || {}
    const allChunks = (await readJsonSafe(join(dir, 'chunks.json'))) || []
    const list = Object.keys(digestMap)
      .map((k) => ({ ...digestMap[k], index: Number(k), title: allChunks[Number(k)] === undefined ? '' : allChunks[Number(k)].title }))
      .sort((a, b) => a.index - b.index)
    if (list.length === 0) throw new Error('还没有精读结果，先跑精读')

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: SUMMARIZE_SYSTEM,
      user: buildSummarizeInput(list, { name: meta.name, total: meta.chunks }),
      maxTokens: 3000,
      timeoutMs: 240000,
    })

    const report = parseSummaryReport(answer.text)
    await writeFile(join(dir, '报告.md'), answer.text, 'utf8')
    await writeFile(join(dir, '报告.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')

    return {
      ok: true,
      taskId,
      report,
      digested: list.length,
      total: meta.chunks,
      model: route.provider + '/' + route.model,
    }
  }

  /**
   * 全书分析：短书整本一次给模型；长书自动逐段完整通读（每段 ≤ 15000 字）后汇总全部通读笔记。
   * 结果保存为 全书分析.md / 全书分析.json，不覆盖分块模式的 报告.md / 报告.json。
   * 上限 500000 字；逐段读取避免撞模型输入上下文（10 万字以内也不应被上下文卡住）。
   */
  const learnWhole = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务：' + taskId)

    let text = await readTextSafe(join(dir, '全书.txt'))
    if (text.trim() === '') {
      // 兼容只留下分块文件的旧任务：按顺序拼回全文，不丢内容
      const chunks = (await readJsonSafe(join(dir, 'chunks.json'))) || []
      const parts = []
      for (const c of chunks) {
        const t = await readTextSafe(join(dir, '块', String(c.index) + '.txt'))
        if (t !== '') parts.push(t)
      }
      text = parts.join('\n\n')
    }
    if (text.trim() === '') throw new Error('找不到全书正文，请重新上传这本书')

    const chars = text.length
    if (chars > WHOLE_BOOK_MAX_CHARS) {
      throw new Error(
        '全书约 ' + String(chars) + ' 字，超过全书分析上限 ' + String(WHOLE_BOOK_MAX_CHARS) +
          ' 字；请改用「分块分析」（这次没有调用模型，不消耗字数）。',
      )
    }

    const { llm, route } = modelRoute()
    const modelName = route.provider + '/' + route.model
    /** 单次模型调用：失败或输出被截断自动再试一次；仍失败才报错（带阶段说明） */
    const ask = async (system, user, maxTokens, timeoutMs, label) => {
      let lastMsg = ''
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const answer = await callModel(llm, route, { system, user, maxTokens, timeoutMs, reasoningEffort: 'off' })
          const why = finishReason(answer.finish, answer.text)
          if (why !== '') throw new Error(why)
          const txt = String(answer.text === undefined || answer.text === null ? '' : answer.text).trim()
          if (txt === '') throw new Error('模型没有返回内容')
          return txt
        } catch (e) {
          lastMsg = e instanceof Error ? e.message : String(e)
        }
      }
      throw new Error(label + '：' + lastMsg)
    }

    // 短书整本一次；长书按原文顺序每段 ≤ 15000 字，逐段完整通读，不漏段、不截断
    const single = chars <= WHOLE_SINGLE_MAX_CHARS
    let out = ''
    let segmentsCount = 1
    if (single) {
      out = await ask(WHOLE_SYSTEM, buildWholeBookInput(text, meta), 6000, 600000, '全书分析没有完成')
    } else {
      const segments = splitWholeText(text, WHOLE_SEGMENT_CHARS)
      segmentsCount = segments.length
      const noteDir = join(dir, '全书分析分段')
      await mkdir(noteDir, { recursive: true })
      const idxPath = join(noteDir, 'index.json')
      const prevIdx = await readJsonSafe(idxPath)
      const metaSegs = segments.map((s, i) => ({ index: i, chars: s.length, file: '第' + String(i + 1).padStart(2, '0') + '段.md' }))
      // 只有「上一次还没完成、全文/分段数量一致」才复用已保存的通读笔记（断点续跑，省掉重复调用）；
      // 已经成功完成的旧报告再点「重新分析全书」时则全部重读，保证拿到的是新结果。
      const canResume =
        prevIdx !== null &&
        prevIdx !== undefined &&
        prevIdx.complete === false &&
        prevIdx.chars === chars &&
        prevIdx.segmentChars === WHOLE_SEGMENT_CHARS &&
        Array.isArray(prevIdx.segments) &&
        prevIdx.segments.length === metaSegs.length &&
        prevIdx.segments.every((s, i) => s.chars === metaSegs[i].chars)
      const writeIndex = async (done) => {
        await writeFile(
          idxPath,
          JSON.stringify({ chars, segmentChars: WHOLE_SEGMENT_CHARS, complete: done, model: modelName, segments: metaSegs, updatedAt: new Date().toISOString() }, null, 2) + '\n',
          'utf8',
        )
      }
      await writeIndex(false)
      const notes = []
      for (let i = 0; i < segments.length; i += 1) {
        const p = join(noteDir, metaSegs[i].file)
        let note = canResume ? (await readTextSafe(p)).trim() : ''
        if (note === '') {
          note = await ask(
            WHOLE_SEGMENT_SYSTEM,
            buildWholeSegmentInput(segments[i], { ...meta, chars }, i, segments.length),
            2200,
            300000,
            '全书分析第 ' + String(i + 1) + '/' + String(segments.length) + ' 段没有完成',
          )
          await writeFile(p, note + '\n', 'utf8')
        }
        notes.push(note.slice(0, 4000))
      }
      out = await ask(
        WHOLE_SYNTHESIS_SYSTEM,
        buildWholeNotesInput(notes, { ...meta, chars, segments: segments.length }),
        6000,
        300000,
        '全书通读汇总没有完成',
      )
      await writeIndex(true)
    }

    const parsed = parseSummaryReport(out)
    const createdAt = new Date().toISOString()
    const report = {
      ...parsed,
      mode: 'whole',
      whole: {
        chars,
        inputChars: chars,
        maxChars: WHOLE_BOOK_MAX_CHARS,
        truncated: false,
        source: '全书.txt',
        strategy: single ? 'single' : 'readthrough',
        segments: segmentsCount,
        segmentChars: single ? undefined : WHOLE_SEGMENT_CHARS,
        calls: single ? 1 : segmentsCount + 1,
        model: modelName,
        createdAt,
      },
    }
    const mdPath = join(dir, '全书分析.md')
    const jsonPath = join(dir, '全书分析.json')
    // 重跑前把旧结果收进历史，保证之前花过模型调用得到的数据不被覆盖掉
    const oldMd = await readTextSafe(mdPath)
    if (oldMd.trim() !== '') {
      try {
        const hist = join(dir, '全书分析历史')
        await mkdir(hist, { recursive: true })
        const stamp = createdAt.replace(/[:.]/gu, '-')
        await writeFile(join(hist, stamp + '-全书分析.md'), oldMd, 'utf8')
        const oldJson = await readJsonSafe(jsonPath)
        if (oldJson !== null) await writeFile(join(hist, stamp + '-全书分析.json'), JSON.stringify(oldJson, null, 2) + '\n', 'utf8')
      } catch {
        /* 备份失败不影响本次保存 */
      }
    }
    await writeFile(mdPath, out + (out.endsWith('\n') ? '' : '\n'), 'utf8')
    await writeFile(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8')

    const tips = Array.isArray(parsed.tips) ? parsed.tips : []
    const readMode = single ? '整本一次读完' : '整本逐段完整通读 ' + String(segmentsCount) + ' 段并汇总'
    const notice =
      '全书分析完成并已保存（全书分析.md / 全书分析.json）；' + readMode + '，共 ' + String(chars) + ' 字，未删节' +
      (tips.length > 0 ? '，附 ' + String(tips.length) + ' 条写作提示。' : '；模型这次没写出「写作提示」，可以重跑一次。')
    return {
      ok: true,
      taskId,
      report,
      reportMd: out,
      chars,
      tips: tips.length,
      model: modelName,
      strategy: single ? 'single' : 'readthrough',
      segments: segmentsCount,
      files: { md: mdPath, json: jsonPath, segmentsDir: single ? '' : join(dir, '全书分析分段') },
      notice,
    }
  }

  /**
   * 一键分析：勾选 N 本书 → 自动粗扫 → 精读 → 汇总 → 跨书融合。
   *
   * 以前每本书都要点三次（粗扫 / 精读 / 汇总），五本就是十五次点击，
   * 而且中途得一直盯着。这里把四步串起来，一次调用往前走一小步：
   * - 调用方（前端）循环调它，每步返回 progress，界面就能显示进度；
   * - `mode` 控制做到哪一步：
   *   - `full`（默认）：把选中的书全部做完，然后跨书融合
   *   - `reports`：只对还没有报告的书做，有报告的跳过（省钱）
   *   - `cross`：不碰单本，直接拿现有报告融合
   * - 单本还要继续时返回 `next:'book'`，可以接着调；全部完成返回 `next:'done'`。
   *
   * 每步只调一次模型，所以前端能看到进度、也能随时停。
   */
  const learnRunAll = async (body) => {
    const ids = Array.isArray(body.taskIds) ? body.taskIds.map((x) => String(x).trim()).filter((x) => x !== '') : []
    if (ids.length === 0) throw new Error('至少勾选一本书')
    if (ids.length > 12) throw new Error('一次最多 12 本')
    const mode = String(body.mode === undefined ? 'full' : body.mode)
    const analysisMode = body.analysisMode === 'whole' ? 'whole' : 'chunk'
    const doCross = body.cross === false ? false : true
    const maxScanBatches = Number.isInteger(body.maxScanBatches) ? Math.max(1, Math.min(40, body.maxScanBatches)) : 4
    const maxDigest = Number.isInteger(body.maxDigest) ? Math.max(1, Math.min(60, body.maxDigest)) : 12
    const dims = Array.isArray(body.dims) && body.dims.length > 0 ? body.dims.map((x) => String(x)) : undefined

    const dir = await learnDirOf()
    const skip = mode === 'reports'

    // 逐本检查状态，挑出第一本还没做完的
    const state = []
    for (const id of ids) {
      const d = join(dir, id)
      const meta = await readJsonSafe(join(d, 'meta.json'))
      if (meta === null) continue
      const scan = (await readJsonSafe(join(d, 'scan.json'))) || {}
      const scanMeta = await readJsonSafe(join(d, 'scan-meta.json'))
      const chunkMeta = (await readJsonSafe(join(d, 'chunks.json'))) || []
      const digest = (await readJsonSafe(join(d, 'digest.json'))) || {}
      const report = await readTextSafe(join(d, '报告.md'))
      const wholeMd = await readTextSafe(join(d, '全书分析.md'))
      const wholeJson = await readJsonSafe(join(d, '全书分析.json'))
      // 「扫到哪」以 scan-progress.json 为准；老任务没有这个文件时退回「最大已判定块号 + 1」
      const prog = await readJsonSafe(join(d, 'scan-progress.json'))
      const judged = Object.keys(scan).map((k) => Number(k))
      const maxJudged = judged.length === 0 ? 0 : Math.max(...judged) + 1
      const scanned = prog !== null && prog !== undefined && Number.isInteger(prog.to) ? prog.to : maxJudged
      state.push({
        taskId: id,
        name: meta.name,
        chars: Number(meta.chars) || 0,
        total: meta.chunks,
        scanned,
        digested: Object.keys(digest).length,
        hasReport: report.trim() !== '',
        hasOpening: (await readTextSafe(join(d, '开篇拆解.md'))) !== '',
        hasWhole: wholeMd.trim() !== '',
        wholeChars: wholeMd.trim() === '' ? 0 : Number(wholeJson !== null && wholeJson.whole !== undefined && wholeJson.whole !== null ? wholeJson.whole.chars : 0) || Number(meta.chars) || 0,
      })
    }
    if (state.length === 0) throw new Error('勾选的书都找不到了，刷新一下列表')

    // 选下一本要动工的书
    const pending = state.filter((b) => {
      if (analysisMode === 'whole') return !b.hasWhole
      return skip ? !b.hasReport : !b.hasReport || !b.hasOpening
    })
    const target = pending.length > 0 ? pending[0] : null

    if (target !== null) {
      // 需要先有报告：按「粗扫 → 精读 → 汇总」推进这一本
      if (analysisMode === 'whole') {
        if (mode !== 'cross') {
          const r = await learnWhole({ taskId: target.taskId })
          return {
            ok: true,
            next: 'book',
            step: 'whole',
            book: target.name,
            progress: {
              book: target.name,
              whole: true,
              hasWhole: true,
              wholeChars: r.chars,
              total: target.total,
              scanned: target.scanned,
              digested: target.digested,
              hasReport: target.hasReport,
            },
            books: state,
            message: r.notice,
          }
        }
      } else if (mode === 'cross') {
        // cross 模式不碰单本
      } else if (skip !== true && target.hasOpening !== true) {
        // 先专门拆前三章怎么开篇（一本书一次模型调用）；老任务缺开篇也可以在这里补上
        const r = await learnOpening({ taskId: target.taskId })
        return {
          ok: true,
          next: 'book',
          step: 'opening',
          book: target.name,
          progress: { book: target.name, scanned: target.scanned, total: target.total, digested: target.digested, hasReport: target.hasReport, hasOpening: true },
          books: state,
          message: '拆解开篇「' + target.name + '」前三章完成（' + String(r.chunks) + ' 块）',
        }
      } else if (target.scanned < target.total) {
        // 还有没扫的块：从「已经扫到哪」接着扫一批，扫完就把控制权交回去，界面能刷进度。
        // 之前没传 from，learnScan 每次从 0 开始，于是永远在扫第一批。
        const r = await learnScan({ taskId: target.taskId, batchSize: 40, from: target.scanned })
        return {
          ok: true,
          next: 'book',
          step: 'scan',
          book: target.name,
          progress: { book: target.name, scanned: r.to, total: target.total, digested: target.digested, hasReport: target.hasReport },
          books: state,
          message: '粗扫「' + target.name + '」：' + String(r.to) + '/' + String(target.total) + ' 块',
        }
      } else {
        // 扫完了：先看还有没有「被挑中但没读」的块
        const scanMap = (await readJsonSafe(join(dir, target.taskId, 'scan.json'))) || {}
        const digestMap = (await readJsonSafe(join(dir, target.taskId, 'digest.json'))) || {}
        const todo = Object.values(scanMap)
          .filter((v) => v !== null && typeof v === 'object' && v.keep === true && digestMap[String(v.i)] === undefined)
          .map((v) => Number(v.i))
          .sort((a, b) => a - b)
          .slice(0, 1)
        const keptCount = Object.values(scanMap).filter((v) => v !== null && typeof v === 'object' && v.keep === true).length
        if (todo.length > 0) {
          const r = await learnDigest({ taskId: target.taskId, index: todo[0] })
          return {
            ok: true,
            next: 'book',
            step: 'digest',
            book: target.name,
            progress: {
              book: target.name,
              scanned: target.scanned,
              total: target.total,
              digested: target.digested + 1,
              kept: keptCount,
              hasReport: false,
            },
            books: state,
            message:
              '精读「' + target.name + '」第 ' + String(todo[0] + 1) + ' 块（' + String(target.digested + 1) + '/' + String(keptCount) + '）',
          }
        }
        // 一块都没挑中：这本书没法精读，直接标成「已看过」，别再卡在这里
        if (keptCount === 0 && !target.hasReport) {
          return {
            ok: true,
            next: 'skipped',
            step: 'empty',
            book: target.name,
            progress: { book: target.name, scanned: target.scanned, total: target.total, digested: 0, kept: 0, hasReport: false },
            books: state,
            message: '「' + target.name + '」一块都没被挑中，跳过它（换本书，或者这本书不合口味）',
          }
        }
        // 该读的都读完了：汇总成报告
        if (!target.hasReport) {
          const r = await learnSummarize({ taskId: target.taskId })
          return {
            ok: true,
            next: 'book',
            step: 'report',
            book: target.name,
            progress: { book: target.name, scanned: target.scanned, total: target.total, digested: target.digested, kept: keptCount, hasReport: true },
            books: state,
            message: '「' + target.name + '」报告已生成（读了 ' + String(target.digested) + ' 块）',
          }
        }
      }

    }

    // 全部读完：合并成一套写法。
    // 哪怕只有 1 本也要出结果——作者点一次就该拿到「能照着写的东西」，
    // 而不是先看到一堆分开的单本报告再自己去拼。
    if (!doCross) {
      return { ok: true, next: 'done', step: 'finished', books: state, message: '所有书都已就绪（未做合并）' }
    }
    const reported = state.filter((b) => (analysisMode === 'whole' ? b.hasWhole === true : b.hasReport === true))
    if (reported.length === 0) {
      throw new Error(analysisMode === 'whole' ? '没有一本生成出全书分析报告，没法合并' : '没有一本生成出报告，没法合并')
    }
    const r = await learnCrossAnalyze({ taskIds: reported.map((b) => b.taskId), dims, reportMode: analysisMode })
    return {
      ok: true,
      next: 'done',
      step: 'cross',
      books: state,
      result: r,
      message:
        (analysisMode === 'whole' ? '全书融合完成：' : '合并完成：') + String(r.used.length) + ' 本的写法已经融成一套——' +
        (reported.length < state.length ? '（还没读完 ' + String(state.length - reported.length) + ' 本，读完再点一次会重新合并）' : '可以写进偏好档案了'),
    }
  }

  // ── 后台学习作业：离开弹窗/切页也继续跑；一次只跑一轮；可停、可回来查看进度 ──
  const learnJobFile = async () => join(await learnDirOf(), 'run-job.json')
  let learnJobRunning = false
  let learnJobCurrentId = ''

  const learnBookBrief = async (dir, id) => {
    const d = join(dir, id)
    const meta = await readJsonSafe(join(d, 'meta.json'))
    if (meta === null) return null
    const scan = (await readJsonSafe(join(d, 'scan.json'))) || {}
    const digest = (await readJsonSafe(join(d, 'digest.json'))) || {}
    const wholeJson = await readJsonSafe(join(d, '全书分析.json'))
    const prog = await readJsonSafe(join(d, 'scan-progress.json'))
    const judged = Object.keys(scan).map((k) => Number(k))
    const maxJudged = judged.length === 0 ? 0 : Math.max(...judged) + 1
    const rawScanned = prog !== null && prog !== undefined && Number.isInteger(prog.to) ? prog.to : maxJudged
    const total = Number(meta.chunks) || 0
    const vals = Object.values(scan).filter((v) => v !== null && typeof v === 'object')
    const wholeMd = await readTextSafe(join(d, '全书分析.md'))
    return {
      taskId: id,
      name: meta.name,
      chars: Number(meta.chars) || 0,
      total,
      scanned: Math.min(Math.max(0, rawScanned), total),
      digested: Object.keys(digest).length,
      kept: vals.filter((v) => v.keep === true).length,
      hasReport: (await readTextSafe(join(d, '报告.md'))) !== '',
      hasOpening: (await readTextSafe(join(d, '开篇拆解.md'))) !== '',
      hasWhole: wholeMd.trim() !== '',
      wholeChars: wholeMd.trim() === '' ? 0 : Number(wholeJson !== null && wholeJson.whole !== undefined && wholeJson.whole !== null ? wholeJson.whole.chars : 0) || total,
    }
  }

  const learnRunAllStatus = async () => {
    const file = await learnJobFile()
    const job = await readJsonSafe(file)
    if (job === null || typeof job !== 'object') return { ok: true, job: null }
    if (job.state === 'running' && !(learnJobRunning && learnJobCurrentId === job.id)) {
      job.state = 'stopped'
      job.message = '后台分析已经不在运行了（可能是服务重启）；进度都留着，再点一键分析会接着做。'
      job.updatedAt = new Date().toISOString()
      try {
        await writeFile(file, JSON.stringify(job, null, 2) + '\n', 'utf8')
      } catch {
        /* ignore */
      }
    }
    return { ok: true, job }
  }

  const learnRunAllStop = async () => {
    const file = await learnJobFile()
    const job = await readJsonSafe(file)
    if (job === null || typeof job !== 'object') return { ok: true, job: null }
    if (job.state === 'running') {
      job.stopRequested = true
      job.message = '收到停止请求：当前这一步完成后就停，进度都存着…'
      job.updatedAt = new Date().toISOString()
      await writeFile(file, JSON.stringify(job, null, 2) + '\n', 'utf8')
    }
    return { ok: true, job }
  }

  const runLearnJob = async (job) => {
    const dir = await learnDirOf()
    const file = join(dir, 'run-job.json')
    learnJobRunning = true
    learnJobCurrentId = job.id
    const save = async () => {
      job.updatedAt = new Date().toISOString()
      await writeFile(file, JSON.stringify(job, null, 2) + '\n', 'utf8')
    }
    const pause = () => new Promise((r) => setTimeout(r, 0))
    try {
      for (let guard = 0; guard < 8000; guard += 1) {
        const disk = await readJsonSafe(file)
        if (disk === null || disk.id !== job.id) break
        if (disk.stopRequested === true) {
          job.state = 'stopped'
          job.message = '已停止（进度都存着；再点一键分析会接着做）'
          await save()
          break
        }
        const books = []
        for (const id of job.taskIds) {
          const b = await learnBookBrief(dir, id)
          if (b !== null) books.push(b)
        }
        job.books = books
        const mode = String(job.mode || 'full')
        const analysisMode = String(job.analysisMode || 'chunk') === 'whole' ? 'whole' : 'chunk'
        const skippedIds = new Set(Array.isArray(job.skippedIds) ? job.skippedIds : [])
        if (mode !== 'cross') {
          const pending = books.filter((b) => {
            if (skippedIds.has(b.taskId)) return false
            if (analysisMode === 'whole') return !b.hasWhole
            return mode === 'reports' ? !b.hasReport : !b.hasReport || !b.hasOpening
          })
          if (pending.length > 0) {
            const target = pending[0]
            job.progress = {
              book: target.name,
              whole: analysisMode === 'whole',
              wholeChars: target.wholeChars,
              hasWhole: target.hasWhole,
              scanned: target.scanned,
              total: target.total,
              digested: target.digested,
              kept: target.kept,
              hasReport: target.hasReport,
              hasOpening: target.hasOpening,
            }
            let step = ''
            try {
              if (analysisMode === 'whole') {
                step = 'whole'
                job.step = 'whole'
                job.message = '全书分析「' + target.name + '」（' + String(target.chars) + ' 字，整本完整通读' + (Number(target.chars) > WHOLE_SINGLE_MAX_CHARS ? '，自动分段不漏段' : '') + '）…'
                await save()
                const r = await learnWhole({ taskId: target.taskId })
                job.progress = { ...job.progress, whole: true, hasWhole: true, wholeChars: r.chars }
                job.message = '「' + target.name + '」' + r.notice
                await save()
                await pause()
                continue
              }
              if (mode !== 'reports' && target.hasOpening !== true) {
                step = 'opening'
                job.step = 'opening'
                job.message = '拆解开篇「' + target.name + '」前三章…'
                await save()
                await learnOpening({ taskId: target.taskId })
                job.message = '拆解开篇「' + target.name + '」前三章完成'
                await save()
                await pause()
                continue
              }
              if (target.scanned < target.total) {
                step = 'scan'
                job.step = 'scan'
                job.message = '粗扫「' + target.name + '」：' + String(target.scanned) + '/' + String(target.total) + ' 块…'
                await save()
                const r = await learnScan({ taskId: target.taskId, batchSize: 40, from: target.scanned })
                job.message = '粗扫「' + target.name + '」：' + String(r.to) + '/' + String(r.total) + ' 块'
                await save()
                await pause()
                continue
              }
              const scanMap = (await readJsonSafe(join(dir, target.taskId, 'scan.json'))) || {}
              const digestMap = (await readJsonSafe(join(dir, target.taskId, 'digest.json'))) || {}
              const vals = Object.values(scanMap).filter((v) => v !== null && typeof v === 'object')
              const kept = vals.filter((v) => v.keep === true).length
              const todo = vals
                .filter((v) => v.keep === true && digestMap[String(v.i)] === undefined)
                .map((v) => Number(v.i))
                .sort((a, b) => a - b)
              if (todo.length > 0) {
                step = 'digest'
                job.step = 'digest'
                job.message =
                  '精读「' + target.name + '」第 ' + String(todo[0] + 1) + ' 块（' +
                  String(Object.keys(digestMap).length + 1) + '/' + String(kept) + '）…'
                await save()
                await learnDigest({ taskId: target.taskId, index: todo[0] })
                job.message = '已精读「' + target.name + '」第 ' + String(todo[0] + 1) + ' 块'
                await save()
                await pause()
                continue
              }
              if (kept === 0 && !target.hasReport) {
                // 关键：一本没挑中时跳过它，但继续处理勾选的其它书（不能把整轮分析停掉）
                job.skippedIds.push(target.taskId)
                job.skipped.push({ taskId: target.taskId, name: target.name, reason: '粗扫一块都没挑中（流水账/过短/不匹配），已跳过' })
                job.message = '「' + target.name + '」没有值得精读的块，已跳过，继续下一本…'
                await save()
                await pause()
                continue
              }
              if (!target.hasReport) {
                step = 'report'
                job.step = 'report'
                job.message = '汇总「' + target.name + '」…'
                await save()
                await learnSummarize({ taskId: target.taskId })
                job.message = '「' + target.name + '」报告已生成'
                await save()
                await pause()
                continue
              }
              job.skippedIds.push(target.taskId)
              job.skipped.push({ taskId: target.taskId, name: target.name, reason: '没有可执行的下一步，已跳过' })
              job.message = '「' + target.name + '」没有可执行步骤，跳过'
              await save()
              await pause()
              continue
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e)
              job.failures.push({ taskId: target.taskId, name: target.name, step, error: msg })
              job.skippedIds.push(target.taskId)
              job.message = '「' + target.name + '」出错：' + msg + '（已跳过它，继续处理其它书）'
              await save()
              await pause()
              continue
            }
          }
        }

        // 没有要处理的单本了：合并或收尾
        if (job.doCross === false) {
          job.state = 'done'
          job.step = 'finished'
          job.progress = null
          job.message = '所有书都已就绪（未做合并）'
          await save()
          break
        }
        const reported = books.filter((b) => (analysisMode === 'whole' ? b.hasWhole : b.hasReport))
        if (reported.length === 0) {
          job.state = 'error'
          job.error = analysisMode === 'whole' ? '没有一本生成出全书分析报告，没法合并' : '没有一本生成出报告，没法合并'
          job.message = '分析结束：' + job.error + (job.failures.length > 0 ? '（失败：' + job.failures.map((f) => f.name + '：' + f.error).join('；').slice(0, 240) + '）' : '')
          job.progress = null
          await save()
          break
        }
        job.step = 'cross'
        job.progress = null
        job.message = (analysisMode === 'whole' ? '正在把 ' + String(reported.length) + ' 本书的全书分析结论融合成一套写法…' : '正在把 ' + String(reported.length) + ' 本书的结论融合成一套写法…')
        await save()
        try {
          const r = await learnCrossAnalyze({ taskIds: reported.map((b) => b.taskId), dims: job.dims, reportMode: analysisMode })
          job.result = r
          job.state = 'done'
          const skippedCount = job.skipped.length
          job.message =
            (analysisMode === 'whole' ? '全书融合完成：用了 ' + String(r.used.length) + ' 本的全书分析报告' : '合并完成：用了 ' + String(r.used.length) + ' 本的报告') +
            (skippedCount > 0 ? '；跳过/失败 ' + String(skippedCount) + ' 本（见下方记录）' : '') +
            (Array.isArray(r.missing) && r.missing.length > 0 ? '；还缺报告 ' + String(r.missing.length) + ' 本' : '') +
            '。可以写进偏好档案了。'
          await save()
          break
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          job.state = 'error'
          job.error = msg
          job.message = '跨书融合失败：' + msg + '（单本结果都还在）'
          await save()
          break
        }
      }
      if (job.state === 'running') {
        job.state = 'done'
        job.message = job.message || '分析结束'
        await save()
      }
    } catch (e) {
      job.state = 'error'
      job.error = e instanceof Error ? e.message : String(e)
      job.message = '后台分析异常：' + job.error
      try {
        await save()
      } catch {
        /* ignore */
      }
    } finally {
      if (learnJobCurrentId === job.id) {
        learnJobRunning = false
        learnJobCurrentId = ''
      }
    }
  }

  const learnRunAllStart = async (body) => {
    const rawIds = Array.isArray(body.taskIds) ? body.taskIds.map((x) => String(x).trim()).filter((x) => x !== '') : []
    const ids = [...new Set(rawIds)]
    if (ids.length === 0) throw new Error('至少勾选一本书')
    if (ids.length > 12) throw new Error('一次最多 12 本')
    const mode = ['full', 'reports', 'cross'].includes(String(body.mode)) ? String(body.mode) : 'full'
    const analysisMode = body.analysisMode === 'whole' ? 'whole' : 'chunk'
    const doCross = body.cross === false ? false : true
    const dims = Array.isArray(body.dims) && body.dims.length > 0 ? body.dims.map((x) => String(x)) : undefined
    const dir = await learnDirOf()
    const file = join(dir, 'run-job.json')
    const prev = await readJsonSafe(file)
    if (prev !== null && typeof prev === 'object' && prev.state === 'running' && learnJobRunning) {
      throw new Error('后台已经有一轮分析在跑；等它结束，或先点「停」再开新一轮')
    }
    for (const id of ids) {
      const meta = await readJsonSafe(join(dir, id, 'meta.json'))
      if (meta === null) throw new Error('找不到这个任务：' + id)
    }
    const job = {
      id: 'run-' + Date.now().toString(36) + '-' + String(Math.floor(Math.random() * 100000)),
      state: 'running',
      taskIds: ids,
      mode,
      analysisMode,
      dims,
      doCross,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stopRequested: false,
      skippedIds: [],
      skipped: [],
      failures: [],
      step: 'starting',
      message:
        (analysisMode === 'whole' ? '后台全书分析已启动：' : '后台分析已启动：') +
        '选中的 ' + String(ids.length) + ' 本会依次处理；关掉弹窗或切页也会继续。',
      progress: null,
      books: [],
      result: null,
      error: '',
    }
    await writeFile(file, JSON.stringify(job, null, 2) + '\n', 'utf8')
    void runLearnJob(job)
    return { ok: true, job }
  }

  /** 清掉一个任务的粗扫/精读/报告，让下次「一键分析」按新版窗口重新拆（开篇保留） */
  const learnResetProgress = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务：' + taskId)
    for (const name of ['scan.json', 'scan-progress.json', 'digest.json', 'scan-meta.json', '报告.md', '报告.json']) {
      await rm(join(dir, name), { force: true })
    }
    return { ok: true, taskId, reset: true }
  }

  /** 改一本书的元信息（类型/作者/标签）：跨书分析要靠它分组，写 meta.json */
  const learnSetMeta = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务：' + taskId)
    if (typeof body.type === 'string') meta.type = body.type.trim().slice(0, 40)
    if (typeof body.author === 'string') meta.author = body.author.trim().slice(0, 40)
    if (Array.isArray(body.tags)) {
      meta.tags = body.tags
        .map((x) => String(x).trim().slice(0, 20))
        .filter((x) => x !== '')
        .slice(0, 8)
    }
    await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
    return { ok: true, taskId, meta }
  }

  /**
   * 跨书分析：勾选几本书 → 读它们的报告 → 一次模型调用做横向比较。
   *
   * 为什么不逐本重读原文：一本书精读 40—80 次调用，五本上百次，作者付不起；
   * 而跨书比较真正需要的是「几本书的结论放在一起」，报告里已经有了。
   * 某本书没报告会明确列出来，让作者先去精读那本。
   */
  const learnCrossAnalyze = async (body) => {
    const ids = Array.isArray(body.taskIds) ? body.taskIds.map((x) => String(x).trim()).filter((x) => x !== '') : []
    if (ids.length === 0) throw new Error('至少勾选一本书')
    if (ids.length > 12) throw new Error('一次最多比 12 本，太多会撑爆上下文')
    const dims = Array.isArray(body.dims) && body.dims.length > 0 ? body.dims.map((x) => String(x)) : DIMS.map((d) => d.key)
    const reportMode = body.reportMode === 'whole' ? 'whole' : 'chunk'

    const dir = await learnDirOf()
    const books = []
    for (const id of ids) {
      const d = join(dir, id)
      const meta = await readJsonSafe(join(d, 'meta.json'))
      if (meta === null) continue
      const report = await readTextSafe(join(d, reportMode === 'whole' ? '全书分析.md' : '报告.md'))
      const digest = await readJsonSafe(join(d, 'digest.json'))
      books.push({
        name: meta.name,
        type: typeof meta.type === 'string' ? meta.type : '',
        author: typeof meta.author === 'string' ? meta.author : '',
        chunks: reportMode === 'whole' ? undefined : meta.chunks,
        digested: reportMode === 'whole' ? undefined : Object.keys(digest || {}).length,
        report,
      })
    }
    if (books.length === 0) throw new Error('勾选的书都找不到了，刷新一下列表')

    const built = buildCrossInput(books, dims)
    if (built.used.length === 0) {
      throw new Error(
        reportMode === 'whole'
          ? '勾选的书都还没有全书分析报告：先对每本做「全书分析」再来跨书融合。缺的是 ' + built.missing.join('、')
          : '勾选的书都还没有报告：先对每本做「③ 汇总成报告」再来跨书分析。缺的是 ' + built.missing.join('、'),
      )
    }

    const { llm, route } = modelRoute()
    const answer = await callModel(llm, route, {
      system: CROSS_SYSTEM,
      user: built.text,
      maxTokens: 4000,
      timeoutMs: 240000,
    })
    const parsed = parseCrossReport(answer.text)
    if (parsed.text === '') {
      throw new Error('模型没有输出内容（' + finishReason(answer.finish, answer.text) + '）')
    }

    const stamp = stampNow().replace(/[^0-9]/gu, '')
    const outDir = join(dir, '跨书分析')
    await mkdir(outDir, { recursive: true })
    const outPath = join(outDir, String(stamp) + (reportMode === 'whole' ? '-全书-跨书.md' : '-跨书.md'))
    const head = [
      '# 跨书分析' + (reportMode === 'whole' ? '（全书）' : '') + ' · ' + stamp,
      '',
      '> 参与的书：' + built.used.map((b) => b.name).join('、'),
      '> 模型：' + route.provider + '/' + route.model,
      '',
    ].join('\n')
    await writeFile(outPath, head + parsed.text + '\n', 'utf8')

    return {
      ok: true,
      path: outPath,
      text: parsed.text,
      prefer: parsed.prefer,
      avoid: parsed.avoid,
      used: built.used,
      missing: built.missing,
      inputChars: built.text.length,
      model: route.provider + '/' + route.model,
      reportMode,
    }
  }

  /** 过往跨书分析列表 */
  const learnCrossList = async () => {
    const dir = join(await learnDirOf(), '跨书分析')
    let names = []
    try {
      names = await readdir(dir)
    } catch {
      return { ok: true, items: [] }
    }
    const items = []
    for (const n of names) {
      if (!n.endsWith('.md')) continue
      const text = await readTextSafe(join(dir, n))
      items.push({
        file: n,
        chars: text.length,
        title: (text.split(/\r?\n/u)[0] || n).replace(/^#\s*/u, ''),
      })
    }
    items.sort((a, b) => String(b.file).localeCompare(String(a.file)))
    return { ok: true, items }
  }

  /** 读一份过往跨书分析 */
  const learnCrossGet = async (body) => {
    const file = String(body.file == null ? '' : body.file).replace(/[\\/]/gu, '')
    if (file === '') throw new Error('要指定文件')
    const text = await readTextSafe(join(await learnDirOf(), '跨书分析', file))
    if (text === '') throw new Error('找不到这份分析：' + file)
    return { ok: true, file, text, ...parseCrossReport(text) }
  }

  /** 任务列表 */
  const learnList = async () => {
    const dir = await learnDirOf()
    let names = []
    try {
      names = await readdir(dir, { withFileTypes: true }).then((x) => x.filter((e) => e.isDirectory()).map((e) => e.name))
    } catch {
      return { ok: true, tasks: [] }
    }
    const tasks = []
    for (const n of names) {
      const d = join(dir, n)
      const meta = await readJsonSafe(join(d, 'meta.json'))
      if (meta === null) continue
      const scan = (await readJsonSafe(join(d, 'scan.json'))) || {}
      const scanMeta = await readJsonSafe(join(d, 'scan-meta.json'))
      const chunkMeta = (await readJsonSafe(join(d, 'chunks.json'))) || []
      const digest = (await readJsonSafe(join(d, 'digest.json'))) || {}
      const wholeJson = await readJsonSafe(join(d, '全书分析.json'))
      const wholeMd = await readTextSafe(join(d, '全书分析.md'))
      const keep = Object.values(scan).filter((v) => v !== null && typeof v === 'object' && v.keep === true).length
      tasks.push({
        taskId: n,
        name: meta.name,
        format: meta.format,
        chars: meta.chars,
        chunks: meta.chunks,
        type: typeof meta.type === 'string' ? meta.type : '',
        author: typeof meta.author === 'string' ? meta.author : '',
        tags: Array.isArray(meta.tags) ? meta.tags : [],
        scanned: Object.keys(scan).length,
        keep,
        digested: Object.keys(digest).length,
        hasReport: (await readTextSafe(join(d, '报告.md'))) !== '',
        hasOpening: (await readTextSafe(join(d, '开篇拆解.md'))) !== '',
        hasWhole: wholeMd.trim() !== '',
        wholeChars: wholeMd.trim() === '' ? 0 : Number(wholeJson !== null && wholeJson.whole !== undefined && wholeJson.whole !== null ? wholeJson.whole.chars : 0) || Number(meta.chars) || 0,
        scanVersion: scanMeta !== null && Number.isInteger(scanMeta.version) ? scanMeta.version : Object.keys(scan).length > 0 ? 1 : 0,
        scanPreviewChars: scanMeta !== null && Number.isInteger(scanMeta.previewChars) ? scanMeta.previewChars : Object.keys(scan).length > 0 ? 300 : 0,
        chunkMaxChars: Array.isArray(chunkMeta) ? chunkMeta.reduce((m, c) => Math.max(m, Number(c.chars) || 0), 0) : 0,
        createdAt: meta.createdAt,
      })
    }
    tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return { ok: true, tasks }
  }

  /** 读任务详情：扫描判定、精读结果、报告 */
  const learnGet = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    const dir = join(await learnDirOf(), taskId)
    const meta = await readJsonSafe(join(dir, 'meta.json'))
    if (meta === null) throw new Error('找不到这个任务：' + taskId)
    const chunks = (await readJsonSafe(join(dir, 'chunks.json'))) || []
    const scan = (await readJsonSafe(join(dir, 'scan.json'))) || {}
    const digest = (await readJsonSafe(join(dir, 'digest.json'))) || {}
    const report = await readJsonSafe(join(dir, '报告.json'))
    const reportMd = await readTextSafe(join(dir, '报告.md'))
    const openingMd = await readTextSafe(join(dir, '开篇拆解.md'))
    const scanMeta = await readJsonSafe(join(dir, 'scan-meta.json'))
    const wholeReportRaw = await readJsonSafe(join(dir, '全书分析.json'))
    const wholeMd = await readTextSafe(join(dir, '全书分析.md'))
    const wholeReport = wholeReportRaw !== null ? wholeReportRaw : wholeMd.trim() !== '' ? { ...parseSummaryReport(wholeMd), mode: 'whole' } : null

    const verdicts = chunks.map((c) => {
      const v = scan[String(c.index)]
      return {
        index: c.index,
        title: c.title,
        chars: c.chars,
        decided: v !== undefined,
        keep: v === undefined ? null : v.keep === true,
        why: v === undefined ? '' : String(v.why == null ? '' : v.why),
        digested: digest[String(c.index)] !== undefined,
      }
    })

    return {
      ok: true,
      taskId,
      meta,
      verdicts,
      report: report === null ? null : report,
      reportMd,
      openingMd,
      wholeReport,
      wholeMd,
      wholeMaxChars: WHOLE_BOOK_MAX_CHARS,
      scanMeta,
      scanVersion: scanMeta !== null && Number.isInteger(scanMeta.version) ? scanMeta.version : Object.keys(scan).length > 0 ? 1 : 0,
      scanPreviewChars: scanMeta !== null && Number.isInteger(scanMeta.previewChars) ? scanMeta.previewChars : Object.keys(scan).length > 0 ? 300 : 0,
      digested: Object.keys(digest).length,
    }
  }

  /** 删任务 */
  const learnDelete = async (body) => {
    const taskId = String(body.taskId == null ? '' : body.taskId).trim()
    if (taskId === '') throw new Error('要指定任务')
    // 注意：statSafe 对目录返回 exists:false，不能用它判断目录在不在
    const dir = join(await learnDirOf(), taskId)
    let found = true
    try {
      await readdir(dir)
    } catch {
      found = false
    }
    if (!found) throw new Error('找不到这个任务')
    await rm(dir, { recursive: true, force: true })
    return { ok: true, taskId }
  }

  /**
   * 弹系统的「选择文件夹」对话框，把用户手动挑的路径回传。
   *
   * dsh web 跑在本机同一个用户会话里，所以后端能起一个带窗口的进程。
   * Windows 用 PowerShell 的 FolderBrowserDialog（必须 -STA），macOS 用 osascript。
   * 用户取消返回 canceled:true；超过 5 分钟没关就当取消，别让请求永远挂着。
   */
  const runPicker = (cmd, args, timeoutMs) =>
    new Promise((resolve) => {
      let out = ''
      let err = ''
      let child = null
      try {
        child = spawn(cmd, args, { windowsHide: false })
      } catch (e) {
        resolve({ code: -1, out: '', err: String(e.message || e) })
        return
      }
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* 杀不掉就放着，反正只影响这一个进程 */
        }
        resolve({ code: -2, out, err: '对话框超时没关' })
      }, timeoutMs)
      if (child.stdout !== null && child.stdout !== undefined) child.stdout.on('data', (d) => { out += String(d) })
      if (child.stderr !== null && child.stderr !== undefined) child.stderr.on('data', (d) => { err += String(d) })
      child.on('error', (e) => {
        clearTimeout(timer)
        resolve({ code: -1, out, err: String(e.message || e) })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code, out, err })
      })
    })

  const dirBrowse = async (body) => {
    const raw = String(body.title == null ? '' : body.title).trim().slice(0, 60)
    const title = raw === '' ? '选择文件夹' : raw
    const timeoutMs = 5 * 60 * 1000
    if (process.platform === 'win32') {
      const script = [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        'Add-Type -AssemblyName System.Windows.Forms',
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$dlg.Description = '" + title.replace(/'/gu, "''") + "'",
        '$dlg.ShowNewFolderButton = $true',
        'try {',
        '  $owner = New-Object System.Windows.Forms.Form',
        "  $owner.TopMost = $true",
        '  $owner.ShowInTaskbar = $false',
        '  $owner.WindowState = [System.Windows.Forms.FormWindowState]::Minimized',
        '  $owner.Show()',
        '  $r = $dlg.ShowDialog($owner)',
        '  $owner.Close()',
        '} catch {',
        '  $r = $dlg.ShowDialog()',
        '}',
        "if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [System.IO.File]::WriteAllText('__TMP__', $dlg.SelectedPath, [System.Text.Encoding]::UTF8) }",
      ].join('\n')
      const tmp = join(tmpdir(), 'ns-pick-' + String(Date.now()) + '-' + String(Math.floor(Math.random() * 10000)) + '.txt')
      const scriptFinal = script.split('__TMP__').join(tmp.replace(/\\/gu, '\\\\'))
      const encoded = Buffer.from(scriptFinal, 'utf16le').toString('base64')
      const r = await runPicker('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], timeoutMs)
      if (r.code === -2) return { ok: true, canceled: true, reason: r.err }
      let fromFile = ''
      try {
        if (existsSync(tmp)) fromFile = readFileSync(tmp, 'utf8').trim()
      } catch {
        fromFile = ''
      }
      try {
        if (existsSync(tmp)) await rm(tmp, { force: true })
      } catch {
        /* 删不掉无所谓，下次会换个名字 */
      }
      const picked = fromFile !== '' ? fromFile : String(r.out).trim().split(/\r?\n/u).pop() || ''
      if (picked === '') {
        // 报错（比如没有窗口会话）时把 stderr 带回去，界面能说清原因
        if (r.code !== 0 && String(r.err).trim() !== '') return { ok: true, canceled: true, reason: String(r.err).trim().slice(0, 300) }
        return { ok: true, canceled: true }
      }
      return { ok: true, canceled: false, path: picked }
    }
    if (process.platform === 'darwin') {
      const apple = 'POSIX path of (choose folder with prompt "' + title.replace(/["\\]/gu, '') + '")'
      const r = await runPicker('osascript', ['-e', apple], timeoutMs)
      if (r.code === -2) return { ok: true, canceled: true, reason: r.err }
      const picked = String(r.out).trim()
      if (picked === '') return { ok: true, canceled: true }
      return { ok: true, canceled: false, path: picked.replace(/\/$/u, '') }
    }
    throw new Error('系统文件夹对话框只在 Windows / macOS 上支持；当前系统请直接粘贴路径')
  }

  /**
   * 在系统的文件管理器里定位一个文件。
   *
   * 只允许作品目录内部的路径——不给它变成「打开任意位置」的口子。
   * 打开失败不抛错，把路径回传，界面可以让用户自己复制。
   */
  const pathReveal = async (body) => {
    const project = await ensureProject()
    const target = String(body.path == null ? '' : body.path).trim()
    if (target === '') throw new Error('要指定文件')
    const full = resolve(target)
    const root = resolve(project.projectDir)
    if (full !== root && !full.startsWith(root + sep)) throw new Error('只能定位作品目录里的文件')
    const info = await statSafe(full)
    if (!info.exists) throw new Error('文件不存在：' + basename(full))
    // 注意 Windows 上必须把 "/select," 和路径分成两个参数传：
    // 合成一个字符串再让 Node 去引号，explorer 常常只打开文件夹、不选中文件。
    const opener =
      process.platform === 'win32'
        ? ['explorer.exe', ['/select,', full]]
        : process.platform === 'darwin'
          ? ['open', ['-R', full]]
          : ['xdg-open', [dirname(full)]]
    try {
      const cp = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' })
      cp.unref()
      return { ok: true, opened: true, path: full, dir: dirname(full) }
    } catch (e) {
      return { ok: true, opened: false, path: full, dir: dirname(full), reason: String(e.message || e) }
    }
  }

  // ══════════════════════════════════════════════════════════
  // 指令（硬约束）
  // ══════════════════════════════════════════════════════════
  const rulesGet = async () => {
    const project = await ensureProject()
    const r = await RULES.readRules(project.projectDir)
    return {
      ok: true,
      items: r.items,
      trash: r.trash,
      fromDefaults: r.fromDefaults,
      defaults: RULES.DEFAULT_RULES,
      active: RULES.activeCount(r.items),
      mustDo: RULES.mustDo(r.items).length,
      mustNot: RULES.mustNot(r.items).length,
      block: RULES.rulesBlock(r.items),
    }
  }

  // ── 指令回收站：删除只是挪进回收站，能恢复，也能彻底删 ──
  const rulesDelete = async (body) => {
    const project = await ensureProject()
    const id = String(body.id == null ? '' : body.id)
    if (id === '') throw new Error('要指定删哪一条')
    const r = await RULES.deleteRule(project.projectDir, id)
    return { ok: true, items: r.items, trash: r.trash }
  }

  const rulesRestore = async (body) => {
    const project = await ensureProject()
    const id = String(body.id == null ? '' : body.id)
    if (id === '') throw new Error('要指定恢复哪一条')
    const r = await RULES.restoreRule(project.projectDir, id)
    return { ok: true, items: r.items, trash: r.trash }
  }

  const rulesPurge = async (body) => {
    const project = await ensureProject()
    const id = String(body.id == null ? '' : body.id)
    if (id === '') throw new Error('要指定彻底删哪一条')
    const r = await RULES.purgeRule(project.projectDir, id)
    return { ok: true, items: r.items, trash: r.trash }
  }

  const rulesPurgeAll = async () => {
    const project = await ensureProject()
    const r = await RULES.purgeAllRules(project.projectDir)
    return { ok: true, items: r.items, trash: r.trash, removed: r.removed }
  }

  const rulesSave = async (body) => {
    const project = await ensureProject()
    const items = await RULES.writeRules(project.projectDir, body.items)
    return { ok: true, items, active: RULES.activeCount(items) }
  }

  const rulesReset = async () => {
    const project = await ensureProject()
    const items = await RULES.writeRules(project.projectDir, RULES.DEFAULT_RULES)
    return { ok: true, items, active: RULES.activeCount(items) }
  }

  const configSave = async (body) => {
    const patch = {}
    if (typeof body.candidateDir === 'string') patch.candidateDir = body.candidateDir
    if (typeof body.projectDir === 'string') patch.projectDir = body.projectDir
    if (Number.isInteger(body.targetChapterWords)) patch.targetChapterWords = body.targetChapterWords
    if (typeof body.readFontSize === 'number' && body.readFontSize >= 9 && body.readFontSize <= 28) patch.readFontSize = body.readFontSize
    if (typeof body.uiScale === 'number' && body.uiScale >= 0.8 && body.uiScale <= 1.6) patch.uiScale = body.uiScale
    if (body.theme === 'light' || body.theme === 'dark' || body.theme === 'system') patch.theme = body.theme
    if (typeof body.themeBrightness === 'number' && body.themeBrightness >= 0.6 && body.themeBrightness <= 1.1) patch.themeBrightness = body.themeBrightness
    if (Object.keys(patch).length === 0) throw new Error('没有要保存的配置')
    await cx.saveConfig(patch)
    cx.resetProject()
    return { ok: true, config: patch }
  }

  // ══════════════════════════════════════════════════════════
  // 版本检查：读 npm 上的最新版本，和本机插件 package.json 对比
  // ══════════════════════════════════════════════════════════
  /** 30 分钟内不重复打 registry；作者点版本号时传 force=true 强制再查。 */
  const UPDATE_CACHE_MS = 30 * 60 * 1000
  let updateCache = { at: 0, value: null }

  const readOwnVersion = () => {
    try {
      const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
      return String(pkg.version || '').trim()
    } catch {
      return ''
    }
  }

  /** 只比较 x.y.z 数字段；latest 标签是正式版，预发布后缀忽略。 */
  const compareVersionText = (a, b) => {
    const parts = (v) =>
      String(v === undefined || v === null ? '' : v)
        .trim()
        .replace(/^v/iu, '')
        .split('-')[0]
        .split('.')
        .map((x) => Number.parseInt(x, 10) || 0)
    const x = parts(a)
    const y = parts(b)
    for (let i = 0; i < 3; i += 1) {
      if ((x[i] || 0) > (y[i] || 0)) return 1
      if ((x[i] || 0) < (y[i] || 0)) return -1
    }
    return 0
  }

  const fetchLatestFromRegistry = async (base) => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
    const res = await fetch(base.replace(/\/+$/u, '') + '/dsh-novel-workbench/latest', {
      headers: { accept: 'application/json', 'user-agent': 'dsh-novel-workbench-update-check' },
      signal,
    })
    if (!res.ok) throw new Error('HTTP ' + String(res.status))
    const data = await res.json()
    const v = String((data && (data.version || (data['dist-tags'] && data['dist-tags'].latest))) || '').trim()
    if (v === '') throw new Error('registry 返回里没有 version')
    return v
  }

  const updateCheck = async (body) => {
    const force = body !== null && body !== undefined && body.force === true
    if (!force && updateCache.value !== null && Date.now() - updateCache.at < UPDATE_CACHE_MS) return updateCache.value
    const current = readOwnVersion()
    let latest = ''
    let source = ''
    let error = ''
    for (const item of [
      { name: 'npmjs', base: 'https://registry.npmjs.org' },
      { name: 'npmmirror', base: 'https://registry.npmmirror.com' },
    ]) {
      try {
        latest = await fetchLatestFromRegistry(item.base)
        source = item.name
        break
      } catch (e) {
        error = String(e && e.message ? e.message : e)
      }
    }
    if (latest === '') {
      return {
        ok: true,
        current,
        latest: null,
        status: 'unknown',
        error,
        checkedAt: new Date().toISOString(),
      }
    }
    const value = {
      ok: true,
      current,
      latest,
      status: compareVersionText(latest, current) > 0 ? 'outdated' : 'latest',
      source,
      checkedAt: new Date().toISOString(),
    }
    updateCache = { at: Date.now(), value }
    return value
  }

  return {
    state,
    'update.check': updateCheck,
    'summary.get': summaryGet,
    'summary.save': summarySave,
    'summary.fillHead': summaryFillHead,
    'summary.headsMissing': summaryHeadsMissing,
    'summary.generate': summaryGenerate,
    'summary.missing': summaryMissing,
    'tracking.status': trackingStatus,
    'tracking.sync': trackingSync,
    'tracking.overview': trackingOverview,
    'tracking.save': trackingSave,
    'people.index': peopleIndex,
    'relations.network': relationsNetwork,
    'people.suggestAliases': peopleSuggestAliases,
    'people.setAliases': peopleSetAliases,
    'people.cardDraft': peopleCardDraft,
    'people.cardSave': peopleCardSave,
    'people.fieldGuess': peopleFieldGuess,
    'consistency.check': consistencyCheck,
    'plot.analysis': plotAnalysis,
    'distill.pending': distillPending,
    'distill.run': distillRun,
    'distill.apply': distillApply,
    'setup.get': setupGet,
    'setup.save': setupSave,
    'setup.reset': setupReset,
    'pack.preview': packPreview,
    'newchapter.status': newchapterStatus,
    'newchapter.brief': newchapterBrief,
    'newchapter.nextMoves': newchapterNextMoves,
    'newchapter.setupDraft': newchapterSetupDraft,
    'newchapter.directions': newchapterDirections,
    'newchapter.draft': newchapterDraft,
    'newchapter.worldPlay': newchapterWorldPlay,
    'chapter.get': chapterGet,
    'chapter.save': chapterSave,
    'chapter.delete': chapterDelete,
    'revision.get': revisionGet,
    'revision.save': revisionSave,
    'revision.restore': revisionRestore,
    'revision.finalize': revisionFinalize,
    'revision.version': revisionVersionText,
    'revision.candidate.create': revisionCandidateCreate,
    'revision.candidate.get': revisionCandidateGet,
    'revision.candidate.apply': revisionCandidateApply,
    'revision.candidate.discard': revisionCandidateDiscard,
    'review.list': reviewList,
    'review.run': reviewRun,
    'review.feedback': reviewFeedback,
    'review.feedback.list': reviewFeedbackList,
    'review.feedback.remove': reviewFeedbackRemove,
    'memory.list': memoryList,
    'memory.add': memoryAdd,
    'memory.update': memoryUpdate,
    'memory.remove': memoryRemove,
    'memory.summaryRemove': memorySummaryRemove,
    'memory.summarize': memorySummarize,
    'overview.shelf': overviewShelf,
    'drafts.list': draftsList,
    'draft.read': draftRead,
    'draft.mark': draftMark,
    'draft.pick': draftPick,
    'draft.pickAll': draftPickAll,
    'draft.merge': draftMerge,
    'drafts.delete': draftDelete,
    'trash.list': trashList,
    'trash.read': trashRead,
    'trash.restore': trashRestore,
    'trash.restoreFile': trashRestoreFile,
    'trash.purgeFile': trashPurgeFile,
    'trash.purge': trashPurge,
    'trash.purgeAll': trashPurgeAll,
    'profile.get': profileGet,
    'profile.save': profileSave,
    'profile.append': profileAppend,
    'profile.clear': profileClear,
    'types.list': typesList,
    'types.create': typesCreate,
    'types.bind': typesBind,
    'types.saveAs': typesSaveAs,
    'types.delete': typesDelete,
    'types.trashList': typesTrashList,
    'types.trashRestore': typesTrashRestore,
    'types.trashPurge': typesTrashPurge,
    'types.trashPurgeAll': typesTrashPurgeAll,
    'files.list': filesList,
    'work.create': workCreate,
    'work.init': workInit,
    'dir.list': dirList,
    'dir.discover': dirDiscover,
    'files.checklist': filesChecklist,
    'file.read': fileRead,
    'file.save': fileSave,
    'world.get': worldGet,
    'world.save': worldSave,
    'file.create': fileCreate,
    'file.delete': fileDelete,
    'files.dirs': filesDirs,
    'file.append': fileAppend,
    'file.classify': fileClassify,
    'files.scan': filesScan,
    'files.bind': filesBind,
    'files.move': filesMove,
    'portraits.list': portraitsList,
    'portraits.add': portraitsAdd,
    'portraits.remove': portraitsRemove,
    'dir.candidateOf': dirCandidateOf,
    'book.switch': bookSwitch,
    'learn.import': learnImport,
    'learn.uploadBegin': learnUploadBegin,
    'learn.uploadChunk': learnUploadChunk,
    'learn.uploadFinish': learnUploadFinish,
    'learn.scan': learnScan,
    'learn.opening': learnOpening,
    'learn.digest': learnDigest,
    'learn.summarize': learnSummarize,
    'learn.whole': learnWhole,
    'learn.list': learnList,
    'learn.setMeta': learnSetMeta,
    'learn.runAll': learnRunAll,
    'learn.runAllStart': learnRunAllStart,
    'learn.runAllStatus': learnRunAllStatus,
    'learn.runAllStop': learnRunAllStop,
    'learn.resetProgress': learnResetProgress,
    'learn.crossAnalyze': learnCrossAnalyze,
    'learn.crossList': learnCrossList,
    'learn.crossGet': learnCrossGet,
    'learn.get': learnGet,
    'learn.delete': learnDelete,
    'dir.browse': dirBrowse,
    'path.reveal': pathReveal,
    'rules.get': rulesGet,
    'rules.save': rulesSave,
    'rules.reset': rulesReset,
    'rules.delete': rulesDelete,
    'rules.restore': rulesRestore,
    'rules.purge': rulesPurge,
    'rules.purgeAll': rulesPurgeAll,
    'config.save': configSave,
  }
}
