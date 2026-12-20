/**
 * 世界涌现 · 角色一致性硬校验（纯逻辑）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ROLE_AUDIT_SYSTEM,
  buildRoleAuditInput,
  parseRoleAudit,
  ROLE_REPAIR_SYSTEM,
  buildRoleRepairInput,
  quoteInDraft,
  summarizeWorldAudit,
} from '../lib/core/world-audit.js'

const DRAFT = '第1章 夜路\n\n林见秋撑着伞走过石桥。\n\n陆沉笑着说：“别怕，我带你飞上屋顶。”\n'
const CARD = '姓名：陆沉\n性别：男\n身份：普通人\n底线：不会撒谎\n说话方式：短句，不轻浮'

test('角色审核提示词：单角色硬设定/信息边界，要求 JSON + 原文证据；修订提示词只修违规', () => {
  assert.match(ROLE_AUDIT_SYSTEM, /只负责一个角色/)
  assert.match(ROLE_AUDIT_SYSTEM, /不能 OOC|OOC/)
  assert.match(ROLE_AUDIT_SYSTEM, /信息边界/)
  assert.match(ROLE_AUDIT_SYSTEM, /passed = 没有任何 high/)
  assert.match(ROLE_AUDIT_SYSTEM, /"quote"/)
  const input = buildRoleAuditInput({ name: '陆沉', card: CARD, draft: DRAFT })
  assert.match(input, /只审核这个角色】陆沉/)
  assert.match(input, /陆沉笑着说/)
  assert.match(input, /普通人/)
  assert.match(ROLE_REPAIR_SYSTEM, /只修正列出的 OOC/)
  const rep = buildRoleRepairInput({ draft: DRAFT, audits: [{ name: '陆沉', violations: [{ severity: 'high', rule: '能力越级', quote: '我带你飞上屋顶', why: '普通人不会飞' }, { severity: 'low', rule: '风格', quote: 'x', why: 'y' }] }] })
  assert.match(rep, /能力越级/)
  assert.match(rep, /我带你飞上屋顶/)
  assert.doesNotMatch(rep, /\[low\]/)
})

test('parseRoleAudit：high 违规不通过、引文核对；无 high 通过；坏 JSON 按未通过处理不静默放行', () => {
  const rawHigh = JSON.stringify({
    name: '陆沉',
    passed: true, // 模型说通过也不算：有 high 就必须不通过
    violations: [
      { severity: 'high', rule: '能力越级', quote: '我带你飞上屋顶', why: '人物卡是普通人' },
      { severity: 'medium', rule: '语气偏轻浮', quote: '不是原文', why: '卡里写不轻浮' },
    ],
    notes: '人物出场清楚',
  })
  const h = parseRoleAudit(rawHigh, { name: '陆沉', draft: DRAFT })
  assert.equal(h.passed, false)
  assert.equal(h.high, 1)
  assert.equal(h.medium, 1)
  assert.equal(h.violations[0].severity, 'high')
  assert.equal(h.violations[0].quoteVerified, true)
  assert.equal(h.violations[1].quoteVerified, false)

  const ok = parseRoleAudit('```json\n{"name":"陆沉","passed":true,"violations":[],"notes":"好"}\n```', { name: '陆沉', draft: DRAFT })
  assert.equal(ok.passed, true)
  assert.equal(ok.parseOk, true)
  assert.equal(ok.high, 0)

  const bad = parseRoleAudit('我觉得还行，没有 JSON。', { name: '陆沉', draft: DRAFT })
  assert.equal(bad.parseOk, false)
  assert.equal(bad.passed, false)
  assert.equal(bad.high, 1)
  assert.match(bad.violations[0].rule, /审核输出格式错误/)

  assert.equal(quoteInDraft(DRAFT, '“别怕，我带你飞上屋顶。”'), true)
  assert.equal(quoteInDraft(DRAFT, '林见秋 撑着伞'), true)
  assert.equal(quoteInDraft(DRAFT, '我带你飞上月球'), false)
})

test('summarizeWorldAudit：给候选列表/记录用的摘要', () => {
  const s = summarizeWorldAudit({ passed: false, high: 1, medium: 2, low: 0, repaired: true, roles: [{ name: '陆沉', passed: false }, { name: '林见秋', passed: true }] })
  assert.deepEqual(s, { passed: false, high: 1, medium: 2, low: 0, repaired: true, roles: 2, failedRoles: ['陆沉'] })
  assert.equal(summarizeWorldAudit(null), null)
})
