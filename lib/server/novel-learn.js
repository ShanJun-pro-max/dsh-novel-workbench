/**
 * 整本小说提炼：两阶段。
 *
 * 为什么两阶段：一本书 20 万字塞给模型，它只会记住开头和结尾。
 * 所以先粗扫（每块只给首尾几百字）让模型自己判断哪块值得精读，
 * 再只对重要的块喂全文。这样「给的内容多」和「每个字真被读到」能同时成立。
 */

/** 粗扫：一次扫一批块，让模型挑出值得精读的 */
export const SCAN_SYSTEM = `你在通读一部小说的章节/片段摘要，非常严格地挑出少数值得精读的片段。

每一段会给你：序号、小标题、开头约 600 字 + 结尾约 400 字（共约 1000 字，约半章；短块给全文）。
你要从这约 1000 字里判断：这一段有没有值得「拆开精读」的重点写法。

**默认跳过。** 只有同时满足下面两条才 keep：
1. 这一段里有「别的段落身上学不到的写法」；
2. 看得出具体的手法，不是笼统的「写得好」。

值得精读的典型：
- 情绪的爆发点，且写法特别
- 关键冲突的处理方式有明显技巧
- 有独特句式/节奏/视角安排的段落

一律跳过：
- 流水账：赶路、吃饭、睡觉、家务、寒暄、闲聊、买东西、重复的日常流程
- 过渡、总结前情、设定说明、纯粹推进剧情的过场
- 重复套路（同样的打脸 / 装逼 / 误会流程出现第二次就不算新东西）
- 和别处写法雷同的段落（同样的手法出现第二次就不算新东西）
- 只在推进剧情、没有写法亮点的段落
- 景物铺陈、设定说明

输出 JSON 数组，每个元素：
{"i": 序号, "keep": true/false, "why": "一句话说清这段的具体手法（keep 为 false 时写为什么跳过，例如：流水账）", "key": "keep 为 true 时：这段里最值得精读的具体看点/位置（≤40字）；false 留空"}

规则：
1. 只输出 JSON，不要解释，不要代码围栏。
2. 你不需要回答所有序号，只回答你判断过的。
3. **最多挑出 20%**。挑不够也没关系，宁可少不可多。
4. why 必须具体到能照着写：「打斗用短句连打，一句一个动作」比「写得好」有用；「情绪爆发靠物件」比「情绪写得好」有用。
5. 如果你觉得某段和前面已 keep 的段落在写法上重复，判 false，why 写「与第 N 块手法重复」。
6. 只拆值得学的重点；流水账、过场、凑数日常一律 false，并在 why 里写明「流水账/过场」。

这次给你的是第 X 块到第 Y 块。`

export const SCAN_SYSTEM_TAIL = '这次给你的是第 {from} 块到第 {to} 块，全书共 {total} 块。'

/** 前三章开篇拆解：专门拆「怎么开篇」，不是普通书评 */
export const OPENING_SYSTEM = `你是中文网文的拆书编辑。这次只做一件事：拆解这部小说的开篇（前三章 / 前三个片段）到底是怎么开的。

输出 Markdown，不要开场白，不要代码围栏：

## 开篇总览
- 2—3 条：第一段用什么切入、第一印象、开篇钩子怎么下

## 第1章：章节标题（照抄原题）
### 怎么开篇
- 2—4 条：开头第一段/第一屏用了什么动作、画面、信息或冲突切入；读者先看到谁、先关心什么
### 钩子与信息投放
- 2—4 条：抛了什么悬念/问题，信息给到哪一步、藏了什么，章末用什么钩子

## 第2章：章节标题
（同样分「怎么开篇」「钩子与信息投放」，重点写它如何接住上一章、如何升级或换挡）

## 第3章：章节标题
（同样分「怎么开篇」「钩子与信息投放」，重点写前三章形成的阅读预期与承诺）

## 前三章的可复用开篇手法
- 5—8 条：能直接拿去写新书开篇的做法，每条说清「什么场景 → 怎么写」，不要空话

## 开篇避坑
- 2—4 条：材料里出现过的、不值得照抄的做法

规则：
1. 逐章拆解必须指出该章第一段/开头第一屏具体用了什么；不能只复述剧情梗概。
2. 只依据原文，材料没写到的不要编。
3. 每一条都要具体到动作、信息顺序、句子/段落节奏，不要「生动有趣」「引人入胜」这种空话。
4. 如果材料不足三章，就按实际有的章节写，并写一句「材料只有 N 块」。
5. 最后一节提炼的是「开篇怎么写」，不是剧情预测。`

