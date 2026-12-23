import { mkdir, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { WORLD_EMERGENCE_TEXT } from './world-emergence.js'
import { WRITING_RULES_TEXT } from './writing-rules.js'
export { WRITING_RULES_TEXT }

const SUBS = ['正文', '剧情', '人物', '设定', '追踪']

const outlineTpl = [
  '# 全书大纲',
  '',
  '> 每一章写一段：这一章要发生什么、谁在场、结尾停在哪。',
  '> 插件按「第N章」识别，格式照下面抄。',
  '> 分卷大纲另见 设定/分卷大纲.md。',
  '',
  '## 第1章',
  '',
  '- 目标：',
  '',
  '- 出场：',
  '',
  '- 结尾：',
  '',
].join('\n')

const volumeTpl = [
  '# 分卷大纲',
  '',
  '## 第一卷：卷名',
  '',
  '- 起止章节：',
  '- 本卷主线：',
  '- 本卷核心冲突：',
  '- 卷末钩子：',
  '',
].join('\n')

const ideaTpl = [
  '# 立项',
  '',
  '- 书名：',
  '- 类型/题材：',
  '- 目标读者：',
  '- 一句话卖点：',
  '- 核心冲突：',
  '- 篇幅计划：',
  '',
].join('\n')

const coreTpl = [
  '# 核心设定',
  '',
  '## 核心冲突',
  '',
  '## 钩子',
  '',
  '## 卖点',
  '',
  '## 主线目标',
  '',
].join('\n')

const worldTpl = [
  '# 世界观',
  '',
  '## 世界背景',
  '',
  '## 种族与势力',
  '',
  '## 地点',
  '',
  '## 规则与禁忌',
  '',
].join('\n')

const timelineTpl = [
  '# 时间线',
  '',
  '> 主线贯通，支线分叉再汇回。正文保存、合稿、修稿后自动同步，也可在「时间线」页手动同步或编辑。',
  '> 支线写法：- [支线·支线名][角色：角色名] 时间：事件；不写标签默认主线。',
  '',
].join('\n')

const stateTpl = [
  '# 角色状态',
  '',
  '> 写稿前读；正文保存/合稿/修稿后自动更新。每个角色记录：位置、身体、情绪、目标、已知信息；可在「角色状态」页查看、手动同步或编辑。',
  '',
  '| 角色 | 位置 | 身体 | 情绪 | 目标 | 已知信息 |',
  '| --- | --- | --- | --- | --- | --- |',
  '',
].join('\n')

const kouJingTpl = [
  '# 写作口径',
  '',
  '## 称呼与名字',
  '',
  '## 地点与组织',
  '',
  '## 禁忌',
  '',
  '## 写作技法',
  '',
].join('\n')

const propsTpl = [
  '# 道具与伏笔',
  '',
  '| 名称 | 类型 | 首次出现 | 状态/位置 | 用途/回收计划 |',
  '| --- | --- | --- | --- | --- |',
  '',
].join('\n')

const readmeTpl = [
  '# 项目说明',
  '',
  '## 项目结构',
  '',
  '```',
  '├─ 大纲.md              全书大纲（按「第N章」分段）',
  '├─ 设定/',
  '│  ├─ 分卷大纲.md',
  '│  ├─ 立项.md',
  '│  ├─ 核心设定.md        核心冲突、钩子、卖点、主线',
  '│  ├─ 世界观.md',
  '│  ├─ _口径.md           写作口径',
  '│  └─ 道具与伏笔.md',
  '├─ 追踪/',
  '│  ├─ 时间线.md          全书时间线',
  '│  └─ 角色状态.md        位置、身体、情绪、目标、已知信息',
  '├─ 人物/                人物卡，一人一张 .json',
  '├─ 剧情/                每章剧情总结',
  '├─ 正文/                章节正文',
  '├─ 世界涌现.md           写稿总纲：世界涌现 + 三道栅栏；一角色一子智能体，不 OOC',
  '├─ 写作规则.md           内置写作硬规则：三道栅栏 + 本书硬规则',
  '└─ 说明.md               本文件',
  '```',
  '',
  '## 写作包与自动追踪',
  '',
  '- 写作时读取全部创作设定：立项、写作口径、核心设定、世界观、分卷大纲、全书大纲相关章、角色状态、时间线、道具与伏笔、人物卡、世界涌现、写作规则，以及 `设定/` 下其他 `.md`。',
  '- 正文保存、候选合稿、修稿保存/还原/采用 AI 候选后，后台自动更新：剧情总结、角色状态、时间线、道具与伏笔、人物卡。',
  '- 独立页：**角色状态**、**时间线**（主线/支线网状图，可切记录列表）、**写作包**（查看实际投喂的核心包 + 规则 + 预演）。',
  '- 时间线支线格式：`- [支线·支线名][角色：角色名] 时间：事件`；不写标签默认「主线」。',
  '',
  '## 人物卡',
  '',
  '- 先建卡，再开章。新角色先在 人物/ 下有一张卡，哪怕只填姓名、定位、性别、性格、种族、职业。',
  '- 定位分主角、配角、反派；人物关系写卡里的「人物关系」字段。',
  '- 只出现一次的路人可以按「称谓 + 身份」写，用过即弃，不建卡。',
  '',
  '## 写作规则',
  '',
  '- 世界涌现.md 每章写稿前必读：每个出场角色由独立子智能体扮演，不能 OOC；主角是关系网中心，支线沿时间线与关系链回到主线。',
  '- 写作规则.md 是硬规则总表：世界涌现负责把人物演活，三道栅栏负责把演出来的素材拦成正文——第一道内容栅（不水、不杂、不重复）→ 第二道文风与版式栅（不呆板、不脏乱）→ 第三道硬伤与节奏栅（不出戏、不失控）。',
  '- 写稿顺序：章前预演任务单 → 世界涌现（一角色一子智能体）→ 第一道内容栅剪辑 → 第二道文风与版式栅成文 → 第三道硬伤与节奏栅终检 → 每三章一次推进验收。',
  '- 正文里已经发生的事情优先级最高；设定、大纲与前文冲突时，以正文为准。',
  '',
].join('\n')

/** 每个清单项新建时的默认模板（文件不存在时由「现在建一个」预填）。 */
export const SETTING_TEMPLATES = {
  '全书大纲': outlineTpl,
  '分卷大纲': volumeTpl,
  '立项': ideaTpl,
  '核心设定': coreTpl,
  '世界观': worldTpl,
  '时间线': timelineTpl,
  '角色状态': stateTpl,
  '写作口径': kouJingTpl,
  '道具与伏笔': propsTpl,
  '项目说明': readmeTpl,
  '世界涌现': WORLD_EMERGENCE_TEXT,
  '写作规则': WRITING_RULES_TEXT,
}

/** 每个清单项默认落盘的位置。 */
export const SETTING_TEMPLATE_PATHS = {
  '全书大纲': '大纲.md',
  '分卷大纲': '设定/分卷大纲.md',
  '立项': '设定/立项.md',
  '核心设定': '设定/核心设定.md',
  '世界观': '设定/世界观.md',
  '时间线': '追踪/时间线.md',
  '角色状态': '追踪/角色状态.md',
  '写作口径': '设定/_口径.md',
  '道具与伏笔': '设定/道具与伏笔.md',
  '项目说明': '说明.md',
  '世界涌现': '世界涌现.md',
  '写作规则': '写作规则.md',
}

/**
 * 把一个已有目录补成作品骨架：缺哪个补哪个，已有的绝不动。
 *
 * 作者的做法是「系统对话框里新建一个文件夹 → 选它」。那个文件夹是空的，
 * 插件不能因此不认它；这里把缺的目录和文件补齐，等于替他做完那堆手工活。
 *
 * @returns {Promise<string[]>} 补了哪些东西（空数组表示本来就是完整作品）
 */
async function fillSkeleton(target, name) {
  const created = []
  for (const sub of SUBS) {
    const p = join(target, sub)
    if (!existsSync(p)) {
      await mkdir(p, { recursive: true })
      created.push(sub + '/')
    }
  }
  for (const [key, rel] of Object.entries(SETTING_TEMPLATE_PATHS)) {
    const p = join(target, rel)
    if (existsSync(p)) continue
    await mkdir(dirname(p), { recursive: true })
    const text = key === '项目说明'
      ? readmeTpl.replace('# 项目说明', '# ' + name)
      : SETTING_TEMPLATES[key]
    await writeFile(p, text === undefined ? '' : text, 'utf8')
    created.push(rel)
  }
  return created
}

const checkName = (name) => {
  const clean = String(name == null ? '' : name).trim()
  if (clean === '') throw new Error('给作品起个名字')
  if (/[\\/:*?"<>|]/u.test(clean)) throw new Error('名字里不能有 \\ / : * ? " < > | 这些字符')
  if (clean === '.' || clean === '..') throw new Error('这个名字不能用')
  if (clean.length > 60) throw new Error('名字太长了（60 字以内）')
  return clean
}

/**
 * 新建作品：在指定目录下建一个新文件夹并搭好骨架。
 */
export async function createWorkFolder({ parent, name, probeDir, defaultBrowseRoot }) {
  const clean = checkName(name)
  const parentRaw = String(parent == null ? '' : parent).trim()
  const base = parentRaw === '' ? await defaultBrowseRoot() : parentRaw

  if ((await probeDir(base)) === null) throw new Error('父目录不存在或读不到：' + base)

  const target = join(base, clean)
  if (existsSync(target)) throw new Error('这个名字已经存在：' + target)

  await mkdir(target, { recursive: true })
  await fillSkeleton(target, clean)
  return { ok: true, path: target, name: clean, parent: base, created: [] }
}

/**
 * 把选中的已有目录直接当作品用：缺的骨架补齐，已有的不动。
 *
 * 这是主路径——作者在系统对话框里新建文件夹，然后选它。
 */
export async function initWorkFolder({ path }) {
  const target = String(path == null ? '' : path).trim()
  if (target === '') throw new Error('要指定目录')
  if (!existsSync(target)) throw new Error('这个目录不存在：' + target)

  const name = target.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() || '新作品'
  const created = await fillSkeleton(target, name)
  return { ok: true, path: target, name, created }
}
