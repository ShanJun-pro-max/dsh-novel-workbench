/**
 * 全书分析 · 自动测试：提示词、整本输入拼接（不截断）、写作提示解析。
 * 运行：node --test tests/whole-book.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  WHOLE_SYSTEM,
  WHOLE_SEGMENT_SYSTEM,
  WHOLE_SYNTHESIS_SYSTEM,
  WHOLE_BOOK_MAX_CHARS,
  WHOLE_SINGLE_MAX_CHARS,
  WHOLE_SEGMENT_CHARS,
  buildWholeBookInput,
  splitWholeText,
  buildWholeSegmentInput,
  buildWholeNotesInput,
  parseSummaryReport,
} from '../lib/server/novel-learn.js'

test('全书分析提示词：要求通读整本，输出与分块同构，并多一段「写作提示」', () => {
  assert.equal(WHOLE_BOOK_MAX_CHARS, 500000)
  assert.equal(WHOLE_SINGLE_MAX_CHARS, 12000)
  assert.equal(WHOLE_SEGMENT_CHARS, 15000)
  assert.match(WHOLE_SYSTEM, /完整正文/)
  assert.match(WHOLE_SYSTEM, /一次给出/)
  assert.match(WHOLE_SYSTEM, /## 风格/)
  assert.match(WHOLE_SYSTEM, /## 水准/)
  assert.match(WHOLE_SYSTEM, /## 可复用规律/)
  assert.match(WHOLE_SYSTEM, /## 避坑/)
  assert.match(WHOLE_SYSTEM, /## 写作提示/)
  assert.match(WHOLE_SYSTEM, /3-6 条/)
  assert.match(WHOLE_SYSTEM, /不要只凭开头或结尾的印象下结论/)
  // 逐段通读笔记 + 汇总提示词：每段都要写、不许跳过；汇总覆盖全部笔记
  assert.match(WHOLE_SEGMENT_SYSTEM, /通读笔记/)
  assert.match(WHOLE_SEGMENT_SYSTEM, /不许跳过/)
  assert.match(WHOLE_SYNTHESIS_SYSTEM, /逐段通读后得到的笔记汇总/)
  assert.match(WHOLE_SYNTHESIS_SYSTEM, /## 写作提示/)
  assert.match(WHOLE_SYNTHESIS_SYSTEM, /兼顾开头、中段和结尾/)
})

test('buildWholeBookInput：带书名/字数/类型/作者，完整插入整本正文，不截断', () => {
  const body = '开头标记：第一段。\n\n' + '中'.repeat(13000) + '\n\n结尾标记：最后一段。'
  const input = buildWholeBookInput(body, { name: '测试全书.txt', type: '都市', author: '作者甲' })
  assert.ok(input.includes('书名：测试全书.txt'))
  assert.ok(input.includes('全书字数：' + String(body.length) + ' 字'))
  assert.ok(input.includes('类型：都市'))
  assert.ok(input.includes('作者：作者甲'))
  assert.ok(input.includes('未删节'))
  assert.ok(input.includes(body), '整本正文必须原样进入输入，不能被截断')
  assert.ok(input.indexOf('开头标记') < input.indexOf('结尾标记'))
  // 缺省元信息也能拼
  const bare = buildWholeBookInput('只有正文', {})
  assert.ok(bare.includes('书名：未命名'))
  assert.ok(bare.includes('只有正文'))
})

test('splitWholeText：长书按序切成不超过 15000 字的连续段，一个字都不丢', () => {
  const chapters = []
  for (let i = 0; i < 12; i += 1) chapters.push('第' + String(i + 1) + '章 标题\n\n' + '正'.repeat(1900) + '尾。')
  const full = chapters.join('\n\n')
  const segs = splitWholeText(full, 5000)
  assert.ok(segs.length >= 4, '应切成多段')
  for (const s of segs) {
    assert.ok(s.length > 0 && s.length <= 5000, '每段不超过 5000 字')
  }
  assert.equal(segs.join(''), full, '所有段拼回后必须与原文完全一致（不丢字、不截断）')
  assert.ok(segs.some((s) => s.includes('第1章 标题')))
  assert.ok(segs[segs.length - 1].includes('尾。'))
  // 没有换行的超长单段也能硬切成多段并完整拼回
  const flat = '长'.repeat(31111)
  const hard = splitWholeText(flat, 15000)
  assert.equal(hard.length, 3)
  assert.equal(hard.join(''), flat)
  assert.deepEqual(splitWholeText('', 15000), [])
})

test('分段输入与汇总输入：带段号/覆盖全部笔记；短书整本输入与长书元数据一致', () => {
  const meta = { name: '长书.txt', chars: 300000, type: '都市', author: '作者乙' }
  const seg = buildWholeSegmentInput('本段正文AAA', meta, 2, 20)
  assert.match(seg, /第 3 \/ 20 段/)
  assert.match(seg, /全书总字数：300000 字/)
  assert.match(seg, /类型：都市/)
  assert.match(seg, /本段正文AAA/)

  const all = buildWholeNotesInput(['笔记一', '笔记二', '笔记三'], { ...meta, segments: 3 })
  assert.match(all, /【第 1 \/ 3 段通读笔记】/)
  assert.match(all, /【第 3 \/ 3 段通读笔记】/)
  assert.ok(all.includes('笔记一') && all.includes('笔记二') && all.includes('笔记三'))
  assert.match(all, /覆盖整本/)
  assert.match(all, /写作提示/)
})

test('parseSummaryReport：多解析「写作提示」并去重；没有时 tips 为空数组', () => {
  const raw = [
    '## 风格',
    '- 短句推进',
    '',
    '## 水准',
    '- 开头抓人',
    '',
    '## 可复用规律',
    '- 先给动作再补设定',
    '',
    '## 避坑',
    '- 流水账',
    '',
    '## 写作提示',
    '- 写新章优先用「先给动作再补设定」',
    '- 章末只留一个具体物件当钩子',
    '- 章末只留一个具体物件当钩子',
    '',
  ].join('\n')
  const p = parseSummaryReport(raw)
  assert.deepEqual(p.style, ['短句推进'])
  assert.deepEqual(p.level, ['开头抓人'])
  assert.deepEqual(p.prefer, ['先给动作再补设定'])
  assert.deepEqual(p.avoid, ['流水账'])
  assert.equal(p.tips.length, 2)
  assert.ok(p.tips[0].includes('写新章优先'))
  assert.equal(p.raw, raw.trim())

  const chunk = parseSummaryReport('## 风格\n- 短句推进\n\n## 避坑\n- 流水账\n')
  assert.deepEqual(chunk.tips, [])
})
