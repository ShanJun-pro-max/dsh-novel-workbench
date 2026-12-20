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
    '',
    '硬规则：',
    '1. 只输出修改后的完整正文。不要解释、不要列改动清单、不要加“以下是修改后的正文”之类开场白，也不要用代码块包裹。',
    '2. 保持原正文的第一行标题原样（除非作者明确要求改标题）。',
    '3. 不要擅自改剧情事实、人物关系、设定、时间线；作者没要求改的地方尽量保持原样。',
    '4. 保持原有段落格式（段落之间空一行；如果原文不是，就跟随原文的排版习惯）。',
    '5. 不要新增作者没有要求的新角色、新设定或结局。',
    '6. 字数按作者要求控制；作者没要求扩写时，不要无故大幅增加篇幅。',
  ].join('\n')
}

export function buildRevisionUserPrompt({ chapter, title, text, instruction }) {
  const chapterLabel = title === '' ? '第' + String(chapter) + '章' : '第' + String(chapter) + '章 ' + String(title)
  return [
    '【本章】' + chapterLabel,
    '【作者修改要求】',
    String(instruction === undefined || instruction === null ? '' : instruction).trim(),
    '',
    '【当前正文（请在此基础上修改）】',
    String(text === undefined || text === null ? '' : text),
    '',
    '请输出修改后的完整正文（从标题那一行开始，不要省略任何一段，不要输出解释）。',
  ].join('\n')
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
