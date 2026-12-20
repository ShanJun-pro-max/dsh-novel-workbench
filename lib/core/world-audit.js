/**
 * 世界涌现 · 角色一致性硬校验（纯逻辑：提示词/解析，不碰文件与模型）。
 *
 * 写前：每个出场角色一个独立的「角色扮演子智能体」（在 api.newchapterWorldPlay 里执行）。
 * 写后：每个出场角色一个独立的「角色审核子智能体」，只拿自己的角色卡 + 整篇候选稿，
 *       判断有没有 OOC / 硬设定冲突 / 知道不该知道的事。有高严重度问题就由一个修订
 *       子智能体自动修一次，再逐角色复审；仍不通过 → 合稿被硬拦。
 */
export const ROLE_AUDIT_SYSTEM = `你是小说工坊的「角色一致性审核子智能体」。这次你只负责一个角色：只拿这个角色的人物卡，审核整篇候选稿里他/她有没有 OOC。

审什么（按人物卡硬设定）：
1. 性别、年龄、种族、身份、职业、能力/境界、身体状态有没有被写反或越级。
2. 性格、底线、说话方式、称呼习惯有没有明显走样（不是“变了”，而是没人设依据的突然变）。
3. 人物关系、当前处境（受伤/失忆/身份暴露/在不同地点）有没有被忽略。
4. 角色有没有知道自己不该知道的信息（视角越界）、替别的角色说话、突然变聪明/变善良/变坏来方便剧情推进。
5. 他/她做这件事，人物卡里有没有依据？有明显依据的成长或情绪波动不要硬判违规。

只输出一个 JSON 对象，不要 Markdown 围栏、不要解释：
{
  "name": "角色名（照抄）",
  "passed": true/false,
  "violations": [
    {
      "severity": "high | medium | low",
      "rule": "违反的硬设定（例如：性别/年龄/职业/性格/说话方式/关系/处境/信息边界）",
      "quote": "候选稿里连续出现的原文证据（≤120字；找不到原文就不报）",
      "why": "为什么算违规（≤160字）"
    }
  ],
  "notes": "可选：值得保留的亮点（≤100字）"
}

判定规则：
- high：硬设定被直接写反/越级/信息越界/明显 OOC，必须改，否则作者不能拿这篇合稿。
- medium：人物语气/反应偏了，但可以解释为情境变化；low：可有可无的小毛病。
- 没有足够依据就不要报 high；不要把剧情冲突、成长、正常情绪当 OOC。
- quote 必须是候选稿里的连续原文，不要拼接，不要用省略号。
- 最多 6 条 violations；没有就输出空数组并把 passed 设为 true。
- passed = 没有任何 high 级违规。`

export function buildRoleAuditInput({ name, card, draft }) {
  return [
    '【只审核这个角色】' + String(name || ''),
    '【角色智能体 · 人物卡硬约束】',
    String(card || '（没有人物卡：只按正文里稳定呈现的设定审，不要凭空要求）'),
    '',
    '【待审核候选稿（全文）】',
    String(draft || '').trim(),
    '',
    '请只针对「' + String(name || '这个角色') + '」输出角色一致性审核 JSON。',
  ].join('\n')
}

const clipStr = (x, n) => String(x === undefined || x === null ? '' : x).trim().slice(0, n)
const pickLevel = (v) => (v === 'high' || v === 'medium' || v === 'low' ? v : 'medium')

/** 引文是否真的出现在候选稿里（容忍首尾引号/空白差异） */
export function quoteInDraft(draft, quote) {
  let q = String(quote === undefined || quote === null ? '' : quote).replace(/\r\n?/gu, '\n').trim()
  q = q.replace(/^[\s"'`“”‘’「」『』]+/u, '').replace(/[\s"'`“”‘’「」『』]+$/u, '')
  if (q.length < 3) return false
  const whole = String(draft === undefined || draft === null ? '' : draft).replace(/\r\n?/gu, '\n')
  if (whole.includes(q)) return true
  return whole.replace(/\s+/gu, '').includes(q.replace(/\s+/gu, ''))
}

/** 解析单个角色审核子智能体的输出。无法解析时按未通过处理（不静默放行）。 */
export function parseRoleAudit(raw, { name = '', draft = '' } = {}) {
  const source = String(raw === undefined || raw === null ? '' : raw).replace(/\r\n?/gu, '\n').trim()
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
  const roleName = clipStr(name, 40) || '审核角色'
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      name: roleName,
      passed: false,
      parseOk: false,
      violations: [{ severity: 'high', rule: '审核输出格式错误', quote: '', quoteVerified: false, why: '角色审核没有返回可解析的 JSON，无法确认通过' }],
      high: 1,
      medium: 0,
      low: 0,
      notes: '',
    }
  }
  const rawV = Array.isArray(parsed.violations) ? parsed.violations : []
  const violations = []
  for (const v of rawV.slice(0, 8)) {
    if (v === null || typeof v !== 'object') continue
    const sev = pickLevel(v.severity)
    const quote = clipStr(v.quote, 200)
    violations.push({
      severity: sev,
      rule: clipStr(v.rule, 80) || '角色一致性',
      quote,
      quoteVerified: quote === '' ? false : quoteInDraft(draft, quote),
      why: clipStr(v.why, 300),
    })
  }
  violations.sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.severity] - { high: 0, medium: 1, low: 2 }[b.severity]))
  const high = violations.filter((v) => v.severity === 'high').length
  const medium = violations.filter((v) => v.severity === 'medium').length
  const low = violations.filter((v) => v.severity === 'low').length
  return {
    name: roleName,
    passed: high === 0,
    parseOk: true,
    // 以机械统计的 high 为准：模型说 passed:true 但有 high 违规，也不放行
    violations,
    high,
    medium,
    low,
    notes: clipStr(parsed.notes, 120),
  }
}

