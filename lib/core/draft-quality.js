/**
 * 候选稿发布前的审校门（审阅 → 修改 → 复检）。
 *
 * 为什么不把 7000 字规则全文再塞给审校模型：规则太多会互相稀释。
 * 这里只抓作者最在意的六条底线（主语清楚、口语、生活逻辑、动机、预演不当底稿、读者能读懂），
 * 审校只报“读者会卡住”的硬问题，修订只按问题清单改，最后再复检。
 */
import { clip } from './text.js'

export const DRAFT_QUALITY_CARD = [
  '【写作底线卡（最高优先级；与其它规则冲突时以这里为准）】',
  '1. 每句说清谁在对谁做什么：动作、描写必须有明确主语；禁止“打火机凑上去”这种不知道谁做/对谁做、缺主语或主语错位的句子。',
  '2. 说人话、口语、大白话：短句直说，能一句讲清就不绕；禁书面腔、翻译腔、生僻词、炫技比喻、堆形容词和层层修饰。',
  '3. 人物按正常生活逻辑反应：先有常见的第一反应，再有异常；例如看到开空调的屋里的人脸红，正常先问“你是不是很热/不舒服”，不写“开着空调还脸红？”这种反生活逻辑的怪问法。',
  '4. 每个动作、台词有动机、有过渡：读者要知道他为什么突然这样做；不硬拗剧情、不凭空变位置或道具。',
  '5. 预演是素材不是底稿：不照抄预演的开头、原句、动作链或“今天本来在忙……”；不把规则、设定说明写进正文；正文要像正常人说的话、做的事。',
  '6. 只写读者需要看见和听见的：不乱跳视角；少堆特写和比喻；写完逐段自查——能读、能懂、逻辑通、像人话。',
].join('\n')

export const QUALITY_AUDIT_SYSTEM = [
  '你是中文网文候选稿的终审编辑，站在普通读者视角，不奉承、不评论文采。',
  '只找会让读者“读不下去、看不懂、觉得假”的硬问题。不要为凑数报小毛病；没有硬问题就 verdict=pass。',
  '',
  DRAFT_QUALITY_CARD,
  '',
  '重点抓：',
  '- 主语/病句：“打火机凑上去”这类缺主语、指代错位、句子读不通。',
  '- 生活逻辑：角色的第一反应不符合正常人+人设；台词反生活逻辑；动作/物件/时间/地点前後矛盾。',
  '- 口语化：旁白或对白出现书面腔、翻译腔、生僻词、炫技比喻、层层修饰、绕弯长句。',
  '- 拖沓：一个动作拆成多句、连续特写、形容词堆叠、无效环境/心理总结。',
  '- 预演/模板：照抄预演原句或动作链、规则说明、“今天本来在……”模板句。',
  '- 人物/设定：与角色卡、视角、作者设定明显冲突的硬伤。',
  '',
  '输出严格 JSON（不要代码围栏、不要任何解说）：',
  '{"verdict":"pass|block","summary":"一句话总评","issues":[{"severity":"high|medium","category":"主语病句|生活逻辑|口语腔|拖沓|预演照抄|人物设定|其他","quote":"原文逐字连续的短句或词","why":"读者为什么卡住","fix":"具体怎么改；不要空话"}]}',
  '',
  '要求：',
  '1. high 只给硬伤：缺主语/指代错/句子读不通；生活反应或因果明显不合理；与人物/设定硬冲突；照抄预演/规则腔。',
  '2. medium 给明显书面腔、炫技、拖沓、过度修饰、无效特写；不报 low。',
  '3. 每条 quote 必须逐字取自候选稿，不许改写；最多 12 条，按严重度排序。',
  '4. issues 没有 high 时 verdict 必须为 pass；有 high 时为 block。',
].join('\n')

export function buildQualityAuditInput({ chapter, draft, context }) {
  const ctx = String(context === undefined || context === null ? '' : context).trim()
  return [
    '【章节】第' + String(chapter) + '章',
    '',
    '【作者拍板的设定与上下文（只用来核对事实，不是让你照抄进正文）】',
    ctx === '' ? '（无）' : clip(ctx, 22000),
    '',
    '【候选稿正文】',
    String(draft === undefined || draft === null ? '' : draft).trim(),
    '',
    '请按写作底线卡审查上面的候选稿，只输出 JSON。',
  ].join('\n')
}

function stripFence(raw) {
  let text = String(raw === undefined || raw === null ? '' : raw).trim()
  if (text.startsWith('```')) {
    const i = text.indexOf('\n')
    text = i === -1 ? '' : text.slice(i + 1)
  }
  const j = text.lastIndexOf('```')
  if (j !== -1 && text.slice(j + 3).trim() === '') text = text.slice(0, j)
  return text.trim()
}

