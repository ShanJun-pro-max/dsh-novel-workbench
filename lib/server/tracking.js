/**
 * 自动追踪（随正文更新的资料）的提示词、解析与 Markdown 写回。
 *
 * 只负责两件纯事：
 * - 把本章正文/总结和现有资料拼成一次模型请求；
 * - 解析模型给出的 JSON，并把状态表 / 道具表 / 时间线增量写回 Markdown。
 *
 * 文件读写、备份、模型调用在 api.js 里做。这样这些函数可以单独测，
 * 不会把「模型输出格式不对」变成整个工作台的硬错误。
 */

const TICK = String.fromCharCode(96)
const FENCE = TICK + TICK + TICK

export const STATE_HEADER = ['角色', '位置', '身体', '情绪', '目标', '已知信息']
export const PROPS_HEADER = ['名称', '类型', '首次出现', '状态/位置', '用途/回收计划']

export const TRACKING_SYSTEM = [
  '你是中文网文作者的资料管理员。正文刚更新完一章，请只根据正文和本章剧情总结，更新随剧情变化的资料。',
  '',
  '只输出一个 JSON 对象，不要代码围栏、不要解释、不要注释。结构固定：',
  '{',
  '  "characters": [',
  '    {',
  '      "name": "角色名",',
  '      "isNew": false,',
  '      "state": {"位置": "", "身体": "", "情绪": "", "目标": "", "已知信息": ""},',
  '      "card": {"状态": "", "目标": "", "人物关系": {"角色名": "关系"}}',
  '    }',
  '  ],',
  '  "props": [',
  '    {"名称": "", "类型": "道具/伏笔", "首次出现": "第N章", "状态/位置": "", "用途/回收计划": ""}',
  '  ],',
  '  "timeline": [',
  '    {"time": "", "event": "", "thread": "主线", "characters": ["角色名"]}',
  '  ]',
  '}',
  '',
  '规则：',
  '1. 只处理本章正文里实际出场或明确提到的角色、道具和事件，不要凭空补。',
  '2. characters 只写本章出现且状态有变化或首次登场的角色；每个角色给出本章结束时的完整 state（位置/身体/情绪/目标/已知信息）。没有变化的角色不要输出。',
  '3. 新角色 isNew=true，并在 card 里写一张完整人物卡：姓名、定位（主角/配角/反派）、性别、年龄、种族、职业、性格、身份、目标、核心恐惧、人物关系、背景、状态、备注。正文没写的字段留空字符串，不要编。只出现一个称呼、没有戏份的路人不建卡。',
  '4. 已有角色 isNew=false；card 只写发生变化或新增的字段，不要重写整张卡。可更新：状态、目标、身份、职业、年龄、人物关系、备注。性别、种族、性格、背景、核心恐惧等稳定设定不要改。人物关系只写新增或变化的关系，键用已有角色名。',
  '5. 不要给已有角色重复建卡；遇到别名归到已有姓名。',
  '6. state 是第N章结束时的状态；已知信息只写该角色自己知道的事，不写上帝视角。',
  '7. props 只写本章新出现的道具/伏笔，或状态/位置/回收情况发生变化的已有道具；已有道具的「名称」要和现有表一致；首次出现填「第N章」。',
  '8. timeline 按时间顺序写本章发生的事件；正文给出明确时间就填 time，没给就留空；只写本章，不重复以前章节。每项都要有 thread 和 characters。thread 只能是「主线」或「支线：名称」（例如「支线：王利画稿」）：直接推动主角当前主冲突的事件写主线；配角自己长期推进、后期会汇回主线的独立线写支线，名称要稳定，同一支线全章同名。characters 填该事件涉及的角色姓名，优先用已有姓名。',
  '9. 大纲、写作规则、世界观、核心设定、世界涌现、写作口径不是这里更新的对象。',
  '10. 数组可以为空，但 JSON 必须严格合法。',
].join('\n')

const clipText = (value, max) => {
  const text = String(value === undefined || value === null ? '' : value)
  if (max === undefined || max <= 0 || text.length <= max) return text
  return text.slice(0, max) + '\n（后略）'
}

/**
 * 拼一次自动追踪的用户消息。
 * @param {object} input
 * @param {number} input.chapter
 * @param {string} input.text 正文
 * @param {string} input.summary 本章总结
 * @param {string} input.stateText 现有角色状态表
 * @param {string} input.propsText 现有道具与伏笔表
 * @param {string} input.timelineText 现有时间线
 * @param {string[]} input.existingNames 已有角色名
 * @param {object[]} input.cards 本章相关角色卡
 */
