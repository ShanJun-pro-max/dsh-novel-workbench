/**
 * 总览 / 书架 自动测试（临时目录里的虚构作品）
 * 运行：node --test tests/overview.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from '../lib/server/context.js'
import { createApi } from '../lib/server/api.js'
import { createRevisionStore } from '../lib/server/revision.js'
import { charCount } from '../lib/core/text.js'

const TEXT1 = '第1章 开端\n\n风从北边来。\n\n她推开门。\n'
const TEXT2 = '第2章 转折\n\n门后站着一个陌生人。\n\n“你终于回来了。”他说。\n'

async function makeBook(root, name, texts, summaries = [], withOutline = false) {
  const dir = join(root, name)
  await mkdir(join(dir, '正文'), { recursive: true })
  for (let i = 0; i < texts.length; i += 1) {
    await writeFile(join(dir, '正文', '第' + String(i + 1).padStart(3, '0') + '章-标题.txt'), texts[i], 'utf8')
  }
  if (summaries.length > 0) {
    await mkdir(join(dir, '剧情'), { recursive: true })
    for (const n of summaries) await writeFile(join(dir, '剧情', '第' + String(n) + '章 剧情总结.md'), '总结', 'utf8')
  }
  if (withOutline) await writeFile(join(dir, '大纲.md'), '# 大纲\n', 'utf8')
  return dir
}

function makeApi(projectDir) {
  const cfg = {
    projectDir,
    candidateDir: join(projectDir, '.dsh-novel-studio', '候选稿', '第1章'),
    enabled: true,
    targetChapterWords: 2500,
  }
  const ctx = createContext({ cfg: () => cfg, saveConfig: async (patch) => Object.assign(cfg, patch) })
  return { api: createApi(ctx, {}), ctx, cfg }
}

test('overview.shelf：只收像作品的书，统计章数/字数/缺总结/修稿状态，下一步按真实数据算', async (t) => {
  const shelf = await mkdtemp(join(tmpdir(), 'novel-overview-test-'))
  t.after(() => rm(shelf, { recursive: true, force: true }))
  const bookA = await makeBook(shelf, '甲书', [TEXT1, TEXT2], [1])
  const bookB = await makeBook(shelf, '乙书', [TEXT1, TEXT2], [1, 2])
  const bookC = await makeBook(shelf, '空书', [], [], true)
  await mkdir(join(shelf, '杂物'), { recursive: true })
  await writeFile(join(shelf, '杂物', 'readme.txt'), 'not a book', 'utf8')
  await mkdir(join(shelf, '.hiddenBook', '正文'), { recursive: true })
  await writeFile(join(shelf, '.hiddenBook', '正文', '第001章-隐藏.txt'), TEXT1, 'utf8')

  const { api, ctx } = makeApi(bookA)

  // 给乙书造真实的修稿状态：第1章定稿；第2章定稿后又改（需重新定稿）；第1章挂 1 份 AI 改稿候选
  const storeB1 = createRevisionStore({ projectDir: bookB, stateDirOf: ctx.stateDirOf, chapter: 1 })
  const b1 = await storeB1.state()
  await storeB1.setFinal({ final: true, revisionId: b1.currentRevisionId })
  await storeB1.addCandidate({
    baseRevisionId: b1.currentRevisionId,
    instruction: '把开头改得更有画面感',
    provider: 'mock',
    model: 'mock-model',
    text: b1.text + '\n\n测试候选段落。',
  })
  const storeB2 = createRevisionStore({ projectDir: bookB, stateDirOf: ctx.stateDirOf, chapter: 2 })
  const b2 = await storeB2.state()
  const b2Final = await storeB2.setFinal({ final: true, revisionId: b2.currentRevisionId })
  await storeB2.save({ text: b2Final.text + '\n\n定稿后又改了一段。', baseRevisionId: b2Final.currentRevisionId })

  const r = await api['overview.shelf']({})
  assert.equal(r.ok, true)
  assert.equal(r.shelfRoot, shelf)
  assert.equal(r.books.length, 3, '甲/乙/空书 三本；杂物与隐藏目录不算')
  assert.deepEqual(r.books.map((b) => b.name).sort(), ['乙书', '甲书', '空书'].sort())
  assert.equal(r.books[0].isCurrent, true)
  assert.equal(r.books[0].name, '甲书')
  assert.equal(r.current.name, '甲书')

  const a = r.books.find((b) => b.name === '甲书')
  assert.equal(a.chapters, 2)
  assert.equal(a.chars, charCount(TEXT1) + charCount(TEXT2))
  assert.deepEqual(a.summaries, { have: 1, missing: 1 })
  assert.equal(a.nextStep.page, 'chapters')
  assert.match(a.nextStep.label, /补写 1 章剧情总结/)
  assert.equal(a.revision.pendingCandidates, 0)

  const b = r.books.find((x) => x.name === '乙书')
  assert.equal(b.chapters, 2)
  assert.deepEqual(b.summaries, { have: 2, missing: 0 })
  assert.equal(b.revision.pendingCandidates, 1)
  assert.equal(b.revision.finalChapters, 1)
  assert.equal(b.revision.staleFinalChapters, 1)
  assert.deepEqual(b.revision.pendingByChapter, [{ chapter: 1, count: 1 }])
  assert.equal(b.nextStep.page, 'revision')
  assert.match(b.nextStep.label, /审阅 1 份 AI 改稿候选/)

  const c = r.books.find((x) => x.name === '空书')
  assert.equal(c.chapters, 0)
  assert.equal(c.chars, 0)
  assert.deepEqual(c.summaries, { have: 0, missing: 0 })
  assert.equal(c.nextStep.page, 'drafts')
  assert.match(c.nextStep.label, /开新章/)

  assert.equal(r.totals.books, 3)
  assert.equal(r.totals.chapters, 4)
  assert.equal(r.totals.chars, 2 * (charCount(TEXT1) + charCount(TEXT2)) + charCount('定稿后又改了一段。'))
  assert.equal(r.totals.pendingCandidates, 1)
  assert.equal(r.totals.missingSummaries, 1)
  assert.equal(r.totals.finalChapters, 1)
  assert.equal(r.totals.staleFinalChapters, 1)

  // 当前书没有修稿历史时，书架上不会凭空多出 pending
  const before = r.totals.pendingCandidates
  assert.equal(before, 1)
})

test('overview.shelf：book.switch 之后当前书与排序更新；没有项目时给出引导', async (t) => {
  const shelf = await mkdtemp(join(tmpdir(), 'novel-overview-switch-'))
  t.after(() => rm(shelf, { recursive: true, force: true }))
  const bookA = await makeBook(shelf, '甲书', [TEXT1], [1])
  const bookB = await makeBook(shelf, '乙书', [TEXT1, TEXT2], [1, 2])
  const { api, cfg } = makeApi(bookA)

  const first = await api['overview.shelf']({})
  assert.equal(first.current.name, '甲书')
  const sw = await api['book.switch']({ projectDir: bookB })
  assert.equal(sw.ok, true)
  assert.equal(cfg.projectDir, bookB)
  const second = await api['overview.shelf']({})
  assert.equal(second.current.name, '乙书')
  assert.equal(second.books[0].name, '乙书')
  assert.equal(second.books.find((b) => b.name === '甲书').isCurrent, false)

  // 没绑定作品时：不是报错，而是返回引导
  cfg.projectDir = ''
  cfg.candidateDir = ''
  const none = await api['overview.shelf']({})
  assert.equal(none.ok, true)
  assert.equal(none.books.length, 0)
  assert.equal(none.current, null)
  assert.match(none.hint, /还没有绑定作品/)
})
