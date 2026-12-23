/**
 * 开新章提示词：方向/候选都必须反模板化开场，角色预演只是素材，不得成为正文底稿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  directionsSystemPrompt,
  buildDirectionsPrompt,
  draftSystemPrompt,
  buildDraftPrompt,
} from '../lib/core/draft.js'
import { CAP } from '../lib/core/pack.js'

test('方向提示词：每个方向写清不同的开篇切入点，限制流程节点和模板化小动作', () => {
  const sys = directionsSystemPrompt()
  assert.match(sys, /开篇切入点/)
  assert.match(sys, /最多只能有一个方向从本章第一个流程节点/)
  assert.match(sys, /打火机按到第三下/)
  const built = buildDirectionsPrompt({ pack: '# 写作包\n\n## 本章设定\n点蜡烛，骨头响。', extra: '', count: 4, chapter: 1 })
  assert.match(built.text, /方向多样性的硬约束/)
  assert.match(built.text, /每个方向都必须给出一个不同的「开篇切入点」/)
  assert.match(built.text, /禁止让所有方向共用/)
  assert.match(built.text, /不要写成逐句剧情大纲/)
})

test('候选系统提示：明确角色预演是人物素材，不是正文底稿', () => {
  const sys = draftSystemPrompt()
  assert.match(sys, /是人物素材，不是正文底稿/)
  assert.match(sys, /不得把预演的第一句、第一段、动作链/)
  assert.match(sys, /今天本来在忙……最在意……/)
  assert.match(sys, /自然小说/)
})

test('候选用户提示：开篇直接从动作/对话/异常/冲突切入，不照抄预演，不用流程化小动作当模板', () => {
  const built = buildDraftPrompt({
    pack: '# 写作包\n\n## 避免的写法\n- 章首模板化\n- 全知全能',
    direction: { letter: 'C', name: '门是主战场', detail: '从对话中段切入，正面写门口拉扯' },
    others: [{ letter: 'A', name: '保守精修', detail: '从异常细节切入' }],
    chapter: 1,
    extra: '',
    tail: false,
  })
  assert.match(built.text, /【开篇硬要求（优先级高于预演的开头）】/)
  assert.match(built.text, /不得照抄【世界涌现 · 本章角色预演】的第一句、第一段、动作链/)
  assert.match(built.text, /不得用流程化小动作当模板开头/)
  assert.match(built.text, /打火机按到第三下才着火/)
  assert.match(built.text, /第一段改从对话、冲突动作或异常切入/)
  assert.doesNotMatch(built.text, /请写出第1章这一篇的完整正文/)
  assert.ok(built.text.indexOf('【开篇硬要求') > built.text.indexOf('【写之前最后过一眼'))

  const withTail = buildDraftPrompt({
    pack: '# 写作包',
    direction: { letter: 'A', name: '基准', detail: '从对话切入' },
    others: [],
    chapter: 1,
    extra: '',
  })
  assert.match(withTail.text, /请写出第1章这一篇的完整正文。\s*$/)
})

test('写作包 canon 段必须带立项全文与设定/其他 .md，并留足预算', () => {
  assert.ok(CAP.canon >= 12000, 'CAP.canon 需要容得下 写作口径 + 立项 + 设定/下其他文件')
  const api = readFileSync(new URL('../lib/server/api.js', import.meta.url), 'utf8')
  const start = api.indexOf('const canonForPack = async')
  const end = api.indexOf('const SETUP_DRAFT_SYSTEM', start)
  assert.ok(start > 0 && end > start)
  const body = api.slice(start, end)
  assert.match(body, /add\('立项', await readSettingByKey\(projectDir, '立项', 5000\)\)/)
  assert.match(body, /add\('写作口径'/)
  assert.match(body, /for \(const f of await extraSettingTexts\(projectDir\)\) add\('设定·' \+ f\.name, f\.text\)/)
})
