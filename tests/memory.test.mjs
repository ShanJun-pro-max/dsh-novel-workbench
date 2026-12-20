/**
 * 总数据库 · 自动测试（临时目录，不碰真实数据）
 * 运行：node --test tests/memory.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from '../lib/server/context.js'
import { createApi } from '../lib/server/api.js'
import {
  addMemoryEntry,
  updateMemoryEntry,
  removeMemoryEntry,
  readMemoryEntries,
  readMemoryView,
  saveMemorySummary,
  listMemorySummaries,
  removeMemorySummary,
} from '../lib/server/memory.js'
import { buildMemorySummaryInput, MEMORY_SUMMARY_SYSTEM } from '../lib/core/memory.js'

const useTempMemory = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'novel-memory-test-'))
  process.env.DSH_NOVEL_MEMORY_DIR = join(dir, 'memory')
  t.after(async () => {
    await rm(dir, { recursive: true, force: true })
    delete process.env.DSH_NOVEL_MEMORY_DIR
  })
  return dir
}

test('buildMemorySummaryInput：带元信息、合并全部条目、有上限时记录 omitted', () => {
  assert.match(MEMORY_SUMMARY_SYSTEM, /可复用写法/)
  assert.match(MEMORY_SUMMARY_SYSTEM, /审稿 \/ 逻辑检查点/)
  assert.match(MEMORY_SUMMARY_SYSTEM, /归纳，不是罗列/)
  const entries = [
    { id: 'm-1', title: '开篇先给动作', content: '第一段先写她推门，再补设定。', source: '拆书·开篇', category: '结构', book: '书甲' },
    { id: 'm-2', title: '审稿：时间线', content: '前文说过三天，这里变成五天。', source: '审稿·逻辑审核', category: '逻辑', book: '书乙' },
  ]
  const built = buildMemorySummaryInput(entries)
  assert.equal(built.used.length, 2)
  assert.equal(built.omitted, 0)
  assert.match(built.text, /开篇先给动作/)
  assert.match(built.text, /拆书·开篇 · 结构 · 书甲/)
  assert.match(built.text, /审稿：时间线/)
  const tiny = buildMemorySummaryInput(entries, 60)
  assert.equal(tiny.used.length, 1)
  assert.equal(tiny.omitted, 1)
})

test('总数据库存储：新增/去重/更新/删除、总结标记已总结、总结文件落盘', async (t) => {
  await useTempMemory(t)
  const empty = await readMemoryView()
  assert.equal(empty.entries.length, 0)
  assert.equal(empty.stats.total, 0)

  const r1 = await addMemoryEntry({ title: '开篇先给动作', content: '第一段先写动作，再补设定。', source: '拆书·开篇', category: '结构', book: '书甲', tags: ['开篇', '开篇', '节奏'] })
  assert.equal(r1.skipped, false)
  assert.match(r1.entry.id, /^m-/)
  assert.deepEqual(r1.entry.tags, ['开篇', '节奏'])
  const dup = await addMemoryEntry({ title: '开篇先给动作', content: '第一段先写动作，再补设定。', source: '手动' })
  assert.equal(dup.skipped, true)
  assert.equal(dup.entry.id, r1.entry.id)
  const r2 = await addMemoryEntry({ title: '审稿：时间线矛盾', content: '前文三天，这里五天；需要对照时间线。', source: '审稿·逻辑审核', category: '逻辑', book: '书乙' })
  assert.equal((await readMemoryEntries()).length, 2)

  // 不允许的枚举降级为「其他」，但不丢内容
  const r3 = await addMemoryEntry({ title: '随便', content: '内容', source: '奇怪来源', category: '奇怪分类' })
  assert.equal(r3.entry.source, '其他')
  assert.equal(r3.entry.category, '其他')
  await assert.rejects(() => addMemoryEntry({ title: '', content: 'x' }), /标题不能为空/)
  await assert.rejects(() => addMemoryEntry({ title: 'x', content: '   ' }), /内容不能为空/)

  const upd = await updateMemoryEntry(r2.entry.id, { content: '更新后的内容', tags: ['时间线'] })
  assert.equal(upd.content, '更新后的内容')
  assert.deepEqual(upd.tags, ['时间线'])
  await assert.rejects(() => updateMemoryEntry('../x', { title: 'x' }), /编号不合法/)

  assert.equal((await readMemoryView()).stats.pending, 3)
  // 总结：只把 used 的条目标记已总结
  const saved = await saveMemorySummary('## 可复用写法\n- 开篇先给动作\n', [r1.entry, r2.entry])
  assert.match(saved.summary.file, /学习总结\.md$/u)
  const after = await readMemoryEntries()
  assert.equal(after.find((e) => e.id === r1.entry.id).learnedAt !== '', true)
  assert.equal(after.find((e) => e.id === r2.entry.id).learnedAt !== '', true)
  assert.equal(after.find((e) => e.id === r3.entry.id).learnedAt, '')
  const sums = await listMemorySummaries()
  assert.equal(sums.length, 1)
  assert.match(sums[0].text, /开篇先给动作/)
  assert.match(sums[0].file, /学习总结\.md$/u)
  await assert.rejects(() => saveMemorySummary('   ', []), /学习总结是空的/)
  // 学习总结可单独删除，条目与 learnedAt 不动
  assert.equal((await removeMemorySummary(sums[0].file)).ok, true)
  assert.equal((await listMemorySummaries()).length, 0)
  assert.equal((await readMemoryEntries()).find((e) => e.id === r1.entry.id).learnedAt !== '', true)
  await assert.rejects(() => removeMemorySummary('../x.md'), /文件名不合法/)
  await assert.rejects(() => removeMemorySummary('不存在.md'), /找不到/)

  // 标回待总结 + 删除
  const reset = await updateMemoryEntry(r1.entry.id, { learnedAt: '' })
  assert.equal(reset.learnedAt, '')
  assert.equal((await readMemoryView()).stats.pending, 2)
  await removeMemoryEntry(r3.entry.id)
  assert.equal((await readMemoryEntries()).length, 2)
  await assert.rejects(() => removeMemoryEntry(r3.entry.id), /找不到/)
})

test('memory.* API：列表/新增/更新/删除；空库总结在调用模型前就被拒绝', async (t) => {
  const dir = await useTempMemory(t)
  const projectDir = join(dir, 'book')
  await mkdir(join(projectDir, '正文'), { recursive: true })
  const cfg = { projectDir, candidateDir: join(projectDir, '.dsh-novel-studio', '候选稿', '第1章'), enabled: true, targetChapterWords: 2500 }
  const ctx = createContext({ cfg: () => cfg, saveConfig: async () => {} })
  const api = createApi(ctx, {})

  const before = await api['memory.list']()
  assert.equal(before.ok, true)
  assert.equal(before.entries.length, 0)
  assert.equal(before.dir, process.env.DSH_NOVEL_MEMORY_DIR)
  await assert.rejects(() => api['memory.summarize']({}), /总数据库还是空的/)

  const added = await api['memory.add']({ title: '手册经验', content: '先写冲突再解释。', source: '手动', category: '写法' })
  assert.equal(added.ok, true)
  const listed = await api['memory.list']()
  assert.equal(listed.entries.length, 1)
  assert.equal(listed.entries[0].title, '手册经验')
  assert.equal(listed.stats.pending, 1)

  const updated = await api['memory.update']({ id: added.entry.id, patch: { category: '结构', learnedAt: new Date().toISOString() } })
  assert.equal(updated.entry.category, '结构')
  assert.equal((await api['memory.list']()).stats.learned, 1)

  const removed = await api['memory.remove']({ id: added.entry.id })
  assert.equal(removed.ok, true)
  assert.equal((await api['memory.list']()).entries.length, 0)
  await assert.rejects(() => api['memory.update']({ id: 'm-nope', patch: { title: 'x' } }), /找不到/)
})