/** 拼开篇拆解输入：把前三个块（通常是前三章）完整给出，超长才截断 */
export const buildOpeningInput = (chunks, capPer = 6000) => {
  const list = (Array.isArray(chunks) ? chunks : []).slice(0, 3)
  if (list.length === 0) return ''
  const total = String(list.length)
  const parts = list.map(
    (c, i) =>
      '【第' + String(i + 1) + '块｜' + String(c.title || '未命名') + '｜' + String(c.chars === undefined ? String(c.text || '').length : c.chars) + ' 字】\n' +
      (String(c.text || '').length > capPer ? String(c.text).slice(0, capPer) + '\n…（本块后略）' : String(c.text || '')),
  )
  return '这部小说的开篇材料共 ' + total + ' 块（通常是前三章）。\n\n' + parts.join('\n\n---\n\n')
}

/** 精读：对单个重要块做深度提炼 */
export const DIGEST_SYSTEM = `你在精读一部小说的一段正文，任务是从中提炼「可复用的写作手法」。

只输出这个结构（纯文本，不要 markdown 标题，不要寒暄）：

STYLE: 这一段在句子/段落/节奏上的特点（一两句，要具体到能照做）
STRENGTH: 这一段好在哪（一两句，说清手法）
PREFER: 值得学的写法，每条一行，以「- 」开头，3-6 条
AVOID: 这段里出现的不值得学的成分（如果有），每条一行，以「- 」开头，0-3 条

规则：
1. 每一条都要能当写作指令用，不要「描写生动」这种空话。
2. 举出原文里的具体做法：「伤痛先写醒来的钝感，再写翻身试探」而不是「细节描写好」。
3. 不评价剧情好坏，只看写法。
4. PREFER 和 AVOID 加起来不超过 6 条，**宁少勿多**。
5. 只写这一段**独有**的手法。不确定这是不是这本书的普遍写法，就别写——后面会汇总，重复的会被去掉。
6. 「这段写得好」这种笼统判断不要写。`

/** 精读时把粗扫指出的看点带上，让模型只拆重点段，不把流水账再精读一遍 */
export const buildDigestInput = (text, focus) => {
  const hint = String(focus === undefined || focus === null ? '' : focus).trim()
  if (hint === '') return String(text == null ? '' : text)
  return '【粗扫指出的重点】' + hint + '\n\n【这一块正文（只精读重点，流水账/过渡段不用提炼）】\n' + String(text == null ? '' : text)
}

/** 汇总：把所有精读结果合成一份报告 */
export const SUMMARIZE_SYSTEM = `你在汇总对一部小说的分析，给出一份「这本书的写法」报告。

材料是很多段精读结果。你要归纳，不是罗列。

输出这个结构（纯文本，不要代码围栏）：

## 风格
这一段讲这本书的句子、段落、叙述上的稳定特征。
- 用 4-8 条，每条一行，以「- 」开头。

## 水准
这一段讲这本书好在哪、短板在哪。
- 用 3-5 条，每条一行，以「- 」开头。
- 要说清楚「强在哪」的具体表现，和「弱在哪」的具体表现。

## 可复用规律
这一段是可以直接拿去写新章的指令。
- 用 8-15 条，每条一行，以「- 」开头。
- 每条必须是「怎么做」，不是「要怎样」。
- **同一件事只留一条**：如果多段都在说「短句推进」，合并成一句更精确的，不要写成两条。
- 出现次数多的排前面，只出现一次的放后面。
- 宁可少而准，不要多而水。

## 避坑
这一段是这本书里不值得学的成分。
- 用 2-6 条，每条一行，以「- 」开头。

规则：宁可具体，不要漂亮话。「对话简短有力」不如「对话很少超过两句话，情绪靠动作而不靠说」。`

/**
 * 全书分析：短书把整本正文一次交给模型；长书自动逐段完整通读，再把全部通读笔记汇总。
 *
 * 为什么长书要逐段读：整本一次塞进上下文会撞上模型输入上限（即使字数没有超过我们自己的上限），
 * 典型就是 10 万字以内也会被服务商报 context 超限。逐段通读保证每一段都真的读过、不被截断，
 * 也不会只挑重点（那和分块分析没区别）；最后仍是一份覆盖全书的「这本书的写法」报告 + 写作提示。
 *
 * 和分块模式的区别：分块模式只对粗扫挑中的约 20% 重点块精读，便宜但会跳过过渡段；
 * 全书模式每一段都读一遍（短书 1 次；长书 N 段通读 + 1 次汇总），不跳过任何一段。
 */