export function buildTrackingInput(input) {
  const chapter = Number(input.chapter) || 0
  return [
    '【第' + String(chapter) + '章正文】',
    clipText(input.text, 20000),
    '',
    '【第' + String(chapter) + '章剧情总结】',
    clipText(input.summary, 12000) || '（暂无）',
    '',
    '【已有角色姓名】',
    (Array.isArray(input.existingNames) ? input.existingNames : []).join('、') || '（还没有角色卡）',
    '',
    '【本章相关角色卡（参考用）】',
    clipText(JSON.stringify(Array.isArray(input.cards) ? input.cards : [], null, 1), 16000) || '[]',
    '',
    '【当前角色状态表】',
    clipText(input.stateText, 12000) || '（空）',
    '',
    '【当前道具与伏笔表】',
    clipText(input.propsText, 12000) || '（空）',
    '',
    '【当前时间线】',
    clipText(input.timelineText, 12000) || '（空）',
  ].join('\n')
}

function stripFence(raw) {
  let text = String(raw === undefined || raw === null ? '' : raw).trim()
  if (text.startsWith(FENCE)) {
    const i = text.indexOf('\n')
    text = i === -1 ? '' : text.slice(i + 1)
  }
  const j = text.lastIndexOf(FENCE)
  if (j !== -1 && text.slice(j + FENCE.length).trim() === '') text = text.slice(0, j)
  return text.trim()
}

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const strOf = (value) => {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 解析模型 JSON。失败就抛错，交给上层把原始输出留档。 */
export function parseTrackingOutput(raw) {
  const text = stripFence(raw)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) throw new Error('模型没有输出 JSON 对象')
  let parsed
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (e) {
    throw new Error('模型输出的 JSON 解析失败：' + String(e.message || e))
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型输出的不是 JSON 对象')

  const rawChars = Array.isArray(parsed.characters) ? parsed.characters : Array.isArray(parsed['角色']) ? parsed['角色'] : []
  const characters = []
  for (const item of rawChars) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const name = strOf(item.name ?? item['姓名'] ?? item['角色'])
    if (name === '') continue
    const state = item.state !== null && typeof item.state === 'object' && !Array.isArray(item.state)
      ? item.state
      : item['状态'] !== null && typeof item['状态'] === 'object' && !Array.isArray(item['状态'])
        ? item['状态']
        : {}
    const card = item.card !== null && typeof item.card === 'object' && !Array.isArray(item.card)
      ? item.card
      : item['人物卡'] !== null && typeof item['人物卡'] === 'object' && !Array.isArray(item['人物卡'])
        ? item['人物卡']
        : {}
    characters.push({
      name,
      isNew: item.isNew === true || item.new === true || item['新角色'] === true,
      state,
      card,
    })
  }

  const rawProps = Array.isArray(parsed.props) ? parsed.props : Array.isArray(parsed['道具']) ? parsed['道具'] : []
  const props = rawProps.filter((x) => x !== null && typeof x === 'object' && !Array.isArray(x))

  const rawTimeline = Array.isArray(parsed.timeline) ? parsed.timeline : Array.isArray(parsed['时间线']) ? parsed['时间线'] : []
  const timeline = rawTimeline
    .map((x) => {
      if (typeof x === 'string') return { time: '', event: x.trim(), thread: '主线', characters: [] }
      if (x === null || typeof x !== 'object' || Array.isArray(x)) return null
      const thread = normalizeTimelineThread(strOf(x.thread ?? x['线'] ?? x['支线'] ?? x['主线']))
      const rawChars = x.characters ?? x['角色'] ?? x['人物']
      const characters = Array.isArray(rawChars)
        ? rawChars.map((c) => strOf(c)).filter((c) => c !== '')
        : typeof rawChars === 'string'
          ? rawChars.split(/[、,，/|]/u).map((c) => c.trim()).filter((c) => c !== '')
          : []
      return {
        time: strOf(x.time ?? x['时间']),
        event: strOf(x.event ?? x['事件'] ?? x['内容']),
        thread,
        characters: [...new Set(characters)],
      }
    })
    .filter((x) => x !== null && x.event !== '')

  return { characters, props, timeline }
}

function splitRow(line) {
  let s = String(line).trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  return s.split('|').map((c) => c.trim())
}

const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/u.test(String(line))
const isTableLine = (line) => /^\s*\|/.test(String(line))
const cellText = (value) => String(value === undefined || value === null ? '' : value).replace(/\r?\n/gu, ' ').replace(/\|/gu, '／').trim()
const rowLine = (cells) => '| ' + cells.map(cellText).join(' | ') + ' |'