/** 自动修订子智能体：只修 high/medium 违规，保留剧情与文风 */
export const ROLE_REPAIR_SYSTEM = `你是小说工坊的「角色一致性修订子智能体」。给你一篇候选稿和它的角色一致性审核结果，
请只修正列出的 OOC / 人物卡冲突 / 信息越界问题，让角色行为、说话方式、称呼回到人物卡。
硬要求：
1. 不改剧情走向、不删情节、不加新情节、不改变字数规模；只改违规的句子、动作、台词和称呼。
2. 人物的成长/情绪波动要保留，但行为必须有依据。
3. 只输出修改后的完整正文，不要解释、不要 Markdown 围栏、不要开场白。
4. 保持原文段落结构；不要翻译成别的文风。`

export function buildRoleRepairInput({ draft, audits }) {
  const lines = []
  for (const a of Array.isArray(audits) ? audits : []) {
    if (a === null || typeof a !== 'object') continue
    const bad = (Array.isArray(a.violations) ? a.violations : []).filter((v) => v.severity === 'high' || v.severity === 'medium')
    if (bad.length === 0) continue
    lines.push('【' + String(a.name || '角色') + '】')
    bad.forEach((v, i) => {
      lines.push(String(i + 1) + '. [' + String(v.severity) + '] ' + String(v.rule || '') + (v.quote ? ' ｜原文：“' + String(v.quote) + '”' : '') + ' ｜' + String(v.why || ''))
    })
  }
  return [
    '【需要修正的角色一致性违规】',
    lines.join('\n') || '（无）',
    '',
    '【待修订的完整候选稿】',
    String(draft || '').trim(),
    '',
    '请输出修订后的完整正文。',
  ].join('\n')
}

/** 把一份多角色审核结果压成给界面/记录看的摘要 */
export function summarizeWorldAudit(audit) {
  if (audit === null || audit === undefined || typeof audit !== 'object') return null
  return {
    passed: audit.passed === true,
    high: Number(audit.high) || 0,
    medium: Number(audit.medium) || 0,
    low: Number(audit.low) || 0,
    repaired: audit.repaired === true,
    roles: Array.isArray(audit.roles) ? audit.roles.length : 0,
    failedRoles: Array.isArray(audit.roles) ? audit.roles.filter((r) => r.passed !== true).map((r) => String(r.name || '')) : [],
  }
}

/** 一个角色的可匹配名字：正名 + 人物卡里写的别名/别称/外号/小名 */
export function roleNamesForMatch(agent) {
  const out = []
  const add = (x) => {
    const n = String(x === undefined || x === null ? '' : x).trim()
    if (n.length >= 2 && n.length <= 16 && !out.includes(n)) out.push(n)
  }
  if (agent !== null && typeof agent === 'object') {
    add(agent.name)
    const card = String(agent.card || '')
    for (const line of card.split(/\r?\n/u)) {
      const m = /^(?:别名|别称|小名|外号|俗称|称呼)\s*[:：]\s*(.+)$/u.exec(line.trim())
      if (m === null) continue
      for (const part of m[1].split(/[、,，;；/\s]+/u)) add(part)
    }
  }
  return out
}

/** 只审这篇候选里真的出现（名字/别名）的角色；没出现的角色没有 OOC 风险，不花审核调用 */
export function pickAppearingRoles(agents, draft) {
  const text = String(draft === undefined || draft === null ? '' : draft)
  return (Array.isArray(agents) ? agents : []).filter((a) => roleNamesForMatch(a).some((n) => text.includes(n)))
}

/**
 * 修订后只复审受影响的角色：原来有 high 违规的 + 修订改动段落里出现的角色。
 * 没被改到、原来已通过的角色不重复审。
 */
export function pickChangedRoles(agents, beforeText, afterText, extraNames = []) {
  const before = new Set(String(beforeText || '').split(/\r?\n/u).map((x) => x.trim()).filter((x) => x !== ''))
  const changedText = String(afterText || '').split(/\r?\n/u).map((x) => x.trim()).filter((x) => x !== '' && !before.has(x)).join('\n')
  const names = new Set((Array.isArray(extraNames) ? extraNames : []).map((x) => String(x)))
  for (const a of Array.isArray(agents) ? agents : []) {
    if (roleNamesForMatch(a).some((n) => changedText.includes(n))) names.add(String(a.name || ''))
  }
  return [...names].filter((x) => (Array.isArray(agents) ? agents : []).some((a) => String(a.name || '') === x))
}