export const WHOLE_BOOK_MAX_CHARS = 500000
export const WHOLE_SINGLE_MAX_CHARS = 12000
export const WHOLE_SEGMENT_CHARS = 15000

export const WHOLE_SYSTEM = `你拿到了一部中文小说的完整正文（一次给出，不是节选也不是摘要）。请先通读全书，再给出一份能直接指导写作的「这本书的写法」报告。

输出这个结构（纯文本，不要代码围栏、不要开场白）：

## 风格
这一段讲全书稳定的句子、段落、叙述、视角特征。
- 4-8 条，每条一行，以「- 」开头。

## 水准
这一段讲这本书好在哪、短板在哪。
- 3-5 条，每条一行，以「- 」开头。
- 要说出「强在哪」和「弱在哪」的具体表现。

## 可复用规律
这一段是可以直接拿去写新章的指令。
- 8-15 条，每条一行，以「- 」开头；必须是「怎么做」，不是「要怎样」。
- 同一件事只留一条；全书反复出现的放前面，只出现一次的放后面。

## 避坑
这一段是这本书里不值得照学的成分。
- 2-6 条，每条一行，以「- 」开头。

## 写作提示
这是给作者接下来写新章、改本稿时的使用提示。
- 3-6 条，每条一行，以「- 」开头。
- 写清：哪些规律优先试、适合什么场景、哪些不能生搬，以及最容易学歪的地方。

规则：
1. 必须基于全书正文，兼顾开头、中段和结尾，不要只凭开头或结尾的印象下结论。
2. 不要按章节复述剧情、不要打分、不要写书评；只看写法。
3. 每条具体到能照着做；不要「人物生动」「节奏紧凑」这类空话。
4. 只依据正文，没写到的不要编。`

/** 长书分段通读：每段只提取「通读笔记」，不要求下全书结论（汇总时再统一归纳） */
export const WHOLE_SEGMENT_SYSTEM = `你在逐段通读一部长篇小说的其中一段（不是整本）。这一次只做「通读笔记」：把这一段里能看出的写法、亮点、短板记下来，供之后和全书其它段落的笔记一起汇总。

输出 Markdown（不要代码围栏、不要开场白）：

## 本段风格观察
- 3-6 条：这一段里的句子、段落、叙述视角、对话、节奏特征；具体到能照着做。

## 本段可学手法
- 2-5 条：这一段里值得学、可能可复用的写法；注明它出现在什么场景。

## 本段短板与避坑
- 0-3 条：这一段里不值得学、容易写砸的地方；没有就写「无明显」。

规则：
1. 只看这一段，不要推测别的段落或全书；不要复述剧情、不要写书评。
2. 即使这一段是过渡、日常或过场，也要写出你观察到的写法特征，**不许跳过**。
3. 每条具体，不要「生动」「紧凑」这类空话。
4. 只依据本段正文，没写到的不要编。`

/** 长书汇总：输入是全部段落的通读笔记（覆盖开头到结尾），输出与单次全书分析同构的报告 */
export const WHOLE_SYNTHESIS_SYSTEM = `你拿到了一位读者把一部中文小说从头到尾逐段通读后得到的笔记汇总（覆盖全书每一段，不是节选也不是摘要）。请把这些笔记归纳成一份能直接指导写作的「这本书的写法」报告，不要逐条罗列笔记。

输出这个结构（纯文本，不要代码围栏、不要开场白）：

## 风格
这一段讲全书稳定的句子、段落、叙述、视角特征。
- 4-8 条，每条一行，以「- 」开头。

## 水准
这一段讲这本书好在哪、短板在哪。
- 3-5 条，每条一行，以「- 」开头。
- 要说出「强在哪」和「弱在哪」的具体表现。

## 可复用规律
这一段是可以直接拿去写新章的指令。
- 8-15 条，每条一行，以「- 」开头；必须是「怎么做」，不是「要怎样」。
- 同一件事只留一条；全书反复出现的放前面，只出现一次的放后面。

## 避坑
这一段是这本书里不值得照学的成分。
- 2-6 条，每条一行，以「- 」开头。

## 写作提示
这是给作者接下来写新章、改本稿时的使用提示。
- 3-6 条，每条一行，以「- 」开头。
- 写清：哪些规律优先试、适合什么场景、哪些不能生搬，以及最容易学歪的地方。

规则：
1. 必须基于全部逐段笔记归纳，兼顾开头、中段和结尾，不要只凭某一段下结论。
2. 多条笔记反复提到的写法优先保留；只有单段出现的，不要当成全书普遍规律。
3. 不要按章节复述剧情、不要打分、不要写书评；只看写法。
4. 每条具体到能照着做；不要「人物生动」「节奏紧凑」这类空话。
5. 只依据笔记，没写到的不要编。`

