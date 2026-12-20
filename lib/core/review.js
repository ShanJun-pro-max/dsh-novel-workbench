/**
 * 审核 · 纯逻辑：角色定义、提示词、模型输出解析（不碰文件、不调模型）。
 *
 * 两条审核线只产出报告与建议，不改正式正文：
 * - logic  → 逻辑审核：设定冲突、时间线、人物行为、因果/信息差漏洞
 * - editor → 责编审读：文风、对白、节奏、阅读体验、重复与 AI 腔
 */
import { clip } from './text.js'

export const REVIEW_ROLES = {
  logic: {
    id: 'logic',
    label: '逻辑审核',
    icon: '🧩',
    short: '设定冲突、时间线、人物行为、因果漏洞',
  },
  editor: {
    id: 'editor',
    label: '责编审读',
    icon: '📝',
    short: '文风、对白、节奏、阅读体验、重复',
  },
}

export function reviewRoleLabel(role) {
  const r = REVIEW_ROLES[String(role || '')]
  return r === undefined ? String(role || '审核') : r.label
}

const SCHEMA = [
  '只输出一个 JSON 对象，不要 Markdown 围栏、不要任何额外解释。格式：',
  '{',
  '  "summary": "总评，≤100字",',
  '  "strengths": ["值得保留的优点，每条≤80字"],',
  '  "issues": [',
  '    {',
  '      "severity": "high | medium | low",',
  '      "category": "简短类别（≤12字）",',
  '      "title": "问题标题（≤24字）",',
  '      "quote": "待审正文里连续出现的原文证据（≤120字；原样摘抄，不要拼接或用省略号）",',
  '      "why": "问题依据与影响（≤180字）",',
  '      "suggestion": "具体怎么改（≤180字，给方向即可，不要整章重写）",',
  '      "confidence": "high | medium | low"',
  '    }',
  '  ]',
  '}',
]

export function reviewSystemPrompt(role) {
  if (role === 'logic') {
    return [
      '你是中文网络小说的资深「逻辑审核」编辑。只负责找出待审章节里确定或较有依据的设定冲突、时间线矛盾、人物行为不合理、因果漏洞与信息差问题。',
      '你不改稿，只出审核报告；作者会自己判断要不要改。',
      '',
      '规则：',
      '1. 审核前先通读【作品资料】：全书大纲、分卷大纲、设定与追踪、人物卡、全书章节剧情总结，以及提供的上一章/下一章正文。要把待审章节放回整个故事里判断，不能只凭孤立的一段话下结论；资料没写到的不要臆造。',
      '2. 证据不足、存在合理解释或只是读者可能的误读时，把 confidence 标为 low 或直接不报；纯猜测不要报。',
      '3. 区分「事实矛盾」与「可以同时成立的不同说法」：公开传闻/流言与私下和解可以同时存在；角色说“不追究/算了”之后再附条件警告（如“再靠近孩子就报警”），不等于自相矛盾；人物做出偏激、恶劣或矛盾的行为，如果人物卡/大纲/前文交代了其性格、前史或动机（如家暴、控制欲、怕失去孩子），应视为有迹可循，不要仅凭现代道德直觉或单一句话判为“不合理”。',
      '4. 只有在待审章节与作品资料里的明确事实冲突、违反已建立的因果/时间线，或在本章内部无法自洽且没有合理动机解释时，才可报为 high/medium；不要把“作者没解释清楚”直接当成硬伤。',
      '5. quote 必须尽量原样摘抄待审正文里连续的一段原文；不要拼接多处，不要用省略号。找不到原文依据就不要报这一条。',
      '6. 每条问题要写清 category（时间线 / 设定冲突 / 人物行为 / 剧情逻辑 / 信息差 / 其他）、why（依据与影响；涉及人物动机/前史的判断要说明依据来自哪份资料、哪条人物卡/大纲/前文/总结）和 suggestion（可执行的修改方向）。',
      '7. 最多 8 条；只报真正有依据的问题，不为凑数硬报；同一问题不重复。没有问题就输出空数组。',
      '8. 优点放进 strengths；总评放 summary。',
      '',
      ...SCHEMA,
    ].join('\n')
  }
  return [
    '你是中文网络小说的资深「责编审读」编辑。只负责审读语言、文风、对白、节奏、阅读体验、开篇钩子、重复用词与 AI 腔。',
    '你不改稿，只出审稿意见；作者会自己决定改不改。',
    '',
    '规则：',
    '1. 只依据【待审正文】和【作品资料（节选，可能为空）】判断；资料缺失时不要臆造。',
    '2. quote 必须尽量原样摘抄待审正文里连续的一段原文；不要拼接多处，不要用省略号。找不到原文依据就不要报这一条。',
    '3. 每条问题写清 category（文风 / 对白 / 节奏 / 阅读体验 / 重复 / 用词 / 标点 / 其他）、why 和 suggestion（具体到写法方向，不要整章重写）。',
    '4. 最多 8 条；只报值得改的，不挑刺凑数；同一问题不重复。没有问题就输出空数组。',
    '5. 写得好的地方放进 strengths；总评放 summary。',
    '',
    ...SCHEMA,
  ].join('\n')
}

