/**
 * 修稿 · 纯逻辑：版本标签、AI 改稿提示词、输出清洗。
 *
 * 存储与版本节点在 server/revision.js；这里不碰文件、不碰模型服务，
 * 方便以后单测和复用。
 */

export const REVISION_KINDS = {
  initial: '初始稿',
  manual: '人工保存',
  ai: 'AI 改稿',
  restore: '还原',
  merge: '合稿定稿',
  external: '外部修改',
}

export function revisionKindLabel(kind) {
  const key = String(kind === undefined || kind === null ? '' : kind)
  return REVISION_KINDS[key] || '版本'
}

/**
 * 修稿只做“按作者要求改正文”，不负责续写或开新章。
 * 要求里带上下文、输出必须是完整可替换正文。
 */
export function revisionSystemPrompt() {
  return [
  '你是资深中文网络小说的修稿编辑。作者会给你【修改要求】和【当前正文】。',
  '请严格按作者要求修改当前正文，修改后的正文必须能整章直接替换原正文。',
  '修稿先保证读者能读懂：动作有明确主语、人物反应符合正常生活逻辑；对白和旁白用口语大白话，删书面腔、炫技比喻和绕弯长句。不要只替换华丽词。',
    '',
    '硬规则：',
    '1. 只输出修改后的完整正文。不要解释、不要列改动清单、不要加“以下是修改后的正文”之类开场白，也不要用代码块包裹。',
    '2. 保持原正文的第一行标题原样（除非作者明确要求改标题）。',
    '3. 不要擅自改剧情事实、人物关系、设定、时间线；作者没要求改的地方尽量保持原样。',
    '4. 保持原有段落格式（段落之间空一行；如果原文不是，就跟随原文的排版习惯）。',
    '5. 不要新增作者没有要求的新角色、新设定或结局。',
    '6. 字数按作者要求控制；作者没要求扩写时，不要无故大幅增加篇幅。',
    '7. 如果附了【改稿参考】，只用它来决定怎么写（措辞、节奏、视角、详略）。优先级：【作者修改要求】> 本书写作规则/写作口径 > 偏好档案与其他学到的规律。任何参考都不能让你擅自改掉剧情事实、人物关系、设定或时间线（作者明确要求改的除外）。',
  ].join('\n')
}

const REVISION_REF_LIMITS = {
  pack: 30000,
  world: 8000,
  profile: 2600,
  rules: 9000,
  caliber: 4000,
  learnRef: 2000,
  memoryEach: 1000,
  memoryCount: 2,
  }

const revisionRefText = (value) => String(value === undefined || value === null ? '' : value).trim()

/**
  * 组装 AI 改稿参考：全书写作包（设定、前情、时间线、角色状态、大纲、人物卡、当前追踪）、
  * 写作规则与口径、世界涌现、对标写法、总数据库最新学习总结。改稿必须读全事实，不能只带一句风格口号。
 * 缺哪份就少给哪份，不抛错；全部都没有时返回空串，改稿退回只按作者要求改。
 * 只提供结论，不把任何成品书原文塞进改稿提示词。
 */
  export function buildRevisionReferenceBlock({ pack, world, profile, rules, caliber, learnRef, memorySummaries } = {}) {
  const blocks = []
  const add = (title, value, max) => {
    const text = revisionRefText(value)
    if (text === '') return
    const clipped = text.length <= max ? text : text.slice(0, max) + '\n…（已截断）'
    blocks.push('### ' + title + '\n' + clipped)
  }
  add('本书写作包（全部设定 / 前情 / 大纲 / 人物卡 / 时间线 / 角色状态 / 当前追踪）', pack, REVISION_REF_LIMITS.pack)
  add('本书写作规则（全文；口语大白话、生活逻辑优先）', rules, REVISION_REF_LIMITS.rules)
  add('本书世界涌现（写稿总纲）', world, REVISION_REF_LIMITS.world)
  add('本书写作口径（作者拍板）', caliber, REVISION_REF_LIMITS.caliber)
  add('本书偏好档案（作者长期偏好）', profile, REVISION_REF_LIMITS.profile)
  add('成品书库 · 对标写法（从分析/拆书里学到的规律）', learnRef, REVISION_REF_LIMITS.learnRef)
  const list = Array.isArray(memorySummaries) ? memorySummaries.slice(0, REVISION_REF_LIMITS.memoryCount) : []
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    const value = item !== null && typeof item === 'object' ? item.text : item
    const title = item !== null && typeof item === 'object' && item.title ? '（' + String(item.title) + '）' : ''
    add('总数据库 · 学习总结' + title, value, REVISION_REF_LIMITS.memoryEach)
  }
  if (blocks.length === 0) return ''
  return [
    '下面是从资料里提炼出的「怎么写」的参考，不是新的剧情指令。',
    '优先级：作者本次修改要求 > 本书写作规则/写作口径 > 偏好档案与其他学到的规律；参考之间冲突时，以更贴近本书的为准。任何参考都不能改变本书已发生的剧情事实、人物关系、设定或时间线。',
    '',
    ...blocks,
  ].join('\n')
}