/** 拼全书分析输入：完整正文一次给模型（不做截断；超长由上层直接拦下并提示改分块） */
export const buildWholeBookInput = (text, meta = {}) => {
  const body = String(text === null || text === undefined ? '' : text)
  const lines = [
    '书名：' + String(meta.name === undefined || meta.name === null || meta.name === '' ? '未命名' : meta.name),
    '全书字数：' + String(body.length) + ' 字',
  ]
  if (meta.type !== undefined && meta.type !== null && String(meta.type).trim() !== '') lines.push('类型：' + String(meta.type).trim())
  if (meta.author !== undefined && meta.author !== null && String(meta.author).trim() !== '') lines.push('作者：' + String(meta.author).trim())
  lines.push('', '下面是完整正文（从第一段到最后一段，未删节）：', '', body)
  return lines.join('\n')
}

/**
 * 按顺序把整本正文切成每段不超过 maxChars 的连续文本段。
 * 绝不丢字：segments.join('') === 原文；优先在段落/换行处断开，找不到再硬切。
 */
export const splitWholeText = (text, maxChars = WHOLE_SEGMENT_CHARS) => {
  const s = String(text === null || text === undefined ? '' : text)
  const raw = Number(maxChars)
  const cap = Number.isFinite(raw) && raw >= 1000 ? Math.floor(raw) : WHOLE_SEGMENT_CHARS
  if (s === '') return []
  if (s.length <= cap) return [s]
  const out = []
  let pos = 0
  while (pos < s.length) {
    let end = Math.min(s.length, pos + cap)
    if (end < s.length) {
      const slice = s.slice(pos, end)
      const minBreak = Math.floor(cap * 0.6)
      let cut = -1
      const para = slice.lastIndexOf('\n\n')
      if (para >= minBreak) cut = para + 2
      else {
        const line = slice.lastIndexOf('\n')
        if (line >= minBreak) cut = line + 1
      }
      if (cut > 0) end = pos + cut
    }
    if (end <= pos) end = Math.min(s.length, pos + cap)
    out.push(s.slice(pos, end))
    pos = end
  }
  return out
}

/** 拼分段通读输入：只给这一段完整正文与它在全书中的位置 */
export const buildWholeSegmentInput = (text, meta = {}, index = 0, total = 1) => {
  const body = String(text === null || text === undefined ? '' : text)
  const lines = [
    '书名：' + String(meta.name === undefined || meta.name === null || meta.name === '' ? '未命名' : meta.name),
    '全书共 ' + String(total) + ' 段；这是第 ' + String(Number(index) + 1) + ' / ' + String(total) + ' 段（按原文顺序切分，本段 ' + String(body.length) + ' 字）。',
  ]
  if (Number(meta.chars) > 0) lines.push('全书总字数：' + String(meta.chars) + ' 字')
  if (meta.type !== undefined && meta.type !== null && String(meta.type).trim() !== '') lines.push('类型：' + String(meta.type).trim())
  if (meta.author !== undefined && meta.author !== null && String(meta.author).trim() !== '') lines.push('作者：' + String(meta.author).trim())
  lines.push('', '下面是这一段的完整正文（未删节）：', '', body)
  return lines.join('\n')
}

/** 拼全书汇总输入：全部段落的通读笔记都放进去（从第 1 段到最后一段） */
export const buildWholeNotesInput = (notes, meta = {}) => {
  const list = Array.isArray(notes) ? notes : []
  const total = Number(meta.segments) > 0 ? Number(meta.segments) : list.length
  const lines = [
    '书名：' + String(meta.name === undefined || meta.name === null || meta.name === '' ? '未命名' : meta.name),
    '全书字数：' + String(meta.chars === undefined || meta.chars === null ? '' : meta.chars) + ' 字',
    '全书共 ' + String(total) + ' 段；下面是逐段通读得到的全部笔记（从第 1 段到最后一段，覆盖整本，不是节选）：',
  ]
  if (meta.type !== undefined && meta.type !== null && String(meta.type).trim() !== '') lines.push('类型：' + String(meta.type).trim())
  if (meta.author !== undefined && meta.author !== null && String(meta.author).trim() !== '') lines.push('作者：' + String(meta.author).trim())
  lines.push('')
  list.forEach((n, i) => {
    lines.push('【第 ' + String(i + 1) + ' / ' + String(total) + ' 段通读笔记】')
    lines.push(String(n === null || n === undefined ? '' : n).trim())
    lines.push('')
  })
  lines.push('请把以上逐段笔记归纳成一份「这本书的写法」报告，并给出 3-6 条「写作提示」。')
  return lines.join('\n')
}

