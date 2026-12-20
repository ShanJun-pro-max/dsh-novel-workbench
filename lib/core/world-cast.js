/**
 * 世界涌现 · 按章绑定角色子智能体的「戏份调度」（纯逻辑）。
 *
 * 不是给每个角色养一个长期子智能体；而是：
 * - 只有「这一章会出现的角色」才被临时绑定为角色子智能体；
 * - 先排一个分场戏份表；一个场景里只让在场角色按顺序扮演；
 * - 一个角色演完、后面没有他的戏份了，就结束/释放这个子智能体，再轮到其他角色；
 * - 下一章重新按该章出场角色绑定。
 */
import { clip } from './text.js'

export const CAST_PLAN_SYSTEM = `你是世界涌现的「角色调度子智能体」。给你这一章的设定、大纲走向、出场角色名单和上一章信息，
请只排「这一章有哪几场戏、每场有哪些角色真的在场有戏份」。

只输出一个 JSON 对象，不要 Markdown 围栏、不要解释：
{
  "scenes": [
    {
      "title": "第1场 · 场景短名（≤16字）",
      "beat": "这一场发生什么 / 冲突或信息点（≤80字）",
      "present": ["角色名1", "角色名2"]
    }
  ]
}

规则：
1. 最多 6 场；能合并就合并，不要为凑场次拆碎。
2. present 只能从【本章出场角色名单】里选，不要造新名字；每场 1—4 个角色。
3. 只安排真的在场有戏的人；没被安排的角色不要硬塞。名单里提供的角色都至少安排一场（作者已认定本章会出场）。
4. 角色在后面的场景没有戏份，就不会再出现——调度器只管分场；扮演时每个角色在自己的最后一场结束后收工。
5. 如果材料不足以分场，就输出一个场景，present 用全部名单。
6. 不要写台词，不要替角色演。`

export function buildCastPlanInput({ chapter, setup, nodeLine, cast, prevSummary }) {
  const names = (Array.isArray(cast) ? cast : [])
    .map((c) => '- ' + String(c.name || '') + (c.identity ? '（' + String(c.identity) + '）' : ''))
    .join('\n')
  const nameList = (Array.isArray(cast) ? cast : []).map((c) => String(c.name || '')).filter((x) => x !== '').join('、')
  return [
    '【本章】第' + String(chapter) + '章',
    '【本章出场角色名单（只能从这里选 present）】\n' + (names || '（无）'),
    '【名单（照抄用）】' + nameList,
    '',
    '【本章设定 / 场景（节选）】',
    clip(String(setup || '').trim(), 2600),
    '',
    '【本章大致走向（只作参考）】',
    clip(String(nodeLine || '').trim(), 600) || '（无）',
    '',
    '【上一章总结（节选）】',
    clip(String(prevSummary || '').trim(), 1000) || '（无）',
    '',
    '请只输出分场 JSON。',
  ].join('\n')
}

const asText = (x) => (typeof x === 'string' ? x : x === undefined || x === null ? '' : String(x))

/**
 * 解析分场调度：
 * - 只保留名单里的角色名；每场 1—4 人（超过截前 4 个）；最多 6 场
 * - 名单里但没被排到的角色 → 补进第 1 场（作者已说本章会出场，不能凭空消失）
 * - 解析不了 / 没场次 → 退回一场，所有角色都在场
 */
export function parseCastPlan(raw, castNames) {
  const allowed = [...new Set((Array.isArray(castNames) ? castNames : []).map((x) => asText(x).trim()).filter((x) => x !== ''))]
  const fallback = () => [{ title: '本章', beat: '', present: [...allowed] }]
  const source = asText(raw).replace(/\r\n?/gu, '\n').trim()
  let body = source
  const fence = /```(?:json|JSON)?\s*\n([\s\S]*?)\n```/u.exec(source)
  if (fence !== null) body = fence[1].trim()
  else {
    const a = body.indexOf('{')
    const b = body.lastIndexOf('}')
    if (a >= 0 && b > a) body = body.slice(a, b + 1)
  }
  let parsed = null
  try {
    parsed = JSON.parse(body)
  } catch {
    try {
      parsed = JSON.parse(body.replace(/,\s*([}\]])/gu, '$1'))
    } catch {
      parsed = null
    }
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.scenes)) return fallback()
  const scenes = []
  for (const sc of parsed.scenes.slice(0, 6)) {
    if (sc === null || typeof sc !== 'object') continue
    const present = [...new Set((Array.isArray(sc.present) ? sc.present : []).map((x) => asText(x).trim()).filter((x) => allowed.includes(x)))].slice(0, 4)
    if (present.length === 0) continue
    scenes.push({
      title: clip(asText(sc.title).trim() || '第' + String(scenes.length + 1) + '场', 40),
      beat: clip(asText(sc.beat).trim(), 200),
      present,
    })
  }
  if (scenes.length === 0) return fallback()
  // 名单里但没排到任何场的角色，补进第 1 场（不挤掉已排的，按 4 人上限）
  const seen = new Set(scenes.flatMap((s) => s.present))
  for (const nm of allowed) {
    if (seen.has(nm)) continue
    if (scenes[0].present.length < 4) scenes[0].present.push(nm)
    else scenes.push({ title: '补场 · ' + nm, beat: '', present: [nm] })
    seen.add(nm)
  }
  return scenes
}

/**
 * 给每个角色算戏份寿命：在哪几场出现、最后一场是哪一场（演完即结束/释放）。
 * @returns {{name:string, scenes:number[], lastScene:number}[]}
 */
export function buildRoleLifecycles(scenes, castNames) {
  const list = Array.isArray(scenes) ? scenes : []
  const names = [...new Set((Array.isArray(castNames) ? castNames : []).map((x) => asText(x).trim()).filter((x) => x !== ''))]
  return names.map((name) => {
    const idxs = []
    for (let i = 0; i < list.length; i += 1) {
      if (Array.isArray(list[i].present) && list[i].present.includes(name)) idxs.push(i)
    }
    return { name, scenes: idxs, lastScene: idxs.length === 0 ? -1 : idxs[idxs.length - 1] }
  })
}