export function buildReviewUserPrompt({ role, chapter, title, text, context }) {
  const ctx = String(context === undefined || context === null ? '' : context).trim()
  const missingHint =
    role === 'logic'
      ? '（没有可用的设定/追踪资料、全书大纲、人物卡或前后章节；只能依据待审正文，不确定的判断请标 confidence=low）'
      : '（没有可用的偏好档案或写作规则；只依据正文审读）'
  return [
    '【审核角色】' + reviewRoleLabel(role),
    '',
    '【作品资料（全书视野；过长有截断，可能不全）】',
    ctx === '' ? missingHint : ctx,
    '',
    '【待审章节】第' + String(chapter) + '章' + (String(title || '').trim() === '' ? '' : ' ' + String(title).trim()) + '（正文约 ' + String(String(text || '').length) + ' 字符）',
    '【待审正文】',
    String(text === undefined || text === null ? '' : text).trim(),
    '',
    '请只输出 JSON 审核报告。',
  ].join('\n')
}

const asString = (x) => (typeof x === 'string' ? x : x === undefined || x === null ? '' : String(x))
const pickLevel = (v, fallback) => (v === 'high' || v === 'medium' || v === 'low' ? v : fallback)
const SEV_ORDER = { high: 0, medium: 1, low: 2 }

/** evidence 里的 quote 是否真的在原正文里（允许只差空白/首尾引号）。 */
export function quoteFoundInText(text, quote) {
  const whole = asString(text).replace(/\r\n?/gu, '\n')
  let q = asString(quote).replace(/\r\n?/gu, '\n').trim()
  q = q.replace(/^[\s"'`“”‘’「」『』]+/u, '').replace(/[\s"'`“”‘’「」『』]+$/u, '')
  if (q.length < 3) return false
  if (whole.includes(q)) return true
  const a = whole.replace(/\s+/gu, '')
  const b = q.replace(/\s+/gu, '')
  return b.length >= 3 && a.includes(b)
}

/**
 * 解析并规整审核输出。返回：
 * { parseOk, summary, strengths[], issues[], raw? }
 * 每条 issue：{ id, severity, category, title, quote, quoteVerified, why, suggestion, confidence }
 */
export function parseReviewOutput(raw, { text = '' } = {}) {
  const source = asString(raw).replace(/\r\n?/gu, '\n').trim()
  let body = source
  const fence = /```(?:json|JSON)?\s*\n([\s\S]*?)\n```/u.exec(source)
  if (fence !== null) {
    body = fence[1].trim()
  } else {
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
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      parseOk: false,
      summary: '模型没有按报告格式返回（下面是它的原始输出，作者可自行查看）。',
      strengths: [],
      issues: [],
      raw: clip(source, 8000),
    }
  }

  const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : []
  const issues = []
  for (const it of rawIssues.slice(0, 12)) {
    if (it === null || typeof it !== 'object' || Array.isArray(it)) continue
    const quote = clip(asString(it.quote).trim(), 200)
    const title = clip(asString(it.title).trim() || '（未命名问题）', 60)
    const category = clip(asString(it.category).trim() || '其他', 20)
    const severity = pickLevel(it.severity, 'medium')
    const confidence = pickLevel(it.confidence, 'medium')
    const why = clip(asString(it.why).trim(), 600)
    const suggestion = clip(asString(it.suggestion).trim(), 600)
    if (quote === '' && why === '' && suggestion === '') continue
    issues.push({
      severity,
      category,
      title,
      quote,
      quoteVerified: quoteFoundInText(text, quote),
      why,
      suggestion,
      confidence,
    })
  }
  issues.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity])
  const normalizedIssues = issues.slice(0, 10).map((it, i) => ({ id: i + 1, ...it }))

  const strengths = (Array.isArray(parsed.strengths) ? parsed.strengths : [])
    .map((x) => clip(asString(x).trim(), 200))
    .filter((x) => x !== '')
    .slice(0, 8)

  return {
    parseOk: true,
    summary: clip(asString(parsed.summary).trim() || '（模型没有给出总评）', 400),
    strengths,
    issues: normalizedIssues,
  }
}
