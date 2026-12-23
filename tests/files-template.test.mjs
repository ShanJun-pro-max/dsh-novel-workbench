/**
 * 新作品骨架 / 设定文件清单自动测试（只用临时目录虚构数据）
 * 验证：插件新建/初始化作品自带完整写作规则等默认文件；这些可直接使用的内置内容在清单中显示 ✓ 而不是占位 ✗。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from '../lib/server/context.js'
import { createApi } from '../lib/server/api.js'
import { initWorkFolder, WRITING_RULES_TEXT, SETTING_TEMPLATE_PATHS } from '../lib/server/work-create.js'
import { WORLD_EMERGENCE_TEXT } from '../lib/server/world-emergence.js'

test('新作品骨架：自带完整写作规则/世界涌现等模板文件，清单标为内置默认 ✓；空模板仍是待填写', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'novel-files-template-test-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const dir = join(parent, '测试新书')
  await mkdir(dir, { recursive: true })
  const init = await initWorkFolder({ path: dir })
  assert.equal(init.ok, true)

  // 出厂骨架：每个约定文件都真实落盘（不再只有空目录或等作者手建）
  for (const rel of Object.values(SETTING_TEMPLATE_PATHS)) {
    assert.equal(existsSync(join(dir, rel)), true, '缺少默认文件：' + rel)
  }
  assert.equal(await readFile(join(dir, '写作规则.md'), 'utf8'), WRITING_RULES_TEXT)
  assert.match(WRITING_RULES_TEXT, /# 写作规则/)
  assert.match(WRITING_RULES_TEXT, /八条零容忍红线/)
  assert.match(WRITING_RULES_TEXT, /三道栅栏速查/)
  assert.doesNotMatch(WRITING_RULES_TEXT, /版本：|来源：|使用方式：|番茄三课|对应第[一二三]篇/)
  assert.equal(WRITING_RULES_TEXT.split('\n').find((line) => line.trim() !== ''), '# 写作规则')
  assert.match(WRITING_RULES_TEXT, /第一道栅栏：内容栅/)
  assert.match(WRITING_RULES_TEXT, /第二道栅栏：文风与版式栅/)
  assert.match(WRITING_RULES_TEXT, /第三道栅栏：硬伤与节奏栅/)
  // 审读/改稿只节选写作规则前 1200 / 1500 字，三道栅栏速查必须位于节选窗口内
  assert.ok(WRITING_RULES_TEXT.slice(0, 1200).includes('三道栅栏速查'))
  assert.ok(WRITING_RULES_TEXT.slice(0, 1200).includes('硬伤与节奏栅'))
  assert.equal(await readFile(join(dir, '世界涌现.md'), 'utf8'), WORLD_EMERGENCE_TEXT)
  assert.match(WORLD_EMERGENCE_TEXT, /三道栅栏：与世界涌现一起启用的底层/)
  assert.match(WORLD_EMERGENCE_TEXT, /世界涌现 \+ 三道栅栏的写稿流程/)
  assert.ok(WORLD_EMERGENCE_TEXT.length <= 5000, '世界涌现内置模板超过插件 5000 字读取上限')

  const cfg = { projectDir: dir, candidateDir: join(dir, '.dsh-novel-studio', '候选稿', '第1章'), enabled: true, targetChapterWords: 2500 }
  const ctx = createContext({ cfg: () => cfg, saveConfig: async () => {} })
  const api = createApi(ctx, {})
  const list = await api['files.checklist']({})
  const byKey = (key) => list.items.find((it) => it.key === key)

  const rules = byKey('写作规则')
  assert.equal(rules.exists, true)
  assert.equal(rules.placeholder, false)
  assert.equal(rules.builtinDefault, true)
  assert.equal(rules.files.length, 1)
  assert.equal(rules.files[0].rel, '写作规则.md')
  const world = byKey('世界涌现')
  assert.equal(world.exists, true)
  assert.equal(world.builtinDefault, true)
  // 其余空骨架模板仍是真正的占位（需要作者填内容，保持 ✗）
  const core = byKey('核心设定')
  assert.equal(core.exists, false)
  assert.equal(core.placeholder, true)
  assert.equal(core.builtinDefault, false)
})

test('内置模板与仓库根文档保持一致（写作规则 + 世界涌现）', async () => {
  assert.equal(await readFile(new URL('../写作规则.md', import.meta.url), 'utf8'), WRITING_RULES_TEXT)
  assert.equal(await readFile(new URL('../世界涌现.md', import.meta.url), 'utf8'), WORLD_EMERGENCE_TEXT)
})
