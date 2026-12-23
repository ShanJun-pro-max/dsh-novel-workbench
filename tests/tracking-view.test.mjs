/**
 * 角色状态 / 时间线的结构化解析与支线写回（纯逻辑）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseStateMarkdown,
  parseTimelineMarkdown,
  upsertTimeline,
  normalizeTimelineThread,
  parseTrackingOutput,
} from '../lib/server/tracking.js'

test('parseStateMarkdown：读角色状态表，保留六个字段并跳过空行', () => {
  const text = [
    '# 角色状态',
    '',
    '| 角色 | 位置 | 身体 | 情绪 | 目标 | 已知信息 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 吴浩 | 客厅 | 虎兽人，刚觉醒 | 慌 | 让王利先走 | 知道自己长出尾巴 |',
    '| 王利 | 客厅 | 完好 | 兴奋 | 不离开吴浩 | 知道吴浩是虎兽人 |',
    '|  | 空 | | | | |',
  ].join('\n')
  const rows = parseStateMarkdown(text)
  assert.equal(rows.length, 2)
  assert.equal(rows[0]['角色'], '吴浩')
  assert.equal(rows[0]['位置'], '客厅')
  assert.equal(rows[0]['已知信息'], '知道自己长出尾巴')
  assert.equal(rows[1]['目标'], '不离开吴浩')
  assert.deepEqual(parseStateMarkdown('# 角色状态\n\n占位文本'), [])
})

test('parseTimelineMarkdown：无标签旧记录 fallback 主线，新标签识别支线与角色', () => {
  const text = [
    '# 时间线',
    '',
    '## 第1章 血月',
    '- 夜里九点：吴浩生日夜觉醒，王利没有跑。',
    '- [支线·王利画稿][角色：王利、苏青] 当晚：王利给编辑发消息，说今天不交稿。',
    '',
    '## 第2章 天亮',
    '- [支线·王利画稿] 清早：王利把画稿日期往后拖。',
    '- [主线][角色：吴浩、王利] 早上：两人商量怎么藏尾巴。',
  ].join('\n')
  const t = parseTimelineMarkdown(text)
  assert.equal(t.events.length, 4)
  assert.equal(t.events[0].chapter, 1)
  assert.equal(t.events[0].title, '血月')
  assert.equal(t.events[0].thread, '主线')
  assert.equal(t.events[0].time, '夜里九点')
  assert.match(t.events[0].event, /王利没有跑/)
  assert.equal(t.events[1].thread, '支线·王利画稿')
  assert.deepEqual(t.events[1].characters, ['王利', '苏青'])
  assert.equal(t.events[2].thread, '支线·王利画稿')
  assert.equal(t.events[2].chapter, 2)
  assert.equal(t.events[3].characters.includes('吴浩'), true)
  assert.deepEqual(t.threads, ['主线', '支线·王利画稿'])
  assert.equal(t.chapters.length, 2)
  assert.equal(t.chapters[1].title, '天亮')
})

test('upsertTimeline：写回支线与角色标签，可再次解析；主线不写多余标签', () => {
  const base = '# 时间线\n\n## 第1章\n'
  const next = upsertTimeline(base, 1, [
    { time: '夜里', event: '吴浩觉醒，王利没跑', thread: '主线', characters: ['吴浩', '王利'] },
    { time: '当晚', event: '王利拖延画稿', thread: '支线：王利画稿', characters: ['王利'] },
  ])
  assert.match(next, /- \[角色：吴浩、王利\] 夜里：吴浩觉醒，王利没跑/)
  assert.match(next, /- \[支线·王利画稿\]\[角色：王利\] 当晚：王利拖延画稿/)
  const parsed = parseTimelineMarkdown(next)
  assert.equal(parsed.events.length, 2)
  assert.equal(parsed.events[0].thread, '主线')
  assert.deepEqual(parsed.events[0].characters, ['吴浩', '王利'])
  assert.equal(parsed.events[1].thread, '支线·王利画稿')
})

test('normalizeTimelineThread：主线/支线/分支/裸名统一', () => {
  assert.equal(normalizeTimelineThread('主线'), '主线')
  assert.equal(normalizeTimelineThread(''), '主线')
  assert.equal(normalizeTimelineThread('支线：王利画稿'), '支线·王利画稿')
  assert.equal(normalizeTimelineThread('支线·王利画稿'), '支线·王利画稿')
  assert.equal(normalizeTimelineThread('分支 王利画稿'), '支线·王利画稿')
  assert.equal(normalizeTimelineThread('王利画稿'), '支线·王利画稿')
})

test('parseTrackingOutput：保留 thread 与 characters，不再丢掉支线/角色标签', () => {
  const raw = JSON.stringify({
    characters: [],
    props: [],
    timeline: [
      { time: '夜里', event: '主线事件', thread: '主线', characters: ['吴浩', '王利'] },
      { time: '当晚', event: '支线事件', thread: '支线：王利画稿', characters: ['王利'] },
    ],
  })
  const out = parseTrackingOutput(raw)
  assert.equal(out.timeline.length, 2)
  assert.equal(out.timeline[0].thread, '主线')
  assert.deepEqual(out.timeline[0].characters, ['吴浩', '王利'])
  assert.equal(out.timeline[1].thread, '支线·王利画稿')
  assert.deepEqual(out.timeline[1].characters, ['王利'])
})