export function buildRevisionUserPrompt({ chapter, title, text, instruction, reference }) {
  const chapterLabel = title === '' ? '第' + String(chapter) + '章' : '第' + String(chapter) + '章 ' + String(title)
  const ref = revisionRefText(reference)
  const parts = [
    '【本章】' + chapterLabel,
    '【作者修改要求】',
    String(instruction === undefined || instruction === null ? '' : instruction).trim(),
  ]
  if (ref !== '') parts.push('', '【改稿参考（只用来决定怎么写；不得压过作者要求，也不得改变剧情事实）】', ref)
  parts.push(
    '',
    '【当前正文（请在此基础上修改）】',
    String(text === undefined || text === null ? '' : text),
    '',
    '请输出修改后的完整正文（从标题那一行开始，不要省略任何一段，不要输出解释）。',
  )
  return parts.join('\n')
}

/**
 * 清洗模型输出，并守住“第一行标题不被模型改掉”这条底线。
 *
 * @param {string} raw 模型原始输出
 * @param {string} baseText 送进模型的当前正文
 * @returns {string}
 */
export function cleanRevisionOutput(raw, baseText) {
  let text = String(raw === undefined || raw === null ? '' : raw)
    .replace(/\r\n?/gu, '\n')
    .trim()

  // 丢掉开头的寒暄 / 说明行（只丢短行，避免误删正文），然后剥掉包住整段回答的代码围栏。
  // 顺序可能颠倒（说明 → 围栏 → 正文），所以重复到稳定为止。
  let lines = text.split('\n')
  for (let round = 0; round < 4; round += 1) {
    const before = text
    while (lines.length > 1) {
      const first = lines[0].trim()
      if (first === '') {
        lines.shift()
        continue
      }
      if (/^(好的|以下是|下面是|这是|已按|根据|修改后的|改后的)[^。！？]{0,60}[：:]?$/u.test(first) && first.length <= 80) {
        lines.shift()
        continue
      }
      if (/^```/u.test(first)) {
        lines.shift()
        while (lines.length > 0 && !/^```\s*$/u.test(lines[lines.length - 1])) lines.pop()
        if (lines.length > 0) lines.pop()
        continue
      }
      break
    }
    text = lines.join('\n').trim()
    if (text === before) break
    lines = text.split('\n')
  }

  // 第一行标题：以当前正文的第一行（非空）为准
  const baseLines = String(baseText === undefined || baseText === null ? '' : baseText)
    .replace(/\r\n?/gu, '\n')
    .trim()
    .split('\n')
  const baseHead = (baseLines.find((l) => l.trim() !== '') || '').trim()

  if (baseHead !== '' && text !== '') {
    lines = text.split('\n')
    const candHead = (lines.find((l) => l.trim() !== '') || '').trim()
    if (candHead !== baseHead) {
      const bareBase = baseHead.replace(/^#+\s*/u, '').trim()
      const isHeading =
        /^#{1,6}\s+/u.test(candHead) ||
        /^第\s*[0-9０-９一二三四五六七八九十百千零〇两]+\s*[章回节]/u.test(candHead) ||
        (bareBase !== '' && (candHead.includes(bareBase) || bareBase.includes(candHead)))
      if (isHeading) {
        // 只替换第一条非空行；前面的空行保持不动
        const idx = lines.findIndex((l) => l.trim() !== '')
        if (idx >= 0) lines[idx] = baseHead
        text = lines.join('\n')
      } else {
        // 模型直接开始写正文、没写标题：补回原第一行标题
        text = baseHead + '\n\n' + text
      }
    }
  }

  // 去掉末尾多余空行，规整三个以上连续换行为两个（只整理空行，不动字句）
  return text.replace(/\n{3,}/gu, '\n\n').trim()
}

/** 模型输出是否与底稿实质相同（忽略首尾空白）。 */
export function isSameRevision(a, b) {
  const norm = (x) => String(x === undefined || x === null ? '' : x).replace(/\r\n?/gu, '\n').trim()
  return norm(a) === norm(b)
}