/** 拼粗扫的输入 */
export const buildScanInput = (chunks, outlineOf, head = 600, tail = 400) => {
  const list = Array.isArray(chunks) ? chunks : []
  return list
    .map((c) => '【' + String(c.index + 1) + '】' + (c.title === undefined ? '' : String(c.title)) + '（' + String(c.chars) + ' 字）\n' + outlineOf(c.text, { head, tail }))
    .join('\n\n---\n\n')
}

/** 解析粗扫结果 */
export const parseScan = (text) => {
  let s = String(text == null ? '' : text).trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/u)
  if (fence !== null) s = fence[1].trim()
  const start = s.indexOf('[')
  const end = s.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let arr
  try {
    arr = JSON.parse(s.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(arr)) return []
  const out = []
  for (const item of arr) {
    if (item === null || typeof item !== 'object') continue
    const i = Number(item.i)
    if (!Number.isInteger(i)) continue
    out.push({
      i: i - 1,
      keep: item.keep === true,
      why: String(item.why == null ? '' : item.why).trim(),
      key: String(item.key == null ? '' : item.key).trim().slice(0, 120),
    })
  }
  return out
}

const dedupe = (list) => {
  // 中文没有空格，不能按空格分词——改用双字滑窗，
  // 和 core/plot.js 抽大纲关键词是同一个思路：不吃词典，自造词也能覆盖。
  const STOP_CHARS = new Set('的了是和与把被对为不要就都也很更有个种这那他她它每各以及等或但而则就还能会用到在从向给了之其')
  // 常见同义字先归一，让「连续小动作」和「连贯小动作」能对上一个字
  const SYNONYM = [
    ['连续', '连贯'], ['连贯', '连续'], ['隐忍', '忍痛'], ['忍痛', '隐忍'],
    ['表象', '表面'], ['表面', '表象'], ['观察', '看'], ['藏在', '丢'],
    ['铺陈', '展开'], ['展开', '铺陈'], ['直接', '直给'], ['直给', '直接'],
  ]
  const normalize = (s) => {
    let t = String(s)
    for (const [a, b] of SYNONYM) t = t.split(a).join(b)
    return t
  }
  const grams = (s) => {
    const clean = normalize(s)
      .replace(/[，。；：、（）()「」『』""''《》\s·—…]/gu, '')
    const out = new Set()
    for (let i = 0; i + 1 < clean.length; i += 1) {
      const g = clean.slice(i, i + 2)
      if (STOP_CHARS.has(g[0]) && STOP_CHARS.has(g[1])) continue
      out.add(g)
    }
    return out
  }
  const out = []
  for (const item of list) {
    const g = grams(item)
    let dup = false
    for (const kept of out) {
      // 抽不出实词（全是停用词）时，退化成整串相等判断
      if (g.size === 0) {
        if (String(item).trim() === String(kept).trim()) {
          dup = true
          break
        }
        continue
      }
      const kg = grams(kept)
      if (kg.size === 0) continue
      let hit = 0
      for (const x of g) if (kg.has(x)) hit += 1
      // 双字重合 55% 以上就认为在说同一件事
      if (hit / Math.min(g.size, kg.size) >= 0.45) {
        dup = true
        break
      }
    }
    if (!dup) out.push(item)
  }
  return out
}

