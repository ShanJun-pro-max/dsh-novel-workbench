/**
 * 候选稿发布前审校：底线卡、审校→修订提示词、JSON 解析与硬伤门槛。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DRAFT_QUALITY_CARD,
  QUALITY_AUDIT_SYSTEM,
  QUALITY_REVISE_SYSTEM,
  buildQualityAuditInput,
  buildQualityReviseInput,
  parseQualityAudit,
  summarizeQualityGate,
} from '../lib/core/draft-quality.js'

test('底线卡简短且优先抓主语、口语、生活逻辑、动机、不照抄预演', () => {
  assert.match(DRAFT_QUALITY_CARD, /最高优先级/)
  assert.match(DRAFT_QUALITY_CARD, /打火机凑上去/)
  assert.match(DRAFT_QUALITY_CARD, /口语、大白话/)
  assert.match(DRAFT_QUALITY_CARD, /开着空调.*脸红/s)
  assert.match(DRAFT_QUALITY_CARD, /预演是素材不是底稿/)
  assert.ok(DRAFT_QUALITY_CARD.length < 1000, '底线卡要短，避免和规则全文互相稀释')
})

test('审校提示要求 JSON、必须逐字引用且 high 才拦', () => {
  assert.match(QUALITY_AUDIT_SYSTEM, /verdict.*pass\|block/)
  assert.match(QUALITY_AUDIT_SYSTEM, /quote.*逐字/)
  assert.match(QUALITY_AUDIT_SYSTEM, /没有 high.*pass|没有 high 时 verdict 必须为 pass/)
  assert.match(QUALITY_AUDIT_SYSTEM, /不奉承/)
  const input = buildQualityAuditInput({ chapter: 1, draft: '第1章\n\n打火机凑上去。', context: '# 设定\n吴浩怕火。' })
  assert.match(input, /【章节】第1章/)
  assert.match(input, /吴浩怕火/)
  assert.match(input, /打火机凑上去/)
})

test('修订提示带问题清单、上下文、底线规则；不要求离开当前稿重写', () => {
  assert.match(QUALITY_REVISE_SYSTEM, /只输出修改后的完整正文/)
  assert.match(QUALITY_REVISE_SYSTEM, /保持核心情节.*人物关系.*时间线.*设定事实不变/s)
  assert.match(QUALITY_REVISE_SYSTEM, /口语大白话/)
  assert.match(QUALITY_REVISE_SYSTEM, /空调房里脸红/)
  const input = buildQualityReviseInput({
    chapter: 1,
    draft: '第1章\n\n打火机凑上去。',
    audit: { issues: [{ severity: 'high', category: '主语病句', quote: '打火机凑上去', why: '缺主语', fix: '补出谁拿打火机' }] },
    context: '# 设定\n吴浩怕火。',
  })
  assert.match(input, /主语病句/)
  assert.match(input, /打火机凑上去/)
  assert.match(input, /吴浩怕火/)
  assert.match(input, /【当前候选稿】/)
})

test('parseQualityAudit：无 high 才通过；围栏/口误 block 的处理', () => {
  const pass = parseQualityAudit('```json\n{"verdict":"pass","summary":"能读","issues":[{"severity":"medium","category":"口语腔","quote":"些许","why":"书面腔","fix":"改成有点"}]}\n```')
  assert.equal(pass.passed, true)
  assert.equal(pass.high, 0)
  assert.equal(pass.medium, 1)

  const block = parseQualityAudit('{"verdict":"block","summary":"有硬伤","issues":[{"severity":"high","category":"主语病句","quote":"打火机凑上去","why":"缺主语","fix":"补主语"}]}')
  assert.equal(block.passed, false)
  assert.equal(block.high, 1)
  assert.equal(block.issues[0].quote, '打火机凑上去')

  const noHigh = parseQualityAudit('{"verdict":"pass","summary":"","issues":[]}')
  assert.equal(noHigh.passed, true)

  // 模型说 block 却没有任何可引用硬伤：不能静默通过，合成一条 high 继续修订
  const ghost = parseQualityAudit('{"verdict":"block","summary":"感觉不好","issues":[]}')
  assert.equal(ghost.passed, false)
  assert.equal(ghost.high, 1)

  assert.throws(() => parseQualityAudit('not json'), /JSON/)
})

test('summarizeQualityGate 保留修订轮次与问题，供审校记录和界面排查', () => {
  const summary = summarizeQualityGate(
    { passed: true, verdict: 'pass', summary: '通过', high: 0, medium: 0, issues: [] },
    [{ round: 1, verdict: 'block', high: 1, issues: [] }, { round: 2, verdict: 'pass', high: 0, issues: [] }],
    1,
  )
  assert.equal(summary.passed, true)
  assert.equal(summary.revisions, 1)
  assert.equal(summary.rounds.length, 2)
})

test('候选生成流程接线：先审校门再角色审校，通过才写候选；不再延迟审核', () => {
  const api = readFileSync(new URL('../lib/server/api.js', import.meta.url), 'utf8')
  const start = api.indexOf('const newchapterDraft = async')
  const end = api.indexOf('const castNamesFromSetup', start)
  const body = api.slice(start, end)
  assert.match(body, /runQualityGate\(llm, route, chapter, cleaned, pack\.text\)/)
  assert.match(body, /auditAndRepairDraft\(project, chapter, quality\.text, worldReady\.meta\)/)
  assert.ok(body.indexOf('runQualityGate(') < body.indexOf('await writeFile(target'))
  assert.ok(body.indexOf('auditAndRepairDraft(') < body.indexOf('await writeFile(target'))
  assert.match(body, /auditDeferred: false/)
  assert.doesNotMatch(body, /auditDeferred: true/)
  assert.match(body, /候选稿审校/)
})

test('改稿/责编审读都读全写作包与完整规则，不再只截 1200 字', () => {
  const api = readFileSync(new URL('../lib/server/api.js', import.meta.url), 'utf8')
  const revStart = api.indexOf('const revisionReferenceFor = async')
  const revEnd = api.indexOf('const revisionCandidateCreate', revStart)
  const revBody = api.slice(revStart, revEnd)
  assert.match(revBody, /packFor\(project, chapter\)/)
  assert.match(revBody, /parts\.world = /)
  assert.match(revBody, /listMemorySummaries\(2\)/)
  assert.match(api, /const reference = await revisionReferenceFor\(project, before\.chapter\)/)

  const editorStart = api.indexOf('// 责编审读不能只看两句写作口号')
  const editorEnd = api.indexOf('const context = contextParts.join', editorStart)
  const editorBody = api.slice(editorStart, editorEnd)
  assert.match(editorBody, /DRAFT_QUALITY_CARD/)
  assert.match(editorBody, /packFor\(project, chapter\)/)
  assert.match(editorBody, /clip\(rulesText, 9000\)/)

  const revision = readFileSync(new URL('../lib/core/revision.js', import.meta.url), 'utf8')
  assert.match(revision, /pack: 30000/)
  assert.match(revision, /rules: 9000/)
  assert.match(revision, /buildRevisionReferenceBlock\(\{ pack, world/)
})
