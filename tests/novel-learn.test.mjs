/**
 * 拆书升级 · 自动测试：粗扫每块约 1000 字、key 重点、开篇拆解输入、精读带重点。
 * 运行：node --test tests/novel-learn.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SCAN_SYSTEM, OPENING_SYSTEM, buildScanInput, parseScan, buildOpeningInput, buildDigestInput } from '../lib/server/novel-learn.js'
import { outlineOf } from '../lib/server/novel-import.js'

test('粗扫升级：提示词要求每块约 1000 字、识别流水账、输出 key；不再只给 300 字', () => {
  assert.match(SCAN_SYSTEM, /约 1000 字/)
  assert.match(SCAN_SYSTEM, /约半章/)
  assert.match(SCAN_SYSTEM, /流水账/)
  assert.match(SCAN_SYSTEM, /"key"/)
  assert.match(SCAN_SYSTEM, /最多挑出 20%/)
  // 旧文案“开头几百字、结尾一两百字”不应再出现
  assert.doesNotMatch(SCAN_SYSTEM, /开头几百字、结尾一两百字/)

  const text = '甲'.repeat(600) + '中间内容'.repeat(500) + '乙'.repeat(400)
  const input = buildScanInput([{ index: 0, title: '第1章 测试', chars: text.length, text }], outlineOf)
  // 新的默认：头 600 + 尾 400（旧的是 200+100）
  assert.ok(input.length > 900 && input.length < 1200, '输入长度应该约 1000 字，实际 ' + String(input.length))
  assert.ok(input.includes('甲'.repeat(50)))
  assert.ok(input.includes('乙'.repeat(50)))
  assert.ok(input.includes('……'))
  // 明显大于旧 300 字窗口
  const oldInput = buildScanInput([{ index: 0, title: '第1章 测试', chars: text.length, text }], outlineOf, 200, 100)
  assert.ok(input.length > oldInput.length + 500)
})

test('parseScan 保留 key（重点），并兼容没有 key 的旧结果', () => {
  const raw = '```json\n[{"i":1,"keep":true,"why":"短句连打","key":"跌下马的瞬间：三句各一个动作"},{"i":2,"keep":false,"why":"流水账","key":""},{"i":3,"keep":true,"why":"有钩子"}]\n```'
  const out = parseScan(raw)
  assert.equal(out.length, 3)
  assert.equal(out[0].i, 0)
  assert.equal(out[0].keep, true)
  assert.equal(out[0].key, '跌下马的瞬间：三句各一个动作')
  assert.equal(out[1].key, '')
  assert.equal(out[2].key, '')
})

test('开篇拆解：独立提示词要求逐章拆开篇；只送前三个块', () => {
  assert.match(OPENING_SYSTEM, /前三章/)
  assert.match(OPENING_SYSTEM, /怎么开篇/)
  assert.match(OPENING_SYSTEM, /可复用开篇手法/)
  assert.match(OPENING_SYSTEM, /不能只复述剧情梗概/)
  const chunks = [
    { index: 0, title: '第1章 雪夜', chars: 100, text: '第一章原文AAA' },
    { index: 1, title: '第2章 火', chars: 100, text: '第二章原文BBB' },
    { index: 2, title: '第3章 门', chars: 100, text: '第三章原文CCC' },
    { index: 3, title: '第4章 走', chars: 100, text: '第四章原文DDD' },
  ]
  const input = buildOpeningInput(chunks)
  assert.match(input, /共 3 块/)
  assert.match(input, /第一章原文AAA/)
  assert.match(input, /第二章原文BBB/)
  assert.match(input, /第三章原文CCC/)
  assert.doesNotMatch(input, /第四章原文DDD/)
  assert.equal(buildOpeningInput([]), '')
})

test('精读带重点：buildDigestInput 把粗扫 key 告诉精读模型；没有 key 原样返回正文', () => {
  const body = '正文内容'.repeat(20)
  const withFocus = buildDigestInput(body, '看第三段的反转')
  assert.match(withFocus, /粗扫指出的重点/)
  assert.match(withFocus, /看第三段的反转/)
  assert.match(withFocus, /流水账/)
  assert.ok(withFocus.includes(body))
  assert.equal(buildDigestInput(body, ''), body)
})
