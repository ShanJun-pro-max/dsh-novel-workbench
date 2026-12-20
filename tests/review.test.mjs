/**
 * 审稿 · 提示词 / 输出解析 / 报告存储 自动测试（临时目录虚构小说）
 * 运行：node --test tests/review.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createContext } from '../lib/server/context.js'
import { createApi } from '../lib/server/api.js'
import { createReviewStore, listReviewFeedback } from '../lib/server/review.js'
import { readFeedbackEntries, upsertReviewFeedback, removeReviewFeedback, readReviewFeedbackView } from '../lib/server/review-feedback.js'
import {
  REVIEW_ROLES,
  reviewRoleLabel,
  reviewSystemPrompt,
  buildReviewUserPrompt,
  buildReviewFeedbackBlock,
  parseReviewOutput,
  quoteFoundInText,
} from '../lib/core/review.js'

const TEXT = '第1章 夜路\n\n雨下得很大，林秋撑着伞走过石桥。\n\n“别回头。”身后有人说。\n\n她明明记得，桥上只有自己一个人。\n'

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')

test('提示词：逻辑审核和责编审读有不同职责，都要求 JSON + 原文证据', () => {
  assert.deepEqual(Object.keys(REVIEW_ROLES).sort(), ['editor', 'logic'])
  assert.equal(reviewRoleLabel('logic'), '逻辑审核')
  assert.equal(reviewRoleLabel('editor'), '责编审读')
  const logic = reviewSystemPrompt('logic')
  const editor = reviewSystemPrompt('editor')
  assert.match(logic, /逻辑审核/)
  assert.match(logic, /设定冲突/)
  assert.match(logic, /quote 必须/)
  assert.match(logic, /只输出一个 JSON/)
  assert.match(logic, /先通读【作品资料】/)
  assert.match(logic, /全书大纲、分卷大纲/)
  assert.match(logic, /人物卡、全书章节剧情总结/)
  assert.match(logic, /上一章\/下一章正文/)
  assert.match(logic, /公开传闻\/流言与私下和解可以同时存在/)
  assert.match(logic, /不等于自相矛盾/)
  assert.match(logic, /家暴/)
  assert.match(editor, /责编审读/)
  assert.match(editor, /文风/)
  assert.match(editor, /对白/)
  assert.match(editor, /quote 必须/)
  assert.notEqual(logic, editor)

  const p1 = buildReviewUserPrompt({ role: 'logic', chapter: 3, title: '雨夜', text: TEXT, context: '### 世界观\n只有一座石桥。' })
  assert.match(p1, /审核角色】逻辑审核/)
  assert.match(p1, /待审章节】第3章 雨夜/)
  assert.match(p1, /只有一座石桥/)
  assert.match(p1, /待审正文】/)
  assert.match(p1, /请只输出 JSON 审核报告/)
  const p2 = buildReviewUserPrompt({ role: 'logic', chapter: 1, title: '', text: TEXT, context: '' })
  assert.match(p2, /没有可用的设定\/追踪资料/)
  assert.match(p2, /confidence=low/)
  const p3 = buildReviewUserPrompt({ role: 'editor', chapter: 1, title: '', text: TEXT, context: '' })
  assert.match(p3, /没有可用的偏好档案或写作规则/)
})

test('审稿反馈块：作者误报理由进入提示词、确认有效单列；空反馈不生成段落；数量有上限', () => {
  const block = buildReviewFeedbackBlock([
    { book: '对质书', roleLabel: '逻辑审核', chapter: 2, chapterTitle: '对质', category: '人物行为', title: '行为不合理', quote: '雷战反手打了回去', verdict: 'wrong', reason: '前文交代过雷战是家暴男，这里是有迹可循的', updatedAt: '2026-12-21T01:00:00Z' },
    { book: '另一本', roleLabel: '责编审读', chapter: 2, chapterTitle: '对质', category: '时间线', title: '时间线冲突', quote: '第2天', verdict: 'correct', reason: '确实是同一天', updatedAt: '2026-12-21T01:01:00Z' },
    { verdict: 'other', reason: '不合法的值应忽略' },
  ])
  assert.match(block, /作者判定的误报（不要重犯）/)
  assert.match(block, /前文交代过雷战是家暴男/)
  assert.match(block, /《对质书》 第2章 对质 · 逻辑审核/)
  assert.match(block, /来自作者的不同作品，跨书共用/)
  assert.match(block, /不要把其他书的人物、剧情当成当前书的设定/)
  assert.match(block, /确认有效的问题（可继续留意）/)
  assert.match(block, /确实是同一天/)
  assert.match(block, /《另一本》 第2章 对质 · 责编审读/)
  assert.doesNotMatch(block, /不合法的值应忽略/)
  assert.ok(block.indexOf('误报（不要重犯）') < block.indexOf('确认有效的问题'))
  assert.match(reviewSystemPrompt('logic'), /【作者审稿反馈】/)
  assert.match(reviewSystemPrompt('editor'), /【作者审稿反馈】/)
  const p = buildReviewUserPrompt({ role: 'logic', chapter: 2, title: '对质', text: TEXT, context: '### 大纲\n测试', feedback: block })
  assert.match(p, /【作者审稿反馈（历史纠错，必须参考）】/)
  assert.ok(p.indexOf('【作品资料') < p.indexOf('【作者审稿反馈'))
  assert.ok(p.indexOf('【作者审稿反馈') < p.indexOf('【待审章节】'))
  assert.doesNotMatch(buildReviewUserPrompt({ role: 'logic', chapter: 2, title: '对质', text: TEXT, context: '### 大纲\n测试' }), /作者审稿反馈/)
  assert.equal(buildReviewFeedbackBlock([]), '')
  const many = Array.from({ length: 25 }, (_, i) => ({ verdict: 'wrong', reason: '理由' + String(i), updatedAt: '2026-12-21T01:' + String(i).padStart(2, '0') + ':00Z' }))
  const manyBlock = buildReviewFeedbackBlock(many)
  assert.equal((manyBlock.match(/^- \[误报\]/gmu) || []).length, 20)
  assert.match(manyBlock, /其余 5 条较早反馈未列出/)
})

test('review store setFeedback：写入/修改/清除反馈只改报告；不存在的报告/问题报错', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'novel-review-feedback-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = createReviewStore({ projectDir: dir, stateDirOf: (p) => join(p, '.dsh-novel-studio'), chapter: 1 })
  const r = await store.save({ role: 'logic', roleLabel: '逻辑审核', chapterTitle: '测试', summary: '', strengths: [], issues: [{ id: 1, title: 'A', quote: 'q', why: 'w', suggestion: 's' }] })
  const r2 = await store.setFeedback(r.id, 1, { verdict: 'wrong', reason: '这里前文交代过', updatedAt: '2026-12-21T00:00:00Z' })
  assert.equal(r2.issues[0].feedback.verdict, 'wrong')
  const g = await store.get(r.id)
  assert.equal(g.issues[0].feedback.reason, '这里前文交代过')
  await store.setFeedback(r.id, 1, null)
  assert.equal((await store.get(r.id)).issues[0].feedback, undefined)
  await assert.rejects(() => store.setFeedback(r.id, 99, { verdict: 'wrong' }), /找不到这条审稿问题/)
  await assert.rejects(() => store.get('../evil'), /报告编号不合法/)
})

test('listReviewFeedback：同一问题跨报告只保留最新一次反馈，且按角色过滤', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'novel-review-feedback-list-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateDirOf = (p) => join(p, '.dsh-novel-studio')
  const store = createReviewStore({ projectDir: dir, stateDirOf, chapter: 1 })
  const issue = { id: 1, title: '行为不合理', category: '人物行为', quote: '反手打了回去', why: '示例依据', suggestion: '示例建议' }
  const rA = await store.save({ role: 'logic', chapterTitle: '测试', summary: '', strengths: [], issues: [issue] })
  await store.setFeedback(rA.id, 1, { verdict: 'wrong', reason: '旧误报', updatedAt: '2026-12-21T00:00:00Z' })
  const rB = await store.save({ role: 'logic', chapterTitle: '测试', summary: '', strengths: [], issues: [issue] })
  await store.setFeedback(rB.id, 1, { verdict: 'correct', reason: '新确认', updatedAt: '2026-12-21T01:00:00Z' })
  const list = await listReviewFeedback(dir, { stateDirOf, role: 'logic' })
  assert.equal(list.length, 1)
  assert.equal(list[0].verdict, 'correct')
  assert.equal(list[0].reason, '新确认')
  assert.equal((await listReviewFeedback(dir, { stateDirOf, role: 'editor' })).length, 0)
})

test('跨书误判总库：保留书名/段落/原因，同问题合并更新，不同书各自保留，可移除', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'novel-review-feedback-global-test-'))
  const oldEnv = process.env.DSH_NOVEL_REVIEW_FEEDBACK_DIR
  process.env.DSH_NOVEL_REVIEW_FEEDBACK_DIR = dir
  t.after(async () => {
    if (oldEnv === undefined) delete process.env.DSH_NOVEL_REVIEW_FEEDBACK_DIR
    else process.env.DSH_NOVEL_REVIEW_FEEDBACK_DIR = oldEnv
    await rm(dir, { recursive: true, force: true })
  })
  const base = {
    bookDir: 'D:/books/甲书',
    chapter: 2,
    chapterTitle: '对质',
    role: 'logic',
    roleLabel: '逻辑审核',
    reportId: 'rv-1',
    issueId: 1,
    title: '行为不合理',
    category: '人物行为',
    quote: '雷战反手打了回去',
    why: '示例依据',
    suggestion: '示例建议',
  }
  const e1 = await upsertReviewFeedback({ ...base, book: '甲书', verdict: 'wrong', reason: '前文交代过雷战有家暴前史，这里不是矛盾' })
  let view = await readReviewFeedbackView()
  assert.equal(view.stats.total, 1)
  assert.equal(view.entries[0].book, '甲书')
  assert.equal(view.entries[0].quote, '雷战反手打了回去')
  assert.equal(view.entries[0].reason, '前文交代过雷战有家暴前史，这里不是矛盾')
  assert.equal((await readFeedbackEntries()).length, 1)

  // 同一报告/同一问题改判：合并为一条，保留原 id，不重复堆积
  const e1b = await upsertReviewFeedback({ ...base, book: '甲书', verdict: 'correct', reason: '改为确认有效' })
  assert.equal(e1b.id, e1.id)
  view = await readReviewFeedbackView()
  assert.equal(view.stats.total, 1)
  assert.equal(view.stats.wrong, 0)
  assert.equal(view.stats.correct, 1)
  assert.equal(view.entries[0].reason, '改为确认有效')

  // 另一本书的同类问题：单独一条，出处包含另一本书；全局提示词同时带两本书的反馈
  const e2 = await upsertReviewFeedback({ ...base, bookDir: 'D:/books/乙书', book: '乙书', reportId: 'rv-2', verdict: 'wrong', reason: '乙书里这是公开传闻，与私下和解不矛盾' })
  assert.notEqual(e2.id, e1.id)
  view = await readReviewFeedbackView()
  assert.equal(view.stats.total, 2)
  const block = buildReviewFeedbackBlock(view.entries)
  assert.match(block, /《甲书》/)
  assert.match(block, /《乙书》/)
  assert.match(block, /乙书里这是公开传闻，与私下和解不矛盾/)
  assert.match(block, /来自作者的不同作品，跨书共用/)

  const removed = await removeReviewFeedback({ id: e1.id })
  assert.equal(removed.removed, true)
  view = await readReviewFeedbackView()
  assert.equal(view.stats.total, 1)
  assert.equal(view.entries[0].book, '乙书')
})

test('parseReviewOutput：剥围栏、规整字段、按严重度排序、核对 quote 是否在正文里', () => {
  const raw = [
    '好的，下面是审核报告：',
    '```json',
    JSON.stringify({
      summary: '开头抓人，但时间线有一处可疑。',
      strengths: ['氛围集中', '结尾有钩子'],
      issues: [
        {
          severity: 'low',
          category: '用词',
          title: '“很大”略空',
          quote: '雨下得很大',
          why: '可以更具体。',
          suggestion: '写雨点敲在伞面上。',
          confidence: 'high',
        },
        {
          severity: 'high',
          category: '时间线',
          title: '桥上人数矛盾',
          quote: '她明明记得，桥上只有自己一个人。',
          why: '前文没有交代第二个人如何上桥。',
          suggestion: '补一句脚步声来源，或让人物从桥头出现。',
          confidence: 'medium',
        },
        {
          severity: 'weird',
          category: '',
          title: '',
          quote: '这句话不在正文里',
          why: '测试未验证证据。',
          suggestion: '测试。',
          confidence: 'whatever',
        },
        null,
      ],
    }),
    '```',
    '希望有帮助。',
  ].join('\n')
  const r = parseReviewOutput(raw, { text: TEXT })
  assert.equal(r.parseOk, true)
  assert.equal(r.summary, '开头抓人，但时间线有一处可疑。')
  assert.deepEqual(r.strengths, ['氛围集中', '结尾有钩子'])
  assert.equal(r.issues.length, 3)
  // 严重度排序：high → medium（weird 降级为 medium 与第三条并列）→ low
  assert.equal(r.issues[0].severity, 'high')
  assert.equal(r.issues[0].category, '时间线')
  assert.equal(r.issues[0].quoteVerified, true)
  assert.equal(r.issues[0].confidence, 'medium')
  assert.deepEqual(r.issues.map((x) => x.id), [1, 2, 3])
  const low = r.issues.find((x) => x.title === '“很大”略空')
  assert.equal(low.severity, 'low')
  assert.equal(low.quoteVerified, true)
  const bogus = r.issues.find((x) => x.quote === '这句话不在正文里')
  assert.equal(bogus.severity, 'medium')
  assert.equal(bogus.confidence, 'medium')
  assert.equal(bogus.quoteVerified, false)
  assert.equal(bogus.category, '其他')
  assert.ok(bogus.title.length > 0)
  // raw 不留在成功解析的结果里
  assert.equal(r.raw, undefined)
})

test('parseReviewOutput：非 JSON 输出不丢，回退为 raw；quote 校验容忍空白与首尾引号', () => {
  const bad = parseReviewOutput('模型今天不想输出 JSON，只写了一段：本章人物单薄。', { text: TEXT })
  assert.equal(bad.parseOk, false)
  assert.equal(bad.issues.length, 0)
  assert.match(bad.summary, /没有按报告格式返回/)
  assert.match(bad.raw, /本章人物单薄/)

  assert.equal(quoteFoundInText(TEXT, '“别回头。”'), true)
  assert.equal(quoteFoundInText(TEXT, '  雨下得很大 '), true)
  assert.equal(quoteFoundInText(TEXT, '林秋没有撑伞'), false)
  assert.equal(quoteFoundInText('a b c', 'abc'), true)
  assert.equal(quoteFoundInText(TEXT, '不存在的句子'), false)
  // JSON 前后有闲聊 + 尾逗号也尽量救回来
  const rescued = parseReviewOutput('报告：\n{"summary":"ok","issues":[{"severity":"low","title":"t","quote":"雨下得很大","why":"w","suggestion":"s","confidence":"high",},],}', { text: TEXT })
  assert.equal(rescued.parseOk, true)
  assert.equal(rescued.issues.length, 1)
})

test('createReviewStore / review.list：报告落盘、按角色保存、排序、正文改动后标 stale；review.run 非法角色被拒', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'novel-review-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '正文'), { recursive: true })
  await writeFile(join(dir, '正文', '第001章-夜路.txt'), TEXT, 'utf8')
  const cfg = { projectDir: dir, candidateDir: join(dir, '.dsh-novel-studio', '候选稿', '第1章'), enabled: true, targetChapterWords: 2500 }
  const ctx = createContext({ cfg: () => cfg, saveConfig: async () => {} })
  const api = createApi(ctx, {})

  const empty = await api['review.list']({ chapter: 1 })
  assert.equal(empty.ok, true)
  assert.equal(empty.chapter, 1)
  assert.equal(empty.reports.length, 0)
  assert.equal(empty.title, '第1章 夜路')
  // 审核列表只读，不应该创建任何状态目录
  assert.equal(existsSync(join(dir, '.dsh-novel-studio', '审稿')), false)

  const store = createReviewStore({ projectDir: dir, stateDirOf: ctx.stateDirOf, chapter: 1 })
  const base = { chapterHash: sha(TEXT), chapterTitle: '第1章 夜路', chapterChars: TEXT.length, provider: 'mock', model: 'mock', parseOk: true, issues: [], strengths: [] }
  const r1 = await store.save({ ...base, role: 'logic', roleLabel: '逻辑审核', summary: '逻辑报告' })
  await new Promise((r) => setTimeout(r, 15))
  const r2 = await store.save({ ...base, role: 'editor', roleLabel: '责编审读', summary: '文风报告' })
  assert.notEqual(r1.id, r2.id)
  assert.equal(existsSync(join(dir, '.dsh-novel-studio', '审稿', '第1章', r1.id + '.json')), true)

  const listed = await api['review.list']({ chapter: 1 })
  assert.equal(listed.reports.length, 2)
  assert.equal(listed.reports[0].id, r2.id, '最新的报告排最前')
  assert.equal(listed.reports[0].stale, false)
  assert.equal(listed.reports[1].id, r1.id)
  assert.deepEqual(listed.roles.map((x) => x.label).sort(), ['责编审读', '逻辑审核'])

  // 直接读存储：get 校验 id
  assert.equal((await store.get(r1.id)).summary, '逻辑报告')
  await assert.rejects(() => store.get('../x'), /报告编号不合法/)
  await assert.rejects(() => store.save({ ...base, role: 'BAD ROLE' }), /审核角色不合法/)

  // 正式正文被改后，旧报告要标 stale（只读检测，不动报告）
  await writeFile(join(dir, '正文', '第001章-夜路.txt'), TEXT + '\n\n后来又加了一段。', 'utf8')
  const after = await api['review.list']({ chapter: 1 })
  assert.equal(after.reports.length, 2)
  assert.equal(after.reports.every((x) => x.stale === true), true)
  assert.equal(JSON.parse(await readFile(join(dir, '.dsh-novel-studio', '审稿', '第1章', r1.id + '.json'), 'utf8')).summary, '逻辑报告')

  await assert.rejects(() => api['review.run']({ chapter: 1, role: 'nope' }), /审核角色不合法/)
  await assert.rejects(() => api['review.list']({ chapter: 0 }), /章号不合法/)
})