function findTable(lines, kind) {
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!isTableLine(lines[i]) || !isSep(lines[i + 1])) continue
    const header = splitRow(lines[i])
    const keyPattern = kind === 'state' ? /^(角色|人物|姓名)$/u : /^(名称|物品|道具|道具名)$/u
    const keyIndex = header.findIndex((h) => keyPattern.test(h))
    if (keyIndex === -1) continue
    if (kind === 'state' && !header.some((h) => /位置|身体|情绪|目标|已知信息/u.test(h))) continue
    if (kind === 'props' && !header.some((h) => /类型|首次出现|状态|用途|回收/u.test(h))) continue
    let end = i + 2
    while (end < lines.length && isTableLine(lines[end])) end += 1
    return { start: i, header, keyIndex, end }
  }
  return null
}

function upsertTable(text, kind, updates, options) {
  const opts = options || {}
  const rows = Array.isArray(updates) ? updates : []
  if (rows.length === 0) return text
  const header = kind === 'state' ? STATE_HEADER : PROPS_HEADER
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/gu, '\n').split('\n')
  let table = findTable(lines, kind)
  if (table === null) {
    if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(rowLine(header), '| ' + header.map(() => '---').join(' | ') + ' |')
    table = { start: lines.length - 2, header, keyIndex: 0, end: lines.length }
  }
  const { header: cols, keyIndex, start, end } = table
  const rowMap = new Map()
  const order = []
  for (let i = start + 2; i < end; i += 1) {
    const cells = splitRow(lines[i])
    while (cells.length < cols.length) cells.push('')
    const key = cellText(cells[keyIndex])
    if (key === '') continue
    rowMap.set(key, cells)
    order.push(key)
  }
  const nameOf = (u) => cellText(u['角色'] ?? u['名称'] ?? u['姓名'] ?? u['name'] ?? u['人物'] ?? u['道具'])
  for (const update of rows) {
    if (update === null || typeof update !== 'object' || Array.isArray(update)) continue
    const key = nameOf(update)
    if (key === '') continue
    let cells = rowMap.get(key)
    const isNewRow = cells === undefined
    if (isNewRow) {
      cells = cols.map(() => '')
      cells[keyIndex] = key
      rowMap.set(key, cells)
      order.push(key)
    }
    cells[keyIndex] = key
    for (let c = 0; c < cols.length; c += 1) {
      if (c === keyIndex) continue
      const h = cols[c]
      if (!hasOwn(update, h)) {
        if (kind === 'props' && h === '首次出现' && isNewRow) cells[c] = '第' + String(opts.chapter ?? '') + '章'
        continue
      }
      const v = cellText(update[h])
      if (kind === 'props' && h === '首次出现' && !isNewRow && cellText(cells[c]) !== '') continue
      if (kind === 'props' && h === '首次出现' && v === '' && isNewRow) {
        cells[c] = '第' + String(opts.chapter ?? '') + '章'
        continue
      }
      cells[c] = v
    }
  }
  const body = order.map((key) => rowLine(rowMap.get(key)))
  lines.splice(start, end - start, rowLine(cols), '| ' + cols.map(() => '---').join(' | ') + ' |', ...body)
  return lines.join('\n')
}

/** 更新角色状态表；按角色名合并，保留其他角色和未被模型改动的列。 */
export function upsertStateTable(text, rows) {
  return upsertTable(text, 'state', rows)
}

/** 更新道具与伏笔表；已有行按名称更新，新行补「首次出现」。 */
export function upsertPropsTable(text, rows, chapter) {
  return upsertTable(text, 'props', rows, { chapter })
}

/** 更新本章在时间线里的那一节；没有就追加在末尾。 */
export function upsertTimeline(text, chapter, events) {
  const items = (Array.isArray(events) ? events : [])
    .map((x) => {
      const time = cellText(x && x.time)
      const event = cellText(x && x.event)
      if (event === '') return ''
      const thread = normalizeTimelineThread(x && (x.thread ?? x.line ?? x['线'] ?? x['线名']))
      const chars = []
      const rawChars = x && (x.characters ?? x['角色'] ?? x['人物'])
      if (Array.isArray(rawChars)) {
        for (const c of rawChars) {
          const name = cellText(c)
          if (name !== '' && !chars.includes(name)) chars.push(name)
        }
      } else if (typeof rawChars === 'string') {
        for (const c of rawChars.split(/[、,，/|]/u)) {
          const name = cellText(c)
          if (name !== '' && !chars.includes(name)) chars.push(name)
        }
      }
      const tags = []
      if (thread !== '主线') tags.push('[' + thread + ']')
      if (chars.length > 0) tags.push('[角色：' + chars.join('、') + ']')
      return '- ' + (tags.length > 0 ? tags.join('') + ' ' : '') + (time === '' ? event : time + '：' + event)
    })
    .filter((x) => x !== '')
  if (items.length === 0) return text
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/gu, '\n').split('\n')
  const section = ['## 第' + String(chapter) + '章', '', ...items]
  const re = new RegExp('^##\\s*第\\s*' + String(chapter) + '\\s*章(?:\\s|$)', 'u')
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (re.test(lines[i].trim())) {
      start = i
      break
    }
  }
  if (start !== -1) {
    let end = start + 1
    while (end < lines.length && !/^##\s/u.test(lines[end].trim())) end += 1
    lines.splice(start, end - start, ...section)
    return lines.join('\n')
  }
  let base = lines.join('\n').replace(/\s+$/u, '')
  base = base === '' ? '' : base + '\n\n'
  return base + section.join('\n') + '\n'
}

