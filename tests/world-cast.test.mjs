/**
 * 世界涌现 · 按章绑定角色子智能体的分场戏份调度（纯逻辑）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CAST_PLAN_SYSTEM, buildCastPlanInput, parseCastPlan, buildRoleLifecycles } from '../lib/core/world-cast.js'

test('分场调度提示词：只从本章出场名单选人、最多 6 场，不养长期角色；输入含设定与名单', () => {
  assert.match(CAST_PLAN_SYSTEM, /最多 6 场/)
  assert.match(CAST_PLAN_SYSTEM, /只能从【本章出场角色名单】里选/)
  assert.match(CAST_PLAN_SYSTEM, /每个角色在自己的最后一场结束后收工|最后一场/)
  const input = buildCastPlanInput({ chapter: 3, setup: '## 本章场景\n雨夜敲门', nodeLine: '她见到他', cast: [{ name: '林见秋', identity: '学生' }, { name: '陆沉', identity: '普通人' }], prevSummary: '上一章收到信' })
  assert.match(input, /第3章/)
  assert.match(input, /林见秋（学生）/)
  assert.match(input, /陆沉（普通人）/)
  assert.match(input, /雨夜敲门/)
  assert.match(input, /上一章收到信/)
})

test('parseCastPlan：过滤名单外角色，名单内没排到的补进第1场，坏 JSON 退回一场全员', () => {
  const raw = JSON.stringify({
    scenes: [
      { title: '第1场 独处', beat: '收信', present: ['林见秋', '路人甲'] },
      { title: '第2场 门口', beat: '敲门', present: ['林见秋', '陆沉'] },
      { title: '空场', beat: '', present: ['外人'] },
    ],
  })
  const scenes = parseCastPlan('```json\n' + raw + '\n```', ['林见秋', '陆沉', '阿婆'])
  assert.equal(scenes.length, 2)
  assert.deepEqual(scenes[0].present.includes('路人甲'), false)
  assert.equal(scenes[0].present.includes('阿婆'), true, '名单里有但未被排到的角色补进第1场')
  assert.deepEqual(scenes[1].present, ['林见秋', '陆沉'])

  const bad = parseCastPlan('不是 JSON', ['A', 'B'])
  assert.equal(bad.length, 1)
  assert.deepEqual(bad[0].present, ['A', 'B'])
  const capped = parseCastPlan(JSON.stringify({ scenes: Array.from({ length: 10 }, (_, i) => ({ title: '场' + String(i), present: ['A'] })) }), ['A'])
  assert.equal(capped.length, 6)
})

test('buildRoleLifecycles：记录每个角色的戏份场次与最后一场（演完即结束/释放）', () => {
  const scenes = [
    { title: '1', present: ['林见秋'] },
    { title: '2', present: ['林见秋', '陆沉'] },
    { title: '3', present: ['陆沉'] },
  ]
  const lc = buildRoleLifecycles(scenes, ['林见秋', '陆沉', '阿婆'])
  assert.deepEqual(lc.find((x) => x.name === '林见秋'), { name: '林见秋', scenes: [0, 1], lastScene: 1 })
  assert.deepEqual(lc.find((x) => x.name === '陆沉'), { name: '陆沉', scenes: [1, 2], lastScene: 2 })
  assert.deepEqual(lc.find((x) => x.name === '阿婆'), { name: '阿婆', scenes: [], lastScene: -1 })
})
