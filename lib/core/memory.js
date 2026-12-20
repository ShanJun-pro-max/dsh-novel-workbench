/**
 * 总数据库 · 纯逻辑：经验分类、学习总结提示词、输入拼装（不碰文件/模型）。
 *
 * 总数据库跨书共用，只存「经验条目」与「学习总结」；
 * 每本书/类型的偏好档案仍然各管各的，两者不自动混在一起。
 */
import { clip } from './text.js'

export const MEMORY_CATEGORIES = ['写法', '避坑', '逻辑', '文风', '结构', '节奏', '审稿', '流程', '其他']

export const MEMORY_SOURCES = [
  '手动',
  '拆书·开篇',
  '拆书·报告',
  '拆书·跨书',
  '审稿·逻辑审核',
  '审稿·责编审读',
  '修稿·AI采用',
  '情节分析',
  '其他',
]

export const MEMORY_SUMMARY_SYSTEM = `你是中文网文作者的长期「创作教练」。作者把从拆书、作品分析、修改正文、审稿、情节分析里攒下来的经验条目交给你，
请把它们归纳成一套以后写稿和审稿都能对照的「总数据库·学习总结」。

要求：
1. 归纳，不是罗列：同一件事合并成一条更精确的；去掉重复和空话。
2. 每条都要能执行，写清「在什么场景 → 怎么做 / 别怎么做」。
3. 只依据材料，材料里没有的不要编。材料不足的类别可以不写。
4. 不要把某本书的剧情当规律；要提炼可迁移的写法、检查点和流程经验。
5. 输出纯文本 Markdown，不要代码围栏、不要开场白；格式：

## 可复用写法
- 4—10 条，每条一行，以「- 」开头

## 审稿 / 逻辑检查点
- 3—8 条，问自己什么、查什么

## 避坑清单
- 2—6 条

## 修改与流程经验
- 1—6 条（例如：什么改法有效、修改前该先确认什么）

某节没有材料就整节省略。宁可少而准，不要凑数。`

/** 把一批经验条目拼成学习总结的输入；返回 { text, used, omitted } */
export function buildMemorySummaryInput(entries, cap = 24000) {
  const list = Array.isArray(entries) ? entries.filter((e) => e !== null && typeof e === 'object') : []
  const parts = []
  const used = []
  let omitted = 0
  let size = 0
  for (let i = 0; i < list.length; i += 1) {
    const e = list[i]
    const meta = [e.source, e.category, e.book, e.bookType].filter((x) => typeof x === 'string' && x.trim() !== '').join(' · ')
    const body = clip(String(e.content === undefined || e.content === null ? '' : e.content).trim(), 1400)
    const block = '【' + String(i + 1) + '】' + String(e.title || '（未命名）') + (meta === '' ? '' : '（' + meta + '）') + '\n' + body
    if (size + block.length > cap && used.length > 0) {
      omitted += 1
      continue
    }
    parts.push(block)
    used.push(e)
    size += block.length
  }
  return {
    text: '这次一共 ' + String(list.length) + ' 条经验，下面按条目给你：\n\n' + parts.join('\n\n---\n\n'),
    used,
    omitted,
  }
}