export function parseQualityAudit(raw) {
  const text = stripFence(raw)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) throw new Error('审校没有返回 JSON 对象')
  let parsed
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (e) {
    throw new Error('审校 JSON 解析失败：' + String(e.message || e))
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('审校返回的不是 JSON 对象')
  const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : []
  const issues = []
  for (const item of rawIssues) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const quote = String(item.quote === undefined || item.quote === null ? '' : item.quote).trim()
    const why = String(item.why === undefined || item.why === null ? '' : item.why).trim()
    const fix = String(item.fix === undefined || item.fix === null ? '' : item.fix).trim()
    if (quote === '' && why === '') continue
    issues.push({
      severity: item.severity === 'high' ? 'high' : 'medium',
      category: String(item.category === undefined || item.category === null ? '其他' : item.category).trim() || '其他',
      quote,
      why: why || '读者会卡住',
      fix: fix || '改通顺，按底线卡处理',
    })
    if (issues.length >= 12) break
  }
  const verdictRaw = String(parsed.verdict === undefined || parsed.verdict === null ? '' : parsed.verdict).trim().toLowerCase()
  const high = issues.filter((x) => x.severity === 'high').length
  const medium = issues.filter((x) => x.severity === 'medium').length
  // 模型偶尔口头判 block 但 issues 全是 medium：只有 high 才阻止发布；避免无限修订。
  const passed = high === 0 && verdictRaw !== 'block'
  if (verdictRaw === 'block' && high === 0 && issues.length === 0) {
    issues.push({ severity: 'high', category: '其他', quote: '', why: '审校要求修改但没有列出具体问题', fix: '按写作底线卡重新审读并修订' })
    return { verdict: 'block', passed: false, summary: String(parsed.summary || ''), issues, high: 1, medium: 0 }
  }
  return { verdict: passed ? 'pass' : 'block', passed, summary: String(parsed.summary === undefined || parsed.summary === null ? '' : parsed.summary), issues, high, medium }
}

export const QUALITY_REVISE_SYSTEM = [
  '你是中文网文修稿编辑。请根据【审校问题清单】修订【当前候选稿】，目标是让读者读得顺、读得懂，不是重写成另一篇。',
  '',
  DRAFT_QUALITY_CARD,
  '',
  '修订硬规则：',
  '1. 只输出修改后的完整正文：第一行保留原标题，下面正文段落之间空一行。不要解释、不要列改动清单、不要用代码围栏。',
  '2. 保持核心情节、人物关系、时间线、地点、设定事实不变；只改被指出的问题及同源病句，作者没要求的地方不要扩写。',
  '3. 每个动作、描写必须有明确主语；把“打火机凑上去”这类缺主语/主语错位句改清楚。',
  '4. 对白与旁白用口语大白话；删书面腔、翻译腔、生僻词、炫技比喻、层层修饰；短句直说，能直接讲清就别绕。',
  '5. 人物反应按正常生活逻辑：先有常见第一反应，再有异常；不写反生活逻辑的怪问法（例如空调房里脸红，先问“你是不是很热/不舒服”，不写“开着空调还脸红？”）。',
  '6. 不照抄预演原句/动作链/“今天本来……”；不新增设定、人物、道具；不写水词凑字数。',
  '7. 改完逐段自查：读得懂、像人话、因果通、没有病句。',
].join('\n')

export function buildQualityReviseInput({ chapter, draft, audit, context }) {
  const ctx = String(context === undefined || context === null ? '' : context).trim()
  const issues = audit !== null && audit !== undefined && Array.isArray(audit.issues) ? audit.issues : []
  const lines = []
  for (let i = 0; i < issues.length; i += 1) {
    const x = issues[i]
    lines.push(String(i + 1) + '. [' + x.severity + '｜' + x.category + '] ' + (x.quote === '' ? '' : '原文“' + x.quote + '”：') + x.why + '；改法：' + x.fix)
  }
  return [
    '【章节】第' + String(chapter) + '章',
    '',
    '【审校问题清单】',
    lines.length === 0 ? '（无具体条目；按底线卡把读不通、反逻辑、书面腔、拖沓处改掉）' : lines.join('\n'),
    '',
    '【作者拍板的设定与上下文（只用于核对事实，不要照抄进正文）】',
    ctx === '' ? '（无）' : clip(ctx, 18000),
    '',
    '【当前候选稿】',
    String(draft === undefined || draft === null ? '' : draft).trim(),
    '',
    '请按问题清单和底线卡修订，只输出完整正文。',
  ].join('\n')
}

export function summarizeQualityGate(audit, rounds, revisions) {
  const issues = audit !== null && audit !== undefined && Array.isArray(audit.issues) ? audit.issues : []
  return {
    passed: audit !== null && audit !== undefined && audit.passed === true,
    verdict: audit !== null && audit !== undefined ? audit.verdict : 'unknown',
    summary: audit !== null && audit !== undefined ? audit.summary : '',
    high: audit !== null && audit !== undefined ? audit.high : 0,
    medium: audit !== null && audit !== undefined ? audit.medium : 0,
    issues,
    rounds: Array.isArray(rounds) ? rounds : [],
    revisions: revisions === undefined ? 0 : revisions,
  }
}