/** 主线/支线名规范化：主线保持「主线」，支线统一成「支线·名称」。 */
export function normalizeTimelineThread(raw) {
  const s = cellText(raw).replace(/\*\*/gu, '').replace(/^[\s\-—–]+/u, '').trim()
  if (s === '' || /^主线$/u.test(s)) return '主线'
  const branch = s.replace(/^(支线|分支|副线)\s*[:：·\-—]?\s*/u, '').trim()
  if (branch === '') return '支线'
  return branch === '主线' ? '主线' : '支线·' + branch
}

/** 解析「角色状态」表格成结构化行；文件里没有表就返回空数组。 */
export function parseStateMarkdown(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/gu, '\n').split('\n')
  const table = findTable(lines, 'state')
  if (table === null) return []
  const rows = []
  for (let i = table.start + 2; i < table.end; i += 1) {
    const cells = splitRow(lines[i]).map((c) => c.replace(/\*\*/gu, '').trim())
    while (cells.length < table.header.length) cells.push('')
    const name = cellText(cells[table.keyIndex])
    if (name === '') continue
    const row = {}
    for (let c = 0; c < table.header.length; c += 1) {
      const key = table.header[c] === '' ? '列' + String(c + 1) : table.header[c]
      row[key] = cells[c] === undefined ? '' : cells[c]
    }
    rows.push(row)
  }
  return rows
}

/**
 * 解析时间线 Markdown：
 *   ## 第1章 标题
 *   - [支线·王利画稿][角色：王利] 夜里：事件
 * 无标签的旧记录一律按「主线」处理。返回事件、线名、章节元数据。
 */
export function parseTimelineMarkdown(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/gu, '\n').split('\n')
  const events = []
  const chapterTitles = new Map()
  let chapter = null
  let title = ''
  for (const raw of lines) {
    const line = raw.trim()
    const heading = /^##\s*第\s*(\d+)\s*章(?:\s*[：:·\-—]?\s*(.*))?$/u.exec(line)
    if (heading !== null) {
      chapter = Number(heading[1])
      title = String(heading[2] === undefined ? '' : heading[2]).replace(/\*\*/gu, '').trim()
      if (title !== '' && !chapterTitles.has(chapter)) chapterTitles.set(chapter, title)
      continue
    }
    if (chapter === null || !/^[-*•]\s+/u.test(line)) continue
    let body = line.replace(/^[-*•]\s+/u, '').trim()
    let thread = '主线'
    let chars = []
    for (;;) {
      const free = /^\[([^\]]+)\]\s*/u.exec(body)
      if (free === null) break
      const tag = free[1].trim()
      body = body.slice(free[0].length)
      if (/^(角色|人物|相关角色)\s*[:：]?/u.test(tag)) {
        chars = tag.replace(/^(角色|人物|相关角色)\s*[:：]?\s*/u, '').split(/[、,，/|]/u).map((x) => x.trim()).filter((x) => x !== '')
      } else if (/^(主线|支线|分支|副线)/u.test(tag)) {
        thread = normalizeTimelineThread(tag)
      }
    }
    body = body.replace(/\*\*/gu, '').trim()
    if (body === '') continue
    let time = ''
    let event = body
    const colon = body.search(/[：:]/u)
    if (colon > 0 && colon <= 24) {
      const left = body.slice(0, colon).trim()
      if (!/[。！？!?]/u.test(left)) {
        time = left
        event = body.slice(colon + 1).trim()
      }
    }
    if (event === '') continue
    events.push({
      id: 'e' + String(events.length + 1),
      chapter,
      title,
      time,
      event,
      thread,
      characters: chars,
    })
  }
  const seen = new Set(['主线'])
  const threads = ['主线']
  for (const e of events) {
    if (!seen.has(e.thread)) {
      seen.add(e.thread)
      threads.push(e.thread)
    }
  }
  const chapters = []
  for (const e of events) {
    if (!chapters.some((c) => c.chapter === e.chapter)) chapters.push({ chapter: e.chapter, title: e.title })
  }
  return { events, threads, chapters }
}