/** 解析单块精读结果 */
export const parseDigest = (text) => {
  const s = String(text == null ? '' : text)
  const grab = (key) => {
    const re = new RegExp('^' + key + '\\s*[:：]\\s*(.+)$', 'mu')
    const m = s.match(re)
    return m === null ? '' : m[1].trim()
  }
  // 按行扫：找到 key 行，收集其后的「- 」行，遇到下一个 key 就停。
  // 用正则会因为懒惰匹配 + 多行标志的交互吞掉整段，这里手写更可靠。
  const KEYS = ['STYLE', 'STRENGTH', 'PREFER', 'AVOID']
  const bullets = (key) => {
    const lines = s.split('\n')
    const out = []
    let on = false
    for (const raw of lines) {
      const line = raw.trim()
      const isKey = KEYS.some((k) => new RegExp('^' + k + '\\s*[:：]', 'u').test(line))
      if (isKey) {
        on = line.startsWith(key)
        continue
      }
      if (!on) continue
      if (line.startsWith('-') || line.startsWith('•')) {
        const v = line.replace(/^[-•]\s*/u, '').trim()
        if (v !== '') out.push(v)
      } else if (line !== '' && !line.startsWith('-')) {
        // 空行不断，纯文本行也不再收集
        continue
      }
    }
    return out
  }
  return {
    style: grab('STYLE'),
    strength: grab('STRENGTH'),
    prefer: dedupe(bullets('PREFER')),
    avoid: dedupe(bullets('AVOID')),
  }
}

/** 把精读结果压成给汇总用的材料 */
export const buildSummarizeInput = (digests, meta) => {
  const list = Array.isArray(digests) ? digests : []
  const head = [
    '书名：' + String(meta.name == null ? '未命名' : meta.name),
    '总块数：' + String(meta.total == null ? 0 : meta.total) + '，精读了 ' + String(list.length) + ' 块',
    '',
    '以下是各块的精读结果：',
    '',
  ]
  const parts = list.map((d, k) => {
    const lines = ['【' + String(k + 1) + '】' + String(d.title == null ? '' : d.title)]
    if (d.style !== '') lines.push('风格：' + d.style)
    if (d.strength !== '') lines.push('好在：' + d.strength)
    if (d.prefer.length > 0) lines.push('可学：\n' + d.prefer.map((x) => '  - ' + x).join('\n'))
    if (d.avoid.length > 0) lines.push('避坑：\n' + d.avoid.map((x) => '  - ' + x).join('\n'))
    return lines.join('\n')
  })
  return head.concat(parts).join('\n')
}

/**
 * 语义去重：两条规律如果「主干词」重合度很高，就认为是重复的，留第一条。
 *
 * 为什么不信提示词：模型嘴上答应「同一件事只留一条」，实际还是会写出
 * 「短句推进」和「用短句加快节奏」两条。这里做一层机械兜底。
 */
/** 把汇总报告拆成结构化 */
export const parseSummaryReport = (text) => {
  const s = String(text == null ? '' : text)
  const section = (title) => {
    const lines = s.split('\n')
    const out = []
    let on = false
    for (const raw of lines) {
      const line = raw.trim()
      if (line.startsWith('##')) {
        on = line.replace(/^##\s*/u, '').trim() === title
        continue
      }
      if (!on) continue
      if (line.startsWith('-') || line.startsWith('•')) {
        const v = line.replace(/^[-•]\s*/u, '').trim()
        if (v !== '') out.push(v)
      }
    }
    return out
  }
  return {
    style: dedupe(section('风格')),
    level: dedupe(section('水准')),
    prefer: dedupe(section('可复用规律')),
    avoid: dedupe(section('避坑')),
    tips: dedupe([...section('写作提示'), ...section('提示')]),
    raw: s.trim(),
  }
}

/** 也给单块精读结果去重：同一块里重复的只留一条 */
export const dedupeList = dedupe


/**
 * 给偏好档案的列表项去重。
 *
 * 只处理「## 小节」下面的「- 条目」，其余内容（标题、引用、正文段落）一律不动。
 * 复用上面同一套双字滑窗判重，所以和「从成品小说学习」的判重标准一致。
 */
export const dedupeProfile = (text) => {
  const lines = String(text == null ? '' : text).split('\n')
  const out = []
  const removed = []
  // 收集当前小节里已保留的条目
  let bucket = []
  const flush = () => {
    bucket = []
  }
  for (const raw of lines) {
    const line = raw
    const trimmed = line.trim()
    if (trimmed.startsWith('#')) {
      flush()
      out.push(line)
      continue
    }
    if (trimmed.startsWith('- ') || trimmed.startsWith('• ')) {
      const body = trimmed.replace(/^[-•]\s*/u, '').trim()
      if (body === '') {
        out.push(line)
        continue
      }
      const kept = dedupe([...bucket, body])
      if (kept.length === bucket.length) {
        // 被判定为重复，丢掉
        removed.push(body)
        continue
      }
      bucket = kept
      out.push(line)
      continue
    }
    out.push(line)
  }
  return { text: out.join('\n'), removed }
}
