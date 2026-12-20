/**
 * 拆书文件导入/切块回归：UTF-16 解码、超长无空行文件不再整本一块、超长单章拆多块。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readNovelFile, chunkNovel } from '../lib/server/novel-import.js'

test('readNovelFile：UTF-16LE（带 BOM / 不带 BOM）中文 txt 都正确解码，不乱码', () => {
  const text = '第1章 夜路\n\n林见秋撑着伞走过石桥。\n\n“别回头。”身后有人说。\n'
  const withBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
  const a = readNovelFile('bom.txt', withBom)
  assert.equal(a.text, text.replace(/\r\n?/gu, '\n'))
  const noBom = Buffer.from(text, 'utf16le')
  const b = readNovelFile('nobom.txt', noBom)
  assert.equal(b.text, text.replace(/\r\n?/gu, '\n'))
  assert.equal(b.text.includes('\uFFFD'), false)
})

test('chunkNovel：没有空行、没有章标题的巨大单段文本也会按约 8000 字切多块（不再整本 1 块）', () => {
  // 模拟 43 万字的单行/单换行文本：没有空行、没有章节标题
  const line = '这是一个很长的测试段落，用来验证没有空行的文本也能被切开。'.repeat(10) + '\n'
  const huge = line.repeat(500)
  assert.ok(huge.length > 100000)
  const chunks = chunkNovel(huge, { targetChars: 8000 })
  assert.ok(chunks.length >= 15, '应切成多块，实际 ' + String(chunks.length))
  assert.ok(chunks.every((c) => c.chars <= 13000), '单块不应远超目标，最大 ' + String(Math.max(...chunks.map((c) => c.chars))))
  assert.ok(chunks.some((c) => c.chars > 4000))
})

test('chunkNovel：超长单章即使只有一段，也拆成多块并标（1）（2）…；正常短章仍一块', () => {
  const short1 = '第1章 短章\n\n只有一段。\n'
  const longBody = '第2章 长章\n\n' + '长句子内容，这里没有句号'.repeat(1200) + '。\n'
  const third = '第3章 收尾\n\n完。\n'
  const chunks = chunkNovel(short1 + '\n' + longBody + '\n' + third, { targetChars: 8000 })
  assert.ok(chunks.length >= 4)
  assert.equal(chunks[0].title, '第1章 短章')
  assert.ok(chunks.filter((c) => c.title.startsWith('第2章 长章（')).length >= 2)
  assert.equal(chunks[chunks.length - 1].title, '第3章 收尾')
  assert.ok(chunks.every((c) => c.chars > 0))
})
