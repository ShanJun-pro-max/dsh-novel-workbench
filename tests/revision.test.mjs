/**
 * 修稿 · 版本与候选 自动测试（只用临时目录里的虚构数据）
 *
 * 运行：node --test tests/revision.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from '../lib/server/context.js'
import { createApi } from '../lib/server/api.js'
import { createRevisionStore } from '../lib/server/revision.js'
import { cleanRevisionOutput, isSameRevision, revisionKindLabel, revisionSystemPrompt, buildRevisionUserPrompt, buildRevisionReferenceBlock } from '../lib/core/revision.js'

const BASE = '第1章 测试章\n\n第一段正文，雷声很大。\n\n第二段正文，他转身离开。\n'

async function newBook() {
  const dir = await mkdtemp(join(tmpdir(), 'novel-revision-test-'))
  await mkdir(join(dir, '正文'), { recursive: true })
  await mkdir(join(dir, '.dsh-novel-studio'), { recursive: true })
  await writeFile(join(dir, '正文', '第001章-测试章.txt'), BASE, 'utf8')
  const cfg = {
    projectDir: dir,
    candidateDir: join(dir, '.dsh-novel-studio', '候选稿', '第1章'),
    enabled: true,
    targetChapterWords: 2500,
  }
  const ctx = createContext({ cfg: () => cfg, saveConfig: async () => {} })
  const api = createApi(ctx, {})
  return { dir, api, ctx, cfg }
}

const chapterFile = (dir) => join(dir, '正文', '第001章-测试章.txt')
const revisionDir = (dir) => join(dir, '.dsh-novel-studio', '修稿', '第1章')

test('revision.get：第一次进入保存初始稿，正文不变', async (t) => {
  const { dir, api } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const s = await api['revision.get']({ chapter: 1 })
  assert.equal(s.ok, true)
  assert.equal(s.text, BASE)
  assert.equal(s.chapter, 1)
  assert.equal(s.versions.length, 1)
  assert.equal(s.versions[0].kind, 'initial')
  assert.equal(s.versions[0].seq, 1)
  assert.equal(s.versions[0].isCurrent, true)
  assert.equal(s.currentRevisionId, s.versions[0].id)
  assert.equal(s.initialRevisionId, s.versions[0].id)
  assert.equal(s.isFinal, false)
  assert.equal(s.finalRevisionId, null)
  // 初始快照与 index 真实落盘
  const idx = JSON.parse(await readFile(join(revisionDir(dir), 'index.json'), 'utf8'))
  assert.equal(idx.versions.length, 1)
  assert.equal(existsSync(join(revisionDir(dir), '快照', idx.versions[0].file)), true)
  // 再次打开不会重复创建初始稿
  const s2 = await api['revision.get']({ chapter: 1 })
  assert.equal(s2.versions.length, 1)
})

test('revision.save：新版本落盘、旧稿备份；旧版本号/空正文被拒绝', async (t) => {
  const { dir, api } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const s = await api['revision.get']({ chapter: 1 })
  const next = BASE.replace('雷声很大', '雷声滚滚')
  const r = await api['revision.save']({ chapter: 1, text: next, baseRevisionId: s.currentRevisionId })
  assert.equal(r.ok, true)
  assert.equal(r.unchanged, false)
  assert.equal(r.versions.length, 2)
  assert.equal(r.versions[0].kind, 'manual')
  assert.equal(r.versions[0].label, '人工修稿保存')
  assert.equal(r.versions[0].parentId, s.currentRevisionId)
  assert.equal(r.currentRevisionId, r.versions[0].id)
  assert.equal(r.chars, next.replace(/\s/gu, '').length)
  // 正式正文与快照
  assert.equal(await readFile(chapterFile(dir), 'utf8'), next)
  const oldSnapshot = await readFile(join(revisionDir(dir), '快照', s.versions[0].id + '.txt'), 'utf8')
  assert.equal(oldSnapshot, BASE)
  // 备份目录里也有一份旧稿
  assert.equal(existsSync(r.backup), true)
  assert.equal(await readFile(r.backup, 'utf8'), BASE)

  // 旧版本号保存 → 版本冲突，正文和版本数都不变
  await assert.rejects(
    () => api['revision.save']({ chapter: 1, text: '冲突写入', baseRevisionId: s.currentRevisionId }),
    /版本冲突/,
  )
  assert.equal(await readFile(chapterFile(dir), 'utf8'), next)
  assert.equal((await api['revision.get']({ chapter: 1 })).versions.length, 2)

  // 空正文拒绝
  await assert.rejects(
    () => api['revision.save']({ chapter: 1, text: '   \n ', baseRevisionId: r.currentRevisionId }),
    /正文是空的/,
  )
  // 内容没变：不产生新版本
  const same = await api['revision.save']({ chapter: 1, text: next, baseRevisionId: r.currentRevisionId })
  assert.equal(same.unchanged, true)
  assert.equal(same.versions.length, 2)
  // 缺少 baseRevisionId：同样视为冲突
  await assert.rejects(() => api['revision.save']({ chapter: 1, text: '没有版本号' }), /版本冲突/)
})

test('revision.restore：还原产生新版本，不删历史；不能靠旧版本号覆盖', async (t) => {
  const { dir, api } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let s = await api['revision.get']({ chapter: 1 })
  const initialId = s.initialRevisionId
  s = await api['revision.save']({ chapter: 1, text: BASE + '\n第二次保存。', baseRevisionId: s.currentRevisionId })
  s = await api['revision.save']({ chapter: 1, text: BASE + '\n第三次保存。', baseRevisionId: s.currentRevisionId })
  assert.equal(s.versions.length, 3)
  const curId = s.currentRevisionId

  const r = await api['revision.restore']({ chapter: 1, targetRevisionId: initialId, baseRevisionId: s.currentRevisionId })
  assert.equal(r.text, BASE)
  assert.equal(r.versions.length, 4)
  assert.equal(r.versions[0].kind, 'restore')
  assert.equal(r.versions[0].label, '还原到 v1')
  assert.equal(r.versions[0].targetRevisionId, initialId)
  assert.equal(r.versions[0].parentId, curId)
  assert.equal(await readFile(chapterFile(dir), 'utf8'), BASE)
  // 旧版本仍在
  assert.equal(existsSync(join(revisionDir(dir), '快照', initialId + '.txt')), true)
  // 旧 base 还原被拒
  await assert.rejects(
    () => api['revision.restore']({ chapter: 1, targetRevisionId: initialId, baseRevisionId: curId }),
    /版本冲突/,
  )
  // 不存在的版本
  await assert.rejects(
    () => api['revision.restore']({ chapter: 1, targetRevisionId: 'v9999-nope', baseRevisionId: r.currentRevisionId }),
    /还原的版本不存在/,
  )
})

test('定稿/取消定稿/修改后需重新定稿', async (t) => {
  const { dir, api } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let s = await api['revision.get']({ chapter: 1 })
  s = await api['revision.finalize']({ chapter: 1, revisionId: s.currentRevisionId })
  assert.equal(s.isFinal, true)
  assert.equal(s.finalRevisionId, s.currentRevisionId)
  assert.equal(s.finalStale, false)
  assert.equal(s.versions[0].isFinal, true)

  // 继续人工修改 → 自动不再可导出，旧定稿标记变 stale
  const olderFinalId = s.finalRevisionId
  s = await api['revision.save']({ chapter: 1, text: BASE + '\n终稿后又改了一句。', baseRevisionId: s.currentRevisionId })
  assert.equal(s.isFinal, false)
  assert.equal(s.finalStale, true)
  assert.equal(s.finalRevisionId, olderFinalId)
  // 用旧版本号定稿 → 拒绝
  await assert.rejects(() => api['revision.finalize']({ chapter: 1, revisionId: olderFinalId }), /最终定稿/)
  // 定稿当前版本
  s = await api['revision.finalize']({ chapter: 1, revisionId: s.currentRevisionId })
  assert.equal(s.isFinal, true)
  // 取消定稿
  s = await api['revision.finalize']({ chapter: 1, revisionId: s.currentRevisionId, final: false })
  assert.equal(s.isFinal, false)
  assert.equal(s.finalRevisionId, null)
  assert.equal(s.finalizedAt, '')
})

test('外部修改 / 章节页保存：被对账进版本历史，不悄悄覆盖', async (t) => {
  const { dir, api } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let s = await api['revision.get']({ chapter: 1 })
  await api['revision.finalize']({ chapter: 1, revisionId: s.currentRevisionId })

  // 直接改磁盘文件（模拟外部编辑器）
  const external = BASE + '\n外部编辑器加的一段。'
  await writeFile(chapterFile(dir), external, 'utf8')
  s = await api['revision.get']({ chapter: 1 })
  assert.equal(s.text, external)
  assert.equal(s.versions.length, 2)
  assert.equal(s.versions[0].kind, 'external')
  assert.equal(s.versions[0].isCurrent, true)
  assert.equal(s.isFinal, false)
  assert.equal(s.finalStale, true)

  // 章节页保存（不携带 baseRevisionId，保持原保存即覆盖的行为）也会留下版本，并可被修稿页看到
  const viaChapter = external + '\n从章节页保存的一段。'
  const res = await api['chapter.save']({ chapter: 1, text: viaChapter })
  assert.equal(res.ok, true)
  assert.equal(res.chars, viaChapter.replace(/\s/gu, '').length)
  assert.equal(existsSync(res.backup), true)
  s = await api['revision.get']({ chapter: 1 })
  assert.equal(s.versions.length, 3)
  assert.equal(s.versions[0].kind, 'manual')
  assert.equal(s.versions[0].label, '章节页保存')
  assert.equal(s.text, viaChapter)

  // 修稿页拿着旧版本号保存 → 冲突，不覆盖
  const oldBase = s.currentRevisionId
  await api['chapter.save']({ chapter: 1, text: viaChapter + '\n章节页又改。' })
  await assert.rejects(
    () => api['revision.save']({ chapter: 1, text: '基于旧稿的修改', baseRevisionId: oldBase }),
    /版本冲突/,
  )
  assert.equal(await readFile(chapterFile(dir), 'utf8'), viaChapter + '\n章节页又改。')
})

test('AI 改稿候选：只存候选不动正文 → 采用生成新版本 → 过期候选被拒绝并替代', async (t) => {
  const { dir, api, ctx } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = createRevisionStore({ projectDir: dir, stateDirOf: ctx.stateDirOf, chapter: 1 })
  let s = await api['revision.get']({ chapter: 1 })
  const baseId = s.currentRevisionId
  const revised = BASE.replace('雷声很大', '雷声滚滚，像有人在屋顶上推磨。').trim()

  const added = await store.addCandidate({
    baseRevisionId: baseId,
    instruction: '把雷声写得更具体',
    provider: 'mock',
    model: 'mock-model',
    text: revised,
  })
  const cid = added.candidate.id
  assert.equal(added.candidate.status, 'pending')
  assert.equal(added.candidate.text, revised)
  assert.equal(added.candidate.baseRevisionId, baseId)
  // 候选只落候选目录，正式正文没动，版本数没变
  assert.equal(await readFile(chapterFile(dir), 'utf8'), BASE)
  assert.equal(added.versions.length, 1)
  assert.equal(existsSync(join(revisionDir(dir), '候选', cid + '.json')), true)

  // 读回候选
  const got = await api['revision.candidate.get']({ chapter: 1, id: cid })
  assert.equal(got.candidate.text, revised)
  assert.equal(got.candidate.stale, false)

  // 采用
  const applied = await api['revision.candidate.apply']({ chapter: 1, id: cid })
  assert.equal(applied.text, revised)
  assert.equal(await readFile(chapterFile(dir), 'utf8'), revised)
  assert.equal(applied.versions.length, 2)
  assert.equal(applied.versions[0].kind, 'ai')
  assert.equal(applied.versions[0].candidateId, cid)
  assert.equal(applied.versions[0].instruction, '把雷声写得更具体')
  assert.equal(applied.versions[0].parentId, baseId)
  assert.equal(applied.isFinal, false)
  const appliedMeta = applied.candidates.find((c) => c.id === cid)
  assert.equal(appliedMeta.status, 'applied')
  assert.equal(appliedMeta.appliedRevisionId, applied.currentRevisionId)
  // 同一个候选不能采用两次
  await assert.rejects(() => api['revision.candidate.apply']({ chapter: 1, id: cid }), /已经采用过/)

  // 基于当前版本再生成一个候选；正文被别人保存 → 候选过期且不能采用
  const s2 = await api['revision.get']({ chapter: 1 })
  const alt = revised + '\nAI 的第二版。'
  const c2 = await store.addCandidate({ baseRevisionId: s2.currentRevisionId, instruction: '加一段', provider: 'mock', model: 'mock-model', text: alt })
  s = await api['revision.save']({ chapter: 1, text: revised + '\n人工先改了一段。', baseRevisionId: s2.currentRevisionId })
  const stale = (await api['revision.get']({ chapter: 1 })).candidates.find((c) => c.id === c2.candidate.id)
  assert.equal(stale.stale, true)
  await assert.rejects(() => api['revision.candidate.apply']({ chapter: 1, id: c2.candidate.id }), /版本冲突/)
  const afterStale = await api['revision.get']({ chapter: 1 })
  assert.equal(afterStale.text, revised + '\n人工先改了一段。')
  assert.equal(afterStale.candidates.find((c) => c.id === c2.candidate.id).status, 'superseded')

  // 放弃候选
  const c3 = await store.addCandidate({ baseRevisionId: afterStale.currentRevisionId, instruction: '随便改改', provider: 'mock', model: 'mock-model', text: BASE + '\n第三份候选。' })
  const discarded = await api['revision.candidate.discard']({ chapter: 1, id: c3.candidate.id })
  assert.equal(discarded.candidates.find((c) => c.id === c3.candidate.id).status, 'discarded')
  await assert.rejects(() => api['revision.candidate.apply']({ chapter: 1, id: c3.candidate.id }), /已经放弃/)

  // 采用后，其它挂在旧版本上的 pending 候选自动被替代
  const s3 = await api['revision.get']({ chapter: 1 })
  const c4 = await store.addCandidate({ baseRevisionId: s3.currentRevisionId, instruction: '候选四', provider: 'mock', model: 'mock-model', text: BASE + '\n候选四文本。' })
  const c5 = await store.addCandidate({ baseRevisionId: s3.currentRevisionId, instruction: '候选五', provider: 'mock', model: 'mock-model', text: BASE + '\n候选五文本。' })
  const applied4 = await api['revision.candidate.apply']({ chapter: 1, id: c4.candidate.id })
  assert.equal(applied4.candidates.find((c) => c.id === c5.candidate.id).status, 'superseded')
  await assert.rejects(() => api['revision.candidate.apply']({ chapter: 1, id: c5.candidate.id }), /已经过期/)
})

test('安全：非法候选编号 / 不存在的章 / 相同候选正文被拒绝', async (t) => {
  const { dir, api, ctx } = await newBook()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(() => api['revision.get']({ chapter: 99 }), /没有第99章/)
  await assert.rejects(() => api['revision.save']({ chapter: 0, text: 'x', baseRevisionId: 'v' }), /章号不合法/)
  await assert.rejects(() => api['revision.candidate.apply']({ chapter: 1, id: '../index' }), /候选编号不合法/)
  await assert.rejects(() => api['revision.candidate.apply']({ chapter: 1, id: 'c-not-exist' }), /候选不存在/)
  const store = createRevisionStore({ projectDir: dir, stateDirOf: ctx.stateDirOf, chapter: 1 })
  const s = await store.state()
  await assert.rejects(
    () => store.addCandidate({ baseRevisionId: s.currentRevisionId, instruction: '不动', provider: 'mock', model: 'mock', text: BASE }),
    /没有改动正文/,
  )
  await assert.rejects(
    () => store.addCandidate({ baseRevisionId: 'v0000-old', instruction: 'x', provider: 'mock', model: 'mock', text: BASE + '不一样' }),
    /版本冲突/,
  )
})

test('提示词与输出清洗：保留第一行标题、剥代码围栏/开场白', () => {
  assert.match(revisionSystemPrompt(), /只输出修改后的完整正文/)
  assert.match(revisionSystemPrompt(), /第一行标题/)
  const prompt = buildRevisionUserPrompt({ chapter: 1, title: '测试章', text: BASE, instruction: '改短一点' })
  assert.match(prompt, /【作者修改要求】\n改短一点/)
  assert.match(prompt, /第1章 测试章/)
  const base = '第1章 测试章\n\n原句。'
  assert.equal(cleanRevisionOutput('```\n第1章 测试章\n\n新句。\n```', base), '第1章 测试章\n\n新句。')
  assert.equal(
    cleanRevisionOutput('以下是修改后的正文：\n```markdown\n第1章 测试章\n\n新句。\n```', base),
    '第1章 测试章\n\n新句。',
  )
  // 漏写标题：补回原标题
  assert.equal(cleanRevisionOutput('新句，直接开始。', base), '第1章 测试章\n\n新句，直接开始。')
  // 写成别的标题：换回原标题
  assert.equal(cleanRevisionOutput('# 第99章 乱改的标题\n\n新句。', base), '第1章 测试章\n\n新句。')
  assert.equal(isSameRevision('abc\r\n', 'abc'), true)
  assert.equal(isSameRevision('abc', 'abd'), false)
  assert.equal(revisionKindLabel('restore'), '还原')
})

test('改稿参考块：偏好/规则/口径/成品书库/学习总结全部带入；缺资料为空；作者要求排在最前', () => {
  const block = buildRevisionReferenceBlock({
    profile: '偏好标记P：句子短一点。',
    rules: '规则标记R：对白要口语。',
    caliber: '口径标记C：主角不会飞。',
    learnRef: '书库标记L：先动作后设定。',
    memorySummaries: [
      { title: '总结一', text: '总结标记M1：删重复心理描写。' },
      { title: '总结二', text: '总结标记M2：章末留勾子。' },
      { title: '总结三', text: '不应带入的第三份' },
    ],
  })
  for (const marker of ['偏好标记P', '规则标记R', '口径标记C', '书库标记L', '总结标记M1', '总结标记M2']) assert.match(block, new RegExp(marker))
  assert.doesNotMatch(block, /不应带入的第三份/)
  assert.match(block, /作者本次修改要求 > 本书写作规则\/写作口径 > 偏好档案与其他学到的规律/)
  const prompt = buildRevisionUserPrompt({ chapter: 2, title: '测试章', text: BASE, instruction: '把对白改口语', reference: block })
  assert.match(prompt, /【改稿参考（只用来决定怎么写/)
  assert.match(prompt, /偏好标记P/)
  assert.match(prompt, /【作者修改要求】\n把对白改口语/)
  assert.ok(prompt.indexOf('【作者修改要求】') < prompt.indexOf('【改稿参考'))
  assert.ok(prompt.indexOf('【改稿参考') < prompt.indexOf('【当前正文'))
  assert.match(revisionSystemPrompt(), /只用它来决定怎么写/)
  assert.match(revisionSystemPrompt(), /【作者修改要求】> 本书写作规则\/写作口径/)

  // 没有任何参照资料：不制造空的【改稿参考】段，旧行为保持
  assert.equal(buildRevisionReferenceBlock({}), '')
  const plain = buildRevisionUserPrompt({ chapter: 1, title: '测试章', text: BASE, instruction: '改短一点' })
  assert.doesNotMatch(plain, /【改稿参考/)
  // 超长偏好档案截断，不要无限撑大提示词
  const long = buildRevisionReferenceBlock({ profile: '长'.repeat(3000) })
  assert.match(long, /已截断/)
  assert.ok(long.length < 2800)
})
