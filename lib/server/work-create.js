import { mkdir, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { WORLD_EMERGENCE_TEXT } from './world-emergence.js'

const SUBS = ['正文', '剧情', '人物', '设定', '追踪']

/** 写稿硬规则（新结构统一放 写作规则.md，每条新作品都带一份）。 */
export const WRITING_RULES_TEXT = [
  '# 写作规则',
  '',
  '## 一、总原则',
  '',
  '1. **正文已经发生的事优先**，人物状态、时间线、伏笔都要接得住，不篡改、不冲突。',
  '2. **写作前读完本章要用的全部资料，并回顾前文**：上一章结尾、最近几章、本章设定、大纲、口径、出场角色卡、时间线、角色状态、伏笔。不知道的先查，不能凭空想。',
  '3. **不拖泥带水，不集体降智，不重复剧情和描述**。不为了推剧情让人突然变傻。',
  '4. **角色是活人，不是 NPC**。每个角色有自己的生活、目标和心事，不能只等主角来触发；可以按角色分别做角色扮演，最后并回主线、时间线和主角。',
  '5. **每章 2500—3000 字左右**，具体字数按剧情需要调整；不为凑字数写废话，也不硬砍该有的情节。',
  '',
  '## 二、人物说话：正常人说话',
  '',
  '- 说人话，口语、大白话；什么身份说什么话，什么场合说什么话。',
  '- 对白要有目的、有情绪、有来有回，不能像一问一答的机器人；能一句说完就一句，该让人说完的时候也要让人说完。',
  '- 一人一段；少用「他说道」「她问道」这类提示语，用动作、语气、神态区分是谁在说。',
  '- 不写书面腔、翻译腔、诗朗诵，不让人物成段说教。',
  '- 粗话和梗按人物来，不能一章一句没有，也不能满篇都是。',
  '',
  '## 三、语言和排版',
  '',
  '- 直白、大白话、网文风格；动词和动作优先，形容词、副词、修饰和比喻能少就少。',
  '- **句子长短结合，节奏适中**：不能整章都是短语，也不能满篇长句；该短就短，该展开就展开，读起来顺口。',
  '- **排版整齐**：标题一行、空行、正文段落分明；对话和叙述分行清楚，不挤成一团，也不碎成一行一句；避免连续三句以上结构相同、形式对称的句式。正文里不出现 Markdown 符号（#、>、**）。',
  '- 用**动作 + 语言 + 特写镜头 + 神态 + 全景**推进和描写，少靠解释心理和动机。',
  '- 不用固定句式：不是……而是……、没有……没有……、虽然……但是……、算了一笔账等；不用书面雅词，日常怎么说就怎么写。',
  '- **对白占比小于 50%**（对白行按以引号开头的整行计算）。',
  '- **比喻每章不超过 3 处**，能不用就不用，不连用「仿佛、似乎、宛如」这类词。',
  '',
  '## 四、开头怎么写',
  '',
  '- 第一句直接进现场：有人、有事、有动作、有对话，或者当场就起冲突。',
  '- 接住上一章结尾：人物在哪、什么状态、上一件事的后果，不断层。',
  '- 不写天气、背景、设定科普、人物简历、回忆、总结式开篇；不写「上次说到」。',
  '- 必要的前情用一两句带过，马上进入正在发生的事。',
  '- 视角稳住，不随意跳。',
  '',
  '## 五、八条零容忍红线',
  '',
  '1. 禁所有否定对比句式：没有……没有……、不是……而是……、并非……而是……、没有……只是……、没有……也没有……等。',
  '2. 禁所有弱转折句式：虽然……但是……、尽管……却……、并不……却……、甚至……没有……等。',
  '3. 禁一句一动作、连续主语「他 / 她」、机械流水账。',
  '4. 禁纯台词对话、上帝视角、AI 口癖、小标题与括号补充说明。',
  '5. 禁连续三句以上结构相同、形式对称的句式；禁视角随意跳转、场景转换生硬、人物行为逻辑断层。',
  '6. 禁脸谱化人物、同质化台词、模板化情节、通用化场景、空洞化心理。',
  '7. 禁副词泛滥、无效修辞、语句啰嗦、细节矛盾、逻辑 bug。',
  '8. 禁无动机行为、无理由情绪、无铺垫转变、无回收伏笔。',
  '',
].join('\n')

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
  '> 全书所有角色发生的事情都串在这一条时间线上，与主角们紧密相连；写作前先对照。',
  '',
  '- 第〇天/第〇章：',
  '',
].join('\n')

const stateTpl = [
  '# 角色状态',
  '',
  '> 写稿前读；写稿后更新。每个角色记录：位置、身体、情绪、目标、已知信息。',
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
  '├─ 世界涌现.md           写稿总纲：把故事演出来，一角色一子智能体，不 OOC',
  '├─ 写作规则.md           写稿硬规则',
  '└─ 说明.md               本文件',
  '```',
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
  '- 写作规则.md 里的五条规则优先级最高，写稿前先读它。',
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
