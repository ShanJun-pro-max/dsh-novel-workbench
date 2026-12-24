/**
 * 小说工坊 · client half
 *
 * 形态：
 * - 侧栏入口：sidebar.footer.action → 开/关工作台
 * - 全屏工作区：shell.overlay → 一页式界面（左侧导航 + 右侧内容）
 *
 * 与旧版的区别：不再「弹窗套弹窗」。所有功能挂在左导航的五个页面里，
 * 页面之间不复用弹层，操作路径从「点开→再点→再点」压到「点一次」。
 */
window.__ModuleLoader__.load({
  id: 'dsh-novel-workbench',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { useState, useEffect, useCallback, useRef, useMemo } = React

    const NS = 'dsh-novel-workbench'
    /**
     * 桌面版页面是 file://，location.origin 会变成字符串 "null"，
     * 相对路径会被当成文件路径。与宿主自带客户端插件同一套兜底。
     */
    const HOST_BASE = (() => {
      const loc = globalThis.location
      return loc !== undefined && loc !== null && typeof loc.origin === 'string' && loc.origin !== 'null' ? loc.origin : 'http://dsh.internal'
    })()
    const API = new URL('/novel-studio/api/', HOST_BASE).toString()

    /**
     * 界面显示的版本号。
     *
     * 只在这里写一次：左下角和设置页都用它。
     * `version.ps1` 就是替换这个字面量，别在别处再写死版本号。
     */
const VERSION_TEXT = 'v3.27.0'

    // ── 开合状态（两个插槽共享） ──────────────────────────────
    const openStore = { open: false, listeners: new Set() }
    const setOpen = (v) => {
      openStore.open = v
      for (const fn of openStore.listeners) fn(v)
    }
    const useOpen = () => {
      const [v, setV] = useState(openStore.open)
      useEffect(() => {
        const fn = (next) => setV(next)
        openStore.listeners.add(fn)
        return () => openStore.listeners.delete(fn)
      }, [])
      return v
    }

    /**
     * 离开守卫：切页面、返回列表、收起工作台之前都要先问一句。
     * 各页面把自己「有没有未保存的改动 / 怎么保存」注册进来，
     * 这里统一拦截，避免每个入口各写一遍确认框。
     */
    const leaveFlow = {
      guards: [],
      pending: null, // { dirty: [{label, save}], after: () => void }
      listeners: new Set(),
      /** 注册/注销一个守卫；get 为 null 表示注销 */
      add(id, get) {
        this.guards = this.guards.filter((g) => g.id !== id)
        if (get !== null && get !== undefined) this.guards.push({ id, get })
      },
      /** 当前所有未保存的守卫 */
      dirtyOnes() {
        const out = []
        for (const g of this.guards) {
          let info = null
          try {
            info = g.get()
          } catch {
            info = null
          }
          if (info !== null && info !== undefined && info.dirty === true) out.push({ id: g.id, label: info.label || '内容', save: info.save })
        }
        return out
      },
      /** 请求离开：没脏就直接走，有脏就挂起等用户选 */
      request(after) {
        const dirty = this.dirtyOnes()
        if (dirty.length === 0) {
          after()
          return
        }
        this.pending = { dirty, after }
        this.emit()
      },
      /** save=true 保存后离开；false 不保存离开 */
      resolveSave(save) {
        const p = this.pending
        this.pending = null
        this.emit()
        if (p === null) return
        if (save !== true) {
          p.after()
          return
        }
        Promise.all(p.dirty.map((g) => Promise.resolve().then(() => g.save()))).then(
          () => p.after(),
          () => p.after(),
        )
      },
      cancel() {
        this.pending = null
        this.emit()
      },
      emit() {
        for (const fn of this.listeners) fn()
      },
      subscribe(fn) {
        this.listeners.add(fn)
        return () => this.listeners.delete(fn)
      },
    }

    // ── 设计系统 ──────────────────────────────────────────────
    const C = {
      bg: 'var(--dsh-alias-bg, #f5f5f7)',
      card: 'var(--dsh-alias-bg-elevated, #ffffff)',
      text: 'var(--dsh-alias-text, #1c1c1e)',
      sub: 'var(--dsh-alias-text-secondary, #6b6b70)',
      border: 'var(--dsh-alias-border, rgba(0,0,0,0.10))',
      accent: '#0a84ff',
      ok: '#34c759',
      warn: '#ff9f0a',
      danger: '#ff3b30',
      rail: 'var(--dsh-novel-rail, rgba(0,0,0,0.025))',
    }

    // ── 界面主题：浅色 / 深色 / 跟随系统 ──────────────────────
    const THEME_OPTIONS = [
      { v: 'light', label: '浅色', icon: '☀️' },
      { v: 'dark', label: '深色', icon: '🌙' },
      { v: 'system', label: '跟随系统', icon: '🖥️' },
    ]
    const THEME_BASE = {
      light: {
        bg: '#f1eee8',
        card: '#fcf9f3',
        text: '#2b2824',
        sub: '#746e65',
        border: 'rgba(55,45,35,0.14)',
        rail: 'rgba(55,45,35,0.035)',
        track: 'rgba(55,45,35,0.08)',
        nodeProtagonist: '#cfe3ff',
        nodeSupport: '#d6ecd9',
        nodeVillain: '#f8d7d5',
        nodeExtra: '#e6def8',
        nodeText: '#24211d',
      },
      dark: {
        bg: '#171719',
        card: '#222226',
        text: '#d9d5cc',
        sub: '#9a958c',
        border: 'rgba(255,255,255,0.14)',
        rail: 'rgba(255,255,255,0.05)',
        track: 'rgba(255,255,255,0.09)',
        nodeProtagonist: '#2c7ad6',
        nodeSupport: '#2c7f4b',
        nodeVillain: '#c53a3f',
        nodeExtra: '#6d5bc9',
        nodeText: '#d2cdc4',
      },
    }
    const normalizeThemePref = (v) => (v === 'light' || v === 'dark' ? v : 'system')
    const normalizeThemeBrightness = (v) => {
      const n = Number(v)
      if (!Number.isFinite(n)) return 0.9
      return Math.max(0.6, Math.min(1.1, n))
    }
    const scaleHex = (hex, factor) => {
      const m = /^#([0-9a-f]{6})$/iu.exec(String(hex))
      if (m === null) return hex
      const n = parseInt(m[1], 16)
      const channel = (shift) => Math.max(0, Math.min(255, Math.round(((n >> shift) & 255) * factor))).toString(16).padStart(2, '0')
      return '#' + channel(16) + channel(8) + channel(0)
    }
    const themeVarsFor = (effective, brightness) => {
      const base = THEME_BASE[effective]
      const factor = normalizeThemeBrightness(brightness)
      return {
        '--dsh-alias-bg': scaleHex(base.bg, factor),
        '--dsh-alias-bg-elevated': scaleHex(base.card, factor),
        '--dsh-alias-text': scaleHex(base.text, factor),
        '--dsh-alias-text-secondary': scaleHex(base.sub, factor),
        '--dsh-alias-border': base.border,
        '--dsh-novel-rail': base.rail,
        '--dsh-novel-track': base.track,
        '--dsh-novel-node-protagonist': base.nodeProtagonist,
        '--dsh-novel-node-support': base.nodeSupport,
        '--dsh-novel-node-villain': base.nodeVillain,
        '--dsh-novel-node-extra': base.nodeExtra,
        '--dsh-novel-node-text': base.nodeText,
      }
    }
    const themeStore = { pref: 'system', brightness: 0.9, systemDark: false, listeners: new Set() }
    const emitTheme = () => {
      for (const fn of themeStore.listeners) fn()
    }
    const themeMedia = (() => {
      try {
        return typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(prefers-color-scheme: dark)') : null
      } catch {
        return null
      }
    })()
    if (themeMedia !== null) {
      themeStore.systemDark = themeMedia.matches === true
      const onSystemTheme = (event) => {
        themeStore.systemDark = event.matches === true
        emitTheme()
      }
      if (typeof themeMedia.addEventListener === 'function') themeMedia.addEventListener('change', onSystemTheme)
      else if (typeof themeMedia.addListener === 'function') themeMedia.addListener(onSystemTheme)
    }
    const configSaveTip = (e, doneText) => {
      const msg = String(e && e.message ? e.message : e)
      if (msg.includes('没有要保存的配置')) {
        return doneText + '；但当前 DSH 服务端还没更新，完全退出 DSH 再启动后才能保存'
      }
      return doneText + '；保存失败：' + msg
    }
    const setThemePref = (v) => {
      const next = normalizeThemePref(v)
      if (themeStore.pref === next) return
      themeStore.pref = next
      emitTheme()
    }
    const setThemeBrightness = (v) => {
      const next = normalizeThemeBrightness(v)
      if (Math.abs(themeStore.brightness - next) < 0.001) return
      themeStore.brightness = next
      emitTheme()
    }
    const useTheme = () => {
      const [, setTick] = useState(0)
      useEffect(() => {
        const fn = () => setTick((n) => n + 1)
        themeStore.listeners.add(fn)
        return () => themeStore.listeners.delete(fn)
      }, [])
      const pref = themeStore.pref
      const effective = pref === 'system' ? (themeStore.systemDark ? 'dark' : 'light') : pref
      return { pref, brightness: themeStore.brightness, effective, vars: themeVarsFor(effective, themeStore.brightness) }
    }

    /** 按钮：kind = default | primary | danger | ghost */
    const btn = (kind) => {
      const base = {
        border: '1px solid ' + C.border,
        background: 'transparent',
        color: 'inherit',
        borderRadius: 8,
        padding: '5px 11px',
        fontSize: 12.5,
        cursor: 'pointer',
        lineHeight: 1.4,
        whiteSpace: 'nowrap',
      }
      if (kind === 'primary') return { ...base, background: C.accent, borderColor: C.accent, color: '#fff', fontWeight: 600 }
      if (kind === 'danger') return { ...base, color: C.danger, borderColor: C.danger + '55' }
      if (kind === 'solidDanger') return { ...base, background: C.danger, borderColor: C.danger, color: '#fff', fontWeight: 600 }
      if (kind === 'ghost') return { ...base, border: '1px solid transparent', color: C.sub }
      return base
    }

    const cardStyle = { background: C.card, border: '1px solid ' + C.border, borderRadius: 10 }
    const inputStyle = {
      border: '1px solid ' + C.border,
      borderRadius: 7,
      padding: '5px 8px',
      fontSize: 12.5,
      background: C.card,
      color: C.text,
      outline: 'none',
    }
    const areaStyle = { ...inputStyle, width: '100%', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.8 }

    const fmtBytes = (n) => {
      const v = typeof n === 'number' && n > 0 ? n : 0
      if (v < 1024) return v + ' B'
      if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
      return (v / 1024 / 1024).toFixed(1) + ' MB'
    }
    const fmtChars = (n) => {
      const v = Number(n) || 0
      if (v < 10000) return String(v) + ' 字'
      return (v / 10000).toFixed(1) + ' 万字'
    }
    const fmtTime = (iso) => {
      if (typeof iso !== 'string' || iso === '') return '—'
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return iso
      const p = (n) => String(n).padStart(2, '0')
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    }

    // ── RPC ──────────────────────────────────────────────────
    const rpc = async (a, payload) => {
      // fetch 本身失败时（连接被断、请求体过大被掐），浏览器只会抛一句
      // 「Failed to fetch」，看不出是插件挂了还是网络断了。这里翻译成能查的话。
      let r
      try {
        r = await fetch(API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ a, ...(payload === undefined ? {} : payload) }),
        })
      } catch (e) {
        throw new Error(
          '连不上 dsh 服务（' + String(e && e.message ? e.message : e) + '）。\n' +
            '常见原因：dsh web 刚重启过（刷新页面即可）、请求体太大被断开（大文件走分片上传）、或插件加载失败。',
        )
      }
      let data = null
      try {
        data = await r.json()
      } catch {
        data = null
      }
      if (data === null) throw new Error('服务没响应（HTTP ' + String(r.status) + '）：重启 dsh web 后再试')
      if (data.error !== undefined) throw new Error(String(data.error))
      return data
    }

    // ── 小组件 ────────────────────────────────────────────────
    /**
     * 复制纯文本到剪贴板。
     * GUI 走 navigator.clipboard（127.0.0.1 算安全上下文）；
     * 桌面版是 file://，不是安全上下文，退回 textarea + execCommand。
     */
    const copyText = async (text) => {
      const s = String(text === null || text === undefined ? '' : text)
      if (s === '') throw new Error('没有可复制的内容')
      const nav = globalThis.navigator
      if (nav !== undefined && nav !== null && nav.clipboard !== undefined && nav.clipboard !== null) {
        try {
          await nav.clipboard.writeText(s)
          return s.length
        } catch {
          // 权限被拒就落到下面的老办法
        }
      }
      const el = globalThis.document.createElement('textarea')
      el.value = s
      el.setAttribute('readonly', 'readonly')
      el.style.position = 'fixed'
      el.style.top = '-1000px'
      el.style.opacity = '0'
      globalThis.document.body.appendChild(el)
      el.select()
      let ok = false
      try {
        ok = globalThis.document.execCommand('copy')
      } finally {
        globalThis.document.body.removeChild(el)
      }
      if (ok !== true) throw new Error('浏览器不让复制，手动选中再 Ctrl+C')
      return s.length
    }

    /** 在系统文件管理器里定位文件 */
    const revealPath = async (path) => rpc('path.reveal', { path })

    // ── 小组件 ────────────────────────────────────────────────
    const Chip = ({ tone, children, title, style }) =>
      React.createElement(
        'span',
        {
          title,
          style: {
            fontSize: 11,
            padding: '1px 7px',
            borderRadius: 99,
            border: '1px solid ' + (tone === undefined ? C.border : tone),
            color: tone === undefined ? C.sub : tone,
            whiteSpace: 'nowrap',
            ...(style === undefined || style === null ? {} : style),
          },
        },
        children,
      )

    /**
     * 页面内文本输入弹窗。
     *
     * 为什么不用 window.prompt：桌面版（Electron）不弹原生 prompt，点了完全没反应。
     * 所有需要用户输入名称/字段的操作都走这个弹窗，支持 Enter 确认、Esc 取消和行内报错。
     */
    function TextPromptModal({ kind, title, description, label, value, onChange, placeholder, maxLength, confirmText, busy, error, onConfirm, onCancel }) {
      const confirm = () => {
        if (busy !== true) onConfirm()
      }
      const cancel = () => {
        if (busy !== true) onCancel()
      }
      const onKeyDown = (e) => {
        if ((e.nativeEvent !== undefined && e.nativeEvent.isComposing === true) || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          confirm()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }
      return React.createElement(
        'div',
        {
          'data-text-prompt': kind || title,
          style: { position: 'fixed', inset: 0, zIndex: 1400, background: 'rgba(0,0,0,0.42)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
          onMouseDown: (e) => {
            if (e.target === e.currentTarget) cancel()
          },
        },
        React.createElement(
          'div',
          {
            role: 'dialog',
            'aria-modal': true,
            'aria-label': title,
            style: { width: 'min(460px, 100%)', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 24px 70px rgba(0,0,0,0.4)', overflow: 'hidden' },
          },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '11px 14px', borderBottom: '1px solid ' + C.border } },
            React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700 } }, title),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement(
              'button',
              { type: 'button', disabled: busy === true, onClick: cancel, title: '取消', style: { ...btn('ghost'), padding: '2px 7px', fontSize: 12 } },
              '✕',
            ),
          ),
          React.createElement(
            'div',
            { style: { padding: '12px 14px' } },
            description === undefined || description === '' || description === null
              ? null
              : React.createElement('div', { style: { fontSize: 12, color: C.sub, lineHeight: 1.8, marginBottom: 10, whiteSpace: 'pre-wrap' } }, description),
            React.createElement('label', { style: { display: 'block', fontSize: 11.5, color: C.sub, marginBottom: 4 } }, label || '名称'),
            React.createElement('input', {
              'data-text-prompt-input': kind || title,
              type: 'text',
              value,
              placeholder: placeholder || '',
              maxLength: maxLength === undefined ? 40 : maxLength,
              autoFocus: true,
              disabled: busy === true,
              onChange: (e) => onChange(e.target.value),
              onKeyDown,
              style: { ...inputStyle, width: '100%', boxSizing: 'border-box', fontSize: 13.5, padding: '8px 10px' },
            }),
            error === undefined || error === '' || error === null
              ? null
              : React.createElement('div', { 'data-text-prompt-error': kind || title, role: 'alert', style: { fontSize: 11.5, color: C.danger, marginTop: 8, lineHeight: 1.7 } }, error),
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + C.border } },
            React.createElement('span', { style: { flex: 1, fontSize: 11, color: C.sub } }, busy === true ? '处理中…' : 'Enter 确认 · Esc 取消'),
            React.createElement('button', { type: 'button', 'data-text-prompt-cancel': kind || title, disabled: busy === true, onClick: cancel, style: btn() }, '取消'),
            React.createElement('button', { type: 'button', 'data-text-prompt-confirm': kind || title, disabled: busy === true, onClick: confirm, style: btn('primary') }, busy === true ? '处理中…' : confirmText || '确定'),
          ),
        ),
      )
    }

    /** 书库任务的「类型 / 作者」弹窗（同样替代桌面版不可用的 window.prompt）。 */
    function BookMetaModal({ name, type, author, onType, onAuthor, busy, error, onConfirm, onCancel }) {
      const onKeyDown = (e) => {
        if ((e.nativeEvent !== undefined && e.nativeEvent.isComposing === true) || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          if (busy !== true) onConfirm()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          if (busy !== true) onCancel()
        }
      }
      const field = (labelText, value, onChange, placeholder, testId) =>
        React.createElement(
          'label',
          { style: { display: 'block', marginBottom: 10 } },
          React.createElement('span', { style: { display: 'block', fontSize: 11.5, color: C.sub, marginBottom: 4 } }, labelText),
          React.createElement('input', {
            'data-book-meta': testId,
            type: 'text',
            value,
            placeholder,
            maxLength: 40,
            autoFocus: testId === 'type',
            disabled: busy === true,
            onChange: (e) => onChange(e.target.value),
            onKeyDown,
            style: { ...inputStyle, width: '100%', boxSizing: 'border-box', fontSize: 13.5, padding: '8px 10px' },
          }),
        )
      return React.createElement(
        'div',
        {
          'data-book-meta-dialog': '1',
          style: { position: 'fixed', inset: 0, zIndex: 1400, background: 'rgba(0,0,0,0.42)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
          onMouseDown: (e) => {
            if (e.target === e.currentTarget && busy !== true) onCancel()
          },
        },
        React.createElement(
          'div',
          {
            role: 'dialog',
            'aria-modal': true,
            'aria-label': '设置书库信息',
            style: { width: 'min(460px, 100%)', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 24px 70px rgba(0,0,0,0.4)', overflow: 'hidden' },
          },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '11px 14px', borderBottom: '1px solid ' + C.border } },
            React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '设置书库信息'),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement('button', { type: 'button', disabled: busy === true, onClick: onCancel, title: '取消', style: { ...btn('ghost'), padding: '2px 7px', fontSize: 12 } }, '✕'),
          ),
          React.createElement(
            'div',
            { style: { padding: '12px 14px' } },
            React.createElement('div', { style: { fontSize: 12, color: C.sub, lineHeight: 1.8, marginBottom: 10 } }, '只用于成品书库按类型比较、融合写法，不会改书本文件。' + (name ? '这本书：' + String(name) : '')),
            field('类型（例如：兽人 / 都市 / 悬疑）', type, onType, '可留空', 'type'),
            field('作者（可留空）', author, onAuthor, '可留空', 'author'),
            error === undefined || error === '' || error === null
              ? null
              : React.createElement('div', { 'data-book-meta-error': '1', role: 'alert', style: { fontSize: 11.5, color: C.danger, marginTop: 4, lineHeight: 1.7 } }, error),
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + C.border } },
            React.createElement('span', { style: { flex: 1, fontSize: 11, color: C.sub } }, busy === true ? '处理中…' : 'Enter 确认 · Esc 取消'),
            React.createElement('button', { type: 'button', 'data-book-meta-cancel': '1', disabled: busy === true, onClick: onCancel, style: btn() }, '取消'),
            React.createElement('button', { type: 'button', 'data-book-meta-confirm': '1', disabled: busy === true, onClick: () => { if (busy !== true) onConfirm() }, style: btn('primary') }, busy === true ? '处理中…' : '保存'),
          ),
        ),
      )
    }

    const Empty = ({ children }) =>
      React.createElement('div', { style: { padding: '40px 20px', textAlign: 'center', color: C.sub, fontSize: 13, lineHeight: 1.9 } }, children)

    /**
     * 章节列表的分页和位置记忆。
     *
     * 为什么放模块级：这个对象要活得比 ChapterPage 长。
     * 打开一章再返回、切去别的页再切回来、收起工作台再打开，
     * 都还停在原来那一页、原来那个滚动位置，不会被打回列表最上面。
     * 换书（作品根变了）才重置回第 1 页。
     */
    const chapterListUI = { book: '', page: 1, size: 20, scrollTop: 0, lastChapter: 0 }
    const CHAPTER_PAGE_SIZES = [20, 50, 100]

    /** 页码列表：7 页以内全列，再多就收成 1 … 4 5 6 … 12 */
    const pageNumbers = (cur, total) => {
      const out = []
      if (total <= 7) {
        for (let i = 1; i <= total; i += 1) out.push(i)
        return out
      }
      out.push(1)
      const start = Math.max(2, cur - 1)
      const end = Math.min(total - 1, cur + 1)
      if (start > 2) out.push('…')
      for (let i = start; i <= end; i += 1) out.push(i)
      if (end < total - 1) out.push('…')
      out.push(total)
      return out
    }

    /** 分页条：上一页 ‹ 页码 › 下一页 · 每页几章 */
    function Pager({ page, total, onGo, info, size, onSize }) {
      const num = (active) => ({
        minWidth: 27,
        height: 24,
        padding: '0 7px',
        borderRadius: 7,
        border: '1px solid ' + (active ? C.accent : C.border),
        background: active ? C.accent : 'transparent',
        color: active ? '#fff' : C.text,
        fontSize: 12,
        fontWeight: active ? 600 : 400,
        lineHeight: '22px',
        cursor: 'pointer',
      })
      const jump = (disabled) => ({ ...num(false), color: C.sub, opacity: disabled ? 0.4 : 1, cursor: disabled ? 'default' : 'pointer' })
      return React.createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 7, paddingTop: 8, marginTop: 6, borderTop: '1px solid ' + C.border, flexShrink: 0, flexWrap: 'wrap' } },
        React.createElement('span', { style: { fontSize: 11.5, color: C.sub, whiteSpace: 'nowrap' } }, info),
        React.createElement('div', { style: { flex: 1 } }),
        React.createElement('button', { onClick: () => onGo(page - 1), disabled: page <= 1, style: jump(page <= 1), title: '上一页' }, '‹'),
        ...pageNumbers(page, total).map((n, i) =>
          n === '…'
            ? React.createElement('span', { key: 'gap' + String(i), style: { fontSize: 11.5, color: C.sub } }, '…')
            : React.createElement('button', { key: 'p' + String(n), onClick: () => onGo(n), style: num(n === page), title: '第' + String(n) + ' 页' }, String(n)),
        ),
        React.createElement('button', { onClick: () => onGo(page + 1), disabled: page >= total, style: jump(page >= total), title: '下一页' }, '›'),
        React.createElement('span', { style: { fontSize: 11, color: C.sub, marginLeft: 4, whiteSpace: 'nowrap' } }, '每页'),
        React.createElement(
          'select',
          { value: String(size), onChange: (e) => onSize(Number(e.target.value)), style: { ...inputStyle, padding: '1px 5px', fontSize: 11 }, title: '每页显示几章' },
          ...CHAPTER_PAGE_SIZES.map((n) => React.createElement('option', { key: 'z' + String(n), value: String(n) }, String(n) + ' 章')),
        ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 章节页
    // ══════════════════════════════════════════════════════════
    function ChapterPage({ state, onRefresh, toast }) {
      const readFS =
        state !== null && state.config !== undefined && state.config.readFontSize !== undefined
          ? Number(state.config.readFontSize)
          : 12.5
      const [editing, setEditing] = useState(null) // { chapter, title, text }
      const [busy, setBusy] = useState(false)
      const chapters = state === null ? [] : state.chapters || []
      // 分页 + 位置记忆。状态挂在 chapterListUI 上，开章返回、切页回来都还在原地。
      const bookKey = state !== null && state.project !== null ? String(state.project.dir) : ''
      const [page, setPageState] = useState(chapterListUI.page)
      const [pageSize, setPageSizeState] = useState(chapterListUI.size)
      /**
       * 换书：页码、滚动位置、刚看过的那一章全部归零。
       * 换书时这个组件不会被卸载（只有切页面才会），所以不能靠 useState 的初值，
       * 只能在这里认出「书换了」，就地改一次状态——React 会在本次渲染内立即重渲染，
       * 不会因为滚动位置还是上一本的而把新书列表滚到半截。
       */
      const [bookSeen, setBookSeen] = useState(bookKey)
      if (bookSeen !== bookKey) {
        setBookSeen(bookKey)
        setPageState(1)
        chapterListUI.book = bookKey
        chapterListUI.page = 1
        chapterListUI.scrollTop = 0
        chapterListUI.lastChapter = 0
      }
      /** 列表滚动容器：开章前记位置，返回后放回去 */
      const listRef = useRef(null)
      const totalPages = Math.max(1, Math.ceil(chapters.length / pageSize))
      const curPage = Math.min(Math.max(1, page), totalPages)
      const pageStart = (curPage - 1) * pageSize
      const pageRows = chapters.slice(pageStart, pageStart + pageSize)
      const goPage = (n) => {
        const t = Math.min(Math.max(1, n), totalPages)
        if (t === curPage) return
        chapterListUI.scrollTop = 0
        chapterListUI.page = t
        setPageState(t)
      }
      const changePageSize = (n) => {
        chapterListUI.size = n
        chapterListUI.page = 1
        chapterListUI.scrollTop = 0
        setPageSizeState(n)
        setPageState(1)
      }
      // 删掉最后几章后页码可能越界，拉回最后一页，别停在空页上
      useEffect(() => {
        if (page > totalPages) {
          chapterListUI.page = totalPages
          setPageState(totalPages)
        }
      }, [page, totalPages])
      /**
       * 从正文返回时列表会重新挂载，滚动位置默认回到最上面。
       * 这里在 paint 之前把记下的位置放回去，肉眼看不出跳动。
       */
      React.useLayoutEffect(() => {
        const el = listRef.current
        if (el === null || el === undefined) return
        el.scrollTop = editing === null ? chapterListUI.scrollTop : 0
      }, [editing, curPage, pageSize])
      const editingRef = useRef(null)
      const saveRef = useRef(null)
      editingRef.current = editing
      /** 正文编辑框，用来一键到顶 / 到底 */
      const bodyRef = useRef(null)
      const scrollBody = (where) => {
        const el = bodyRef.current
        if (el === null || el === undefined) return
        el.scrollTop = where === 'top' ? 0 : el.scrollHeight
      }
      // 剧情总结：哪一章正在生成、批量进度
      const [sumBusy, setSumBusy] = useState('')
      const [sumProgress, setSumProgress] = useState(null)
      // 正在查看的那份总结：{ chapter, text, before, exists, editing }
      const [sumView, setSumView] = useState(null)
      // 本地退出确认：有未保存改动时，直接在本组件里问，不依赖外层
      const [askBack, setAskBack] = useState(false)

      // 有未保存的正文改动时，切页面 / 收起工作台都要先问
      useEffect(() => {
        leaveFlow.add('chapter', {
          get: () => {
            const cur = editingRef.current
            if (cur === null) return { dirty: false }
            return {
              dirty: cur.text !== cur.before,
              label: '第' + String(cur.chapter) + '章正文',
              save: () => (saveRef.current === null ? Promise.resolve() : saveRef.current()),
            }
          },
        })
        return () => leaveFlow.add('chapter', null)
      }, [])

      const openChapter = async (chapter) => {
        setBusy(true)
        try {
          const d = await rpc('chapter.get', { chapter })
          chapterListUI.lastChapter = chapter
          setEditing({ chapter, title: d.title, text: d.text, before: d.text, chars: d.chars, path: d.path })
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const save = async () => {
        if (editing === null) return
        setBusy(true)
        try {
          const d = await rpc('chapter.save', { chapter: editing.chapter, text: editing.text })
          toast('已保存（' + String(d.chars) + ' 字），原稿备份在 ' + String(d.backup) + '；剧情总结和追踪资料在后台自动更新中')
          setEditing(null)
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      // 守卫要用到最新的 save，但保存函数每次渲染都会重建，所以挂到 ref 上
      saveRef.current = save

      /** 打开一章的剧情总结来看 */
      const openSummary = async (row) => {
        try {
          const d = await rpc('summary.get', { chapter: row.chapter })
          setSumView({ chapter: row.chapter, text: d.text, before: d.text, exists: d.exists, editing: false })
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 手改后保存 */
      const saveSummary = async () => {
        if (sumView === null) return
        try {
          const d = await rpc('summary.save', { chapter: sumView.chapter, text: sumView.text })
          toast('第' + String(sumView.chapter) + '章总结已保存（' + String(d.chars) + ' 字）')
          setSumView({ ...sumView, before: sumView.text, editing: false })
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 给一章生成剧情总结 */
      const genSummary = async (row, overwrite) => {
        setSumBusy(String(row.chapter))
        try {
          const d = await rpc('summary.generate', { chapter: row.chapter, overwrite: overwrite === true })
          toast('第' + String(row.chapter) + '章总结已生成（' + String(d.chars) + ' 字）' + (d.backup ? '，旧总结已备份' : ''))
          onRefresh()
        } catch (e) {
          toast('第' + String(row.chapter) + '章：' + String(e.message || e))
        } finally {
          setSumBusy('')
        }
      }

      /** 一次补齐所有「有正文没总结」的章 */
      const fillAllSummaries = async () => {
        const todo = chapters.filter((c) => c.hasSummary !== true && c.chars > 0)
        if (todo.length === 0) {
          toast('所有有正文的章节都有剧情总结了')
          return
        }
        if (!window.confirm('要为 ' + String(todo.length) + ' 章补写剧情总结吗？\n\n会调 ' + String(todo.length) + ' 次模型，逐章生成。')) return
        for (let i = 0; i < todo.length; i += 1) {
          const row = todo[i]
          setSumProgress({ done: i, total: todo.length, current: row.chapter })
          setSumBusy(String(row.chapter))
          try {
            await rpc('summary.generate', { chapter: row.chapter })
          } catch (e) {
            toast('第' + String(row.chapter) + '章失败：' + String(e.message || e))
          }
        }
        setSumBusy('')
        setSumProgress(null)
        toast('补写完成：' + String(todo.length) + ' 章')
        onRefresh()
      }

      const del = async (row) => {
        const label = row.title === '' ? '第' + String(row.chapter) + '章' : row.title
        if (!window.confirm('删除「' + label + '」？\n\n正文会移到回收站，能找回；剧情总结也会一起移走。')) return
        setBusy(true)
        try {
          await rpc('chapter.delete', { chapter: row.chapter })
          toast('已移入回收站：' + label)
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      if (editing !== null) {
        return React.createElement(
          'div',
          { style: { position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 9, padding: '0 0 10px', flexShrink: 0 } },
            React.createElement(
              'button',
              {
                onClick: () => {
                  if (editing !== null && editing.text !== editing.before) {
                    setAskBack(true)
                    return
                  }
                  setEditing(null)
                },
                style: btn(),
              },
              '← 返回',
            ),
            React.createElement('div', { style: { fontWeight: 700, fontSize: 14 } }, '第' + String(editing.chapter) + '章 ' + String(editing.title)),
            React.createElement(Chip, null, fmtChars(editing.text.replace(/\s/gu, '').length)),
            editing.text !== editing.before
              ? React.createElement(
                  'span',
                  { style: { fontSize: 11, padding: '1px 7px', borderRadius: 99, border: '1px solid ' + C.warn, background: C.warn, color: '#fff', fontWeight: 600 } },
                  '● 未保存',
                )
              : React.createElement(Chip, { tone: C.ok }, '已保存'),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement('button', { onClick: () => void scrollBody('top'), style: { ...btn(), padding: '2px 9px', fontSize: 11 }, title: '跳到这一章的开头' }, '⤒ 顶'),
            React.createElement('button', { onClick: () => void scrollBody('bottom'), style: { ...btn(), padding: '2px 9px', fontSize: 11 }, title: '跳到这一章的末尾' }, '⤓ 底'),
            React.createElement(
              'button',
              {
                onClick: async () => {
                  try {
                    const n = await copyText(editing.text)
                    toast('已复制本章正文 ' + String(n) + ' 字')
                  } catch (e) {
                    toast(String(e.message || e))
                  }
                },
                style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                title: '把本章正文整段复制到剪贴板',
              },
              '📋 复制',
            ),
            React.createElement(
              'button',
              {
                onClick: async () => {
                  try {
                    const d = await revealPath(editing.path)
                    if (d.opened !== true) toast('系统没打开，路径：' + d.path)
                  } catch (e) {
                    toast(String(e.message || e))
                  }
                },
                style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                title: '在文件管理器里定位本章正文',
              },
              '📂 目录',
            ),
            React.createElement('button', { onClick: () => void save(), disabled: busy || editing.text === editing.before, style: btn('primary') }, busy ? '保存中…' : '保存'),
          ),
          React.createElement('textarea', {
            ref: bodyRef,
            value: editing.text,
            onChange: (e) => setEditing({ ...editing, text: e.target.value }),
            style: { ...areaStyle, flex: 1, minHeight: 0, resize: 'none', fontSize: readFS + 1, lineHeight: 2 },
          }),
          // 有未保存改动时点「← 返回」：就地弹这个，不依赖任何外层组件
          askBack !== true
            ? null
            : React.createElement(
                'div',
                {
                  style: {
                    position: 'absolute',
                    inset: 0,
                    background: 'rgba(0,0,0,0.32)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 10,
                  },
                },
                React.createElement(
                  'div',
                  {
                    style: {
                      width: 'min(400px, 90%)',
                      background: C.card,
                      color: C.text,
                      border: '1px solid ' + C.border,
                      borderRadius: 12,
                      boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
                      padding: 18,
                    },
                  },
                  React.createElement('div', { style: { fontSize: 13.5, fontWeight: 700, marginBottom: 6 } }, '⚠️ 第' + String(editing.chapter) + '章还有没保存的修改'),
                  React.createElement(
                    'div',
                    { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8, marginBottom: 14 } },
                    '离开会丢掉刚才改的内容（' + String(editing.text.replace(/\s/gu, '').length) + ' 字，原稿 ' + String(editing.before.replace(/\s/gu, '').length) + ' 字）。',
                  ),
                  React.createElement(
                    'div',
                    { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                    React.createElement('button', { onClick: () => setAskBack(false), style: btn() }, '取消'),
                    React.createElement(
                      'button',
                      { onClick: () => { setAskBack(false); setEditing(null) }, style: btn('danger') },
                      '不保存',
                    ),
                    React.createElement(
                      'button',
                      {
                        onClick: async () => {
                          setAskBack(false)
                          await save()
                        },
                        disabled: busy,
                        style: btn('primary'),
                      },
                      busy ? '保存中…' : '保存并离开',
                    ),
                  ),
                ),
              ),
        )
      }

      const missingSummary = chapters.filter((c) => c.hasSummary !== true && c.chars > 0).length

      return React.createElement(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        // 顶部工具条
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '0 0 9px', flexShrink: 0, flexWrap: 'wrap' } },
          React.createElement(Chip, null, String(chapters.length) + ' 章'),
          missingSummary > 0
            ? React.createElement(Chip, { tone: C.warn }, String(missingSummary) + ' 章缺剧情总结')
            : React.createElement(Chip, { tone: C.ok }, '剧情总结齐全'),
          sumProgress === null
            ? null
            : React.createElement(Chip, { tone: C.accent }, '正在写第' + String(sumProgress.current) + '章 ' + String(sumProgress.done + 1) + '/' + String(sumProgress.total)),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement(
            'button',
            {
              onClick: () => void fillAllSummaries(),
              disabled: sumBusy !== '' || sumProgress !== null || missingSummary === 0,
              style: btn(missingSummary > 0 ? 'primary' : undefined),
              title: '给所有有正文但没总结的章，一次生成剧情总结',
            },
            sumProgress === null ? '📝 补全缺失总结' + (missingSummary > 0 ? '（' + String(missingSummary) + '）' : '') : '补写中…',
          ),
        ),
        React.createElement(
          'div',
          {
            ref: listRef,
            onScroll: (e) => {
              chapterListUI.scrollTop = e.currentTarget.scrollTop
            },
            style: { flex: 1, minHeight: 0, overflow: 'auto' },
          },
        chapters.length === 0
          ? React.createElement(Empty, null, '还没有章节。\n把正文放进「正文/」或「章节/」目录，文件名带「第N章」就会被认出来。')
          : React.createElement(
              'table',
              { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 } },
              React.createElement(
                'thead',
                null,
                React.createElement(
                  'tr',
                  null,
                  ...['章', '标题', '字数', '状态', '操作'].map((h, i) =>
                    React.createElement(
                      'th',
                      {
                        key: h,
                        style: {
                          textAlign: i === 2 ? 'right' : 'left',
                          padding: '6px 8px',
                          fontSize: 11,
                          color: C.sub,
                          fontWeight: 500,
                          borderBottom: '1px solid ' + C.border,
                          whiteSpace: 'nowrap',
                        },
                      },
                      h,
                    ),
                  ),
                ),
              ),
              React.createElement(
                'tbody',
                null,
                ...pageRows.map((row) =>
                  React.createElement(
                    'tr',
                    {
                      key: 'c' + String(row.chapter),
                      // 刚看过的那一章留一道底色，返回列表一眼能找到刚才在哪
                      style: row.chapter === chapterListUI.lastChapter ? { background: 'rgba(10,132,255,0.07)' } : undefined,
                    },
                    React.createElement('td', { style: { padding: '7px 8px', color: C.sub, borderBottom: '1px solid ' + C.border } }, String(row.chapter)),
                    React.createElement(
                      'td',
                      { style: { padding: '7px 8px', borderBottom: '1px solid ' + C.border } },
                      React.createElement(
                        'span',
                        { onClick: () => void openChapter(row.chapter), style: { cursor: 'pointer', color: C.accent, borderBottom: '1px dashed ' + C.accent + '66' } },
                        row.title === '' ? '第' + String(row.chapter) + '章' : row.title,
                      ),
                    ),
                    React.createElement('td', { style: { padding: '7px 8px', textAlign: 'right', color: C.sub, borderBottom: '1px solid ' + C.border } }, fmtChars(row.chars)),
                    React.createElement(
                      'td',
                      { style: { padding: '7px 8px', borderBottom: '1px solid ' + C.border } },
                      React.createElement(
                        'span',
                        { style: { display: 'inline-flex', gap: 4, flexWrap: 'wrap' } },
                        row.status === 'written'
                          ? React.createElement(
                              'span',
                              {
                                onClick: () => void openChapter(row.chapter),
                                title: '点开看这一章正文',
                                style: {
                                  fontSize: 11,
                                  padding: '1px 7px',
                                  borderRadius: 99,
                                  border: '1px solid ' + C.ok,
                                  color: C.ok,
                                  whiteSpace: 'nowrap',
                                  cursor: 'pointer',
                                },
                              },
                              '有正文 ·',
                            )
                          : React.createElement(Chip, { tone: C.sub }, '缺正文'),
                        row.chars === 0
                          ? null
                          : React.createElement(
                              'span',
                              {
                                onClick: () => void openSummary(row),
                                title: row.hasSummary === true ? '点开看这一章的剧情总结' : '还没有总结，点开可以生成',
                                style: {
                                  fontSize: 11,
                                  padding: '1px 7px',
                                  borderRadius: 99,
                                  border: '1px solid ' + (row.hasSummary === true ? C.ok : C.warn),
                                  color: row.hasSummary === true ? C.ok : C.warn,
                                  whiteSpace: 'nowrap',
                                  cursor: 'pointer',
                                },
                              },
                              row.hasSummary === true ? '有总结 ·' : '缺总结',
                            ),
                      ),
                    ),
                    React.createElement(
                      'td',
                      { style: { padding: '7px 8px', borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' } },
                      React.createElement('button', { onClick: () => void openChapter(row.chapter), disabled: busy, style: { ...btn(), padding: '2px 9px', fontSize: 11.5 } }, '编辑'),
                      React.createElement('button', { onClick: () => void openSummary(row), disabled: busy, style: { ...btn(), padding: '2px 9px', fontSize: 11.5, marginLeft: 6 } }, '看总结'),
                      row.chars === 0
                        ? null
                        : React.createElement(
                            'button',
                            {
                              onClick: () => {
                                if (row.hasSummary === true && !window.confirm('第' + String(row.chapter) + '章已经有总结了，要重写吗？')) return
                                void genSummary(row, row.hasSummary === true)
                              },
                              disabled: sumBusy !== '' || sumProgress !== null,
                              style: {
                                ...btn(),
                                padding: '2px 9px',
                                fontSize: 11.5,
                                marginLeft: 6,
                                color: row.hasSummary === true ? C.accent : C.warn,
                                borderColor: (row.hasSummary === true ? C.accent : C.warn) + '66',
                              },
                              title: row.hasSummary === true ? '重新生成这一章的剧情总结' : '让模型读正文，写这一章的剧情总结',
                            },
                            sumBusy === String(row.chapter) ? '生成中…' : row.hasSummary === true ? '重写总结' : '📝 总结',
                          ),
                      React.createElement('button', { onClick: () => void del(row), disabled: busy, style: { ...btn('danger'), padding: '2px 9px', fontSize: 11.5, marginLeft: 6 } }, '删除'),
                    ),
                  ),
                ),
              ),
            ),
        ),
        // 分页条：只有真的不止一页时才出现，短篇看不出多了一样东西
        chapters.length === 0 || totalPages <= 1
          ? null
          : React.createElement(Pager, {
              page: curPage,
              total: totalPages,
              onGo: (n) => goPage(n),
              info: '第 ' + String(pageStart + 1) + '–' + String(pageStart + pageRows.length) + ' 章 · 共 ' + String(chapters.length) + ' 章',
              size: pageSize,
              onSize: (n) => changePageSize(n),
            }),
        // ── 剧情总结查看层 ──
        sumView === null
          ? null
          : React.createElement(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 950,
                  background: 'rgba(0,0,0,0.30)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 20,
                },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget) setSumView(null)
                },
              },
              React.createElement(
                'div',
                {
                  style: {
                    width: 'min(720px, 100%)',
                    maxHeight: '100%',
                    background: C.card,
                    color: C.text,
                    border: '1px solid ' + C.border,
                    borderRadius: 12,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                  },
                },
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0, flexWrap: 'wrap' } },
                  React.createElement('span', { style: { fontWeight: 700, fontSize: 13 } }, '📝 第' + String(sumView.chapter) + '章 剧情总结'),
                  sumView.exists !== true ? React.createElement(Chip, { tone: C.warn }, '还没有') : null,
                  sumView.editing === true && sumView.text !== sumView.before ? React.createElement(Chip, { tone: C.warn }, '未保存') : null,
                  React.createElement('div', { style: { flex: 1 } }),
                  sumView.editing === true
                    ? React.createElement(
                        React.Fragment,
                        null,
                        React.createElement('button', { onClick: () => setSumView({ ...sumView, text: sumView.before, editing: false }), style: { ...btn(), padding: '3px 10px', fontSize: 11.5 } }, '取消'),
                        React.createElement('button', { onClick: () => void saveSummary(), disabled: sumView.text === sumView.before, style: { ...btn('primary'), marginLeft: 6 } }, '保存'),
                      )
                    : React.createElement(
                        React.Fragment,
                        null,
                        sumView.exists === true
                          ? React.createElement('button', { onClick: () => setSumView({ ...sumView, editing: true }), style: { ...btn(), padding: '3px 10px', fontSize: 11.5 } }, '✎ 手改')
                          : null,
                        React.createElement(
                          'button',
                          {
                            onClick: () => {
                              if (sumView.exists === true && !window.confirm('重写第' + String(sumView.chapter) + '章的总结？旧总结会备份。')) return
                              void genSummary({ chapter: sumView.chapter }, sumView.exists === true).then(async () => {
                                try {
                                  const d = await rpc('summary.get', { chapter: sumView.chapter })
                                  setSumView({ chapter: sumView.chapter, text: d.text, before: d.text, exists: d.exists, editing: false })
                                } catch {
                                  // 刷新失败就留着旧内容，不打断
                                }
                              })
                            },
                            disabled: sumBusy !== '',
                            style: { ...btn(), marginLeft: 6, padding: '3px 10px', fontSize: 11.5, color: C.accent, borderColor: C.accent + '66' },
                          },
                          sumBusy !== '' ? '生成中…' : sumView.exists === true ? '⟳ 重写' : '✨ 生成',
                        ),
                        React.createElement('button', { onClick: () => setSumView(null), style: { ...btn(), marginLeft: 6, padding: '3px 10px', fontSize: 11.5 } }, '关闭'),
                      ),
                ),
                sumView.editing === true
                  ? React.createElement('textarea', {
                      value: sumView.text,
                      onChange: (e) => setSumView({ ...sumView, text: e.target.value }),
                      style: { flex: 1, minHeight: 400, resize: 'none', border: 'none', outline: 'none', padding: '12px 14px', fontSize: 12.5, lineHeight: 1.9, background: 'transparent', color: C.text, fontFamily: 'inherit' },
                    })
                  : React.createElement(
                      'div',
                      { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '12px 14px', fontSize: 12.5, lineHeight: 1.9, whiteSpace: 'pre-wrap' } },
                      sumView.exists !== true
                        ? React.createElement('div', { style: { color: C.sub } }, '这一章还没有剧情总结。点上面的「✨ 生成」，让模型读正文写一份。')
                        : sumView.text,
                    ),
              ),
            ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 候选稿页
    // ══════════════════════════════════════════════════════════
    function DraftsPage({ state, onRefresh, toast }) {
      // 阅读字号：设置里可调，默认 12.5
      const readFS =
        state !== null && state.config !== undefined && state.config.readFontSize !== undefined
          ? Number(state.config.readFontSize)
          : 12.5
      const [groups, setGroups] = useState([])
      const [loading, setLoading] = useState(true)
      const [tabs, setTabs] = useState([])
      const [activeKey, setActiveKey] = useState('')
      const [sel, setSel] = useState({})
      const [busy, setBusy] = useState(false)
      // ── 开新章向导 ──
      const [wiz, setWiz] = useState(null) // null=关闭；否则是向导状态对象
      const abortRef = useRef(false)
      /** 右侧阅读区的滚动容器，用来在换稿时回顶 */
      const readerRef = useRef(null)

      const openWizard = async () => {
        const next = state !== null && state.totals !== undefined ? Number(state.totals.chapters || 0) + 1 : 1
        setWiz({ step: 1, chapter: next, setupText: '', dirCount: 8, extra: '', worldPlay: true, directions: [], picked: {}, progress: { done: 0, total: 0, current: '' }, notice: '', running: false, briefOpen: true, briefRefresh: 0, briefWidth: 460 })
        try {
          const st = await rpc('newchapter.status', { chapter: next })
          setWiz((cur) => (cur === null ? cur : { ...cur, setupText: st.setupText, existed: st.candidates }))
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 把「下一章往哪写」的一条建议填进额外要求（不覆盖已写的内容） */
      const fillExtra = (text) => {
        const line = String(text || '').trim()
        if (line === '') return
        setWiz((cur) => {
          if (cur === null) return cur
          const base = String(cur.extra || '').trim()
          if (base.includes(line)) return cur
          return { ...cur, extra: base === '' ? line : base + '\n' + line }
        })
        toast('已填进「额外要求」')
      }

      const closeWizard = () => {
        abortRef.current = true
        setWiz(null)
      }

      const wizPatch = (patch) => setWiz((cur) => (cur === null ? cur : { ...cur, ...patch }))

      const wizChapter = async (n) => {
        const chapter = Number(n) || 1
        wizPatch({ chapter })
        try {
          const st = await rpc('newchapter.status', { chapter })
          wizPatch({ setupText: st.setupText, existed: st.candidates })
        } catch {
          // 读不到就留着现在的设定，不影响继续
        }
      }

      /**
       * 让模型去书里找：大纲（本章原样字段 + 前后章）、设定、人物卡（含人物关系）、
       * 台账、上一章总结，翻一遍拼成「本章设定」填进输入框。只搬运，不规划。
       */
      const wizSetupDraft = async () => {
        if (wiz === null) return
        const cur = String(wiz.setupText || '')
        const looksEmpty = cur.trim() === '' || cur.includes('这里写「这一章要干什么」')
        if (!looksEmpty && !window.confirm('这一章已经写了设定。\n\n要用模型从书里找到的内容替换掉吗？（原内容不会另存，想留就先复制一份）')) return
        wizPatch({ setupBusy: true, notice: '正在翻大纲、设定和人物卡…' })
        try {
          const d = await rpc('newchapter.setupDraft', { chapter: wiz.chapter })
          // 顺手让右侧体检重算：生成的内容已经落盘，不刷新的话它还会说"本章设定还是空的"
          wizPatch({ setupText: d.text, setupBusy: false, notice: d.notice, briefRefresh: (wiz.briefRefresh || 0) + 1 })
        } catch (e) {
          wizPatch({ setupBusy: false, notice: String(e.message || e) })
        }
      }

      /** 清空本章设定：连落盘的那份一起删，回到最开始那份空模板（体检随后又会说"本章设定还是空的"） */
      const wizSetupClear = async () => {
        if (wiz === null) return
        const cur = String(wiz.setupText || '')
        const looksEmpty = cur.trim() === '' || cur.includes('这里写「这一章要干什么」')
        if (!looksEmpty && !window.confirm('清空本章设定？\n\n会删掉已经保存的这份（想再要回来，可以点「🔍 让模型去书里找」重新生成）。')) return
        wizPatch({ setupBusy: true, notice: '清空中…' })
        try {
          const d = await rpc('setup.reset', { chapter: wiz.chapter })
          wizPatch({ setupText: d.text, setupBusy: false, notice: '已清空，回到最开始的样子', briefRefresh: (wiz.briefRefresh || 0) + 1 })
        } catch (e) {
          wizPatch({ setupBusy: false, notice: String(e.message || e) })
        }
      }

      const wizDirections = async () => {
        if (wiz === null) return
        wizPatch({ running: true, notice: '正在让模型给方向…' })
        try {
          const d = await rpc('newchapter.directions', { chapter: wiz.chapter, count: wiz.dirCount, extra: wiz.extra, setupText: wiz.setupText })
          // 服务端已按 count 截断；客户端再兜一层，防止旧服务端多给时全部自动勾上。
          const want = Math.max(3, Math.min(16, Number(wiz.dirCount) || 8))
          const dirs = (Array.isArray(d.directions) ? d.directions : []).slice(0, want)
          const picked = {}
          for (const x of dirs) picked[x.index] = true
          wizPatch({
            step: 2,
            directions: dirs,
            picked,
            packInfo: d.packInfo,
            running: false,
            notice: '方向来自 ' + String(d.model) + '（写作包 ' + String(d.packChars) + ' 字）',
          })
        } catch (e) {
          wizPatch({ running: false, notice: String(e.message || e) })
        }
      }

      const wizWrite = async () => {
        if (wiz === null) return
        const chosen = wiz.directions.filter((x) => wiz.picked[x.index] === true)
        if (chosen.length === 0) {
          wizPatch({ notice: '一个方向都没勾' })
          return
        }
        abortRef.current = false
        wizPatch({ step: 3, running: true, notice: '', progress: { done: 0, total: chosen.length, current: '' } })
        // 世界涌现硬规矩：先匹配人物卡、每个出场角色一个子智能体预演；预演没跑成/没有角色就不许写稿。
        wizPatch({ notice: '🌊 世界涌现（强制）：只给本章会出现的角色临时绑定角色子智能体，按分场戏份轮流扮演；演完自己最后一场就结束释放，再轮到其他角色…' })
        let wp
        try {
          wp = await rpc('newchapter.worldPlay', { chapter: wiz.chapter, setupText: wiz.setupText })
          if (wp.skipped === true) throw new Error(String(wp.notice || '还没有可扮演的角色'))
        } catch (e) {
          wizPatch({ running: false, step: 2, notice: '⛔ 世界涌现硬规矩未通过，已停止写稿：' + String(e.message || e) + '。请先在人物卡或「本章设定 · 出场人物」写清角色再重试。' })
          return
        }
        const wpAgents = Array.isArray(wp.agents) && wp.agents.length > 0 ? wp.agents : Array.isArray(wp.roles) ? wp.roles : []
        wizPatch({ notice: '🌊 世界涌现：本章临时绑定 ' + String(wpAgents.length) + ' 个角色子智能体，已按 ' + String(Array.isArray(wp.scenes) ? wp.scenes.length : 0) + ' 场戏份轮流扮演，各自最后一场后结束释放；接下来逐篇写候选：每篇写完先自动审校 → 修订 → 复检，再做角色校验，通过后才写入并展示…' })
        const others = wiz.directions.filter((x) => wiz.picked[x.index] !== true).map((x) => x.name)
        let done = 0
        const auditResults = []
        for (const dir of chosen) {
          if (abortRef.current) break
          wizPatch({ progress: { done, total: chosen.length, current: dir.name } })
          try {
            const d = await rpc('newchapter.draft', { chapter: wiz.chapter, direction: dir, index: dir.index, others, setupText: wiz.setupText, extra: wiz.extra })
            if (d !== null && d.audit) auditResults.push({ name: String(d.name || dir.name), passed: d.audit.passed === true, high: d.audit.high || 0, medium: d.audit.medium || 0, repaired: d.audit.repaired === true, roles: Array.isArray(d.audit.roles) ? d.audit.roles : [], qualityPassed: d.quality ? d.quality.passed === true : false, qualityRevisions: d.quality ? Number(d.quality.revisions) || 0 : 0 })
            done += 1
            wizPatch({ progress: { done, total: chosen.length, current: dir.name } })
          } catch (e) {
            wizPatch({ notice: '「' + String(dir.name) + '」没写成：' + String(e.message || e) })
          }
        }
        wizPatch({ running: false, step: 4, progress: { done, total: chosen.length, current: '' }, auditResults })
        await load()
      }

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('drafts.list')
          setGroups(d.groups || [])
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [toast])

      useEffect(() => {
        void load()
      }, [load])

      // 顶栏刷新时也重读回收站
      useEffect(() => {
        const h = () => {
          void load()
        }
        window.addEventListener('novel-studio:refresh', h)
        return () => window.removeEventListener('novel-studio:refresh', h)
      }, [load])

      /**
       * 换一篇候选稿时把阅读区拉回顶部。
       * 阅读器只有一套滚动容器，不重置就会继承上一篇「滚到底」的位置，
       * 表现为刚点开新稿却停在末尾。
       */
      useEffect(() => {
        const el = readerRef.current
        if (el !== null && el !== undefined) el.scrollTop = 0
      }, [activeKey])

      /** 'top' 回顶；'bottom' 到底 */
      const scrollReader = (where) => {
        const el = readerRef.current
        if (el === null || el === undefined) return
        el.scrollTop = where === 'top' ? 0 : el.scrollHeight
      }

      const active = tabs.find((x) => x.key === activeKey) || null
      const keyOf = (chapter, name) => String(chapter) + '|' + name

      const openTab = async (chapter, name) => {
        const key = keyOf(chapter, name)
        if (tabs.some((x) => x.key === key)) {
          setActiveKey(key)
          return
        }
        setBusy(true)
        try {
          const d = await rpc('draft.read', { chapter, name })
          setTabs((prev) => [...prev, { key, chapter, name, path: d.path, segments: d.segments, segMarks: d.segMarks, segPicks: d.segPicks, chars: d.chars }])
          setActiveKey(key)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const closeTab = (key) => {
        setTabs((prev) => {
          const next = prev.filter((x) => x.key !== key)
          if (activeKey === key) setActiveKey(next.length === 0 ? '' : next[next.length - 1].key)
          return next
        })
      }

      /** 勾/取消一段进合稿。和 👍/👎 完全分开。 */
      const pickSeg = async (tab, index, picked) => {
        try {
          const d = await rpc('draft.pick', { chapter: tab.chapter, name: tab.name, index, picked })
          setTabs((prev) => prev.map((x) => (x.key === tab.key ? { ...x, segPicks: d.segPicks } : x)))
          setGroups((prev) =>
            prev.map((g) => ({
              ...g,
              items: g.items.map((it) => (it.name === tab.name && g.chapter === tab.chapter ? { ...it, picked: d.pickCount } : it)),
            })),
          )
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 一篇候选稿：全勾 / 全不勾进合稿 */
      const pickWhole = async (tab, picked) => {
        try {
          const d = await rpc('draft.pickAll', { chapter: tab.chapter, name: tab.name, picked })
          setTabs((prev) => prev.map((x) => (x.key === tab.key ? { ...x, segPicks: d.segPicks } : x)))
          setGroups((prev) =>
            prev.map((g) => ({
              ...g,
              items: g.items.map((it) => (it.name === tab.name && g.chapter === tab.chapter ? { ...it, picked: d.pickCount } : it)),
            })),
          )
          toast(picked ? '本篇 ' + String(d.count) + ' 段已勾进合稿' : '已全部取消勾选')
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const markSeg = async (tab, index, mark) => {
        const cur = tab.segMarks[index]
        const next = cur === mark ? null : mark
        try {
          const d = await rpc('draft.mark', { chapter: tab.chapter, name: tab.name, index, mark: next })
          setTabs((prev) => prev.map((x) => (x.key === tab.key ? { ...x, segMarks: d.segMarks } : x)))
          setGroups((prev) =>
            prev.map((g) => ({
              ...g,
              items: g.items.map((it) => (it.name === tab.name && g.chapter === tab.chapter ? { ...it, good: d.goodCount, bad: d.badCount, marked: d.goodCount + d.badCount } : it)),
            })),
          )
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const markWhole = async (tab, mark) => {
        try {
          const d = await rpc('draft.mark', { chapter: tab.chapter, name: tab.name, whole: true, mark })
          setTabs((prev) => prev.map((x) => (x.key === tab.key ? { ...x, segMarks: d.segMarks } : x)))
          await load()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const merge = async (tab) => {
        if (!window.confirm('把第' + String(tab.chapter) + '章里**勾选**的段落按顺序拼起来，写入正文？\n\n勾选＝这一段进合稿；👍/👎 只影响偏好档案，不参与合稿。\n原稿会自动备份。')) return
        setBusy(true)
        try {
          const d = await rpc('draft.merge', { chapter: tab.chapter })
          const fileName = String(d.path === undefined ? '' : d.path).split(/[\\/]/u).pop()
          toast(
            (d.created === true ? '已新建正文 ' : '已写入 ') +
              fileName +
              '：' +
              String(d.chars) +
              ' 字（' +
              String(d.picked) +
              ' 段）' +
              (d.backup ? '，原稿已备份' : '') +
              '；剧情总结、角色状态、道具与伏笔、人物卡在后台自动更新',
          )
          onRefresh()
          await load()
        } catch (e) {
          toast(String(e.message || e))
          await load().catch(() => {})
        } finally {
          setBusy(false)
        }
      }

      const delChecked = async () => {
        const items = []
        for (const g of groups) for (const it of g.items) if (sel[keyOf(g.chapter, it.name)] === true) items.push({ chapter: g.chapter, name: it.name })
        if (items.length === 0) return
        // 按章列出将删多少篇——全选是跨章生效的，别让人以为只清当前这一章
        const byChapter = new Map()
        for (const it of items) byChapter.set(it.chapter, (byChapter.get(it.chapter) || 0) + 1)
        const detail = [...byChapter.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([ch, n]) => '第' + String(ch) + '章 ' + String(n) + ' 篇')
          .join(' · ')
        if (!window.confirm('删除选中的 ' + String(items.length) + ' 篇候选稿？\n\n' + detail + '\n\n会移入回收站的「候选稿」分区，能找回。')) return
        setBusy(true)
        try {
          const d = await rpc('drafts.delete', { items })
          const killed = new Set(items.map((x) => keyOf(x.chapter, x.name)))
          setTabs((prev) => prev.filter((x) => !killed.has(x.key)))
          setSel({})
          toast('已删除 ' + String(d.movedCount) + ' 篇')
          await load()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const selCount = Object.keys(sel).filter((k) => sel[k] === true).length

      // ── 批量勾选（删除用）─────────────────────────────────
      /** 一组（一章）里所有候选稿的 key */
      const keysOfGroup = (g) => g.items.map((it) => keyOf(g.chapter, it.name))
      /** 全部候选稿的 key */
      const allKeys = () => {
        const out = []
        for (const g of groups) for (const k of keysOfGroup(g)) out.push(k)
        return out
      }
      const groupAllOn = (g) => {
        const ks = keysOfGroup(g)
        return ks.length > 0 && ks.every((k) => sel[k] === true)
      }
      const allOn = () => {
        const ks = allKeys()
        return ks.length > 0 && ks.every((k) => sel[k] === true)
      }
      /** on=true 全选这一章；false 取消这一章 */
      const setGroupSel = (g, on) => {
        const next = { ...sel }
        for (const k of keysOfGroup(g)) {
          if (on === true) next[k] = true
          else delete next[k]
        }
        setSel(next)
      }
      /** on=true 全选所有章；false 全部取消 */
      const setAllSel = (on) => {
        if (on !== true) {
          setSel({})
          return
        }
        const next = {}
        for (const k of allKeys()) next[k] = true
        setSel(next)
      }

      return React.createElement(
        'div',
        { style: { position: 'relative', display: 'flex', height: '100%', minHeight: 0, gap: 12 } },
        // 左：候选稿列表
        React.createElement(
          'div',
          { style: { width: 320, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0, ...cardStyle } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
            React.createElement('span', { style: { fontSize: 12, fontWeight: 600 } }, '候选稿'),
            React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, '共 ' + String(groups.reduce((s, g) => s + g.items.length, 0)) + ' 篇'),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement('button', { onClick: () => void openWizard(), disabled: busy, style: { ...btn('primary'), padding: '3px 9px', fontSize: 11 } }, '✍️ 开新章'),
            React.createElement('button', { onClick: () => void load(), disabled: busy, style: { ...btn(), padding: '2px 8px', fontSize: 11 } }, '↻'),
          ),
          React.createElement(
            'div',
            { style: { flex: 1, minHeight: 0, overflow: 'auto' } },
            loading
              ? React.createElement('div', { style: { padding: 14, color: C.sub, fontSize: 12 } }, '读取中…')
              : groups.length === 0
                ? React.createElement('div', { style: { padding: 14, color: C.sub, fontSize: 12, lineHeight: 1.8 } }, '还没有候选稿。\n在设置里设好候选目录后，用「开新章」生成。')
                : groups.map((g) =>
                    React.createElement(
                      'div',
                      { key: 'g' + String(g.chapter) },
                      React.createElement(
                        'div',
                        { style: { padding: '6px 10px', fontSize: 11, fontWeight: 600, color: C.sub, background: C.rail, borderBottom: '1px solid ' + C.border, display: 'flex', alignItems: 'center', gap: 6 } },
                        React.createElement('input', {
                          type: 'checkbox',
                          checked: groupAllOn(g),
                          onChange: (e) => setGroupSel(g, e.target.checked),
                          title: '勾选＝选中这一章的全部候选稿（待删除）',
                          style: { margin: 0 },
                        }),
                        React.createElement('span', null, '第' + String(g.chapter) + '章 · ' + String(g.items.length) + ' 篇'),
                      ),
                      ...g.items.map((it) => {
                        const key = keyOf(g.chapter, it.name)
                        const isOpen = tabs.some((x) => x.key === key)
                        return React.createElement(
                          'div',
                          {
                            key: it.name,
                            style: {
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '6px 10px',
                              borderBottom: '1px solid ' + C.border,
                              background: activeKey === key ? 'rgba(10,132,255,0.09)' : 'transparent',
                            },
                          },
                          React.createElement('input', {
                            type: 'checkbox',
                            checked: sel[key] === true,
                            onChange: (e) => setSel({ ...sel, [key]: e.target.checked }),
                            title: '勾选＝待删除',
                          }),
                          React.createElement(
                            'div',
                            {
                              onDoubleClick: () => void openTab(g.chapter, it.name),
                              onClick: () => {
                                if (isOpen) setActiveKey(key)
                              },
                              title: '双击打开',
                              style: {
                                flex: 1,
                                minWidth: 0,
                                fontSize: 11.5,
                                cursor: 'pointer',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                color: isOpen ? C.accent : 'inherit',
                              },
                            },
                            it.name,
                          ),
                          it.good > 0 ? React.createElement(Chip, { tone: C.ok }, '👍' + String(it.good)) : null,
                          it.bad > 0 ? React.createElement(Chip, { tone: C.danger }, '👎' + String(it.bad)) : null,
                          it.worldAudit
                            ? React.createElement(
                                Chip,
                                { tone: it.worldAudit.passed === true ? C.ok : C.danger, title: it.worldAudit.passed === true ? '角色一致性校验通过' : '角色一致性校验未通过（不能合稿）' },
                                it.worldAudit.passed === true ? '角色✓' : '角色✗' + String(it.worldAudit.high || 0),
                              )
                            : React.createElement(Chip, { tone: C.sub, title: '旧候选未做发布前审校；合稿时仍会按需角色审核（只审正文里出现的角色）' }, '合稿时审'),
                        )
                      }),
                    ),
                  ),
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 7, padding: '7px 10px', borderTop: '1px solid ' + C.border, flexShrink: 0 } },
            React.createElement(
              'button',
              {
                onClick: () => setAllSel(allOn() !== true),
                disabled: busy || groups.length === 0,
                title: allOn() === true ? '取消全部勾选' : '勾选全部候选稿',
                style: { ...btn(), padding: '2px 8px', fontSize: 11 },
              },
              allOn() === true ? '取消全选' : '全选全部（' + String(allKeys().length) + '）',
            ),
            React.createElement('span', { style: { flex: 1, fontSize: 11, color: C.sub } }, selCount === 0 ? '未勾选' : '已勾选 ' + String(selCount) + ' 篇'),
            React.createElement('button', { onClick: () => void delChecked(), disabled: busy || selCount === 0, style: { ...btn('danger'), padding: '3px 9px', fontSize: 11.5 } }, '🗑 删除'),
          ),
        ),
        // 右：阅读器
        React.createElement(
          'div',
          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, position: 'relative', ...cardStyle } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 4, padding: '6px 10px', borderBottom: '1px solid ' + C.border, overflowX: 'auto', flexShrink: 0, minHeight: 38 } },
            tabs.length === 0
              ? React.createElement('span', { style: { color: C.sub, fontSize: 11.5 } }, '双击左边的文件名打开，可同时开多篇')
              : tabs.map((x) =>
                  React.createElement(
                    'div',
                    {
                      key: x.key,
                      onClick: () => setActiveKey(x.key),
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '3px 8px',
                        borderRadius: 7,
                        border: '1px solid ' + (activeKey === x.key ? C.accent : C.border),
                        background: activeKey === x.key ? 'rgba(10,132,255,0.09)' : 'transparent',
                        fontSize: 11,
                        whiteSpace: 'nowrap',
                        cursor: 'pointer',
                      },
                    },
                    React.createElement('span', { style: { color: activeKey === x.key ? C.accent : C.sub } }, x.name.replace(/\.txt$/iu, '')),
                    React.createElement('span', { onClick: (e) => { e.stopPropagation(); closeTab(x.key) }, style: { color: C.sub, fontWeight: 700, padding: '0 2px' } }, '×'),
                  ),
                ),
          ),
          active === null
            ? null
            : React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 7, padding: '6px 10px', borderBottom: '1px solid ' + C.border, flexShrink: 0, flexWrap: 'wrap' } },
                React.createElement('span', { style: { fontSize: 11, color: C.sub } }, String(active.segments.length) + ' 段　👍' + String(active.segMarks.filter((m) => m === 'good').length) + '　👎' + String(active.segMarks.filter((m) => m === 'bad').length)),
                React.createElement('div', { style: { flex: 1 } }),
                React.createElement('button', { onClick: () => void pickWhole(active, true), disabled: busy, style: { ...btn(), padding: '2px 8px', fontSize: 11 }, title: '把本篇所有段都勾进合稿' }, '☑ 全勾本篇'),
                React.createElement('button', { onClick: () => void pickWhole(active, false), disabled: busy, style: { ...btn(), padding: '2px 8px', fontSize: 11 }, title: '取消本篇所有勾选' }, '☐ 全不勾'),
                React.createElement('button', { onClick: () => void markWhole(active, null), disabled: busy, style: { ...btn(), padding: '2px 8px', fontSize: 11 } }, '清空'),
                // 一键到顶 / 到底：放工具栏里，不压在正文上
                React.createElement('button', { onClick: () => scrollReader('top'), style: { ...btn(), padding: '2px 8px', fontSize: 11 }, title: '跳到这篇的开头' }, '⤒ 顶'),
                React.createElement('button', { onClick: () => scrollReader('bottom'), style: { ...btn(), padding: '2px 8px', fontSize: 11 }, title: '跳到这篇的末尾' }, '⤓ 底'),
                React.createElement(
                  'button',
                  {
                    onClick: async () => {
                      try {
                        const n = await copyText(active.segments.join('\n\n'))
                        toast('已复制本篇 ' + String(n) + ' 字')
                      } catch (e) {
                        toast(String(e.message || e))
                      }
                    },
                    style: { ...btn(), padding: '2px 8px', fontSize: 11 },
                    title: '把这篇候选稿整段复制到剪贴板（分享给别人用这个）',
                  },
                  '📋 复制',
                ),
                React.createElement(
                  'button',
                  {
                    onClick: async () => {
                      try {
                        const d = await revealPath(active.path)
                        if (d.opened !== true) toast('系统没打开，路径：' + d.path)
                      } catch (e) {
                        toast(String(e.message || e))
                      }
                    },
                    style: { ...btn(), padding: '2px 8px', fontSize: 11 },
                    title: '在文件管理器里定位这篇候选稿',
                  },
                  '📂 目录',
                ),
                React.createElement('button', { onClick: () => void merge(active), disabled: busy, style: btn('primary') }, '📕 合稿定稿'),
              ),
          React.createElement(
            'div',
            {
              ref: readerRef,
              style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '8px 12px' },
            },
            active === null
              ? null
              : active.segments.map((seg, i) => {
                  const mk = active.segMarks[i]
                  const pk = active.segPicks !== undefined && active.segPicks[i] === true
                  const bg = mk === 'good' ? 'rgba(52,199,89,0.13)' : mk === 'bad' ? 'rgba(255,59,48,0.11)' : 'transparent'
                  // 勾进合稿的段左边竖条用蓝色，和 👍 的绿区分开
                  const bar = pk ? C.accent : mk === 'good' ? C.ok : mk === 'bad' ? C.danger : 'transparent'
                  return React.createElement(
                    'div',
                    {
                      key: 's' + String(i),
                      style: { display: 'flex', gap: 7, padding: '5px 7px', marginBottom: 2, borderRadius: 6, background: bg, borderLeft: '3px solid ' + bar },
                    },
                    React.createElement(
                      'button',
                      {
                        onClick: () => void pickSeg(active, i, !pk),
                        title: pk ? '已勾进合稿（点掉就不进）' : '勾上：这段进合稿',
                        style: {
                          flexShrink: 0,
                          width: 15,
                          height: 15,
                          marginTop: 4,
                          padding: 0,
                          borderRadius: 4,
                          border: '1.5px solid ' + (pk ? C.accent : C.border),
                          background: pk ? C.accent : 'transparent',
                          color: '#fff',
                          fontSize: 10,
                          lineHeight: 1,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          transition: 'background 0.12s, border-color 0.12s',
                        },
                      },
                      pk ? '✓' : '',
                    ),
                    React.createElement('span', { style: { color: C.sub, fontSize: 10, flexShrink: 0, paddingTop: 3, minWidth: 20, textAlign: 'right' } }, String(i + 1)),
                    React.createElement('div', { style: { flex: 1, minWidth: 0, fontSize: readFS, lineHeight: 1.9, whiteSpace: 'pre-wrap' } }, seg),
                    React.createElement(
                      'div',
                      { style: { display: 'flex', gap: 3, flexShrink: 0 } },
                      React.createElement(
                        'button',
                        {
                          onClick: () => void markSeg(active, i, 'good'),
                          title: mk === 'good' ? '取消' : '标为好',
                          style: {
                            border: '1px solid ' + (mk === 'good' ? C.ok : C.border),
                            background: mk === 'good' ? C.ok : 'transparent',
                            color: mk === 'good' ? '#fff' : C.sub,
                            borderRadius: 6,
                            padding: '1px 5px',
                            fontSize: 11,
                            cursor: 'pointer',
                          },
                        },
                        '👍',
                      ),
                      React.createElement(
                        'button',
                        {
                          onClick: () => void markSeg(active, i, 'bad'),
                          title: mk === 'bad' ? '取消' : '标为不好',
                          style: {
                            border: '1px solid ' + (mk === 'bad' ? C.danger : C.border),
                            background: mk === 'bad' ? C.danger : 'transparent',
                            color: mk === 'bad' ? '#fff' : C.sub,
                            borderRadius: 6,
                            padding: '1px 5px',
                            fontSize: 11,
                            cursor: 'pointer',
                          },
                        },
                        '👎',
                      ),
                    ),
                  )
                }),
          ),
        ),
        // ── 开新章向导（覆盖层，不离开本页，状态不会丢）──
        wiz === null
          ? null
          : React.createElement(
              'div',
              {
                style: {
                  position: 'absolute',
                  inset: 0,
                  background: 'rgba(0,0,0,0.30)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  zIndex: 5,
                },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget && wiz.running !== true) closeWizard()
                },
              },
              React.createElement(
                'div',
                {
                  style: {
                    width: wiz.briefOpen === false ? 'min(760px, 100%)' : 'min(' + String(360 + (wiz.briefWidth || 460) + 36) + 'px, 100%)',
                    height: 'min(780px, calc(100vh - 32px))',
                    maxHeight: '100%',
                    background: C.card,
                    border: '1px solid ' + C.border,
                    borderRadius: 12,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                  },
                },
                // 标题 + 步骤
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { fontWeight: 700, fontSize: 13 } }, '✍️ 开新章'),
                  ...['这一章写什么', '方向', '写候选', '完成'].map((label, i) =>
                    React.createElement(
                      'span',
                      {
                        key: 'st' + String(i),
                        style: {
                          fontSize: 11,
                          padding: '1px 8px',
                          borderRadius: 99,
                          border: '1px solid ' + (wiz.step === i + 1 ? C.accent : C.border),
                          color: wiz.step === i + 1 ? C.accent : C.sub,
                        },
                      },
                      String(i + 1) + ' ' + label,
                    ),
                  ),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement(
                    'button',
                    {
                      onClick: () => wizPatch({ briefOpen: wiz.briefOpen === false }),
                      title: wiz.briefOpen === false ? '展开右侧的开章体检' : '收起右侧，窗口变窄',
                      style: {
                        ...btn(),
                        padding: '2px 9px',
                        fontSize: 11.5,
                        ...(wiz.briefOpen === false ? { borderColor: C.accent, color: C.accent, fontWeight: 700 } : {}),
                      },
                    },
                    wiz.briefOpen === false ? '▸ 展开体检' : '▾ 收起体检',
                  ),
                  React.createElement(
                    'button',
                    { onClick: () => closeWizard(), disabled: wiz.running === true, style: { ...btn(), padding: '2px 9px', fontSize: 11.5 } },
                    wiz.running === true ? '写稿中…' : '关闭',
                  ),
                ),
                // 主体：左向导 + 右开章体检（窗口不够宽时自动上下堆叠）
                React.createElement(
                  'div',
                  {
                    style: {
                      flex: '1 1 0',
                      minHeight: 0,
                      display: 'flex',
                      flexWrap: 'nowrap',
                      alignItems: 'stretch',
                      overflow: 'hidden',
                    },
                  },
                  // 左：向导内容
                  React.createElement(
                  'div',
                  {
                    style: {
                      flex: '1 1 auto',
                      minWidth: 360,
                      padding: 14,
                      alignSelf: 'stretch',
                      minHeight: 0,
                      overflowY: 'auto',
                      overscrollBehavior: 'contain',
                      boxSizing: 'border-box',
                    },
                  },
                  // 第一步
                  wiz.step === 1
                    ? React.createElement(
                        'div',
                        null,
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 4 } }, '章号'),
                        React.createElement('input', {
                          type: 'number',
                          value: wiz.chapter,
                          min: 1,
                          onChange: (e) => void wizChapter(e.target.value),
                          style: { ...inputStyle, width: 100 },
                        }),
                        wiz.existed > 0 ? React.createElement('span', { style: { fontSize: 11, color: C.warn, marginLeft: 8 } }, '这一章已有 ' + String(wiz.existed) + ' 篇候选稿') : null,
                        React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, margin: '12px 0 4px', flexWrap: 'wrap' } },
                          React.createElement('div', { style: { fontSize: 11.5, color: C.sub } }, '本章设定（会进写作包第①节，也是写候选的依据）'),
                          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                            React.createElement(
                              'button',
                              {
                                onClick: () => void wizSetupClear(),
                                disabled: wiz.setupBusy === true,
                                title: '删掉这份本章设定，回到最开始那份空模板（体检也会跟着回到「还没写」）',
                                style: { ...btn(), padding: '1px 9px', fontSize: 11 },
                              },
                              '清空',
                            ),
                            React.createElement(
                              'button',
                              {
                                onClick: () => void wizSetupDraft(),
                                disabled: wiz.setupBusy === true,
                                title: '去 大纲 / 设定 / 人物卡 / 台账 里找跟这一章有关的东西，整理成本章设定',
                                style: { ...btn(), padding: '1px 9px', fontSize: 11, color: C.accent, borderColor: C.accent + '55' },
                              },
                              wiz.setupBusy === true ? '正在翻书…' : '🔍 让模型去书里找',
                            ),
                          ),
                        ),
                        React.createElement('textarea', {
                          value: wiz.setupText,
                          onChange: (e) => wizPatch({ setupText: e.target.value }),
                          rows: 10,
                          style: { ...areaStyle, fontSize: 12 },
                        }),
                        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
                          React.createElement('span', { style: { fontSize: 11.5, color: C.sub } }, '要几个方向'),
                          React.createElement('input', {
                            type: 'number',
                            value: wiz.dirCount,
                            min: 3,
                            max: 16,
                            onChange: (e) => wizPatch({ dirCount: Number(e.target.value) }),
                            style: { ...inputStyle, width: 80 },
                          }),
                          React.createElement('span', { style: { fontSize: 11, color: C.sub } }, '3—16，建议 8'),
                        ),
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, margin: '10px 0 4px' } }, '额外要求（可选）'),
                        React.createElement('textarea', {
                          value: wiz.extra,
                          onChange: (e) => wizPatch({ extra: e.target.value }),
                          rows: 3,
                          placeholder: '例如：这一章要压住节奏，不要出现第二个角色；结尾要留钩子',
                          style: { ...areaStyle, fontSize: 12 },
                        }),
                        React.createElement(
                          'div',
                          { style: { marginTop: 10, fontSize: 11.5, color: C.sub, lineHeight: 1.7, padding: '7px 9px', borderRadius: 8, border: '1px solid ' + C.ok + '44', background: 'rgba(52,199,89,0.05)' } },
                          '🌊 世界涌现（强制，不能关闭）：只给这一章会出现的角色临时绑定角色子智能体（按人物卡快照）；先排分场戏份，再按场次轮流扮演——一个角色演完自己的戏份、后面没有他就结束/释放，再轮到其他角色（下一章重新绑定）。每篇候选写完后先自动审校（底线卡：主语清楚、口语大白话、生活逻辑、动机、不照抄预演、读者能读懂）→ 有问题先修订并复检 → 再做角色一致性校验；未通过就不写入候选列表，不再让你先读到一堆半成品。没有可扮演的角色时会停止写稿。',
                        ),
                        React.createElement(
                          'button',
                          { onClick: () => void wizDirections(), disabled: wiz.running === true, style: { ...btn('primary'), marginTop: 14 } },
                          wiz.running === true ? '模型思考中…' : '✨ 让模型给方向',
                        ),
                      )
                    : null,
                  // 第二步：方向清单
                  wiz.step === 2
                    ? React.createElement(
                        'div',
                        null,
                        wiz.packInfo === undefined || wiz.packInfo === null
                          ? null
                          : React.createElement(
                              'div',
                              { style: { border: '1px solid ' + C.border, borderRadius: 8, padding: '8px 10px', marginBottom: 10, background: C.rail } },
                              React.createElement(
                                'div',
                                { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 5 } },
                                React.createElement('span', { style: { fontSize: 11.5, fontWeight: 600 } }, '📦 这次给模型读了什么'),
                                React.createElement(Chip, null, String(wiz.packInfo.packChars) + ' 字'),
                              ),
                              React.createElement(
                                'div',
                                { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.9 } },
                                '· 大纲：本章前后各 ' + String(wiz.packInfo.outline.window) + ' 章（' + String(wiz.packInfo.outline.near) + ' 个）' +
                                  (wiz.packInfo.outline.related > 0 ? ' + 相关人物回查 ' + String(wiz.packInfo.outline.related) + ' 个' : '') +
                                  '，全书共 ' + String(wiz.packInfo.outline.total) + ' 个节点',
                                React.createElement('br'),
                                '· 剧情总结：近 ' + String(wiz.packInfo.summaries.recent) + ' 章给了全文' +
                                  (wiz.packInfo.summaries.upgraded > 0 ? ' + ' + String(wiz.packInfo.summaries.upgraded) + ' 章因配角回查升级（第' + wiz.packInfo.summaries.upgradedChapters.join('、') + '章）' : '') +
                                  '，更早的 ' + String(wiz.packInfo.summaries.digested) + ' 章只给一句话',
                                React.createElement('br'),
                                '· 上一章正文：' + String(wiz.packInfo.previous.used) + ' / ' + String(wiz.packInfo.previous.original) + ' 字（只取结尾接话）',
                                React.createElement('br'),
                                '· 人物卡：读了 ' + String(wiz.packInfo.people.usedCount) + ' / ' + String(wiz.packInfo.people.total) + ' 张' +
                                  (wiz.packInfo.people.skippedCount > 0 ? '，跳过 ' + String(wiz.packInfo.people.skippedCount) + ' 张' : ''),
                                wiz.packInfo.people.used.length === 0
                                  ? null
                                  : React.createElement('span', { style: { color: C.ok } }, '：' + wiz.packInfo.people.used.join('、')),
                              ),
                            ),
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 8 } }, '勾掉不想写的；名字和说明都能改。'),
                        ...wiz.directions.map((d, i) =>
                          React.createElement(
                            'div',
                            { key: 'd' + String(i), style: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 6 } },
                            React.createElement('input', {
                              type: 'checkbox',
                              checked: wiz.picked[d.index] === true,
                              onChange: (e) => wizPatch({ picked: { ...wiz.picked, [d.index]: e.target.checked } }),
                              style: { marginTop: 4 },
                            }),
                            React.createElement(
                              'div',
                              { style: { flex: 1, minWidth: 0 } },
                              React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                                React.createElement(Chip, { tone: C.accent }, String.fromCharCode(65 + (d.index % 26))),
                                React.createElement('span', { style: { fontSize: 12, fontWeight: 600 } }, d.name),
                              ),
                              React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginTop: 3, lineHeight: 1.7 } }, d.detail),
                            ),
                          ),
                        ),
                        React.createElement(
                          'div',
                          { style: { display: 'flex', gap: 8, marginTop: 12 } },
                          React.createElement(
                            'button',
                            { onClick: () => void wizWrite(), disabled: wiz.running === true, style: btn('primary') },
                            '✍️ 开始写候选（' + String(wiz.directions.filter((x) => wiz.picked[x.index] === true).length) + ' 篇）',
                          ),
                          React.createElement('button', { onClick: () => wizPatch({ step: 1 }), disabled: wiz.running === true, style: btn() }, '← 上一步'),
                        ),
                      )
                    : null,
                  // 第三步：进度
                  wiz.step === 3
                    ? React.createElement(
                        'div',
                        null,
                        React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, marginBottom: 6 } },
                          '正在写 ' + String(wiz.progress.done + 1) + '/' + String(wiz.progress.total) + '：' + String(wiz.progress.current)),
                        React.createElement('div', { style: { height: 6, background: C.border, borderRadius: 99, overflow: 'hidden', marginBottom: 10 } },
                          React.createElement('div', {
                            style: {
                              height: '100%',
                              width: Math.round((wiz.progress.done / Math.max(wiz.progress.total, 1)) * 100) + '%',
                              background: C.accent,
                              transition: 'width 0.3s',
                            },
                          }),
                        ),
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8 } }, '一次写一篇，写完就落盘。中途可以停，已经写好的不会丢。'),
                        React.createElement('button', { onClick: () => { abortRef.current = true }, disabled: wiz.running !== true, style: { ...btn('danger'), marginTop: 10 } }, '停一下'),
                      )
                    : null,
                  // 第四步：完成
                  wiz.step === 4
                    ? React.createElement(
                        'div',
                        null,
                        React.createElement('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 8 } }, '写好了 ' + String(wiz.progress.done) + ' 篇候选稿'),
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.9 } }, '关掉这个窗口，在左边点开看，逐段标 👍 / 👎，然后「合稿定稿」写进正文。'),
                        ...(Array.isArray(wiz.auditResults) && wiz.auditResults.length > 0
                          ? [
                              React.createElement(
                                'div',
                                { key: 'wiz-audits', 'data-wiz-audit': '1', style: { marginTop: 10, padding: '8px 10px', borderRadius: 8, border: '1px solid ' + C.border, background: C.rail, fontSize: 11, lineHeight: 1.8 } },
                                React.createElement(
                                  'div',
                                  { style: { fontWeight: 700, fontSize: 12, marginBottom: 4 } },
                                  '🛂 发布前审校：通过 ' + String(wiz.auditResults.filter((a) => a.passed === true).length) + ' / ' + String(wiz.auditResults.length) + ' 篇（先审校 → 修订 → 复检，再做角色校验）',
                                ),
                                ...wiz.auditResults.map((a) => {
                                  const bad = []
                                  for (const r of Array.isArray(a.roles) ? a.roles : []) {
                                    for (const v of Array.isArray(r.violations) ? r.violations : []) {
                                      if ((v.severity === 'high' || v.severity === 'medium') && bad.length < 4) bad.push(String(r.name) + '：' + String(v.rule || '') + (v.why ? ' — ' + String(v.why) : ''))
                                    }
                                  }
                                  return React.createElement(
                                    'div',
                                    { key: a.name, style: { marginTop: 3 } },
                                    React.createElement('div', { style: { color: a.passed === true ? C.ok : C.danger, fontWeight: 600 } }, (a.passed === true ? '✓ 通过 ' : '✗ 未通过 ') + String(a.name) + (a.qualityRevisions > 0 ? '（审校修订 ' + String(a.qualityRevisions) + ' 轮' + (a.repaired === true ? '，角色复核修订' : '') + '）' : a.repaired === true ? '（角色复核已自动修订）' : '')),
                                    ...bad.map((x, i) => React.createElement('div', { key: 'av' + String(i), style: { fontSize: 10.5, color: C.sub, paddingLeft: 8 } }, '· ' + x)),
                                  )
                                }),
                              ),
                            ]
                          : []),
                        wiz.auditResults !== undefined && Array.isArray(wiz.auditResults) && wiz.auditResults.some((a) => a.passed !== true)
                          ? React.createElement('div', { style: { marginTop: 8, fontSize: 11.5, color: C.danger, lineHeight: 1.7 } }, '未通过前置审校的候选不会写入候选列表；旧候选仍未通过角色校验的不能合稿。请重新生成，或手动改到合规。')
                          : null,
                        !Array.isArray(wiz.auditResults) || wiz.auditResults.length === 0
                          ? React.createElement(
                              'div',
                              { style: { marginTop: 8, fontSize: 11.5, color: C.sub, lineHeight: 1.8, padding: '6px 9px', borderRadius: 8, border: '1px solid ' + C.border, background: C.rail } },
                              '🛂 新版候选生成时已自动审校+修订，通过后才写入；审校失败的稿子不会出现在列表里。旧版本生成的候选（显示「合稿时审」）仍会在合稿时按需做角色审核并拦住未通过项。',
                            )
                          : null,
                        React.createElement('button', { onClick: () => closeWizard(), style: { ...btn('primary'), marginTop: 12 } }, '好，去看候选稿'),
                      )
                    : null,
                  ),
                  // 中间的分隔条：拖动左右两栏的宽度
                  wiz.briefOpen === false
                    ? null
                    : React.createElement('div', {
                        key: 'divider',
                        title: '拖动调整左右宽度',
                        onMouseDown: (e) => {
                          e.preventDefault()
                          const startX = e.clientX
                          const startW = Number(wiz.briefWidth) > 0 ? Number(wiz.briefWidth) : 460
                          const move = (ev) => {
                            wizPatch({ briefWidth: Math.max(320, Math.min(900, startW + (startX - ev.clientX))) })
                          }
                          const up = () => {
                            window.removeEventListener('mousemove', move)
                            window.removeEventListener('mouseup', up)
                            document.body.style.cursor = ''
                            document.body.style.userSelect = ''
                          }
                          document.body.style.cursor = 'col-resize'
                          document.body.style.userSelect = 'none'
                          window.addEventListener('mousemove', move)
                          window.addEventListener('mouseup', up)
                        },
                        style: {
                          flex: '0 0 6px',
                          alignSelf: 'stretch',
                          cursor: 'col-resize',
                          background: C.border,
                          opacity: 0.7,
                        },
                      }),
                  // 右：开章体检（默认展开）
                  wiz.briefOpen === false
                    ? null
                    : React.createElement(ChapterBrief, {
                        key: 'brief',
                        chapter: wiz.chapter,
                        setupText: wiz.setupText,
                        refreshKey: wiz.briefRefresh,
                        onReload: () => wizPatch({ briefRefresh: (wiz.briefRefresh || 0) + 1 }),
                        onFill: (text) => fillExtra(text),
                        toast,
                        width: wiz.briefWidth,
                        onResize: (w) => wizPatch({ briefWidth: w }),
                        onCollapse: () => wizPatch({ briefOpen: false }),
                      }),
                ),
                // 提示条
                wiz.notice === ''
                  ? null
                  : React.createElement('div', { style: { padding: '7px 14px', fontSize: 11.5, color: C.sub, borderTop: '1px solid ' + C.border, flexShrink: 0 } }, wiz.notice),
              ),
            ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 张力折线：比原来一排横条更容易一眼看出走势
    // ══════════════════════════════════════════════════════════
    /**
     * 只画最近 12 章，5 分制。4 分处有虚线参考线（过 4 才算「爆」）；
     * 峰值那一点单独标出来，作者最需要看到「全书最高才几分」。
     */
    function TensionChart({ points, peak }) {
      const list = (Array.isArray(points) ? points : []).slice(-12)
      if (list.length === 0) return null
      const W = 360
      const H = 96
      const padL = 22
      const padR = 8
      const padT = 10
      const padB = 18
      const innerW = W - padL - padR
      const innerH = H - padT - padB
      const stepX = list.length === 1 ? 0 : innerW / (list.length - 1)
      const yOf = (v) => padT + innerH - (Math.max(0, Math.min(5, v)) / 5) * innerH
      const xOf = (i) => padL + i * stepX
      const coords = list.map((p, i) => [xOf(i), yOf(p.value)])
      const poly = coords.map((c) => c[0].toFixed(1) + ',' + c[1].toFixed(1)).join(' ')
      const area = padL.toFixed(1) + ',' + (padT + innerH).toFixed(1) + ' ' + poly + ' ' + (padL + innerW).toFixed(1) + ',' + (padT + innerH).toFixed(1)
      const y4 = yOf(4)
      const peakIdx = list.findIndex((p) => p.chapter === peak)
      const children = [
        // 4 分参考线
        React.createElement('line', {
          key: 'ref4',
          x1: padL,
          y1: y4,
          x2: padL + innerW,
          y2: y4,
          stroke: C.danger,
          strokeWidth: 1,
          strokeDasharray: '3 3',
          opacity: 0.45,
        }),
        React.createElement('text', { key: 'ref4t', x: 2, y: y4 + 3.5, fontSize: 9, fill: C.danger, opacity: 0.8 }, '4'),
        // 底线
        React.createElement('line', {
          key: 'base',
          x1: padL,
          y1: padT + innerH,
          x2: padL + innerW,
          y2: padT + innerH,
          stroke: C.border,
          strokeWidth: 1,
        }),
        // 折线 + 填充
        React.createElement('polyline', { key: 'area', points: area, fill: C.accent, opacity: 0.1, stroke: 'none' }),
        React.createElement('polyline', { key: 'line', points: poly, fill: 'none', stroke: C.accent, strokeWidth: 1.8, strokeLinejoin: 'round' }),
      ]
      coords.forEach((c, i) => {
        const p = list[i]
        children.push(
          React.createElement('circle', {
            key: 'pt' + String(p.chapter),
            cx: c[0],
            cy: c[1],
            r: i === peakIdx ? 3.6 : 2.4,
            fill: i === peakIdx ? C.danger : C.accent,
            opacity: p.source === 'manual' ? 1 : 0.75,
          }),
        )
      })
      // 峰值标注
      if (peakIdx >= 0) {
        const c = coords[peakIdx]
        children.push(
          React.createElement(
            'text',
            {
              key: 'peaklbl',
              x: Math.min(W - 24, Math.max(4, c[0] - 8)),
              y: Math.max(9, c[1] - 6),
              fontSize: 9.5,
              fill: C.danger,
              fontWeight: 700,
            },
            '峰 ' + String(list[peakIdx].value),
          ),
        )
      }
      // 首尾章号
      children.push(
        React.createElement('text', { key: 'labA', x: padL - 2, y: H - 4, fontSize: 9, fill: C.sub }, String(list[0].chapter)),
        React.createElement('text', { key: 'labB', x: padL + innerW - 8, y: H - 4, fontSize: 9, fill: C.sub }, String(list[list.length - 1].chapter)),
      )
      return React.createElement(
        'svg',
        { viewBox: '0 0 ' + String(W) + ' ' + String(H), width: '100%', height: H, style: { display: 'block', overflow: 'visible' } },
        ...children,
      )
    }

    // ══════════════════════════════════════════════════════════
    // 开章体检：开新章弹窗右侧那一栏
    // ══════════════════════════════════════════════════════════
    /**
     * 四块：张力曲线 / 结构问题 / 下一章往哪写 / 这一章要注意。
     * 前三块纯本地统计（newchapter.brief），随章号自动重载、不花钱；
     * 只有「让模型给 3 条走向」要花钱，必须作者自己点。
     */
    function ChapterBrief({ chapter, setupText, refreshKey, onReload, onFill, toast, width, onResize, onCollapse }) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [err, setErr] = useState('')
      const [moves, setMoves] = useState(null)
      const [movesBusy, setMovesBusy] = useState(false)
      const [filled, setFilled] = useState({})
      const setupRef = useRef(setupText === undefined ? '' : setupText)
      setupRef.current = setupText === undefined ? '' : setupText

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('newchapter.brief', { chapter, setupText: setupRef.current })
          setData(d)
          setErr('')
        } catch (e) {
          setData(null)
          setErr(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [chapter])

      // 换章号才重读；本章设定在打字时不重读（改完点「↻」）
      useEffect(() => {
        setMoves(null)
        setFilled({})
        void load()
      }, [load, refreshKey])

      const askMoves = async () => {
        setMovesBusy(true)
        try {
          const r = await rpc('newchapter.nextMoves', { chapter, setupText: setupRef.current })
          setMoves(r)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setMovesBusy(false)
        }
      }

      const take = (m) => {
        onFill(m.name + '：' + m.detail)
        setFilled((cur) => ({ ...cur, [m.letter]: true }))
      }

      const blockStyle = { border: '1px solid ' + C.border, borderRadius: 10, padding: '9px 10px', marginBottom: 9, background: C.card }
      const titleOf = (text, extra) =>
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
          React.createElement('span', { style: { fontSize: 12, fontWeight: 700 } }, text),
          ...(extra === undefined || extra === null ? [] : [extra]),
        )

      const briefW = Number(width) > 0 ? Number(width) : 460
      return React.createElement(
        'div',
        {
          style: {
            flex: '0 0 ' + String(briefW) + 'px',
            width: String(briefW) + 'px',
            minWidth: 0,
            minHeight: 0,
            alignSelf: 'stretch',
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            padding: '12px 14px 20px',
            borderLeft: '1px solid ' + C.border,
            background: C.rail,
            boxSizing: 'border-box',
            position: 'relative',
          },
        },

        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
          React.createElement('span', { style: { fontSize: 14, fontWeight: 800 } }, '📊 开章体检'),
          React.createElement(Chip, null, '第' + String(chapter) + '章'),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement('button', { onClick: () => void onReload(), style: { ...btn(), padding: '1px 8px', fontSize: 11 } }, '↻ 重算'),
          onCollapse === undefined
            ? null
            : React.createElement('button', { onClick: () => onCollapse(), title: '收起右侧栏，窗口变窄', style: { ...btn(), padding: '1px 7px', fontSize: 11 } }, '×'),
        ),
        loading && data === null
          ? React.createElement('div', { style: { fontSize: 11.5, color: C.sub, padding: '10px 0' } }, '正在读全书算节奏…')
          : err !== ''
            ? React.createElement('div', { style: { fontSize: 11.5, color: C.danger, lineHeight: 1.8 } }, err)
            : data === null
              ? React.createElement('div', { style: { fontSize: 11.5, color: C.sub } }, '没有数据')
              : React.createElement(
                  'div',
                  null,
                  // ① 张力曲线
                  React.createElement(
                    'div',
                    { style: blockStyle },
                    titleOf('📈 张力曲线', React.createElement(Chip, null, String(data.tension.points.length) + ' 章')),
                    data.tension.points.length === 0
                      ? React.createElement('div', { style: { fontSize: 11.5, color: C.sub } }, '前面还没有写完的章，没有曲线。')
                      : React.createElement(
                          'div',
                          null,
                          React.createElement(TensionChart, { points: data.tension.points, peak: data.tension.peak }),
                          React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.85, marginTop: 7 } }, data.tension.line),
                        ),
                      ),

                  // ② 结构问题
                  React.createElement(
                    'div',
                    { style: blockStyle },
                    titleOf('🔍 结构问题', React.createElement(Chip, null, String(data.issues.length) + ' 条')),
                    ...data.issues.map((x, i) =>
                      React.createElement(
                        'div',
                        {
                          key: 'is' + String(i),
                          style: {
                            fontSize: 11.5,
                            lineHeight: 1.8,
                            color: x.level === 'warn' ? C.text : C.sub,
                            padding: '4px 7px',
                            marginBottom: 4,
                            borderRadius: 7,
                            background: x.level === 'warn' ? 'rgba(255,159,10,0.07)' : 'transparent',
                            border: '1px solid ' + (x.level === 'warn' ? C.warn + '55' : C.border),
                          },
                        },
                        (x.level === 'warn' ? '⚠ ' : x.level === 'ok' ? '✓ ' : 'ℹ ') + x.text,
                      ),
                    ),
                  ),
                  // ③ 下一章往哪写
                  React.createElement(
                    'div',
                    { style: blockStyle },
                    titleOf('🧭 下一章往哪写'),
                    data.pacing.length === 0
                      ? React.createElement('div', { style: { fontSize: 11, color: C.sub } }, '节奏上暂时没有特别要提醒的。')
                      : React.createElement(
                          'div',
                          null,
                          React.createElement('div', { style: { fontSize: 10.5, color: C.sub, marginBottom: 3 } }, '写作包里已经这么跟模型说了：'),
                          ...data.pacing.map((t, i) =>
                            React.createElement('div', { key: 'pc' + String(i), style: { fontSize: 11.5, lineHeight: 1.8, marginBottom: 3 } }, '· ' + t),
                          ),
                        ),
                    React.createElement(
                      'div',
                      { style: { display: 'flex', gap: 6, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' } },
                      React.createElement(
                        'button',
                        { onClick: () => void askMoves(), disabled: movesBusy, style: { ...btn('primary'), padding: '3px 10px', fontSize: 11.5 } },
                        movesBusy ? '模型在想…' : '🤖 让模型给 3 条走向',
                      ),
                      moves === null
                        ? React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, '调用模型，会花一点额度')
                        : React.createElement(Chip, { tone: C.ok }, '来自 ' + String(moves.model)),
                    moves === null || moves.source === undefined || moves.source === null
                      ? null
                      : React.createElement(
                          'div',
                          { style: { fontSize: 10.5, color: moves.source.pack === true ? C.ok : C.warn, marginTop: 4, lineHeight: 1.6 } },
                          (moves.source.pack === true ? '📚 ' : '⚠ ') + String(moves.source.note),
                        ),
                    ),
                    moves === null
                      ? null
                      : React.createElement(
                          'div',
                          { style: { marginTop: 8 } },
                          ...moves.moves.map((m) =>
                            React.createElement(
                              'div',
                              { key: 'mv' + m.letter, style: { border: '1px solid ' + C.border, borderRadius: 8, padding: '6px 8px', marginBottom: 6 } },
                              React.createElement(
                                'div',
                                { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 } },
                                React.createElement(Chip, { tone: C.accent }, m.letter),
                                React.createElement('span', { style: { fontSize: 11.5, fontWeight: 600 } }, m.name),
                                React.createElement('div', { style: { flex: 1 } }),
                                React.createElement(
                                  'button',
                                  {
                                    onClick: () => take(m),
                                    title: '把这一条写进左边的「额外要求」',
                                    style: { ...btn(filled[m.letter] === true ? undefined : 'primary'), padding: '1px 8px', fontSize: 11 },
                                  },
                                  filled[m.letter] === true ? '✓ 已填' : '↩ 填进额外要求',
                                ),
                              ),
                              React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8 } }, m.detail),
                            ),
                          ),
                          React.createElement(
                            'button',
                            { onClick: () => setMoves(null), style: { ...btn(), padding: '1px 8px', fontSize: 10.5 } },
                            '✕ 都不要',
                          ),
                        ),
                  ),
                  // ④ 这一章要注意
                  React.createElement(
                    'div',
                    { style: blockStyle },
                    titleOf('📌 这一章要注意'),
                    ...data.checklist.map((c, i) =>
                      React.createElement(
                        'div',
                        { key: 'ck' + String(i), style: { display: 'flex', gap: 5, fontSize: 11.5, lineHeight: 1.8, color: c.ok ? C.sub : C.text, marginBottom: 2 } },
                        React.createElement('span', { style: { color: c.ok ? C.ok : C.warn, flexShrink: 0 } }, c.ok ? '✓' : '⚠'),
                        React.createElement('span', null, c.text),
                      ),
                    ),
                  ),
                  // ⑤ 欠账清单（和本章有关的排在前面）
                  data.debts.length === 0
                    ? null
                    : React.createElement(
                        'div',
                        { style: blockStyle },
                        titleOf('🧵 还没收的欠账', React.createElement(Chip, null, String(data.debts.length) + ' 条')),
                        ...data.debts.map((d, i) =>
                          React.createElement(
                            'div',
                            { key: 'db' + String(i), style: { fontSize: 11.5, lineHeight: 1.8, color: d.related ? C.text : C.sub, marginBottom: 2 } },
                            (d.related ? '· ' : '· ') + '「' + d.name + '」' + (d.plantedChapter === null ? '' : ' 第' + String(d.plantedChapter) + '章埋') + (d.overdue ? ' · 超期' : ''),
                          ),
                        ),
                        React.createElement('div', { style: { fontSize: 10.5, color: C.sub, marginTop: 4 } }, '深色的和这一章人物有关。逐条看请去「情节」页。'),
                      ),
                ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 回收站页
    // ══════════════════════════════════════════════════════════
    function TrashPage({ toast }) {
      const [texts, setTexts] = useState([])
      const [drafts, setDrafts] = useState([])
      const [files, setFiles] = useState([])
      const [loading, setLoading] = useState(true)
      const [preview, setPreview] = useState(null)
      const [busy, setBusy] = useState(false)

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('trash.list')
          setTexts(d.texts || [])
          setDrafts(d.drafts || [])
          setFiles(d.files || [])
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [toast])

      useEffect(() => {
        void load()
      }, [load])

      const view = async (item) => {
        try {
          if (item.kind === 'file') {
            const d = await rpc('file.read', { path: item.path })
            setPreview({ key: 'file|' + item.name, title: item.title, text: d.text, chars: d.chars })
            return
          }
          const d = await rpc('trash.read', { name: item.name, kind: item.kind })
          setPreview({ key: item.kind + '|' + item.name, title: item.title, text: d.text, chars: d.chars })
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const restore = async (item) => {
        if (item.kind === 'file') {
          if (!window.confirm('把「' + String(item.title) + '」放回 ' + String(item.rel) + '？')) return
          setBusy(true)
          try {
            const d = await rpc('trash.restoreFile', { name: item.name })
            toast('已放回：' + String(d.rel))
            setPreview(null)
            await load()
          } catch (e) {
            toast(String(e.message || e))
          } finally {
            setBusy(false)
          }
          return
        }
        if (!window.confirm('恢复「' + item.title + '」？')) return
        setBusy(true)
        try {
          const d = await rpc('trash.restore', { name: item.name, kind: item.kind })
          toast('已恢复到：' + String(d.path))
          setPreview(null)
          await load()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const purge = async (item) => {
        if (!window.confirm('彻底删除「' + item.title + '」？\n\n不可恢复。')) return
        setBusy(true)
        try {
          if (item.kind === 'file') await rpc('trash.purgeFile', { name: item.name })
          else await rpc('trash.purge', { name: item.name, kind: item.kind })
          toast('已彻底删除')
          if (preview !== null && preview.key === item.kind + '|' + item.name) setPreview(null)
          await load()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const purgeAll = async () => {
        const n = texts.length + drafts.length + files.length
        if (n === 0) return
        if (!window.confirm('清空回收站？\n\n会彻底删除 ' + String(n) + ' 项，不可恢复。')) return
        setBusy(true)
        try {
          const d = await rpc('trash.purgeAll')
          toast('已清空 ' + String(d.removedCount) + ' 项')
          setPreview(null)
          await load()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const column = (title, icon, list, kind) =>
        React.createElement(
          'div',
          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', borderRight: '1px solid ' + C.border } },
          React.createElement('div', { style: { padding: '7px 11px', fontSize: 11, fontWeight: 600, color: C.sub, background: C.rail, borderBottom: '1px solid ' + C.border, flexShrink: 0 } }, icon + ' ' + title + '（' + String(list.length) + '）'),
          React.createElement(
            'div',
            {
              style: {
                flex: '1 1 0',
                minHeight: 0,
                overflowY: 'auto',
                overflowX: 'hidden',
                overscrollBehavior: 'contain',
                paddingBottom: 4,
              },
            },
            list.length === 0
              ? React.createElement('div', { style: { padding: 12, color: C.sub, fontSize: 11.5 } }, '空')
              : list.map((item) =>
                  React.createElement(
                    'div',
                    { key: item.name, style: { padding: '7px 11px', borderBottom: '1px solid ' + C.border, background: preview !== null && preview.key === kind + '|' + item.name ? 'rgba(10,132,255,0.08)' : 'transparent' } },
                    React.createElement('div', { style: { fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.kind === 'file' ? String(item.title) : (item.chapter === null ? '' : '第' + String(item.chapter) + '章 ') + String(item.title)),
                    React.createElement(
                      'div',
                      { style: { fontSize: 10.5, color: C.sub, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      fmtTime(item.mtime) + '　' + (item.kind === 'file' ? String(item.rel) : fmtBytes(item.bytes)),
                    ),
                    React.createElement(
                      'div',
                      { style: { display: 'flex', gap: 5, marginTop: 5 } },
                      React.createElement('button', { onClick: () => void view(item), disabled: busy, style: { ...btn(), padding: '1px 7px', fontSize: 10.5 } }, '查看'),
                      React.createElement('button', { onClick: () => void restore(item), disabled: busy, style: { ...btn(), padding: '1px 7px', fontSize: 10.5, color: C.accent, borderColor: C.accent + '55' } }, '恢复'),
                      React.createElement('button', { onClick: () => void purge(item), disabled: busy, style: { ...btn('danger'), padding: '1px 7px', fontSize: 10.5 } }, '✕ 彻底删'),
                    ),
                  ),
                ),
          ),
        )

      return React.createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, ...cardStyle, overflow: 'hidden' } },
        loading
          ? React.createElement(Empty, null, '读取中…')
          : React.createElement(
              React.Fragment,
              null,
              React.createElement(
                'div',
                { style: { flex: 1, minHeight: 0, display: 'flex' } },
                column('设定文件', '📁', files, 'file'),
                column('候选稿', '🗂', drafts, 'draft'),
                column('正文', '📄', texts, 'text'),
                React.createElement(
                  'div',
                  { style: { width: '38%', minWidth: 0, display: 'flex', flexDirection: 'column' } },
                  React.createElement('div', { style: { padding: '7px 11px', fontSize: 11, fontWeight: 600, color: C.sub, background: C.rail, borderBottom: '1px solid ' + C.border, flexShrink: 0 } }, preview === null ? '👁 预览' : '👁 ' + String(preview.title) + '（' + String(preview.chars) + ' 字）'),
                  React.createElement(
                    'div',
                    { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '10px 12px', fontSize: 12.5, lineHeight: 1.9, whiteSpace: 'pre-wrap' } },
                    preview === null ? React.createElement('span', { style: { color: C.sub, fontSize: 11.5 } }, '点左边「查看」看原文') : preview.text,
                  ),
                ),
              ),
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderTop: '1px solid ' + C.border, flexShrink: 0 } },
                React.createElement('span', { style: { fontSize: 11.5, color: C.sub } }, '共 ' + String(texts.length + drafts.length + files.length) + ' 项（设定文件 ' + String(files.length) + ' · 正文 ' + String(texts.length) + ' · 候选稿 ' + String(drafts.length) + '）'),
                React.createElement('div', { style: { flex: 1 } }),
                React.createElement(
                  'button',
                  {
                    onClick: () => {
                      void (async () => {
                        await load()
                        toast('回收站已重新读取：' + String(texts.length + drafts.length + files.length) + ' 项')
                      })()
                    },
                    disabled: busy,
                    style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                    title: '重新读取回收站',
                  },
                  '↻ 刷新',
                ),
                React.createElement('button', { onClick: () => void purgeAll(), disabled: busy || texts.length + drafts.length === 0, style: btn('solidDanger') }, '🗑 清空回收站'),
              ),
            ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 偏好档案页
    // ══════════════════════════════════════════════════════════
    // ══════════════════════════════════════════════════════════
    // 作品分析弹窗：左边选书/分析，右边看模型输出的风格结论
    // ══════════════════════════════════════════════════════════
    /**
     * 独立弹窗，不挤在偏好档案页里。
     *
     * 设计沿用「左右分区 + 各自滚动」那一套（和开新章弹窗同一个坑，别再踩）：
     * - 卡片给确定高度，否则两栏的 overflow 没有可滚空间；
     * - 主体 overflow: hidden，左右各自 overflowY: auto；
     * - 中间 6px 分隔条可拖，右栏 340—800。
     */
    /**
     * 融合结果的「写进档案」区。
     *
     * 之前只有一个按钮：一点就把全部结论塞进档案，作者没法挑——
     * 明明只要那三条，也得连不想要的十条一起收下。现在每条一个勾，
     * 默认全勾，不想要的自己取消，按钮只会写勾上的那些。
     */
    function CrossApply({ result, onApply, onMemory, toast }) {
      const prefer = Array.isArray(result.prefer) ? result.prefer : []
      const avoid = Array.isArray(result.avoid) ? result.avoid : []
      const [off, setOff] = useState({})
      const keyOf = (kind, i) => kind + '-' + String(i)
      const isOn = (kind, i) => off[keyOf(kind, i)] !== true
      const toggle = (kind, i) => setOff((cur) => ({ ...cur, [keyOf(kind, i)]: cur[keyOf(kind, i)] !== true }))
      const pickedPrefer = prefer.filter((_, i) => isOn('p', i))
      const pickedAvoid = avoid.filter((_, i) => isOn('a', i))
      const total = pickedPrefer.length + pickedAvoid.length
      const row = (kind, i, text) =>
        React.createElement(
          'label',
          {
            key: keyOf(kind, i),
            style: { display: 'flex', alignItems: 'flex-start', gap: 6, padding: '2px 0', cursor: 'pointer', lineHeight: 1.65 },
          },
          React.createElement('input', {
            type: 'checkbox',
            checked: isOn(kind, i),
            onChange: () => toggle(kind, i),
            style: { marginTop: 3, flexShrink: 0 },
          }),
          React.createElement('span', { style: { fontSize: 11, color: C.text } }, String(text)),
        )

      return React.createElement(
        'div',
        { style: { marginBottom: 8, border: '1px solid ' + C.border, borderRadius: 8, padding: '8px 10px', background: C.rail } },
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 5 } },
          React.createElement('span', { style: { fontSize: 11.5, fontWeight: 700 } }, '要写进档案的（自己勾）'),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement(
            'button',
            {
              onClick: () => {
                const allOn = total === prefer.length + avoid.length && total > 0
                const next = {}
                if (allOn) {
                  prefer.forEach((_, i) => {
                    next['p-' + String(i)] = true
                  })
                  avoid.forEach((_, i) => {
                    next['a-' + String(i)] = true
                  })
                }
                setOff(next)
              },
              style: { ...btn(), padding: '1px 7px', fontSize: 10 },
            },
            total === prefer.length + avoid.length && total > 0 ? '全不选' : '全选',
          ),
        ),
        prefer.length === 0
          ? null
          : React.createElement(
              'div',
              { style: { marginBottom: 4 } },
              React.createElement('div', { style: { fontSize: 10.5, color: C.ok, fontWeight: 700, margin: '2px 0' } }, '照着写（' + String(prefer.length) + ' 条）'),
              ...prefer.map((x, i) => row('p', i, x)),
            ),
        avoid.length === 0
          ? null
          : React.createElement(
              'div',
              null,
              React.createElement('div', { style: { fontSize: 10.5, color: C.sub, fontWeight: 700, margin: '2px 0' } }, '别这么写（' + String(avoid.length) + ' 条）'),
              ...avoid.map((x, i) => row('a', i, x)),
            ),
        (function () {
          const buildLines = () => {
            const lines = []
            if (pickedPrefer.length > 0) lines.push('### 跨书融合：照着写', ...pickedPrefer.map((x) => '- ' + x))
            if (pickedAvoid.length > 0) lines.push('', '### 跨书融合：别这么写', ...pickedAvoid.map((x) => '- ' + x))
            return lines
          }
          return React.createElement(
          'button',
          {
            onClick: () => {
              const lines = buildLines()
              if (lines.length === 0) {
                if (typeof toast === 'function') toast('一条都没勾')
                return
              }
              onApply(lines.join('\n'))
            },
            disabled: total === 0,
            style: { ...btn('primary'), marginTop: 6, padding: '4px 12px', fontSize: 11.5, fontWeight: 700, width: '100%' },
          },
          '＋ 把勾上的 ' + String(total) + ' 条写进偏好档案',
        )
        })(),
        React.createElement(
          'button',
          {
            onClick: () => {
              if (typeof onMemory !== 'function') return
              const lines = []
              if (pickedPrefer.length > 0) lines.push('### 跨书融合：照着写', ...pickedPrefer.map((x) => '- ' + x))
              if (pickedAvoid.length > 0) lines.push('', '### 跨书融合：别这么写', ...pickedAvoid.map((x) => '- ' + x))
              if (lines.length === 0) {
                if (typeof toast === 'function') toast('一条都没勾')
                return
              }
              void onMemory({
                title: '跨书融合 · 勾选 ' + String(total) + ' 条写法',
                content: lines.join('\n'),
                source: '拆书·跨书',
                category: '写法',
              })
            },
            disabled: total === 0,
            style: { ...btn(), marginTop: 6, padding: '4px 10px', fontSize: 11, width: '100%' },
            title: '收进跨书共用的总数据库，以后可结合审稿/修稿经验一起总结',
          },
          '🗄 把勾上的 ' + String(total) + ' 条收入总数据库',
        ),
        React.createElement(
          'div',
          { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.65, marginTop: 4 } },
          '偏好档案就是写作包第 ② 节：写进去之后，开新章生成候选稿会照这些写法来。',
        ),
      )
    }

    function AnalysisModal({ toast, onClose, onResult, onApply, onMemory, initial }) {
      const [result, setResult] = useState(initial === undefined ? null : initial)
      const [rightW, setRightW] = useState(460)
      const [copied, setCopied] = useState(false)

      const push = (r) => {
        setResult(r)
        if (typeof onResult === 'function') onResult(r)
      }

      const startResize = (e) => {
        e.preventDefault()
        const startX = e.clientX
        const startW = rightW
        const move = (ev) => setRightW(Math.max(340, Math.min(800, startW + (startX - ev.clientX))))
        const up = () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
          document.body.style.cursor = ''
          document.body.style.userSelect = ''
        }
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }

      const text = result === null ? '' : String(result.text === undefined ? '' : result.text)

      return React.createElement(
        'div',
        {
          onClick: (e) => {
            if (e.target === e.currentTarget) onClose()
          },
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 4000,
            background: 'rgba(0,0,0,0.42)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            boxSizing: 'border-box',
          },
        },
        React.createElement(
          'div',
          {
            style: {
              width: 'min(' + String(420 + rightW + 30) + 'px, 100%)',
              height: 'min(820px, calc(100vh - 32px))',
              maxHeight: '100%',
              background: C.card,
              border: '1px solid ' + C.border,
              borderRadius: 12,
              boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            },
          },
          // 标题栏
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
            React.createElement('span', { style: { fontWeight: 700, fontSize: 13.5 } }, '📊 作品分析'),
            React.createElement(Chip, null, '成品书库'),
            React.createElement('div', { style: { flex: 1 } }),
            text === ''
              ? null
              : React.createElement(
                  'button',
                  {
                    onClick: () => {
                      void navigator.clipboard.writeText(text).then(() => {
                        setCopied(true)
                        setTimeout(() => setCopied(false), 1500)
                      })
                    },
                    style: { ...btn(), padding: '2px 9px', fontSize: 11.5 },
                  },
                  copied ? '✓ 已复制' : '复制结论',
                ),
            React.createElement('button', { onClick: () => onClose(), style: { ...btn(), padding: '2px 9px', fontSize: 11.5 } }, '关闭'),
          ),
          // 主体：左 / 分隔条 / 右
          React.createElement(
            'div',
            { style: { flex: '1 1 0', minHeight: 0, display: 'flex', alignItems: 'stretch', overflow: 'hidden' } },
            // 左：选书与分析
            React.createElement(
              'div',
              {
                style: {
                  flex: '1 1 auto',
                  minWidth: 400,
                  minHeight: 0,
                  alignSelf: 'stretch',
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  padding: 12,
                  boxSizing: 'border-box',
                },
              },
              React.createElement(LearnLibrary, { toast, onApply, onMemory, onResult: (r) => push(r) }),
            ),
            // 分隔条
            React.createElement('div', {
              onMouseDown: startResize,
              title: '拖动调整左右宽度',
              style: { flex: '0 0 6px', alignSelf: 'stretch', cursor: 'col-resize', background: C.border, opacity: 0.7 },
            }),
            // 右：模型输出的风格
            React.createElement(
              'div',
              {
                style: {
                  flex: '0 0 ' + String(rightW) + 'px',
                  width: String(rightW) + 'px',
                  minWidth: 0,
                  minHeight: 0,
                  alignSelf: 'stretch',
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  padding: '12px 14px 20px',
                  borderLeft: '1px solid ' + C.border,
                  background: C.rail,
                  boxSizing: 'border-box',
                },
              },
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
                React.createElement('span', { style: { fontSize: 14, fontWeight: 800 } }, '🧬 模型给出的风格'),
              ),
              result === null
                ? React.createElement(
                    'div',
                    { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.9 } },
                    '勾几本书点「▶ 全部做完」，或者点某本书的「打开」看它的写法，结论都会出现在这里。',
                  )
                : React.createElement(
                    'div',
                    null,
                    React.createElement('div', { style: { fontSize: 12, fontWeight: 700, marginBottom: 8 } }, String(result.title === undefined ? '' : result.title)),
                    result.kind === 'cross' ? React.createElement(CrossApply, { result, onApply, onMemory, toast }) : null,
                    React.createElement(
                      'pre',
                      { style: { margin: 0, fontSize: 11.5, lineHeight: 1.9, whiteSpace: 'pre-wrap', fontFamily: 'inherit', color: C.text } },
                      text,
                    ),
                  ),
            ),
          ),
        ),
      )
    }

    /**
     * 从成品小说学习。
     *
     * 四步：上传 → 粗扫挑重要块 → 精读 → 汇总。
     * 每一步都能停，因为一本书可能要几十次模型调用。
     */
    function LearnLibrary({ toast, onApply, onMemory, onResult }) {
      const [tasks, setTasks] = useState([])
      const [task, setTask] = useState(null)
      const [busy, setBusy] = useState('')
      const [progress, setProgress] = useState('')
      const [err, setErr] = useState('')
      // 类型/作者弹窗：桌面版 window.prompt 不弹，改用页面内弹窗
      const [metaPrompt, setMetaPrompt] = useState(null)
      // 分析方式：chunk = 分块（开篇→粗扫→精读→汇总），whole = 整本完整通读（短书一次；长书分段全读+汇总）
      const [analysisMode, setAnalysisMode] = useState('chunk')
      // 书库：勾选哪些一起比、比哪几个维度、比出来的结果
      const [picked, setPicked] = useState({})
      const [dims, setDims] = useState({ style: true, speech: true, plot: true, tension: true, setting: true })
      const [cross, setCross] = useState(null)
      const [crossErr, setCrossErr] = useState('')
      // 一键分析：把「粗扫 → 精读 → 汇总 → 融合」串成一个循环，前端每步调一次
      const [runAll, setRunAll] = useState(null)
      const runPollTimer = useRef(null)
      const aliveRef = useRef(true)
      const finishedJobRef = useRef('')
      const finishJobRef = useRef(null)
      // 扫描判定默认收起：478 条铺在页面上太占地方，想看再点开
      const [showVerdicts, setShowVerdicts] = useState(false)
      // 一键分析跑完后的「粗扫结果」也默认收起：一本书几十行，会把下面的文件列表挤下去
      const [showScans, setShowScans] = useState(false)
      const DIM_LIST = [
        { key: 'style', label: '写作风格' },
        { key: 'speech', label: '人物说话' },
        { key: 'plot', label: '剧情走向' },
        { key: 'tension', label: '张力设计' },
        { key: 'setting', label: '设定' },
      ]
      // 只数「当前列表里还在的书」：删掉的书在 picked 里留下的键不能算进去，
      // 否则会出现「只选 1 本却显示 5 本」。
      const taskIdSet = new Set(tasks.map((t) => t.taskId))
      const pickedIds = Object.keys(picked).filter(
        (k) => k.startsWith('__touched__') === false && picked[k] === true && taskIdSet.has(k),
      )
      const pickedDims = DIM_LIST.map((d) => d.key).filter((k) => dims[k] === true)
      const togglePick = (id) =>
        setPicked((cur) => ({ ...cur, [id]: cur[id] !== true, ['__touched__' + id]: true }))
      const storeToMemory = (entry) => {
        if (typeof onMemory !== 'function') {
          toast('总数据库入口暂不可用')
          return
        }
        void onMemory(entry)
      }
      const stopAll = () => {
        void (async () => {
          try {
            const r = await rpc('learn.runAllStop', {})
            if (r !== null && typeof r === 'object' && r.job) setRunAll(r.job)
            toast('已请求停止：当前这一步完成后会停，进度都留着')
          } catch (e) {
            setCrossErr(String(e.message || e))
          }
        })()
      }
      const startRunAll = async (mode) => {
        if (pickedIds.length === 0) {
          setCrossErr('先勾选要处理的书')
          return
        }
        setBusy('runall')
        setCrossErr('')
        // 新一轮要有新一轮的进度，别把上一本的结果带过来
        setRunAll({ id: '', state: 'running', message: '正在启动后台分析…', progress: null, books: [] })
        setShowScans(false)
        try {
          const r = await rpc('learn.runAllStart', { taskIds: pickedIds, mode, dims: pickedDims, cross: true, analysisMode })
          const job = r !== null && typeof r === 'object' && r.job ? r.job : null
          if (job === null) throw new Error('后台分析没有启动成功')
          setRunAll(job)
          setBusy(job.state === 'running' ? 'runall' : '')
          toast(analysisMode === 'whole' ? '已交给后台做全书分析：关掉弹窗或切页也会继续' : '已交给后台：关掉弹窗或切页也会继续；再打开会显示进度')
        } catch (e) {
          setCrossErr(String(e.message || e))
          setBusy('')
          setRunAll(null)
        }
      }
      const runCross = async () => {
        if (pickedIds.length === 0) {
          setCrossErr('先勾选要一起比的书')
          return
        }
        setBusy('cross')
        setCrossErr('')
        try {
          const r = await rpc('learn.crossAnalyze', { taskIds: pickedIds, dims: pickedDims, reportMode: analysisMode })
          setCross(r)
          if (typeof onResult === 'function') onResult({ kind: 'cross', title: '融合结果 · 比了 ' + String(r.used.length) + ' 本', text: r.text, prefer: r.prefer, avoid: r.avoid, missing: r.missing })
          const bits = ['比了 ' + String(r.used.length) + ' 本']
          if (r.missing.length > 0) bits.push('跳过 ' + String(r.missing.length) + ' 本（没报告）')
          toast(bits.join('，') + '：喂进去 ' + String(r.inputChars) + ' 字')
        } catch (e) {
          setCross(null)
          setCrossErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const loadTasks = async () => {
        try {
          const d = await rpc('learn.list')
          const list = d.tasks || []
          setTasks(list)
          // 新进来的书默认勾上；用户手动取消过的记住（touched 里存着），不会被自动勾回来
          setPicked((cur) => {
            const next = { ...cur }
            for (const t of list) {
              if (next['__touched__' + t.taskId] === true) continue
              if (next[t.taskId] === undefined) next[t.taskId] = true
            }
            return next
          })
        } catch (e) {
          setErr(String(e.message || e))
        }
      }

      useEffect(() => {
        void loadTasks()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // 一键分析现在由后台作业执行：组件卸载/关弹窗不会停；重新打开时靠轮询把进度接回来
      finishJobRef.current = async (job) => {
        if (job === null || job === undefined || job.state === 'running') return
        if (finishedJobRef.current === job.id) return
        finishedJobRef.current = job.id
        await loadTasks()
        if (task !== null && Array.isArray(job.taskIds) && job.taskIds.includes(task.taskId)) {
          try {
            const g = await rpc('learn.get', { taskId: task.taskId })
            setTask(g)
          } catch {
            /* 单本详情刷新失败不影响任务列表 */
          }
        }
        try {
          if (String(job.analysisMode || 'chunk') === 'whole') {
            setRunAll((cur) => (cur !== null && cur.id === job.id ? { ...cur, scans: [] } : cur))
          } else {
            const digs = []
            for (const id of Array.isArray(job.taskIds) ? job.taskIds : []) {
              try {
                const g = await rpc('learn.get', { taskId: id })
                const kept = (g.verdicts || []).filter((v) => v.keep === true)
                digs.push({
                  taskId: id,
                  name: g.meta === undefined || g.meta === null ? id : g.meta.name,
                  scanned: (g.verdicts || []).length,
                  kept: kept.length,
                  picked: kept.slice(0, 12).map((v) => ({ i: v.i, title: v.title, why: v.why })),
                })
              } catch {
                /* 单本拿不到就跳过 */
              }
            }
            setRunAll((cur) => (cur !== null && cur.id === job.id ? { ...cur, scans: digs } : cur))
          }
        } catch {
          /* 忽略 */
        }
        if (job.state === 'error') setCrossErr(String(job.error || job.message || '分析失败'))
        if (job.result !== null && job.result !== undefined && job.result.text !== undefined) {
          setCross(job.result)
          if (typeof onResult === 'function') {
            onResult({
              kind: 'cross',
              title: '融合结果 · 比了 ' + String(job.result.used.length) + ' 本',
              text: job.result.text,
              prefer: job.result.prefer,
              avoid: job.result.avoid,
              missing: job.result.missing,
            })
          }
        }
      }

      useEffect(() => {
        aliveRef.current = true
        const poll = async () => {
          if (!aliveRef.current) return
          try {
            const r = await rpc('learn.runAllStatus', {})
            if (!aliveRef.current) return
            const job = r !== null && typeof r === 'object' && r.job ? r.job : null
            if (job !== null) {
              setRunAll((cur) => (cur !== null && cur.id === job.id && cur.scans !== undefined ? { ...job, scans: cur.scans } : job))
              if (job.state === 'running') {
                setBusy((b) => (b === '' || b === 'runall' ? 'runall' : b))
              } else {
                setBusy((b) => (b === 'runall' ? '' : b))
                void finishJobRef.current(job)
              }
            }
          } catch {
            /* 轮询失败不打断页面，下一轮再试 */
          }
          if (aliveRef.current) runPollTimer.current = setTimeout(() => void poll(), 900)
        }
        void poll()
        return () => {
          aliveRef.current = false
          if (runPollTimer.current !== null) {
            clearTimeout(runPollTimer.current)
            runPollTimer.current = null
          }
        }
      }, [])

      const upload = async (file) => {
        setBusy('upload')
        setErr('')
        try {
          const buf = await file.arrayBuffer()
          const bytes = new Uint8Array(buf)
          // 一次把整本 base64 塞进一个请求，几 MB 的书就会撑爆请求体上限，
          // 浏览器只报一句「Failed to fetch」。所以超过 1.5MB 就分片发。
          const CHUNK_RAW = 1.5 * 1024 * 1024
          const toB64 = (slice) => {
            let bin = ''
            const CH = 0x8000
            for (let i = 0; i < slice.length; i += CH) {
              bin += String.fromCharCode.apply(null, slice.subarray(i, i + CH))
            }
            return btoa(bin)
          }
          let r
          if (bytes.length <= CHUNK_RAW) {
            r = await rpc('learn.import', { name: file.name, data: toB64(bytes) })
          } else {
            const begin = await rpc('learn.uploadBegin', { name: file.name, size: bytes.length })
            const total = Math.ceil(bytes.length / CHUNK_RAW)
            for (let i = 0; i < total; i += 1) {
              const slice = bytes.subarray(i * CHUNK_RAW, Math.min((i + 1) * CHUNK_RAW, bytes.length))
              setProgress('上传 ' + String(i + 1) + '/' + String(total) + ' 片')
              await rpc('learn.uploadChunk', { uploadId: begin.uploadId, data: toB64(slice) })
            }
            setProgress('解析中…')
            r = await rpc('learn.uploadFinish', { uploadId: begin.uploadId })
            setProgress('')
          }
          // 刚选的文件默认勾上，不想要自己取消
          setPicked((cur) => ({ ...cur, [r.taskId]: true }))
          toast('已切块：' + String(r.chunks) + ' 块，共 ' + String(r.chars) + ' 字')
          await loadTasks()
          const g = await rpc('learn.get', { taskId: r.taskId })
          setTask(g)
        } catch (e) {
          setErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      /** 删一个任务 */
      const delTask = async (t) => {
        if (!window.confirm('删除「' + String(t.name) + '」？\n\n会一并删掉这本书的切块、判定、精读结果和报告，不可恢复。')) return
        try {
          await rpc('learn.delete', { taskId: t.taskId })
          if (task !== null && task.taskId === t.taskId) setTask(null)
          toast('已删除：' + String(t.name))
          await loadTasks()
        } catch (e) {
          setErr(String(e.message || e))
        }
      }

      /** 清空全部任务 */
      const clearAll = async () => {
        if (tasks.length === 0) return
        if (!window.confirm('清空全部 ' + String(tasks.length) + ' 个任务？\n\n所有上传的书、判定、精读结果都会删掉，不可恢复。')) return
        setBusy('clear')
        setErr('')
        let n = 0
        for (const t of tasks) {
          try {
            await rpc('learn.delete', { taskId: t.taskId })
            n += 1
          } catch {
            /* 单个失败就跳过 */
          }
        }
        setTask(null)
        await loadTasks()
        setBusy('')
        toast('已清空 ' + String(n) + ' 个任务')
      }

      /**
       * 刷新任务详情——强制打开，不做 toggle。
       * 粗扫/精读/汇总跑完都要调它，如果复用带 toggle 的 openTask，
       * 因为任务本来就开着，会被误判成「再点一次就收起」，于是每跑完一步面板就自己关了。
       */
      const reloadTask = async (id) => {
        try {
          const g = await rpc('learn.get', { taskId: id })
          setTask(g)
        } catch (e) {
          setErr(String(e.message || e))
        }
      }

      /** 任务行的「打开 / 收起」开关，只给按钮用 */
      /** 把某本书的报告送到右栏 */
      const showReport = (g, preferMode = 'chunk') => {
        if (typeof onResult !== 'function' || g === null || g === undefined) return
        const chunkMd = String(g.reportMd === undefined || g.reportMd === null ? '' : g.reportMd)
        const wholeMd = String(g.wholeMd === undefined || g.wholeMd === null ? '' : g.wholeMd)
        const useWhole = preferMode === 'whole' ? wholeMd.trim() !== '' : chunkMd.trim() === ''
        const md = useWhole ? wholeMd : chunkMd
        if (md.trim() === '') return
        onResult({
          kind: useWhole ? 'whole' : 'book',
          title: (useWhole ? '全书分析 · ' : '这本书的写法 · ') + String(g.meta !== undefined && g.meta !== null && g.meta.name ? g.meta.name : ''),
          text: md,
        })
      }

      const switchAnalysisMode = (m) => {
        if (busy !== '') return
        setAnalysisMode(m)
        if (task !== null) showReport(task, m)
      }

      const openTask = async (id) => {
        setShowVerdicts(false)
        if (task !== null && task.taskId === id) {
          setTask(null)
          return
        }
        setBusy('open')
        setErr('')
        try {
          const g = await rpc('learn.get', { taskId: id })
          setTask(g)
          showReport(g, analysisMode)
        } catch (e) {
          setErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      /** 粗扫全部块（分批，可中断） */
      const scanAll = async () => {
        if (task === null) return
        const total = task.verdicts.length
        setBusy('scan')
        setErr('')

        // 「下一块从哪开始」必须按已扫过的最大序号算，不能拿「已判定条数」当序号：
        // 模型一批可能只回 30 条判定，条数 < 实际扫过的块数，
        // 用条数当 from 会反复重扫同一段，永远到不了终点。
        const decidedIdx = task.verdicts.filter((v) => v.decided === true).map((v) => v.index)
        let from = decidedIdx.length === 0 ? 0 : Math.max(...decidedIdx) + 1

        try {
          let guard = 0
          const maxRounds = Math.ceil(total / 10) + 5
          for (;;) {
            guard += 1
            if (guard > maxRounds) {
              setErr('粗扫循环太多次，可能模型一直没返回完整判定。已扫的会保留，可以再点一次继续。')
              break
            }
            setProgress('粗扫 ' + String(from) + '/' + String(total))
            const r = await rpc('learn.scan', { taskId: task.taskId, from, batchSize: 40 })
            // 后端说 done，或者这轮一条判定都没拿到且进度没前进，就停
            if (r.done === true) break
            if (Number(r.to) <= from) {
              setErr('这一批没拿到判定，已停在 ' + String(from) + '/' + String(total) + '，再点一次会从断点继续。')
              break
            }
            from = Number(r.to)
          }
          setProgress('')
          await reloadTask(task.taskId)
        } catch (e) {
          setErr(String(e.message || e))
          setProgress('')
        } finally {
          setBusy('')
        }
      }

      /** 精读所有被判为重要的块 */
      const digestAll = async () => {
        if (task === null) return
        const todo = task.verdicts.filter((v) => v.keep === true && v.digested !== true)
        if (todo.length === 0) {
          toast('没有待精读的块')
          return
        }
        if (!window.confirm('要精读 ' + String(todo.length) + ' 块吗？\n\n会调用模型 ' + String(todo.length) + ' 次，中途可以停下。')) return
        setBusy('digest')
        setErr('')
        let done = 0
        for (const v of todo) {
          setProgress('精读 ' + String(done) + '/' + String(todo.length))
          try {
            await rpc('learn.digest', { taskId: task.taskId, index: v.index })
            done += 1
          } catch (e) {
            setErr('第 ' + String(v.index + 1) + ' 块失败：' + String(e.message || e))
            break
          }
        }
        setProgress('')
        toast('精读完成 ' + String(done) + ' 块')
        setBusy('')
        await reloadTask(task.taskId)
      }

      const summarize = async () => {
        if (task === null) return
        setBusy('sum')
        setErr('')
        try {
          await rpc('learn.summarize', { taskId: task.taskId })
          toast('汇总完成')
          await reloadTask(task.taskId)
        } catch (e) {
          setErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      /** 拆解前三章开篇（独立一步；模型只替内容，调用次数与费用由作者决定） */
      const analyzeOpening = async () => {
        if (task === null || busy !== '') return
        setBusy('opening')
        setErr('')
        setProgress('')
        try {
          const r = await rpc('learn.opening', { taskId: task.taskId })
          toast('前三章开篇拆解完成')
          if (typeof onResult === 'function') {
            onResult({ kind: 'opening', title: '开篇拆解 · ' + String(task.meta.name), text: String(r.openingMd || '') })
          }
          await reloadTask(task.taskId)
        } catch (e) {
          setErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      /** 全书分析：短书整本一次交给模型；长书自动逐段完整通读再汇总。结果单独保存（不覆盖分块报告），可重复运行 */
      const analyzeWhole = async () => {
        if (task === null || busy !== '') return
        const already = String(task.wholeMd === undefined || task.wholeMd === null ? '' : task.wholeMd).trim() !== ''
        if (
          already &&
          !window.confirm(
            '重新分析全书「' + String(task.meta.name) + '」？\n\n会调用模型 1 次，生成新的全书分析报告；旧版会备份到 全书分析历史/，分块报告和精读结果不受影响。',
          )
        )
          return
        setBusy('whole')
        setErr('')
        setProgress('')
        try {
          const r = await rpc('learn.whole', { taskId: task.taskId })
          toast(r.notice || '全书分析完成并已保存')
          if (typeof onResult === 'function') {
            onResult({ kind: 'whole', title: '全书分析 · ' + String(task.meta.name), text: String(r.reportMd || '') })
          }
          await reloadTask(task.taskId)
          await loadTasks()
        } catch (e) {
          setErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      /** 旧任务按新版粗扫窗口重来：清掉旧判定/精读/报告（开篇保留），随后需要重新一键分析 */
      const resetProgress = async () => {
        if (task === null || busy !== '') return
        if (
          !window.confirm(
            '按新版「每块约 1000 字」重扫这个任务？\n\n会清掉旧的粗扫判定、精读结果、单本报告（开篇拆解保留）；之后需要重新点「一键分析」，会重新花模型调用。\n\n分块本身不会变多——只有单章超长或大文件没有空行时才会拆成多块。',
          )
        )
          return
        setBusy('reset')
        setErr('')
        try {
          await rpc('learn.resetProgress', { taskId: task.taskId })
          toast('旧粗扫/精读/报告已清；现在点「一键分析」会按新版重扫')
          await reloadTask(task.taskId)
          await loadTasks()
        } catch (e) {
          setErr(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const hasOpening = task !== null && String(task.openingMd === undefined || task.openingMd === null ? '' : task.openingMd).trim() !== ''
      const hasWhole = task !== null && String(task.wholeMd === undefined || task.wholeMd === null ? '' : task.wholeMd).trim() !== ''
      const wholeReport = task !== null && task.wholeReport !== undefined && task.wholeReport !== null ? task.wholeReport : null
      const keepCount = task === null ? 0 : task.verdicts.filter((v) => v.keep === true).length
      const decidedCount = task === null ? 0 : task.verdicts.filter((v) => v.decided === true).length
      const scanIsOld = task !== null && decidedCount > 0 && !(Number(task.scanVersion) >= 2)
      const scanPreviewNow = task !== null && Number(task.scanPreviewChars) > 0 ? Number(task.scanPreviewChars) : 0

      const submitMetaPrompt = async () => {
        if (metaPrompt === null || metaPrompt.busy === true) return
        const { taskId, name, type, author } = metaPrompt
        setMetaPrompt((p) => (p === null ? p : { ...p, busy: true, err: '' }))
        try {
          await rpc('learn.setMeta', { taskId, type: String(type || '').trim(), author: String(author || '').trim() })
          await loadTasks()
          setMetaPrompt(null)
          toast('已更新：' + String(name))
        } catch (e) {
          setMetaPrompt((p) => (p === null ? p : { ...p, busy: false, err: String(e.message || e) }))
        }
      }

      // 行内元素多（勾选框 / 书名 / 类型 / 块 / 扫 / 读 / 报告 / 打开 / 删），左栏一窄就溢出到界面外。
      // 允许换行：宽度够时还是一行，不够时下面的标签自动落到第二行，按钮永远在画面里。
      const rowStyle = { display: 'flex', alignItems: 'center', gap: 6, rowGap: 5, flexWrap: 'wrap', padding: '6px 9px', borderRadius: 7, border: '1px solid ' + C.border, marginBottom: 4 }

      return React.createElement(
        'div',
        { style: { ...cardStyle, padding: 14, marginBottom: 12 } },
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
          React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '📚 成品书库'),
          React.createElement(Chip, null, String(tasks.length) + ' 本'),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement(
            'label',
            { style: { ...btn('primary'), display: 'inline-flex', alignItems: 'center', gap: 6, cursor: busy === '' ? 'pointer' : 'default' } },
            busy === 'upload' ? '解析中…' : '选择文件',
            React.createElement('input', {
              type: 'file',
              accept: '.txt,.md,.docx,.epub',
              style: { display: 'none' },
              onChange: (e) => {
                const f = e.target.files !== null && e.target.files.length > 0 ? e.target.files[0] : null
                if (f !== null) void upload(f)
                e.target.value = ''
              },
            }),
          ),
        ),
        React.createElement(
          'div',
          { style: { fontSize: 11, color: C.sub, lineHeight: 1.7, marginBottom: 10 } },
          '一个书库存多本书：可选「分块分析」（开篇 → 粗扫挑重点 → 精读重点 → 汇总）或「全书分析」（整本完整通读：短书 1 次读完；长书自动分成小段逐段全读再汇总，不漏段、不截断，单本最多 500,000 字）。两种报告分开保存，最后都能跨书融合。支持 .txt / .md / .docx / .epub。',
        ),

        err === '' ? null : React.createElement('div', { style: { fontSize: 11.5, color: C.danger, marginBottom: 8, lineHeight: 1.7 } }, err),

        progress === '' ? null : React.createElement('div', { style: { fontSize: 11, color: C.accent, marginBottom: 8 } }, progress + ' …'),

        // 一键分析：勾选的书一次走完 粗扫 → 精读 → 汇总 → 融合
        // 常驻：书库空了也要在，否则用户进来一片空白不知道点哪
        React.createElement(
              'div',
              { style: { border: '1px solid ' + C.ok + '55', background: 'rgba(52,199,89,0.06)', borderRadius: 10, padding: '9px 10px', marginBottom: 8 } },
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, rowGap: 4, flexWrap: 'wrap' } },
                React.createElement('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '⚡ 一键分析'),
                React.createElement(Chip, { tone: pickedIds.length > 0 ? C.ok : C.sub }, '已选 ' + String(pickedIds.length) + ' 本'),
                React.createElement('div', { style: { flex: 1 } }),
                React.createElement(
                  'button',
                  {
                    onClick: () => {
                      const allOff = pickedIds.length === tasks.length
                      const next = {}
                      for (const t of tasks) {
                        next[t.taskId] = allOff === false
                        next['__touched__' + t.taskId] = true
                      }
                      setPicked(next)
                    },
                    disabled: busy !== '' || tasks.length === 0,
                    style: { ...btn(), padding: '2px 8px', fontSize: 10.5 },
                  },
                  pickedIds.length === tasks.length ? '☐ 全不选' : '☑ 全选',
                ),
                React.createElement('div', { style: { flex: 1 } }),
                busy === 'runall'
                  ? React.createElement('button', { onClick: () => stopAll(), style: { ...btn('danger'), padding: '3px 10px', fontSize: 11 } }, '⏸ 停')
                  : React.createElement(
                      'button',
                      {
                        onClick: () => void startRunAll('full'),
                        disabled: busy !== '' || pickedIds.length === 0,
                        style: {
                          ...btn('primary'),
                          padding: '3px 12px',
                          // 勾了书变绿，一眼看出「现在可以点了」
                          ...(pickedIds.length > 0 && busy === ''
                            ? { background: C.ok, borderColor: C.ok, color: '#fff', fontWeight: 700 }
                            : {}),
                        },
                      },
                      '▶ ' + (analysisMode === 'whole' ? '全书分析（整本完整通读 → 自动保存 → 融合）' : '一键分析（开篇 → 粗扫 → 精读 → 汇总 → 融合）'),
                    ),

              ),
              // 分析方式选择：分块（默认，细但调用多）/ 全书（整本完整通读：短书 1 次，长书分段全读+汇总）
              React.createElement(
                'div',
                { 'data-learn-mode-picker': '1', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', rowGap: 4, marginTop: 7, paddingTop: 7, borderTop: '1px dashed ' + C.border } },
                React.createElement('span', { style: { fontSize: 11, color: C.sub } }, '分析方式'),
                React.createElement(
                  'button',
                  {
                    'data-learn-analysis-mode': 'chunk',
                    onClick: () => switchAnalysisMode('chunk'),
                    disabled: busy !== '',
                    title: '分块分析：先挑重点再精读；适合长书，更细，但模型调用次数更多',
                    style: { ...btn(analysisMode === 'chunk' ? 'primary' : undefined), padding: '2px 9px', fontSize: 11, ...(analysisMode === 'chunk' ? {} : { color: C.sub }) },
                  },
                  (analysisMode === 'chunk' ? '● ' : '○ ') + '🧩 分块分析',
                ),
                React.createElement(
                  'button',
                  {
                    'data-learn-analysis-mode': 'whole',
                    onClick: () => switchAnalysisMode('whole'),
                    disabled: busy !== '',
                    title: '全书分析：整本完整通读（短书一次读完；长书自动分成不超过 15,000 字的段逐段全读，再汇总全部通读笔记）；单本最多 500,000 字（约 50 万字），超过上限会提示改用分块分析',
                    style: { ...btn(analysisMode === 'whole' ? 'primary' : undefined), padding: '2px 9px', fontSize: 11, ...(analysisMode === 'whole' ? {} : { color: C.sub }) },
                  },
                  (analysisMode === 'whole' ? '● ' : '○ ') + '📖 全书分析',
                ),
                React.createElement('div', { style: { flex: 1 } }),
                React.createElement(
                  'span',
                  { 'data-learn-mode-hint': '1', style: { fontSize: 10, color: C.sub } },
                  analysisMode === 'whole' ? '整本完整通读 · 存 全书分析.md/json · 附写作提示' : '开篇 → 粗扫 → 精读 → 汇总 · 存 报告.md/json',
                ),
              ),
              React.createElement(
                'div',
                { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginTop: 5 } },
                busy === 'runall'
                  ? '正在后台跑：关掉弹窗、切去别的页面也会继续；再打开这里会接着显示进度。中途可以停，进度都存着。'
                  : analysisMode === 'whole'
                    ? '全书分析：整本完整通读——短书一次读完；长书自动分成不超过 15,000 字的段逐段全读，再把全部通读笔记汇总成全书报告，不跳过任何段，也不会因为整本塞不下上下文而报错。结果自动保存为 全书分析.md / 全书分析.json，并附「写作提示」；单本最多 500,000 字（约 50 万字），超长会提示改用分块分析。已有全书报告的书沿用上次结果；要重跑可点开那本书→「重新分析全书」。'
                    : '点一次就够：新书先拆前三章开篇，再粗扫（每块最多看约 1000 字、流水账跳过）→ 只精读重点块 → 汇总 → 自动合并成一套写法；进度会接着上次。',
              ),
              // 进度：有 progress 就显示这一本的扫/读/报告状态
              runAll === null || runAll.progress === undefined || runAll.progress === null
                ? React.createElement(
                    'div',
                    { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginTop: 5 } },
                    runAll === null || runAll.message === undefined ? '' : String(runAll.message),
                  )
                : React.createElement(
                    'div',
                    { style: { marginTop: 6 } },
                    React.createElement(
                      'div',
                      { style: { fontSize: 11.5, lineHeight: 1.8 } },
                      String(runAll.message === undefined ? '' : runAll.message),
                    ),
                    React.createElement(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' } },
                      ...(runAll.analysisMode === 'whole'
                        ? [
                            React.createElement(Chip, { key: 'whole-chars', tone: C.accent }, '全书 ' + String(runAll.progress.wholeChars || 0) + ' 字'),
                            React.createElement(Chip, { key: 'whole-state', tone: runAll.progress.hasWhole === true ? C.ok : C.accent }, runAll.progress.hasWhole === true ? '✓ 已保存全书报告' : '全书分析中'),
                          ]
                        : [
                            React.createElement(Chip, { key: 'scan', tone: C.accent }, '扫 ' + String(runAll.progress.scanned) + '/' + String(runAll.progress.total)),
                            React.createElement(Chip, { key: 'digest', tone: C.ok }, '读 ' + String(runAll.progress.digested)),
                            React.createElement(Chip, { key: 'report', tone: runAll.progress.hasReport === true ? C.ok : C.sub }, runAll.progress.hasReport === true ? '有报告' : '待汇总'),
                          ]),
                      React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, String(runAll.progress.book === undefined ? '' : runAll.progress.book)),
                    ),
                  ),
              runAll === null || ((runAll.skipped === undefined || runAll.skipped.length === 0) && (runAll.failures === undefined || runAll.failures.length === 0))
                ? null
                : React.createElement(
                    'div',
                    { 'data-learn-runall-notes': '1', style: { marginTop: 6, padding: '6px 8px', borderRadius: 8, border: '1px solid ' + C.warn + '44', background: 'rgba(255,159,10,0.06)', fontSize: 10.5, lineHeight: 1.7, color: C.text, maxHeight: 140, overflowY: 'auto' } },
                    ...((runAll.skipped || []).map((x, i) => React.createElement('div', { key: 'sk' + String(i) }, '⏭ 跳过「' + String(x.name) + '」：' + String(x.reason || '')))),
                    ...((runAll.failures || []).map((x, i) => React.createElement('div', { key: 'fl' + String(i), style: { color: C.danger } }, '⚠ 失败「' + String(x.name) + '」' + (x.step ? '（' + String(x.step) + '）' : '') + '：' + String(x.error || '')))),
                  ),
              // 扫描结果：扫完之后挑中了哪些块、模型给的理由。
              // 默认收起，只留一行「判定了 N 块、挑中 M 块」；点开才看逐块理由。
              runAll === null || runAll.scans === undefined || runAll.scans.length === 0
                ? null
                : React.createElement(
                    'div',
                    { style: { marginTop: 8, borderTop: '1px dashed ' + C.border, paddingTop: 8 } },
                    React.createElement(
                      'button',
                      {
                        onClick: () => setShowScans((v) => v !== true),
                        title: showScans === true ? '收起粗扫结果' : '展开看每一块为什么被挑中',
                        style: {
                          ...btn(),
                          width: '100%',
                          textAlign: 'left',
                          padding: '5px 10px',
                          fontSize: 11.5,
                          // 一本书一行字就够了；书名多了会撑出左栏，多出来的用省略号收掉
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          display: 'block',
                          ...(showScans === true ? { background: 'rgba(52,199,89,0.14)', borderColor: C.ok, color: C.ok, fontWeight: 600 } : {}),
                        },
                      },
                      (showScans === true ? '▾ ' : '▸ ') +
                        '🔍 粗扫结果：' +
                        runAll.scans
                          .map((sc) => String(sc.name) + ' 判 ' + String(sc.scanned) + '/挑 ' + String(sc.kept))
                          .join('，') +
                        (showScans === true ? '' : '　点击展开'),
                    ),
                    showScans !== true
                      ? null
                      : React.createElement(
                    'div',
                    { style: { marginTop: 6, maxHeight: 220, overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 4 } },
                    ...runAll.scans.map((sc) =>
                      React.createElement(
                        'div',
                        { key: 'sc' + String(sc.taskId), style: { marginBottom: 7 } },
                        React.createElement(
                          'div',
                          { style: { fontSize: 11.5, marginBottom: 3 } },
                          String(sc.name) + '：判定了 ' + String(sc.scanned) + ' 块，挑中 ' + String(sc.kept) + ' 块值得精读',
                        ),
                        sc.picked.length === 0
                          ? React.createElement('div', { style: { fontSize: 10.5, color: C.sub } }, '（一块都没挑中：这本书可能不合口味，或者切片太碎）')
                          : React.createElement(
                              'div',
                              { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                              ...sc.picked.map((p) =>
                                React.createElement(
                                  'div',
                                  { key: 'pk' + String(sc.taskId) + '-' + String(p.i), style: { fontSize: 10.5, color: C.text, lineHeight: 1.6 } },
                                  '· 第' + String(p.i + 1) + '块 ' + (p.title === undefined || p.title === '' ? '' : '「' + String(p.title) + '」') + (p.why === undefined || p.why === '' ? '' : ' — ' + String(p.why)),
                                ),
                              ),
                            ),
                      ),
                    ),
                  ),
                  ),
            ),

        // 任务列表；空的时候给一句提示，别只剩一个按钮
        tasks.length === 0
          ? React.createElement(
              'div',
              { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.9, padding: '10px 2px' } },
              '书库还是空的。点右上角「选择文件」把 .txt / .md / .docx / .epub 放进来，',
              '选进来的书会自动打勾，然后点上面「▶ 全部做完」就能一次跑完。',
            )
          : React.createElement(
              'div',
              { style: { marginBottom: 10 } },
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 } },
                React.createElement('span', { style: { fontSize: 11, color: C.sub, flex: 1 } }, '以往的任务（' + String(tasks.length) + '）'),
                React.createElement(
                  'button',
                  { onClick: () => void clearAll(), disabled: busy !== '', style: { ...btn('danger'), padding: '2px 9px', fontSize: 10.5 } },
                  busy === 'clear' ? '清空中…' : '🗑 清空全部',
                ),
              ),
              React.createElement(
                'div',
                { 'data-learn-task-list': '1', style: { maxHeight: 300, overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 4 } },
                ...tasks.map((t) =>
                React.createElement(
                  'div',
                  {
                    key: t.taskId,
                    // 双击整行打开/收起，不用去瞄那个小按钮
                    onDoubleClick: () => void openTask(t.taskId),
                    title: task !== null && task.taskId === t.taskId ? '双击收起' : '双击打开',
                    style: {
                      ...rowStyle,
                      cursor: 'pointer',
                      background: task !== null && task.taskId === t.taskId ? 'rgba(10,132,255,0.08)' : 'transparent',
                    },
                  },
                  React.createElement('input', {
                    type: 'checkbox',
                    checked: picked[t.taskId] === true,
                    title: '勾上就一起分析；不想要就取消勾',
                    onChange: () => togglePick(t.taskId),
                    style: { flexShrink: 0, cursor: 'pointer' },
                  }),
                  React.createElement(
                    'span',
                    {
                      title: String(t.name),
                      style: {
                        fontSize: 12,
                        flex: '1 1 140px',
                        minWidth: 80,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        userSelect: 'none',
                      },
                    },
                    String(t.name),
                  ),
                  React.createElement(
                    'button',
                    {
                      title: '设置这本书的类型与作者（融合时按类型看更有用）',
                      onClick: (e) => {
                        e.stopPropagation()
                        setMetaPrompt({
                          taskId: t.taskId,
                          name: String(t.name === undefined || t.name === null ? '' : t.name),
                          type: String(t.type === undefined || t.type === null ? '' : t.type),
                          author: String(t.author === undefined || t.author === null ? '' : t.author),
                          busy: false,
                          err: '',
                        })
                      },
                      style: { ...btn(), padding: '1px 7px', fontSize: 10.5, color: t.type === '' ? C.sub : C.accent, borderColor: t.type === '' ? C.border : C.accent + '55' },
                    },
                    t.type === '' ? '＋ 类型' : String(t.type) + (t.author === '' ? '' : ' · ' + String(t.author)),
                  ),
                  // 四个标签永远都在，保证每行对齐；没跑到的用灰色，一眼看出进度
                  React.createElement(Chip, { tone: C.sub }, String(t.chunks) + '块'),
                  React.createElement(
                    Chip,
                    { tone: t.scanned > 0 ? C.ok : C.sub, style: { opacity: t.scanned > 0 ? 1 : 0.45 } },
                    '扫' + String(t.scanned),
                  ),
                  React.createElement(
                    Chip,
                    { tone: t.digested > 0 ? C.accent : C.sub, style: { opacity: t.digested > 0 ? 1 : 0.45 } },
                    '读' + String(t.digested),
                  ),
                  React.createElement(
                    Chip,
                    { tone: t.hasWhole ? C.ok : C.sub, style: { opacity: t.hasWhole ? 1 : 0.45 }, title: '全书分析报告（整本完整通读，单独保存）' },
                    t.hasWhole ? '全书✓' : '全书—',
                  ),
                  React.createElement(
                    Chip,
                    { tone: t.hasReport ? C.ok : C.sub, style: { opacity: t.hasReport ? 1 : 0.45 }, title: '分块分析报告（开篇 / 粗扫 / 精读 / 汇总）' },
                    t.hasReport ? '分块✓' : '分块—',
                  ),
                  React.createElement(
                    'button',
                    {
                      onClick: () => void openTask(t.taskId),
                      style: {
                        ...btn(),
                        padding: '1px 10px',
                        fontSize: 10.5,
                        fontWeight: task !== null && task.taskId === t.taskId ? 600 : 400,
                        background: task !== null && task.taskId === t.taskId ? 'rgba(52,199,89,0.14)' : 'transparent',
                        borderColor: task !== null && task.taskId === t.taskId ? C.ok : C.border,
                        color: task !== null && task.taskId === t.taskId ? C.ok : C.text,
                      },
                    },
                    task !== null && task.taskId === t.taskId ? '收起' : '打开',
                  ),
                  React.createElement(
                    'button',
                    { onClick: () => void delTask(t), disabled: busy !== '', title: '删除这个任务', style: { ...btn(), padding: '1px 7px', fontSize: 10.5, color: C.danger, borderColor: C.danger + '55' } },
                    '✕',
                  ),
                ),
              ),
              ),
              tasks.length > 8
                ? React.createElement('div', { style: { fontSize: 10, color: C.sub, padding: '2px 0', lineHeight: 1.7 } }, '共 ' + String(tasks.length) + ' 本；列表可在框内上下滚动查看全部')
                : null,
            ),

        // 当前任务
        task === null
          ? null
          : React.createElement(
              'div',
              null,
              React.createElement(
                'div',
                { style: { fontSize: 12, fontWeight: 600, marginBottom: 4 } },
                String(task.meta.name),
                React.createElement('span', { style: { fontSize: 11, color: C.sub, fontWeight: 400, marginLeft: 8 } },
                  analysisMode === 'whole'
                    ? String(task.meta.chunks) + ' 块 · ' + String(task.meta.chars) + ' 字 · 全书' + (hasWhole ? ' ✓已保存' : ' 未分析')
                    : String(task.meta.chunks) + ' 块 · ' + String(task.meta.chars) + ' 字 · 开篇' + (hasOpening ? ' ✓已拆解' : ' 未拆解') + ' · 已判定 ' + String(decidedCount) + ' · 重要 ' + String(keepCount) + ' · 已精读 ' + String(task.digested) + ' · 全书' + (hasWhole ? ' ✓已保存' : ' 未分析')),
                React.createElement(
                  'div',
                  { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginTop: 3 } },
                  analysisMode === 'whole'
                    ? '全书分析：整本正文完整通读（短书一次读完；长书自动分段全读再汇总，不漏段）· ' +
                        (hasWhole ? '结果已保存（全书分析.md / 全书分析.json）' : '尚未分析；点下方「分析全书」即可开始')
                    : '分块 ' + String(task.meta.chunks) + ' 块（按章切，单章超长才拆）· ' +
                        (decidedCount === 0
                          ? '尚未粗扫；新版每块看样约 1000 字（开头 600 + 结尾 400）'
                          : scanIsOld
                            ? '此任务的粗扫是旧版：约 ' + String(scanPreviewNow || 300) + ' 字/块'
                            : '粗扫看样：每块约 ' + String(scanPreviewNow || 1000) + ' 字（开头 600 + 结尾 400）'),
                ),
              ),

              // 全书分析：整本完整通读，和分块流程互不影响
              analysisMode !== 'whole' ? null : React.createElement(
                'div',
                { 'data-learn-whole-bar': '1', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8, padding: '7px 9px', borderRadius: 8, border: '1px solid ' + (hasWhole ? C.ok + '55' : C.border), background: hasWhole ? 'rgba(52,199,89,0.06)' : 'transparent' } },
                React.createElement(
                  'button',
                  {
                    'data-learn-whole-run': '1',
                    onClick: () => void analyzeWhole(),
                    disabled: busy !== '',
                    style: { ...btn(hasWhole ? undefined : 'primary'), padding: '2px 10px', fontSize: 11 },
                  },
                  busy === 'whole' ? '全书分析中…' : hasWhole ? '↻ 重新分析全书' : '▶ 分析全书',
                ),
                React.createElement(
                  'span',
                  { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, flex: 1, minWidth: 180 } },
                  hasWhole
                    ? '全书报告已保存（全书分析.md / 全书分析.json）' +
                        (wholeReport !== null && wholeReport.whole !== undefined && wholeReport.whole !== null && wholeReport.whole.model ? ' · ' + String(wholeReport.whole.model) : '') +
                        ' · 附 ' + String(wholeReport !== null && Array.isArray(wholeReport.tips) ? wholeReport.tips.length : 0) + ' 条写作提示'
                    : '整本完整通读（短书 1 次；长书自动分成 ≤15,000 字的小段逐段全读再汇总；单本 ≤ ' + String(task.wholeMaxChars || 500000) + ' 字）；不粗扫不精读，结果单独保存并附写作提示',
                ),
              ),

              analysisMode === 'chunk' && scanIsOld
                ? React.createElement(
                    'div',
                    { 'data-learn-oldscan': '1', style: { marginTop: 6, padding: '7px 9px', borderRadius: 8, border: '1px solid ' + C.warn + '55', background: 'rgba(255,159,10,0.08)', fontSize: 11, lineHeight: 1.8, color: C.text } },
                    React.createElement('div', null, '⚠ 这个任务的粗扫结果是旧版（约 300 字/块），新版每块约 1000 字不会自动套用到已扫过的任务。'),
                    React.createElement(
                      'button',
                      { 'data-learn-rescan': '1', onClick: () => void resetProgress(), disabled: busy !== '', style: { ...btn(), marginTop: 4, padding: '2px 9px', fontSize: 11, borderColor: C.warn + '88' } },
                      '↻ 按新版重扫（清旧判定/精读/报告，开篇保留）',
                    ),
                  )
                : null,

              // 步骤条：当前该点的高亮蓝色，做过的打勾，没到的灰掉
              analysisMode !== 'chunk' ? null : React.createElement(
                'div',
                { style: { display: 'flex', gap: 8, margin: '10px 0', flexWrap: 'wrap' } },
                ...(function () {
                  const scanDone = decidedCount >= task.verdicts.length && task.verdicts.length > 0
                  const todoDigest = task.verdicts.filter((v) => v.keep === true && v.digested !== true).length
                  const digestDone = keepCount > 0 && todoDigest === 0
                  const hasReport = task.report !== null && task.reportMd !== ''
                  const steps = [
                    {
                      key: 'opening',
                      label: busy === 'opening' ? '拆解前3章中…' : hasOpening ? '⓪ 开篇已拆解' : '⓪ 拆解前三章开篇',
                      state: hasOpening ? 'done' : 'active',
                      enabled: busy === '' && !hasOpening,
                      onClick: () => void analyzeOpening(),
                    },
                    {
                      key: 'scan',
                      label: busy === 'scan' ? '粗扫中…' : '① 粗扫挑重要块',
                      state: scanDone ? 'done' : busy === 'scan' ? 'active' : 'todo',
                      enabled: busy === '' && !scanDone,
                      onClick: () => void scanAll(),
                    },
                    {
                      key: 'digest',
                      label: busy === 'digest' ? '精读中…' : digestDone ? '② 精读已完成' : '② 精读 ' + String(todoDigest) + ' 块',
                      state: digestDone ? 'done' : busy === 'digest' ? 'active' : decidedCount > 0 ? 'active' : 'todo',
                      // 扫过一部分就能精读——不必等 100% 扫完，避免卡死
                      enabled: busy === '' && keepCount > 0 && todoDigest > 0,
                      onClick: () => void digestAll(),
                    },
                    {
                      key: 'sum',
                      label: busy === 'sum' ? '汇总中…' : hasReport ? '③ 报告已生成' : '③ 汇总成报告',
                      state: hasReport ? 'done' : busy === 'sum' ? 'active' : digestDone ? 'active' : 'todo',
                      enabled: busy === '' && digestDone,
                      onClick: () => void summarize(),
                    },
                  ]
                  return steps.map((s) => {
                    const active = s.state === 'active'
                    const done = s.state === 'done'
                    return React.createElement(
                      'button',
                      {
                        key: s.key,
                        onClick: s.onClick,
                        disabled: !s.enabled,
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 14px',
                          borderRadius: 8,
                          fontSize: 12,
                          fontWeight: active ? 600 : 400,
                          border: '1px solid ' + (active ? C.accent : done ? C.ok + '66' : C.border),
                          background: active ? C.accent : done ? 'rgba(52,199,89,0.10)' : 'transparent',
                          color: active ? '#fff' : done ? C.ok : C.sub,
                          cursor: s.enabled ? 'pointer' : 'default',
                          opacity: s.enabled || done ? 1 : 0.55,
                        },
                      },
                      done ? '✓' : active ? '▸' : '○',
                      s.label,
                    )
                  })
                })(),
              ),

              // 开篇拆解报告（逐章 + 可复用手法）；可收入总数据库
              analysisMode === 'chunk' && hasOpening
                ? React.createElement(
                    'div',
                    { 'data-learn-opening': '1', style: { marginTop: 8, padding: 10, borderRadius: 8, background: 'rgba(10,132,255,0.05)', border: '1px solid ' + C.accent + '44' } },
                    React.createElement(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' } },
                      React.createElement('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '🔓 前三章怎么开篇'),
                      React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, '逐章拆解 + 可复用开篇手法'),
                      React.createElement('div', { style: { flex: 1 } }),
                      React.createElement(
                        'button',
                        {
                          'data-memory-add': 'opening',
                          onClick: () =>
                            storeToMemory({
                              title: '开篇拆解 · ' + String(task.meta.name),
                              content: String(task.openingMd),
                              source: '拆书·开篇',
                              category: '结构',
                              book: String(task.meta.name),
                              bookType: String(task.meta.type || ''),
                            }),
                          style: { ...btn('primary'), padding: '2px 9px', fontSize: 10.5 },
                          title: '把这份开篇拆解收进跨书的总数据库',
                        },
                        '🗄 收入总库',
                      ),
                    ),
                    React.createElement(
                      'div',
                      { style: { fontSize: 11.5, lineHeight: 1.9, whiteSpace: 'pre-wrap', maxHeight: 220, overflowY: 'auto', paddingRight: 4 } },
                      String(task.openingMd),
                    ),
                  )
                : null,

              // 扫描判定：默认收起，点一下才展开。
              // 478 条铺在页面上太占地方，收起来只留一行；想看再点，展开后限高滚动。
              analysisMode !== 'chunk' || decidedCount === 0
                ? null
                : React.createElement(
                    'div',
                    { style: { marginTop: 8 } },
                    React.createElement(
                      'button',
                      {
                        onClick: () => setShowVerdicts((v) => v !== true),
                        title: showVerdicts === true ? '收起扫描判定' : '展开看模型逐块判了什么',
                        style: {
                          ...btn(),
                          width: '100%',
                          textAlign: 'left',
                          padding: '5px 12px',
                          fontSize: 11.5,
                          ...(showVerdicts === true ? { background: 'rgba(52,199,89,0.14)', borderColor: C.ok, color: C.ok, fontWeight: 600 } : {}),
                        },
                      },
                      (showVerdicts === true ? '▾ ' : '▸ ') + '🔍 扫描判定（' + String(decidedCount) + ' 块）',
                      showVerdicts === true ? '，挑中的在后面精读' : '　点击展开',
                    ),
                    showVerdicts !== true
                      ? null
                      : React.createElement(
                    'div',
                    { style: { maxHeight: 300, overflowY: 'auto', overscrollBehavior: 'contain', border: '1px solid ' + C.border, borderRadius: 8, padding: 6, marginTop: 6 } },
                      ...task.verdicts
                        .filter((v) => v.decided === true)
                        .map((v) =>
                          React.createElement(
                            'div',
                            { key: 'vt' + String(v.index), style: { ...rowStyle, alignItems: 'flex-start', opacity: v.keep === true ? 1 : 0.55 } },
                            React.createElement(Chip, { tone: v.keep === true ? C.ok : C.sub }, v.keep === true ? '重要' : '跳过'),
                            React.createElement(
                              'div',
                              { style: { flex: 1, minWidth: 0 } },
                              React.createElement('div', { style: { fontSize: 11.5, fontWeight: 600 } }, String(v.title) + '（' + String(v.chars) + ' 字）' + (v.digested === true ? ' ✓已精读' : '')),
                              React.createElement('div', { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.6 } }, String(v.why)),
                            ),
                          ),
                        ),
                      ),
                  ),

              // 全书分析报告：整本完整通读；单独保存，不与分块报告互相覆盖
              analysisMode !== 'whole' || wholeReport === null || String(task.wholeMd === undefined || task.wholeMd === null ? '' : task.wholeMd).trim() === ''
                ? null
                : React.createElement(
                    'div',
                    { 'data-learn-whole-report': '1', style: { marginTop: 10, padding: 12, borderRadius: 8, background: C.rail, border: '1px solid ' + C.ok + '55' } },
                    React.createElement(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' } },
                      React.createElement('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '📖 全书分析报告'),
                      React.createElement(Chip, { tone: C.ok }, '已保存'),
                      React.createElement('div', { style: { flex: 1 } }),
                      React.createElement(
                        'button',
                        {
                          'data-memory-add': 'whole-report',
                          onClick: () =>
                            storeToMemory({
                              title: '全书分析 · ' + String(task.meta.name),
                              content: String(task.wholeMd),
                              source: '拆书·全书',
                              category: '写法',
                              book: String(task.meta.name),
                              bookType: String(task.meta.type || ''),
                            }),
                          style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                          title: '把这份全书分析收进跨书总数据库；不会改动当前偏好档案',
                        },
                        '🗄 收入总库',
                      ),
                      React.createElement(
                        'button',
                        {
                          onClick: () => onApply(task.wholeMd),
                          style: { ...btn('primary'), padding: '2px 10px', fontSize: 11 },
                          title: '把这份全书分析写进偏好档案（直接落盘）',
                        },
                        '📥 追加到档案',
                      ),
                    ),
                    React.createElement(
                      'div',
                      { 'data-learn-whole-notice': '1', style: { fontSize: 10.5, color: C.sub, lineHeight: 1.8, marginBottom: 7 } },
                      '已保存：全书分析.md / 全书分析.json · ' +
                        String(wholeReport.whole !== undefined && wholeReport.whole !== null && wholeReport.whole.chars !== undefined ? wholeReport.whole.chars : task.meta.chars || 0) +
                        ' 字（未删节）' +
                        (wholeReport.whole !== undefined && wholeReport.whole !== null && wholeReport.whole.createdAt ? ' · ' + fmtTime(wholeReport.whole.createdAt) : '') +
                        (wholeReport.whole !== undefined && wholeReport.whole !== null && wholeReport.whole.model ? ' · ' + String(wholeReport.whole.model) : '') +
                        ' · 附 ' + String(Array.isArray(wholeReport.tips) ? wholeReport.tips.length : 0) + ' 条写作提示',
                    ),
                    ...(Array.isArray(wholeReport.tips) && wholeReport.tips.length > 0
                      ? [
                          React.createElement(
                            'div',
                            { key: 'whole-tips', 'data-learn-whole-tips': '1', style: { border: '1px solid ' + C.ok + '55', background: 'rgba(52,199,89,0.07)', borderRadius: 8, padding: '7px 9px', marginBottom: 8 } },
                            React.createElement('div', { style: { fontSize: 11.5, fontWeight: 700, marginBottom: 3 } }, '💡 写作提示（' + String(wholeReport.tips.length) + ' 条）'),
                            ...wholeReport.tips.map((t, i) => React.createElement('div', { key: 'wtip' + String(i), style: { fontSize: 11.5, lineHeight: 1.9, color: C.text } }, '· ' + String(t))),
                          ),
                        ]
                      : []),
                    React.createElement(
                      'pre',
                      { style: { margin: 0, fontSize: 11.5, lineHeight: 1.9, whiteSpace: 'pre-wrap', fontFamily: 'inherit', color: C.text, maxHeight: 260, overflowY: 'auto', overflowX: 'hidden', paddingRight: 4 } },
                      String(task.wholeMd),
                    ),
                  ),

              // 报告
              analysisMode !== 'chunk' || task.report === null || task.reportMd === ''
                ? null
                : React.createElement(
                    'div',
                    { style: { marginTop: 10, padding: 12, borderRadius: 8, background: C.rail, border: '1px solid ' + C.accent + '44' } },
                    React.createElement(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                      React.createElement('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '📄 这本书的写法'),
                      React.createElement('div', { style: { flex: 1 } }),
                      React.createElement(
                        'button',
                        {
                          'data-memory-add': 'book-report',
                          onClick: () =>
                            storeToMemory({
                              title: '拆书报告 · ' + String(task.meta.name),
                              content: String(task.reportMd),
                              source: '拆书·报告',
                              category: '写法',
                              book: String(task.meta.name),
                              bookType: String(task.meta.type || ''),
                            }),
                          style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                          title: '收进跨书总数据库；不会改动当前偏好档案',
                        },
                        '🗄 收入总库',
                      ),
                      React.createElement(
                        'button',
                        {
                          onClick: () => onApply(task.reportMd),
                          style: { ...btn('primary'), padding: '2px 10px', fontSize: 11 },
                          title: '把这份报告写进偏好档案（直接落盘）',
                        },
                        '📥 追加到档案',
                      ),
                    ),
                    React.createElement(
                      'div',
                      { style: { fontSize: 11.5, lineHeight: 1.9, whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto', overflowX: 'hidden', paddingRight: 4 } },
                      String(task.reportMd),
                    ),
                ),
            ),

        // 书库任务：类型 / 作者弹窗
        metaPrompt === null
          ? null
          : React.createElement(BookMetaModal, {
              name: metaPrompt.name,
              type: metaPrompt.type,
              author: metaPrompt.author,
              onType: (v) => setMetaPrompt((p) => (p === null ? p : { ...p, type: v, err: '' })),
              onAuthor: (v) => setMetaPrompt((p) => (p === null ? p : { ...p, author: v, err: '' })),
              busy: metaPrompt.busy === true,
              error: metaPrompt.err,
              onConfirm: () => void submitMetaPrompt(),
              onCancel: () => {
                if (metaPrompt.busy !== true) setMetaPrompt(null)
              },
            }),

      )
    }

    /**
     * 指令面板：一面「要 AI 做的」，一面「禁止 AI 做的」。
     *
     * 页面本身只放一个按钮——清单有二十几条，铺在页面上太吵；
     * 点开是左右两栏，改完立刻落盘，不用点保存。
     */
    function RulesPage({ toast }) {
      const [open, setOpen] = useState(false)
      const [items, setItems] = useState([])
      const [trash, setTrash] = useState([])
      // 面板里切到「回收站」视图：删掉的指令在那，能恢复也能彻底删
      const [showTrash, setShowTrash] = useState(false)
      const [busy, setBusy] = useState(false)
      const [loading, setLoading] = useState(true)
      const [draftDo, setDraftDo] = useState('')
      const [draftDont, setDraftDont] = useState('')

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('rules.get')
          setItems(d.items || [])
          setTrash(d.trash || [])
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [toast])

      useEffect(() => {
        void load()
      }, [load])

      const save = async (next) => {
        setBusy(true)
        try {
          const d = await rpc('rules.save', { items: next })
          setItems(d.items || [])
        } catch (e) {
          toast(String(e.message || e))
          await load()
        } finally {
          setBusy(false)
        }
      }

      const add = async (side) => {
        const body = String(side === 'dont' ? draftDont : draftDo).trim()
        if (body === '') return
        if (side === 'dont') setDraftDont('')
        else setDraftDo('')
        await save([...items, { id: 'u' + String(Date.now()), side, text: body, on: true }])
      }

      /** 删一条 → 进回收站 */
      const remove = async (id) => {
        setBusy(true)
        try {
          const d = await rpc('rules.delete', { id })
          setItems(d.items || [])
          setTrash(d.trash || [])
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const restore = async (id) => {
        setBusy(true)
        try {
          const d = await rpc('rules.restore', { id })
          setItems(d.items || [])
          setTrash(d.trash || [])
          toast('已恢复，重新生效')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const purge = async (id) => {
        if (!window.confirm('彻底删除？这一步不可恢复。')) return
        setBusy(true)
        try {
          const d = await rpc('rules.purge', { id })
          setItems(d.items || [])
          setTrash(d.trash || [])
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const purgeAll = async () => {
        if (trash.length === 0) return
        if (!window.confirm('清空回收站？\n\n会彻底删除 ' + String(trash.length) + ' 条指令，不可恢复。')) return
        setBusy(true)
        try {
          const d = await rpc('rules.purgeAll')
          setItems(d.items || [])
          setTrash(d.trash || [])
          toast('已清空 ' + String(d.removed) + ' 条')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const reset = async () => {
        if (!window.confirm('恢复出厂的 25 条？\n\n你自己加的会被清掉。')) return
        setBusy(true)
        try {
          const d = await rpc('rules.reset')
          setItems(d.items || [])
          toast('已恢复出厂')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const sideOf = (side) => items.filter((x) => (side === 'dont' ? x.side === 'dont' : x.side !== 'dont'))
      const doList = sideOf('do')
      const dontList = sideOf('dont')
      const onDo = doList.filter((x) => x.on !== false).length
      const onDont = dontList.filter((x) => x.on !== false).length

      const sideColumn = (side) => {
        const list = side === 'dont' ? dontList : doList
        const tone = side === 'dont' ? C.danger : C.ok
        const on = side === 'dont' ? onDont : onDo
        return React.createElement(
          'div',
          { style: { flex: '1 1 0', minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden', borderRight: side === 'dont' ? '1px solid ' + C.border : 'none' } },
          React.createElement(
            'div',
            { style: { padding: '8px 12px', borderBottom: '1px solid ' + C.border, background: C.rail, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 6 } },
            React.createElement('span', { style: { fontSize: 12.5, fontWeight: 700, color: tone } }, side === 'dont' ? '🚫 禁止 AI 做的' : '✅ 要 AI 做的'),
            React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, String(on) + ' / ' + String(list.length) + ' 条启用'),
          ),
          React.createElement(
            'div',
            {
              style: {
                flex: '1 1 0',
                minHeight: 0,
                overflowY: 'auto',
                overflowX: 'hidden',
                overscrollBehavior: 'contain',
                paddingBottom: 4,
              },
            },
            list.length === 0
              ? React.createElement('div', { style: { padding: 14, color: C.sub, fontSize: 11.5 } }, side === 'dont' ? '还没有禁止项。' : '还没有要求项。')
              : list.map((it) =>
                  React.createElement(
                    'div',
                    { key: it.id, style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 12px', borderBottom: '1px solid ' + C.border, opacity: it.on === false ? 0.45 : 1, flexShrink: 0 } },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: it.on !== false,
                      disabled: busy,
                      onChange: () => void save(items.map((x) => (x.id === it.id ? { ...x, on: x.on === false } : x))),
                      style: { marginTop: 3, cursor: 'pointer' },
                    }),
                    React.createElement('span', { style: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 1.75 } }, it.text),
                    React.createElement(
                      'button',
                      {
                        onClick: () => void remove(it.id),
                        disabled: busy,
                        title: '删到回收站（可恢复）',
                        style: { ...btn('danger'), padding: '0 6px', fontSize: 10.5, lineHeight: '18px', flexShrink: 0 },
                      },
                      '🗑',
                    ),
                  ),
                ),
          ),
          React.createElement(
            'div',
            { style: { padding: '8px 12px', borderTop: '1px solid ' + C.border, display: 'flex', gap: 6, flexShrink: 0 } },
            React.createElement('textarea', {
              value: side === 'dont' ? draftDont : draftDo,
              rows: 2,
              onChange: (e) => (side === 'dont' ? setDraftDont(e.target.value) : setDraftDo(e.target.value)),
              onKeyDown: (e) => {
                // 回车提交，Shift+回车换行——一行装不下的长句也能看清楚再发
                if (e.key === 'Enter' && e.shiftKey !== true) {
                  e.preventDefault()
                  void add(side)
                }
              },
              placeholder: side === 'dont' ? '再加一条不许做的（回车添加，Shift+回车换行）' : '再加一条要做的（回车添加，Shift+回车换行）',
              style: {
                flex: 1,
                minWidth: 0,
                resize: 'none',
                padding: '6px 8px',
                fontSize: 12,
                lineHeight: 1.7,
                fontFamily: 'inherit',
                color: C.text,
                background: 'transparent',
                border: '1px solid ' + C.border,
                borderRadius: 7,
                outline: 'none',
              },
            }),
            React.createElement('button', { onClick: () => void add(side), disabled: busy, style: { ...btn('primary'), padding: '6px 10px', fontSize: 11.5, alignSelf: 'stretch' } }, '＋ 加'),
          ),
        )
      }

      const panel =
        open !== true
          ? null
          : React.createElement(
              'div',
              {
                style: { position: 'fixed', inset: 0, zIndex: 960, background: 'rgba(0,0,0,0.42)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget) {
                    setOpen(false)
                    setShowTrash(false)
                  }
                },
              },
              React.createElement(
                'div',
                { style: { width: 'min(1040px, 100%)', height: 'min(760px, calc(100vh - 40px))', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 24px 70px rgba(0,0,0,0.45)', overflow: 'hidden' } },
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '📌 指令'),
                  React.createElement('span', { style: { fontSize: 11, color: C.sub } }, '写稿时这两栏都会喂给模型，优先级高于写作包；改完立刻生效'),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement(
                    'button',
                    {
                      onClick: () => setShowTrash(!showTrash),
                      disabled: busy,
                      title: '删掉的指令都在这里，能恢复',
                      style: {
                        ...btn(),
                        padding: '2px 9px',
                        fontSize: 11,
                        ...(showTrash
                          ? { color: C.accent, borderColor: C.accent + '66', background: 'rgba(10,132,255,0.10)' }
                          : trash.length > 0
                            ? { color: '#f59e0b', borderColor: 'rgba(245,158,11,0.55)' }
                            : {}),
                      },
                    },
                    '🗑 回收站' + (trash.length > 0 ? '（' + String(trash.length) + '）' : ''),
                  ),
                  React.createElement('button', { onClick: () => void reset(), disabled: busy, style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '↺ 恢复出厂'),
                  React.createElement(
                    'button',
                    {
                      onClick: () => {
                        setOpen(false)
                        setShowTrash(false)
                      },
                      style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                    },
                    '关闭',
                  ),
                ),
                showTrash
                  ? React.createElement(
                      'div',
                      { style: { flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
                      React.createElement(
                        'div',
                        { style: { padding: '8px 14px', borderBottom: '1px solid ' + C.border, background: C.rail, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8 } },
                        React.createElement('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '🗑 指令回收站'),
                        React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, String(trash.length) + ' 条 · 删掉的不会进提示词，恢复后立刻重新生效'),
                        React.createElement('div', { style: { flex: 1 } }),
                        React.createElement('button', { onClick: () => void purgeAll(), disabled: busy || trash.length === 0, style: { ...btn('danger'), padding: '2px 9px', fontSize: 11 } }, '清空回收站'),
                      ),
                      React.createElement(
                        'div',
                        { style: { flex: '1 1 0', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', paddingBottom: 4 } },
                        trash.length === 0
                          ? React.createElement('div', { style: { padding: 20, color: C.sub, fontSize: 11.5, textAlign: 'center' } }, '空的。删掉的指令会先到这里，可以恢复。')
                          : trash.map((it) =>
                              React.createElement(
                                'div',
                                { key: 't' + it.id, style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
                                React.createElement('span', { style: { fontSize: 10.5, fontWeight: 700, color: it.side === 'dont' ? C.danger : C.ok, flexShrink: 0, marginTop: 2 } }, it.side === 'dont' ? '禁止' : '要做'),
                                React.createElement('span', { style: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 1.75 } }, it.text),
                                React.createElement('button', { onClick: () => void restore(it.id), disabled: busy, style: { ...btn(), padding: '0 8px', fontSize: 10.5, lineHeight: '20px', flexShrink: 0, color: C.accent, borderColor: C.accent + '55' } }, '恢复'),
                                React.createElement('button', { onClick: () => void purge(it.id), disabled: busy, style: { ...btn('danger'), padding: '0 6px', fontSize: 10.5, lineHeight: '20px', flexShrink: 0 } }, '✕ 彻底删'),
                              ),
                            ),
                      ),
                    )
                  : React.createElement('div', { style: { flex: '1 1 0', minHeight: 0, overflow: 'hidden', display: 'flex' } }, sideColumn('dont'), sideColumn('do')),
              ),
            )

      return React.createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0 } },
        React.createElement(
          'div',
          { style: { ...cardStyle, padding: 14, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
          React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '📌 指令'),
          React.createElement(Chip, { tone: C.ok }, '要做 ' + String(onDo) + ' 条'),
          React.createElement(Chip, { tone: C.danger }, '禁止 ' + String(onDont) + ' 条'),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement(
            'button',
            {
              onClick: () => {
                // 每次打开都回到两栏视图：上次停在回收站，关掉再开不该还停在回收站
                setShowTrash(false)
                setOpen(true)
              },
              style: btn('primary'),
            },
            loading ? '读取中…' : '打开指令面板',
          ),
        ),
        React.createElement(
          'div',
          { style: { ...cardStyle, padding: '10px 14px', fontSize: 11.5, color: C.sub, lineHeight: 1.9 } },
          '一开始没有偏好也没关系：这一份就是底线，左边禁止 AI 做的，右边要求 AI 做的，写每一章都会带上。',
        ),
        panel,
      )
    }

    function ProfilePage({ state, onRefresh, toast }) {
      const [text, setText] = useState('')
      const [before, setBefore] = useState('')
      const [types, setTypes] = useState([])
      const [typeTrash, setTypeTrash] = useState([])
      const [showTrash, setShowTrash] = useState(false)
      const [busy, setBusy] = useState(false)
      // 新建类型 / 存为类型的页面内弹窗：Electron 不支持 window.prompt，必须自己画
      const [typePrompt, setTypePrompt] = useState(null)
      const [typePromptBusy, setTypePromptBusy] = useState(false)
      const [typePromptErr, setTypePromptErr] = useState('')
      // 作品分析弹窗：左选书/分析，右看结论
      const [libOpen, setLibOpen] = useState(false)
      const [libResult, setLibResult] = useState(null)
      // ── 提炼规律 ──
      const [pen, setPen] = useState(null) // { total, good, bad, pending }
      const [distillResult, setDistillResult] = useState(null) // { rules: [], model, usedSegments }
      const [distillPicked, setDistillPicked] = useState({})
      const [distilling, setDistilling] = useState(false)
      const textRef = useRef('')
      const beforeRef = useRef('')
      const saveRef2 = useRef(null)
      textRef.current = text
      beforeRef.current = before

      useEffect(() => {
        leaveFlow.add('profile', {
          get: () => ({
            dirty: textRef.current !== beforeRef.current,
            label: '作者偏好档案',
            save: () => (saveRef2.current === null ? Promise.resolve() : saveRef2.current()),
          }),
        })
        return () => leaveFlow.add('profile', null)
      }, [])

      const loadPending = useCallback(async () => {
        try {
          const d = await rpc('distill.pending')
          setPen(d)
        } catch {
          setPen(null)
        }
      }, [])

      useEffect(() => {
        void loadPending()
      }, [loadPending])

      const runDistill = async () => {
        if (pen !== null && pen.total === 0) {
          window.alert('全书还没有标注：先在候选稿里逐段点 👍 / 👎，再回来提炼。')
          return
        }
        const tip =
          pen === null
            ? '开始提炼？'
            : pen.pending > 0
              ? '有 ' + String(pen.pending) + ' 条新标注待提炼。\n\n会调一次模型，把标注压成规律。继续？'
              : '没有新标注，会用全部 ' + String(pen.total) + ' 条重提炼一次。\n\n继续？'
        if (!window.confirm(tip)) return
        setDistilling(true)
        setDistillResult(null)
        try {
          const d = await rpc('distill.run')
          const picked = {}
          for (const r of d.rules) picked[r.id] = true
          setDistillResult(d)
          setDistillPicked(picked)
        } catch (e) {
          window.alert(String(e.message || e))
        } finally {
          setDistilling(false)
        }
      }

      const applyDistill = async () => {
        if (distillResult === null) return
        const chosen = distillResult.rules.filter((r) => distillPicked[r.id] === true)
        if (chosen.length === 0) {
          window.alert('一条都没选')
          return
        }
        setBusy(true)
        try {
          const d = await rpc('distill.apply', { rules: chosen })
          window.alert('已写进档案：新增 ' + String(d.added) + ' 条（好 ' + String(d.addedGood) + ' · 坏 ' + String(d.addedBad) + '）')
          setDistillResult(null)
          await load()
          await loadPending()
          onRefresh()
        } catch (e) {
          window.alert(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const load = useCallback(async () => {
        setBusy(true)
        try {
          const [p, t] = await Promise.all([rpc('profile.get'), rpc('types.list')])
          setText(p.text)
          setBefore(p.text)
          setTypes(t.types || [])
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }, [toast])

      useEffect(() => {
        void load()
      }, [load])

      const save = async () => {
        setBusy(true)
        try {
          const d = await rpc('profile.save', { text, dedupe: true })
          const removed = Array.isArray(d.removed) ? d.removed : []
          if (removed.length > 0) {
            // 后端已经把重复条目删掉了，这里同步回显
            const fresh = await rpc('profile.get')
            setText(String(fresh.text))
            setBefore(String(fresh.text))
            toast('已保存，并合并了 ' + String(removed.length) + ' 条重复：' + removed.slice(0, 3).join('；') + (removed.length > 3 ? ' 等' : ''))
            onRefresh()
          } else {
            setBefore(text)
            toast('档案已保存')
            onRefresh()
          }
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      saveRef2.current = save

      /**
       * 清掉旧版本留下的说明行（「由 dsh-novel-craft …」「候选目录：…」那几条）。
       * 只删以 > 开头、且含这些特征的行，别的引用块动。
       */
      const cleanLegacy = async () => {
        const lines = String(text).split('\n')
        const out = []
        let dropped = 0
        for (const line of lines) {
          const t = line.trim()
          if (
            t.startsWith('>') &&
            (/dsh-novel-craft/u.test(t) || /候选目录：/u.test(t) || /原文证据在/u.test(t) || /自动块（begin/u.test(t))
          ) {
            dropped += 1
            continue
          }
          out.push(line)
        }
        if (dropped === 0) {
          toast('没找到旧说明行')
          return
        }
        setText(out.join('\n').replace(/\n{3,}/gu, '\n\n'))
        toast('已清掉 ' + String(dropped) + ' 行旧说明，点「保存档案」生效')
      }

      const clear = async () => {
        const boundType = state !== null && state.profile !== undefined ? String(state.profile.type || '') : ''
        const ask =
          boundType === ''
            ? '清空当前档案？\n\n旧档案会先备份到 .dsh-novel-studio/备份/，然后回到最初那份说明。'
            : '当前档案是类型「' + boundType + '」共用的，同类型的书都读它。\n\n清空后旧档案会备份到 .dsh-novel-studio/备份/，并回到最初那份说明。确定吗？'
        if (!window.confirm(ask)) return
        setBusy(true)
        try {
          const d = await rpc('profile.clear')
          // 立刻回显：不等下一轮 load，编辑框当场变回最初说明
          if (typeof d.text === 'string') {
            setText(d.text)
            setBefore(d.text)
          }
          toast('已清空，回到最初说明' + (d.backup ? '；旧档案备份在 ' + String(d.backup) : ''))
          await load()
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const bindType = async (name) => {
        setBusy(true)
        try {
          await rpc('types.bind', { name })
          toast(name === '' ? '已解绑' : '已绑定类型「' + name + '」')
          await load()
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const openTypePrompt = (mode) => {
        if (busy) return
        const cur = state !== null && state.profile !== undefined ? String(state.profile.type || '') : ''
        setTypePrompt({ mode, value: mode === 'saveAs' ? cur : '' })
        setTypePromptErr('')
        setTypePromptBusy(false)
      }

      const closeTypePrompt = () => {
        if (typePromptBusy) return
        setTypePrompt(null)
        setTypePromptErr('')
      }

      const submitTypePrompt = async () => {
        if (typePrompt === null || typePromptBusy) return
        const mode = typePrompt.mode
        const name = String(typePrompt.value === undefined || typePrompt.value === null ? '' : typePrompt.value).trim()
        if (name === '') {
          setTypePromptErr('类型名不能为空')
          return
        }
        if (name.length > 40) {
          setTypePromptErr('类型名太长（最多 40 字）')
          return
        }
        if (/[\\/]/.test(name) || name.includes('..')) {
          setTypePromptErr('类型名不能包含路径分隔符或 ..')
          return
        }
        setTypePromptBusy(true)
        setTypePromptErr('')
        try {
          if (mode === 'create') {
            await rpc('types.create', { name })
            toast('类型已创建并绑定：' + name)
          } else {
            await rpc('types.saveAs', { name })
            await rpc('types.bind', { name })
            toast('已存为类型并绑定：' + name)
          }
          setTypePrompt(null)
          await load()
          onRefresh()
        } catch (e) {
          setTypePromptErr(String(e.message || e))
        } finally {
          setTypePromptBusy(false)
        }
      }

      const delType = async () => {
        const cur = state !== null && state.profile !== undefined ? String(state.profile.type || '') : ''
        if (cur === '') return
        if (!window.confirm('删除类型「' + cur + '」？\n\n整个类型移到类型回收站，本书解绑。')) return
        setBusy(true)
        try {
          await rpc('types.delete', { name: cur })
          toast('已移入类型回收站')
          await load()
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const loadTypeTrash = async () => {
        try {
          const d = await rpc('types.trashList')
          setTypeTrash(d.items || [])
          setShowTrash(true)
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 进来先静默读一次，让「♻ 类型回收站」按钮上能显示数量 */
      useEffect(() => {
        void (async () => {
          try {
            const d = await rpc('types.trashList')
            setTypeTrash(d.items || [])
          } catch {
            /* 读不到就当空的，不打扰 */
          }
        })()
      }, [])

      const restoreType = async (item) => {
        if (!window.confirm('恢复类型「' + item.typeName + '」？')) return
        try {
          await rpc('types.trashRestore', { name: item.dirName })
          const d = await rpc('types.trashList')
          setTypeTrash(d.items || [])
          await load()
          toast('已恢复类型「' + item.typeName + '」')
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const purgeType = async (item) => {
        if (!window.confirm('彻底删除类型「' + item.typeName + '」？\n\n不可恢复。')) return
        try {
          await rpc('types.trashPurge', { name: item.dirName })
          const d = await rpc('types.trashList')
          setTypeTrash(d.items || [])
          toast('已彻底删除')
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const purgeTypeAll = async () => {
        if (typeTrash.length === 0) return
        if (!window.confirm('清空类型回收站？\n\n会彻底删除 ' + String(typeTrash.length) + ' 个类型，不可恢复。')) return
        try {
          await rpc('types.trashPurgeAll')
          setTypeTrash([])
          toast('已清空')
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const currentType = state !== null && state.profile !== undefined ? String(state.profile.type || '') : ''

      const storeMemory = async (entry) => {
        try {
          const d = await rpc('memory.add', {
            ...entry,
            book: entry.book === undefined || entry.book === '' ? (state !== null && state.project !== null ? String(state.project.name || '') : '') : entry.book,
            bookType: entry.bookType === undefined || entry.bookType === '' ? currentType : entry.bookType,
          })
          toast(d.skipped === true ? '总数据库里已有同一条' : '已收入总数据库：可在「🗄 总数据库」总结学习')
          return d
        } catch (e) {
          toast(String(e.message || e))
          return null
        }
      }

      return React.createElement(React.Fragment, null,
        React.createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 10, overflowY: 'auto', overflowX: 'hidden', paddingRight: 2 } },
        // 类型条
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', padding: '8px 10px', ...cardStyle, flexShrink: 0 } },
          React.createElement('span', { style: { fontSize: 11.5, color: C.sub } }, '本书类型'),
          React.createElement(
            'select',
            {
              value: currentType,
              'data-profile-type': '1',
              disabled: busy,
              onChange: (e) => void bindType(e.target.value),
              style: { ...inputStyle, padding: '3px 7px' },
            },
            currentType === '' ? React.createElement('option', { value: '', disabled: true }, types.length === 0 ? '还没有类型' : '— 选一个类型 —') : null,
            ...types.map((x) => React.createElement('option', { key: x.name, value: x.name }, x.name + (x.chars > 0 ? '（' + String(x.chars) + ' 字）' : '（空）'))),
          ),
          React.createElement('button', { onClick: () => openTypePrompt('create'), disabled: busy, style: { ...btn(), padding: '3px 9px', fontSize: 11.5 } }, '＋ 新建类型'),
          React.createElement('button', { onClick: () => openTypePrompt('saveAs'), disabled: busy, style: { ...btn(), padding: '3px 9px', fontSize: 11.5 } }, '存为类型'),
          React.createElement('button', { onClick: () => void clear(), disabled: busy, style: { ...btn('danger'), padding: '3px 9px', fontSize: 11.5 } }, '清空档案'),
          currentType === '' ? null : React.createElement('button', { onClick: () => void delType(), disabled: busy, style: { ...btn('danger'), padding: '3px 9px', fontSize: 11.5 } }, '✕ 删除类型'),
          React.createElement(
            'button',
            {
              onClick: () => void loadTypeTrash(),
              disabled: busy,
              title: '删掉的类型都在这里，可以恢复或彻底删',
              style: {
                ...btn(),
                padding: '3px 9px',
                fontSize: 11.5,
                // 里面有东西就点亮，别让人以为这个按钮只是个摆设
                ...(typeTrash.length > 0 ? { color: '#f59e0b', borderColor: 'rgba(245,158,11,0.55)', background: 'rgba(245,158,11,0.08)' } : {}),
              },
            },
            '♻ 类型回收站' + (typeTrash.length > 0 ? '（' + String(typeTrash.length) + '）' : ''),
          ),
          React.createElement('div', { style: { flex: 1 } }),
          text !== before ? React.createElement(Chip, { tone: C.warn }, '未保存') : null,
          React.createElement('button', { onClick: () => void save(), disabled: busy || text === before, style: btn('primary') }, '保存档案'),
        ),
        // 作品分析：原先整块书库铺在这里太密，收进一个按钮
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', ...cardStyle, flexShrink: 0, flexWrap: 'wrap' } },
          React.createElement(
            'button',
            { onClick: () => setLibOpen(true), style: { ...btn('primary'), padding: '4px 12px' } },
            '📊 作品分析',
          ),
          React.createElement(
            'span',
            { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.7, flex: 1, minWidth: 200 } },
            '成品书库 · 一键分析 · 每本书的写法',
          ),
        ),
        // 提炼工具条
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', ...cardStyle, flexShrink: 0, flexWrap: 'wrap' } },
          React.createElement(
            'button',
            { onClick: () => void runDistill(), disabled: distilling || busy, style: btn('primary') },
            distilling ? '提炼中…' : '✨ 提炼规律',
          ),
          pen === null
            ? React.createElement('span', { style: { fontSize: 11.5, color: C.sub } }, '读不到标注')
            : React.createElement(
                'span',
                { style: { fontSize: 11.5, color: C.sub } },
                '全书 ' + String(pen.total) + ' 条标注（👍' + String(pen.good) + ' · 👎' + String(pen.bad) + '）',
                pen.pending > 0
                  ? React.createElement('span', { style: { color: C.warn, marginLeft: 8 } }, String(pen.pending) + ' 条待提炼')
                  : React.createElement('span', { style: { color: C.ok, marginLeft: 8 } }, '都提炼过了'),
              ),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement('span', { style: { fontSize: 11, color: C.sub } }, '把标好的段落压成规律，直接写进下面这份档案'),
        ),
        // 档案正文
        React.createElement(
          'div',
          { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', ...cardStyle, overflow: 'hidden' } },
          // 路径条 + 行内保存：编辑框很长，滚到底点保存太麻烦，这里给一个常驻入口
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 11px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
            React.createElement(
              'span',
              { style: { flex: 1, minWidth: 0, fontSize: 10.5, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              state !== null && state.profile !== undefined && state.profile.path !== '' ? String(state.profile.path) : '（还没定位到档案）',
            ),
            text !== before ? React.createElement(Chip, { tone: C.warn }, '未保存') : null,
            React.createElement(
              'button',
              {
                onClick: () => void save(),
                disabled: busy || text === before,
                title: text === before ? '没有改动' : '把编辑框内容写进文件',
                style: { ...btn(text !== before ? 'primary' : undefined), padding: '2px 10px', fontSize: 11, flexShrink: 0 },
              },
              busy ? '保存中…' : '💾 保存档案',
            ),
          ),
          React.createElement('textarea', {
            value: text,
            onChange: (e) => setText(e.target.value),
            placeholder: '在这里写能复用的写作规律：作者喜欢什么、讨厌什么。写稿时会读这一份。',
            style: { flex: 1, minHeight: 0, resize: 'none', border: 'none', outline: 'none', padding: '10px 12px', fontSize: 12.5, lineHeight: 1.9, background: 'transparent', color: C.text, fontFamily: 'inherit' },
          }),
        ),
        // 类型回收站：改成居中弹层，别再塞在页面最底下（第一次根本看不见）
        showTrash
          ? React.createElement(
              'div',
              {
                style: { position: 'fixed', inset: 0, zIndex: 958, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget) setShowTrash(false)
                },
              },
              React.createElement(
                'div',
                { style: { width: 'min(620px, 100%)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 24px 70px rgba(0,0,0,0.4)', overflow: 'hidden' } },
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '11px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '♻ 类型回收站'),
                  React.createElement(Chip, null, String(typeTrash.length) + ' 个'),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement('button', { onClick: () => void purgeTypeAll(), disabled: typeTrash.length === 0, style: { ...btn('danger'), padding: '2px 9px', fontSize: 11 } }, '清空全部'),
                  React.createElement('button', { onClick: () => setShowTrash(false), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '关闭'),
                ),
                React.createElement('div', { style: { fontSize: 11, color: C.sub, padding: '8px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } }, '删掉的类型整个放在这里（含它的全部内容），能恢复，也能彻底删。'),
                React.createElement(
                  'div',
                  { style: { overflow: 'auto', flex: 1, minHeight: 0 } },
                  typeTrash.length === 0
                    ? React.createElement('div', { style: { padding: 20, color: C.sub, fontSize: 11.5, textAlign: 'center' } }, '还没有删过类型')
                    : typeTrash.map((it) =>
                        React.createElement(
                          'div',
                          { key: it.dirName, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderBottom: '1px solid ' + C.border } },
                          React.createElement('div', { style: { flex: 1, minWidth: 0 } }, it.typeName + '　', React.createElement('span', { style: { color: C.sub, fontSize: 10.5 } }, fmtTime(it.stamp) + '　' + String(it.chars) + ' 字')),
                          React.createElement('button', { onClick: () => void restoreType(it), style: { ...btn(), padding: '2px 8px', fontSize: 11, color: C.accent, borderColor: C.accent + '55' } }, '恢复'),
                          React.createElement('button', { onClick: () => void purgeType(it), style: { ...btn('danger'), padding: '2px 8px', fontSize: 11 } }, '✕ 彻底删'),
                        ),
                      ),
                ),
              ),
            )
          : null,
        // 新建类型 / 存为类型弹窗
        typePrompt === null
          ? null
          : React.createElement(TextPromptModal, {
              kind: typePrompt.mode === 'create' ? 'type-create' : 'type-save-as',
              title: typePrompt.mode === 'create' ? '新建类型' : '存为类型',
              description:
                typePrompt.mode === 'create'
                  ? '同类型的书共用这份偏好档案。例如：兽人校园、都市重生。'
                  : '把当前档案存为一个新类型，并把本书绑定过去。已有同名类型会被覆盖。',
              label: '类型名',
              value: typePrompt.value,
              onChange: (v) => {
                setTypePromptErr('')
                setTypePrompt((p) => (p === null ? p : { ...p, value: v }))
              },
              placeholder: typePrompt.mode === 'create' ? '例如：兽人校园、都市重生' : '例如：兽人校园',
              confirmText: typePrompt.mode === 'create' ? '创建并绑定' : '存为类型',
              busy: typePromptBusy,
              error: typePromptErr,
              onConfirm: () => void submitTypePrompt(),
              onCancel: closeTypePrompt,
            }),
        // ── 提炼结果：勾选要采纳的规律 ──
        distillResult === null
          ? null
          : React.createElement(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 950,
                  background: 'rgba(0,0,0,0.30)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 20,
                },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget && distilling !== true) setDistillResult(null)
                },
              },
              React.createElement(
                'div',
                {
                  style: {
                    width: 'min(680px, 100%)',
                    maxHeight: '100%',
                    background: C.card,
                    border: '1px solid ' + C.border,
                    borderRadius: 12,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                  },
                },
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { fontWeight: 700, fontSize: 13 } }, '✨ 提炼结果'),
                  React.createElement(Chip, null, distillResult.rules.length + ' 条'),
                  React.createElement(Chip, null, '用了 ' + distillResult.usedSegments + ' 段标注'),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement('button', { onClick: () => setDistillResult(null), style: { ...btn(), padding: '2px 9px', fontSize: 11.5 } }, '关闭'),
                ),
                React.createElement(
                  'div',
                  { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 12 } },
                  React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 8 } }, '勾掉不像你口味的；剩下的会写进「已验证偏好 / 避免的写法」。'),
                  ...distillResult.rules.map((r) =>
                    React.createElement(
                      'div',
                      {
                        key: r.id,
                        style: {
                          display: 'flex',
                          gap: 8,
                          alignItems: 'flex-start',
                          padding: '7px 9px',
                          marginBottom: 5,
                          border: '1px solid ' + (r.mark === 'good' ? C.ok + '55' : C.danger + '55'),
                          borderRadius: 8,
                          background: r.mark === 'good' ? 'rgba(52,199,89,0.06)' : 'rgba(255,59,48,0.05)',
                        },
                      },
                      React.createElement('input', {
                        type: 'checkbox',
                        checked: distillPicked[r.id] === true,
                        onChange: (e) => setDistillPicked({ ...distillPicked, [r.id]: e.target.checked }),
                        style: { marginTop: 4 },
                      }),
                      React.createElement(
                        'div',
                        { style: { flex: 1, minWidth: 0 } },
                        React.createElement(
                          'div',
                          { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                          React.createElement(Chip, { tone: r.mark === 'good' ? C.ok : C.danger }, r.mark === 'good' ? '👍 要这样' : '👎 别这样'),
                          React.createElement('span', { style: { fontSize: 12.5, lineHeight: 1.7 } }, r.text),
                        ),
                        r.evidence.length === 0
                          ? null
                          : React.createElement(
                              'details',
                              { style: { marginTop: 3 } },
                              React.createElement('summary', { style: { fontSize: 10.5, color: C.sub, cursor: 'pointer' } }, '来自 ' + String(r.evidence.length) + ' 段'),
                              ...r.evidence.map((ev, i) =>
                                React.createElement(
                                  'div',
                                  { key: 'ev' + String(i), style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginTop: 3, paddingLeft: 8, borderLeft: '2px solid ' + C.border } },
                                  '第' + String(ev.chapter) + '章 ' + String(ev.file).replace(/\.txt$/iu, '') + ' · 第' + String(ev.index + 1) + '段：' + ev.text,
                                ),
                              ),
                            ),
                      ),
                    ),
                  ),
                ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '9px 14px', borderTop: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { flex: 1, fontSize: 11, color: C.sub } }, '模型：' + String(distillResult.model)),
                  React.createElement('button', { onClick: () => void applyDistill(), disabled: busy, style: btn('primary') },
                    '采纳 ' + String(distillResult.rules.filter((r) => distillPicked[r.id] === true).length) + ' 条写进档案'),
                ),
              ),
            ),
      ),
        // 作品分析弹窗
        libOpen
          ? React.createElement(AnalysisModal, {
              toast,
              onClose: () => setLibOpen(false),
              onResult: (r) => setLibResult(r),
              onMemory: storeMemory,
              onApply: async (md) => {
                if (text !== before) {
                  if (!window.confirm('编辑框里有还没保存的改动。\n\n继续追加会用磁盘上的档案覆盖这些改动，确定吗？')) return
                }
                const block = '<!-- 来源：成品小说分析 -->\n' + String(md).trim()
                try {
                  const d = await rpc('profile.append', { text: block })
                  // 追加是直接写文件的，编辑框得跟着刷新——不然要等下次进页面才看得见
                  const fresh = await rpc('profile.get')
                  setText(String(fresh.text))
                  setBefore(String(fresh.text))
                  onRefresh()
                  setLibOpen(false)
                  toast(d.skipped === true ? '这段已经在档案里了，编辑框已同步' : '已写进档案（' + String(d.chars) + ' 字），编辑框已同步')
                } catch (e) {
                  toast(String(e.message || e))
                }
              },
              initial: libResult,
            })
          : null,
      )
    }

    // ══════════════════════════════════════════════════════════
    // 情节体检页
    // ══════════════════════════════════════════════════════════
    function PlotPage({ toast, state }) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [showAllDebts, setShowAllDebts] = useState(false)
      // 一致性检查（纯规则，不花钱）
      const [cons, setCons] = useState(null)
      const [headBusy, setHeadBusy] = useState(false)
      // 别称建议
      const [aliasSug, setAliasSug] = useState(null)
      const [aliasBusy, setAliasBusy] = useState(false)
      // 建卡弹窗：null = 关着，否则 { name, card, busy, err }
      const [cardMaker, setCardMaker] = useState(null)
      // 建卡时「添加字段」的内联弹窗（替代桌面版不可用的 window.prompt）
      const [fieldPrompt, setFieldPrompt] = useState(null)
      // 正在让模型猜哪个字段（空字符串 = 没在猜）
      const [guessBusy, setGuessBusy] = useState('')

      const load = async () => {
        setLoading(true)
        try {
          const d = await rpc('plot.analysis')
          setData(d)
          const c = await rpc('consistency.check')
          setCons(c)
          const al = await rpc('people.suggestAliases', { minHits: 3 })
          setAliasSug(al)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }

      useEffect(() => {
        void load()
      }, [])

      /** 把一条别称写进角色卡 */
      const adoptAlias = async (c) => {
        setAliasBusy(true)
        try {
          await rpc('people.setAliases', { name: c.name, add: [c.alias] })
          toast('已把「' + String(c.alias) + '」记到 ' + String(c.name) + ' 名下')
          const al = await rpc('people.suggestAliases', { minHits: 3 })
          setAliasSug(al)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setAliasBusy(false)
        }
      }

      /** 打开建卡弹窗 */
      const openCardMaker = (name) => {
        setCardMaker({
          name,
          // 只给一个姓名的空壳。字段该有哪些，交给模型按书的类型判断，
          // 或者由作者自己加——这个插件不只服务兽人小说。
          card: { 姓名: name },
          busy: false,
          err: '',
        })
      }

      /** 让模型读前文生成草稿 */
      const genCard = async () => {
        if (cardMaker === null) return
        setCardMaker((c) => ({ ...c, busy: true, err: '' }))
        try {
          const r = await rpc('people.cardDraft', { name: cardMaker.name })
          setCardMaker((c) => ({ ...c, card: r.card, busy: false, evidence: r.evidence }))
          toast('已根据前文生成，检查一遍再保存')
        } catch (e) {
          setCardMaker((c) => ({ ...c, busy: false, err: String(e.message || e) }))
        }
      }

      /** 写盘 */
      const saveCard = async () => {
        if (cardMaker === null) return
        setCardMaker((c) => ({ ...c, busy: true, err: '' }))
        try {
          await rpc('people.cardSave', { name: cardMaker.name, card: cardMaker.card })
          toast('已建卡：' + String(cardMaker.name))
          setCardMaker(null)
          await load()
        } catch (e) {
          setCardMaker((c) => ({ ...c, busy: false, err: String(e.message || e) }))
        }
      }

      /** 让模型猜某一个字段 */
      const guessField = async (field) => {
        if (cardMaker === null) return
        setGuessBusy(field)
        try {
          const cur = cardMaker.card[field]
          const r = await rpc('people.fieldGuess', {
            name: cardMaker.name,
            field,
            current: typeof cur === 'string' ? cur : '',
          })
          setCardMaker((c) => (c === null ? c : { ...c, card: { ...c.card, [field]: r.value } }))
          toast(field + ' → ' + String(r.value))
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setGuessBusy('')
        }
      }

      /** 改一个字段 */
      const setCardField = (k, v) => {
        setCardMaker((c) => (c === null ? c : { ...c, card: { ...c.card, [k]: v } }))
      }

      const submitFieldPrompt = () => {
        if (fieldPrompt === null || cardMaker === null) return
        const n = String(fieldPrompt.value === undefined || fieldPrompt.value === null ? '' : fieldPrompt.value).trim()
        if (n === '') {
          setFieldPrompt((p) => (p === null ? p : { ...p, err: '字段名不能为空' }))
          return
        }
        if (Object.prototype.hasOwnProperty.call(cardMaker.card, n)) {
          setFieldPrompt((p) => (p === null ? p : { ...p, err: '已经有「' + n + '」这个字段了' }))
          return
        }
        setCardField(n, '')
        setFieldPrompt(null)
      }

      /** 给所有缺头部的总结补结构化头（只补头，不重写正文） */
      const fillHeads = async () => {
        const m = await rpc('summary.headsMissing')
        if (m.missing.length === 0) {
          toast('所有总结都有索引头了')
          return
        }
        if (!window.confirm('有 ' + String(m.missing.length) + ' 章总结缺索引头。\n\n会调 ' + String(m.missing.length) + ' 次模型，只补头部、不改正文。继续？')) return
        setHeadBusy(true)
        let done = 0
        for (const it of m.missing) {
          try {
            const r = await rpc('summary.fillHead', { chapter: it.chapter })
            if (r.skipped !== true) done += 1
          } catch (e) {
            toast('第' + String(it.chapter) + '章失败：' + String(e.message || e))
          }
        }
        setHeadBusy(false)
        toast('已补 ' + String(done) + ' 章索引头')
        await load()
      }

      if (loading) return React.createElement(Empty, null, '正在分析全书…这要读完所有章节，可能要几秒')
      if (data === null) return React.createElement(Empty, null, '分析失败')

      const storeIssuesToMemory = async (list, label) => {
        if (!Array.isArray(list) || list.length === 0) return
        try {
          const lines = list.map(
            (x, i) =>
              String(i + 1) + '. [' + (x.level === 'warn' ? '注意' : '提示') + '] ' + String(x.code || '问题') +
              (x.chapter === null || x.chapter === undefined ? '' : '（第' + String(x.chapter) + '章）') + '：' + String(x.message || ''),
          )
          const d = await rpc('memory.add', {
            title: '情节体检 · ' + String(label) + '（' + String(list.length) + ' 条）',
            content: lines.join('\n'),
            source: '情节分析',
            category: '逻辑',
            book: state !== null && state !== undefined && state.project !== null && state.project !== undefined ? String(state.project.name || '') : '',
          })
          toast(d.skipped === true ? '总数据库里已有同一条' : '已把体检问题收入总数据库：以后可总结学习')
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const tensions = data.tensions || []
      const issues = data.issues || []
      const debts = data.debts || []
      const shown = showAllDebts ? debts : debts.slice(0, 20)
      const over = data.overdueCount === undefined ? 0 : data.overdueCount

      return React.createElement(
        'div',
        { style: { height: '100%', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 } },
        // 张力曲线
        React.createElement(
          'div',
          { style: { ...cardStyle, padding: '12px 14px', flexShrink: 0 } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 } },
            React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '📈 张力曲线'),
            React.createElement(Chip, null, String(data.stats.chapters) + ' 章'),
            React.createElement(Chip, null, '剧情总结 ' + String(data.stats.summaries)),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement('button', { onClick: () => void load(), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '↻ 重新分析'),
          ),
          React.createElement('div', { style: { fontSize: 10.5, color: C.sub, marginBottom: 8 } }, '按正文里的冲突信号估的，不是你的判断。虚线部分尤其只作参考。'),
          ...tensions.map((t) =>
            React.createElement(
              'div',
              { key: 't' + String(t.chapter), style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 } },
              React.createElement('span', { style: { width: 52, fontSize: 11, color: C.sub, textAlign: 'right', flexShrink: 0 } }, '第' + String(t.chapter) + '章'),
              React.createElement(
                'div',
                { style: { flex: 1, height: 14, background: 'var(--dsh-novel-track, rgba(0,0,0,0.05))', borderRadius: 4, overflow: 'hidden', position: 'relative' } },
                React.createElement('div', {
                  style: {
                    width: Math.round((t.value / 5) * 100) + '%',
                    height: '100%',
                    background: t.value >= 4 ? C.danger : t.value >= 3 ? C.warn : C.accent,
                    opacity: t.source === 'manual' ? 1 : 0.55,
                    borderRadius: 4,
                  },
                }),
              ),
              React.createElement('span', { style: { width: 30, fontSize: 11, color: C.sub, flexShrink: 0 } }, String(t.value) + ' 分'),
              React.createElement(Chip, { tone: t.source === 'manual' ? C.ok : undefined }, t.source === 'manual' ? '你标的' : '估'),
            ),
          ),
        ),
        // 结构问题
        React.createElement(
          'div',
          { style: { ...cardStyle, padding: '12px 14px', flexShrink: 0 } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
            React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '🔍 结构问题'),
            React.createElement(Chip, null, String(issues.length) + ' 条'),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement(
              'button',
              {
                'data-memory-add': 'plot',
                onClick: () => void storeIssuesToMemory(issues, '结构问题'),
                disabled: issues.length === 0,
                style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                title: '把结构问题收入跨书总数据库，之后可和审稿、修稿经验一起总结',
              },
              '🗄 问题入库',
            ),
          ),
          issues.length === 0
            ? React.createElement('div', { style: { fontSize: 11.5, color: C.sub } }, '没查出结构问题')
            : React.createElement(
                'div',
                null,
                ...issues.map((x, i) =>
                  React.createElement(
                    'div',
                    {
                      key: 'i' + String(i),
                      style: {
                        padding: '7px 9px',
                        marginBottom: 5,
                        borderRadius: 8,
                        border: '1px solid ' + (x.level === 'warn' ? C.warn + '55' : C.border),
                        background: x.level === 'warn' ? 'rgba(255,159,10,0.07)' : 'transparent',
                      },
                    },
                    React.createElement(
                      'div',
                      { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 3 } },
                      React.createElement(Chip, { tone: x.level === 'warn' ? C.warn : C.sub }, x.level === 'warn' ? '⚠ 注意' : 'ℹ 提示'),
                      React.createElement('span', { style: { fontSize: 11.5, fontWeight: 600 } }, String(x.code)),
                      x.chapter === null || x.chapter === undefined ? null : React.createElement(Chip, null, '第' + String(x.chapter) + '章'),
                    ),
                    React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8 } }, String(x.message)),
                  ),
                ),
              ),
        ),
        // 一致性检查
        cons === null
          ? null
          : React.createElement(
              'div',
              { style: { ...cardStyle, padding: '12px 14px', flexShrink: 0 } },
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
                React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '🔗 一致性检查'),
                React.createElement(Chip, { tone: cons.issues.length === 0 ? C.ok : C.warn }, cons.issues.length === 0 ? '没问题' : cons.issues.length + ' 条'),
                React.createElement('div', { style: { flex: 1 } }),
                headBusy
                  ? React.createElement(Chip, { tone: C.accent }, '正在补索引头…')
                  : React.createElement(
                      'button',
                      { onClick: () => void fillHeads(), disabled: headBusy, style: { ...btn(), padding: '2px 9px', fontSize: 11 } },
                      '✚ 补全索引头',
                    ),
                React.createElement(
                  'button',
                  {
                    'data-memory-add': 'plot-cons',
                    onClick: () => void storeIssuesToMemory(cons.issues, '一致性检查'),
                    disabled: cons.issues.length === 0,
                    style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                    title: '把一致性检查的问题收入跨书总数据库',
                  },
                  '🗄 问题入库',
                ),
              ),
              React.createElement(
                'div',
                { style: { fontSize: 10.5, color: C.sub, marginBottom: 8, lineHeight: 1.7 } },
                '纯规则检查，不调模型、不花钱：总结有没有漏记人、有没有人没卡、总结的索引头齐不齐。',
              ),
              cons.issues.length === 0
                ? React.createElement('div', { style: { fontSize: 11.5, color: C.ok } }, '没查出问题')
                : React.createElement(
                    'div',
                    null,
                    ...cons.issues.map((x, i) =>
                      React.createElement(
                        'div',
                        {
                          key: 'ci' + String(i),
                          style: {
                            padding: '7px 9px',
                            marginBottom: 5,
                            borderRadius: 8,
                            border: '1px solid ' + (x.level === 'warn' ? C.warn + '55' : C.border),
                            background: x.level === 'warn' ? 'rgba(255,159,10,0.07)' : 'transparent',
                          },
                        },
                        React.createElement(
                          'div',
                          { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 3 } },
                          React.createElement(Chip, { tone: x.level === 'warn' ? C.warn : C.sub }, x.level === 'warn' ? '⚠ 注意' : 'ℹ 提示'),
                          React.createElement('span', { style: { fontSize: 11.5, fontWeight: 600 } }, String(x.code)),
                        ),
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8 } }, String(x.message)),
                        // 无卡角色：每个名字挂一个「建卡」按钮
                        x.code === '无卡角色' && cons.names !== undefined && cons.names.length > 0
                          ? React.createElement(
                              'div',
                              { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 } },
                              ...cons.names.map((n) =>
                                React.createElement(
                                  'button',
                                  {
                                    key: 'mk-' + String(n),
                                    onClick: () => void openCardMaker(String(n)),
                                    style: { ...btn(), padding: '1px 9px', fontSize: 11, color: C.accent, borderColor: C.accent + '55' },
                                  },
                                  '✚ ' + String(n),
                                ),
                              ),
                            )
                          : null,
                        x.code === '未登场'
                          ? React.createElement(
                              'div',
                              { style: { fontSize: 10.5, color: C.sub, marginTop: 6 } },
                              '这些是规划里的后手，还没写到。不用急。',
                            )
                          : null,
                      ),
                    ),
                  ),
            ),
        // 建卡弹窗
        cardMaker === null
          ? null
          : React.createElement(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 1200,
                  background: 'rgba(0,0,0,0.45)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 20,
                },
                onClick: () => setCardMaker(null),
              },
              React.createElement(
                'div',
                {
                  onClick: (e) => e.stopPropagation(),
                  style: {
                    width: 'min(620px, 100%)',
                    maxHeight: '82vh',
                    overflow: 'auto',
                    background: C.bg,
                    color: C.text,
                    borderRadius: 14,
                    border: '1px solid ' + C.border,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
                  },
                },
                // 标题
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderBottom: '1px solid ' + C.border } },
                  React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '给「' + String(cardMaker.name) + '」建卡'),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement('button', { onClick: () => setCardMaker(null), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '关闭'),
                ),
                // 内容
                React.createElement(
                  'div',
                  { style: { padding: '12px 14px' } },
                  React.createElement(
                    'div',
                    { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8, marginBottom: 10 } },
                    '模型会读他出场的正文段落，也会查世界观、写作口径、角色卡里的人物关系这些设定资料，再生成卡片——设定和正文冲突时以设定为准，生成后还能改。',
                  ),
                  React.createElement(
                    'button',
                    { onClick: () => void genCard(), disabled: cardMaker.busy, style: { ...btn('primary'), marginBottom: 12 } },
                    cardMaker.busy ? '模型在读前文和设定…' : '✨ 读前文 + 设定生成',
                  ),
                  cardMaker.evidence === undefined
                    ? null
                    : React.createElement(
                        'div',
                        { style: { fontSize: 10.5, color: C.sub, marginBottom: 10 } },
                        '读了第 ' + cardMaker.evidence.chapters.join('、') + ' 章的 ' + String(cardMaker.evidence.paragraphs) + ' 段，大纲 ' + String(cardMaker.evidence.outlineHits) + ' 处',
                        cardMaker.evidence.settingFiles === undefined || cardMaker.evidence.settingFiles.length === 0
                          ? '，设定资料里没有提到他'
                          : '，设定资料 ' + String(cardMaker.evidence.settingFiles.length) + ' 份（' + cardMaker.evidence.settingFiles.join('、') + '）共 ' + String(cardMaker.evidence.settingHits) + ' 处',
                      ),
                  cardMaker.err === ''
                    ? null
                    : React.createElement('div', { style: { fontSize: 11.5, color: C.danger, marginBottom: 10, lineHeight: 1.7 } }, cardMaker.err),
                  // 字段：按这张卡实际有的 key 渲染，不预设任何题材专属字段
                  ...Object.keys(cardMaker.card).map((k) => {
                    const long = /备注|说明|描述|外形|外貌|背景|关系|其他/u.test(k)
                    const val = cardMaker.card[k]
                    const text = typeof val === 'string' ? val : JSON.stringify(val)
                    return React.createElement(
                      'div',
                      { key: 'cf-' + k, style: { marginBottom: 9 } },
                      React.createElement(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 } },
                        React.createElement('span', { style: { fontSize: 11, color: C.sub } }, k),
                        React.createElement(
                          'button',
                          {
                            onClick: () => void guessField(k),
                            disabled: guessBusy !== '',
                            title: '让模型按前文猜一个值',
                            style: {
                              border: '1px solid ' + C.accent + '55',
                              background: guessBusy === k ? C.accent : 'transparent',
                              color: guessBusy === k ? '#fff' : C.accent,
                              borderRadius: 5,
                              fontSize: 10,
                              lineHeight: 1,
                              padding: '2px 5px',
                              cursor: guessBusy !== '' ? 'default' : 'pointer',
                            },
                          },
                          guessBusy === k ? '…' : '✨',
                        ),
                        Object.keys(cardMaker.card).length > 1 && k !== '姓名'
                          ? React.createElement(
                              'button',
                              {
                                onClick: () => {
                                  const next = { ...cardMaker.card }
                                  delete next[k]
                                  setCardMaker((c) => (c === null ? c : { ...c, card: next }))
                                },
                                style: { border: 'none', background: 'transparent', color: C.sub, fontSize: 10, cursor: 'pointer', padding: 0 },
                                title: '删掉这个字段',
                              },
                              '✕',
                            )
                          : null,
                      ),
                      long
                        ? React.createElement('textarea', {
                            value: text,
                            onChange: (e) => setCardField(k, e.target.value),
                            style: { ...inputStyle, width: '100%', minHeight: 90, resize: 'vertical', lineHeight: 1.8, fontFamily: 'inherit' },
                          })
                        : React.createElement('input', {
                            value: text,
                            onChange: (e) => setCardField(k, e.target.value),
                            style: { ...inputStyle, width: '100%' },
                          }),
                    )
                  }),
                  React.createElement(
                    'button',
                    {
                      onClick: () => setFieldPrompt({ value: '', err: '' }),
                      style: { ...btn(), padding: '2px 10px', fontSize: 11, marginBottom: 4 },
                    },
                    '＋ 添加字段',
                  ),
                ),
                // 底部
                React.createElement(
                  'div',
                  { style: { display: 'flex', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + C.border } },
                  React.createElement('div', { style: { flex: 1, fontSize: 10.5, color: C.sub } }, '保存后写进 人物/' + String(cardMaker.name) + '.json'),
                  React.createElement(
                    'button',
                    { onClick: () => void saveCard(), disabled: cardMaker.busy, style: btn('primary') },
                    cardMaker.busy ? '保存中…' : '保存这张卡',
                  ),
                ),
              ),
            ),
        // 别称建议
        aliasSug === null || aliasSug.candidates.length === 0
          ? null
          : React.createElement(
              'div',
              { style: { ...cardStyle, padding: '12px 14px', flexShrink: 0 } },
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
                React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '👤 别称识别'),
                React.createElement(Chip, { tone: C.accent }, aliasSug.candidates.length + ' 个候选'),
                React.createElement('div', { style: { flex: 1 } }),
                aliasBusy ? React.createElement(Chip, { tone: C.accent }, '写入中…') : null,
              ),
              React.createElement(
                'div',
                { style: { fontSize: 10.5, color: C.sub, marginBottom: 8, lineHeight: 1.7 } },
                '从正文里猜出来的称呼。采纳后，写作包与一致性检查都会把「' + '李哥' + '」当成「李满」。标「冲突」的是同一个称呼命中多人，选一个。',
              ),
              ...aliasSug.candidates.slice(0, 20).map((c, i) =>
                React.createElement(
                  'div',
                  {
                    key: 'al' + String(i),
                    style: {
                      padding: '6px 9px',
                      marginBottom: 4,
                      borderRadius: 6,
                      border: '1px solid ' + (c.suggested === true ? C.ok + '55' : c.conflict === true ? C.warn + '55' : C.border),
                      background: c.suggested === true ? 'rgba(52,199,89,0.06)' : c.conflict === true ? 'rgba(255,159,10,0.06)' : 'transparent',
                    },
                  },
                  React.createElement(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
                    React.createElement(
                      Chip,
                      { tone: c.suggested === true ? C.ok : c.conflict === true ? C.warn : undefined },
                      c.suggested === true ? '✓ 建议选它' : c.conflict === true ? '⚠ 说不准是谁' : c.hits + ' 次',
                    ),
                    React.createElement('span', { style: { fontSize: 12 } }, String(c.name) + ' ← 「' + String(c.alias) + '」'),
                    c.conflict === true ? React.createElement('span', { style: { fontSize: 10, color: C.sub } }, '(可能是 ' + String(c.owners.join(' / ')) + ')') : null,
                    React.createElement('div', { style: { flex: 1 } }),
                    React.createElement(
                      'button',
                      { onClick: () => void adoptAlias(c), disabled: aliasBusy, style: { ...btn(), padding: '1px 8px', fontSize: 10.5, color: C.accent, borderColor: C.accent + '55' } },
                      '采纳',
                    ),
                  ),
                  // 冲突项把上下文摊开，作者自己看是谁在叫谁
                  c.conflict !== true || c.contexts === undefined || c.contexts.length === 0
                    ? null
                    : React.createElement(
                        'div',
                        { style: { marginTop: 4, paddingLeft: 4 } },
                        c.guess === undefined || c.guess === null
                          ? null
                          : React.createElement(
                              'div',
                              { style: { fontSize: 10, color: c.suggested === true ? C.ok : C.sub, marginBottom: 2 } },
                              '上下文里常一起出现的是「' + String(c.guess) + '」，倾向指他。',
                            ),
                        ...c.contexts.slice(0, 2).map((ctx, k) =>
                          React.createElement(
                            'div',
                            { key: 'ctx' + String(k), style: { fontSize: 10, color: C.sub, lineHeight: 1.7, marginTop: 2 } },
                            '第' + String(ctx.chapter) + '章 …' + String(ctx.before) + '【' + String(ctx.alias) + '】' + String(ctx.after) + '…' +
                              (ctx.nearNames.length === 0 ? '' : '　附近：' + ctx.nearNames.join('、')),
                          ),
                        ),
                      ),
                ),
              ),
            ),
        // 添加人物卡字段弹窗
        fieldPrompt === null
          ? null
          : React.createElement(TextPromptModal, {
              kind: 'card-field',
              title: '添加人物卡字段',
              description: (cardMaker === null ? '' : '给「' + String(cardMaker.name) + '」的人物卡增加一个字段。') + '留空 = 先只加字段名，保存时一起写入。',
              label: '字段名',
              value: fieldPrompt.value,
              onChange: (v) => setFieldPrompt((p) => (p === null ? p : { ...p, value: v, err: '' })),
              placeholder: '例如：职业、年龄、门派、可疑之处',
              maxLength: 30,
              confirmText: '添加字段',
              busy: false,
              error: fieldPrompt.err,
              onConfirm: submitFieldPrompt,
              onCancel: () => setFieldPrompt(null),
            }),
        // 伏笔清单
        React.createElement(
          'div',
          { style: { ...cardStyle, padding: '12px 14px', flexShrink: 0 } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
            React.createElement('span', { style: { fontSize: 13, fontWeight: 700 } }, '🪝 伏笔清单'),
            React.createElement(Chip, { tone: over > 0 ? C.warn : C.ok }, String(over) + ' 条未收'),
            React.createElement(Chip, null, '共 ' + String(debts.length) + ' 条'),
            React.createElement('div', { style: { flex: 1 } }),
            debts.length > 20
              ? React.createElement('button', { onClick: () => setShowAllDebts(!showAllDebts), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, showAllDebts ? '只看前 20 条' : '显示全部 ' + String(debts.length) + ' 条')
              : null,
          ),
          React.createElement(
            'div',
            { style: { fontSize: 10.5, color: C.sub, marginBottom: 8, lineHeight: 1.7 } },
            '按大纲里「埋 / 收」两栏的名字配对的。名字换了叫法就配不上，所以这里既有真漏收，也有解析噪音——宁可多报，你自己筛。',
          ),
          debts.length === 0
            ? React.createElement('div', { style: { fontSize: 11.5, color: C.sub } }, '大纲里没读到「埋」和「收」')
            : React.createElement(
                'div',
                null,
                ...shown.map((d, i) =>
                  React.createElement(
                    'div',
                    {
                      key: 'd' + String(i),
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '5px 9px',
                        marginBottom: 3,
                        borderRadius: 6,
                        border: '1px solid ' + (d.overdue === true ? C.warn + '44' : C.border),
                        background: d.overdue === true ? 'rgba(255,159,10,0.05)' : 'transparent',
                      },
                    },
                    React.createElement(Chip, { tone: d.paidChapter === null || d.paidChapter === undefined ? (d.overdue === true ? C.warn : C.sub) : C.ok }, d.paidChapter === null || d.paidChapter === undefined ? '未收' : '已收'),
                    React.createElement('span', { style: { flex: 1, minWidth: 0, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(d.name)),
                    React.createElement('span', { style: { fontSize: 10.5, color: C.sub, flexShrink: 0 } },
                      '第' + String(d.plantedChapter) + '章埋' +
                      (d.paidChapter === null || d.paidChapter === undefined ? (d.overdue === true ? ' · 欠 ' + String(d.openChapters) + ' 章' : '') : ' · 第' + String(d.paidChapter) + '章收')),
                  ),
                ),
                debts.length > shown.length
                  ? React.createElement('div', { style: { fontSize: 10.5, color: C.sub, marginTop: 6 } }, '还有 ' + String(debts.length - shown.length) + ' 条没显示')
                  : null,
              ),
        ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 角色关系网
    // ══════════════════════════════════════════════════════════
    const relationRoleColor = (role) => {
      if (role === 'protagonist') return '#0a84ff'
      if (role === 'villain') return '#d93036'
      if (role === 'support') return '#1f8a4c'
      return '#6f5bd3'
    }
    const relationNodeFillColor = (role) => {
      if (role === 'protagonist') return 'var(--dsh-novel-node-protagonist, #cfe3ff)'
      if (role === 'villain') return 'var(--dsh-novel-node-villain, #f8d7d5)'
      if (role === 'support') return 'var(--dsh-novel-node-support, #d6ecd9)'
      return 'var(--dsh-novel-node-extra, #e6def8)'
    }

    const relationRoleLabel = (role) => {
      if (role === 'protagonist') return '主角'
      if (role === 'villain') return '反派'
      if (role === 'support') return '配角'
      return '未定'
    }

    const relationClip = (value, max) => {
      const s = String(value == null ? '' : value)
      return s.length <= max ? s : s.slice(0, max) + '…'
    }

    /**
     * 给每条关系线算一条二次贝塞尔曲线：同一直线上的两条边会弯向不同侧，
     * 不会叠成一条；同时优先选不穿过其他角色圆的弯法，线不再从别人名字上压过去。
     * 全部由边 id 决定，重开布局也不变。
     */
    const layoutRelationCurves = (nodes, edges, points, radiusOf) => {
      const map = new Map()
      const obstacles = []
      for (const n of nodes) {
        const p = points.get(n.id)
        if (p !== undefined) obstacles.push({ id: n.id, x: p.x, y: p.y, r: radiusOf.get(n.id) || 26 })
      }
      for (const e of edges) {
        const a = points.get(e.source)
        const b = points.get(e.target)
        if (a === undefined || b === undefined) continue
        const dx = b.x - a.x
        const dy = b.y - a.y
        const len = Math.hypot(dx, dy) || 1
        const nx = -dy / len
        const ny = dx / len
        let h = 2166136261
        for (let i = 0; i < String(e.id).length; i += 1) {
          h ^= String(e.id).charCodeAt(i)
          h = Math.imul(h, 16777619)
        }
        const base = Math.max(20, Math.min(78, 12 + len * 0.13 + ((h >>> 5) % 5) * 2.2))
        const side = (h & 1) === 0 ? 1 : -1
        // 候选弯法从轻弯到绕大圈：先保住简洁，只有直/轻弯会压到其他角色时才用大弧绕开。
        const bends = []
        for (const factor of [1, 0.62, 1.75, 2.8, 4.2]) {
          bends.push(side * base * factor)
          bends.push(-side * base * factor)
        }
        bends.push(0)
        let best = null
        for (const bend of bends) {
          const qx = (a.x + b.x) / 2 + nx * bend
          const qy = (a.y + b.y) / 2 + ny * bend
          let hits = 0
          let clearance = Infinity
          for (let k = 1; k <= 18; k += 1) {
            const t = k / 19
            const u = 1 - t
            const px = u * u * a.x + 2 * u * t * qx + t * t * b.x
            const py = u * u * a.y + 2 * u * t * qy + t * t * b.y
            for (const o of obstacles) {
              if (o.id === e.source || o.id === e.target) continue
              const clear = Math.hypot(px - o.x, py - o.y) - o.r
              if (clear < clearance) clearance = clear
              if (clear < 14) hits += 1
            }
          }
          const score = hits * 1000 - Math.min(clearance, 48)
          if (best === null || score < best.score) best = { score, bend, qx, qy }
        }
        map.set(e.id, {
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          qx: best.qx,
          qy: best.qy,
          bend: best.bend,
          d: 'M ' + a.x.toFixed(2) + ' ' + a.y.toFixed(2) + ' Q ' + best.qx.toFixed(2) + ' ' + best.qy.toFixed(2) + ' ' + b.x.toFixed(2) + ' ' + b.y.toFixed(2),
        })
      }
      return map
    }

    /**
     * 关系网布局：主角钉在正中间，其余角色像网一样自然散开。
     * 用确定性的力导向：主角、人物关系是骨架，排斥和碰撞负责留白，重开也不会乱跳。
     */
    const layoutRelationNetwork = (nodes, edges, centerId) => {
      const list = Array.isArray(nodes) ? nodes.slice() : []
      const points = new Map()
      const byId = new Map(list.map((n) => [n.id, n]))
      const degree = new Map(list.map((n) => [n.id, 0]))
      for (const e of Array.isArray(edges) ? edges : []) {
        if (!degree.has(e.source) || !degree.has(e.target)) continue
        degree.set(e.source, degree.get(e.source) + 1)
        degree.set(e.target, degree.get(e.target) + 1)
      }
      let centerNode = centerId !== '' && byId.has(centerId) ? byId.get(centerId) : null
      if (centerNode === null) {
        const sorted = list.slice().sort((a, b) => (b.role === 'protagonist' ? 1 : 0) - (a.role === 'protagonist' ? 1 : 0) || (degree.get(b.id) || 0) - (degree.get(a.id) || 0) || (b.mentions || 0) - (a.mentions || 0))
        centerNode = sorted.length > 0 ? sorted[0] : null
      }
      const radiusOf = new Map()
      for (const node of list) {
        const mentionPull = Math.sqrt(Math.max(1, Number(node.mentions) || 0))
        const isCenter = centerNode !== null && node.id === centerNode.id
        const nameLen = Math.max(1, String(node.name || '').length)
        radiusOf.set(
          node.id,
          Math.min(46, Math.max(24, 15 + nameLen * 4.2 + Math.min(10, mentionPull * 1.4) + (node.role === 'protagonist' ? 2 : 0) + (isCenter ? 4 : 0))),
        )
      }
      if (centerNode === null) return { points, radiusOf, viewBox: '-300 -300 600 600' }
      points.set(centerNode.id, { x: 0, y: 0 })
      const rest = list.filter((n) => n.id !== centerNode.id)
      const edgeList = (Array.isArray(edges) ? edges : []).filter((e) => byId.has(e.source) && byId.has(e.target))
      const centerWeight = new Map(rest.map((n) => [n.id, 0]))
      for (const e of edgeList) {
        let other = ''
        if (e.source === centerNode.id) other = e.target
        else if (e.target === centerNode.id) other = e.source
        if (other !== '' && centerWeight.has(other)) {
          centerWeight.set(other, (centerWeight.get(other) || 0) + (Number(e.weight) || 0))
        }
      }
      const maxWeight = Math.max(0, ...centerWeight.values())
      const weightCeil = Math.log1p(maxWeight)
      rest.sort((a, b) => (centerWeight.get(b.id) || 0) - (centerWeight.get(a.id) || 0) || (degree.get(b.id) || 0) - (degree.get(a.id) || 0) || (b.mentions || 0) - (a.mentions || 0) || a.name.localeCompare(b.name, 'zh'))
      // 初始不再挤在 150—360 的窄圈里：用黄金角螺旋铺开（黄金角保证不排成环），再交给力导向。
      rest.forEach((node, i) => {
        const strength = centerWeight.get(node.id) || 0
        const closeness = weightCeil > 0 ? Math.max(0, Math.min(1, Math.log1p(strength) / weightCeil)) : 0
        const radius = 165 + 66 * Math.sqrt(i) + (1 - closeness) * 55
        const angle = -Math.PI / 2 + i * 2.399963229728653
        points.set(node.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius })
      })

      // 确定性的力导向散布：
      // - 节点之间用「近距强碰撞 + 中距软排斥」拉开，保证不重叠、不堆成一圈；
      // - 只对真实存在的角色关系加弹簧拉力，让有关系的人靠近，但不会把人拉成一团；
      // - 主角钉在中间；迭代次数固定，重开页面布局不会乱跳。
      const ids = list.map((n) => n.id)
      const centerKey = centerNode.id
      const pinned = (id) => id === centerKey
      const getR = (id) => radiusOf.get(id) || 26
      // 关系特别密（几乎人人相连）时，弹簧整体减弱：否则所有关系一起把节点拉回成一团
      const edgeDensity = edgeList.length / Math.max(1, ids.length - 1)
      const edgeScale = Math.min(1, 4.5 / Math.max(1, edgeDensity))
      const disp = new Map(ids.map((id) => [id, { x: 0, y: 0 }]))
      const addDisp = (id, dx, dy) => {
        if (pinned(id)) return
        const d = disp.get(id)
        d.x += dx
        d.y += dy
      }
      const ITER = 520
      for (let iter = 0; iter < ITER; iter += 1) {
        for (const d of disp.values()) {
          d.x = 0
          d.y = 0
        }
        // 1) 两两排斥 + 碰撞（中心节点不动）
        for (let i = 0; i < ids.length; i += 1) {
          const a = ids[i]
          const pa = points.get(a)
          for (let j = i + 1; j < ids.length; j += 1) {
            const b = ids[j]
            const pb = points.get(b)
            let dx = pb.x - pa.x
            let dy = pb.y - pa.y
            let dist = Math.hypot(dx, dy)
            if (dist < 0.01) {
              dx = ((i * 13 + j * 7) % 17) - 8 + 0.37
              dy = ((i * 7 + j * 11) % 13) - 6 + 0.41
              dist = Math.hypot(dx, dy)
            }
            const ux = dx / dist
            const uy = dy / dist
            const gap = 38 + (a === centerKey || b === centerKey ? 18 : 0)
            const minSep = getR(a) + getR(b) + gap
            const reach = minSep * (iter < ITER * 0.5 ? 4.6 : 3.2)
            if (dist >= reach) continue
            let mag = 0
            if (dist < minSep) mag += (minSep - dist) * 0.52
            mag += (1 - dist / reach) * (iter < ITER * 0.55 ? 3.2 : 1.1)
            mag = Math.min(mag, 16)
            addDisp(a, -ux * mag, -uy * mag)
            addDisp(b, ux * mag, uy * mag)
          }
        }
        // 2) 关系弹簧：有关系的靠近，但保留节点半径 + 留白作为最短距离
        for (const e of edgeList) {
          if (e.source === e.target) continue
          const a = e.source
          const b = e.target
          const pa = points.get(a)
          const pb = points.get(b)
          const dx = pb.x - pa.x
          const dy = pb.y - pa.y
          const dist = Math.hypot(dx, dy)
          if (dist < 0.01) continue
          const weight = Math.max(0.3, Math.min(3, Number(e.weight) || 1))
          const hasCenter = pinned(a) || pinned(b)
          const desired = getR(a) + getR(b) + (hasCenter ? 120 : 165) + (weight < 1 ? 30 : 0)
          const k = 0.024 * Math.min(1.6, 0.7 + weight * 0.2) * edgeScale
          const f = Math.max(-11, Math.min(11, (dist - desired) * k))
          const ux = dx / dist
          const uy = dy / dist
          addDisp(a, ux * f, uy * f)
          addDisp(b, -ux * f, -uy * f)
        }
        // 3) 轻微向心收束：防止外围越推越远，但不把内部的人拉回去
        for (const id of ids) {
          if (pinned(id)) continue
          const p = points.get(id)
          const dist = Math.hypot(p.x, p.y)
          if (dist > 760) {
            const pull = (dist - 760) * 0.02
            addDisp(id, (-p.x / dist) * pull, (-p.y / dist) * pull)
          }
        }
        // 4) 降温步进（限制单步位移，收敛稳定）
        const damp = 0.58 * (1 - (iter / ITER) * 0.45)
        for (const id of ids) {
          if (pinned(id)) continue
          const p = points.get(id)
          const d = disp.get(id)
          const dLen = Math.hypot(d.x, d.y)
          if (dLen < 0.0001) continue
          const step = Math.min(15, dLen) * damp
          p.x += (d.x / dLen) * step
          p.y += (d.y / dLen) * step
        }
      }
      // 最终清碰撞：保证任意两个节点圆之间都有留白（不再挤成一圈）
      for (let pass = 0; pass < 120; pass += 1) {
        for (let i = 0; i < ids.length; i += 1) {
          const a = ids[i]
          const pa = points.get(a)
          for (let j = i + 1; j < ids.length; j += 1) {
            const b = ids[j]
            const pb = points.get(b)
            let dx = pb.x - pa.x
            let dy = pb.y - pa.y
            let dist = Math.hypot(dx, dy)
            if (dist < 0.01) {
              dx = 0.5 + (i % 5) * 0.11
              dy = 0.5 + (j % 7) * 0.07
              dist = Math.hypot(dx, dy)
            }
            const minSep = getR(a) + getR(b) + 34
            if (dist >= minSep) continue
            const push = (minSep - dist) / dist
            const ux = dx * push
            const uy = dy * push
            const aFixed = pinned(a)
            const bFixed = pinned(b)
            if (aFixed && !bFixed) {
              pb.x += ux
              pb.y += uy
            } else if (bFixed && !aFixed) {
              pa.x -= ux
              pa.y -= uy
            } else if (!aFixed && !bFixed) {
              pa.x -= ux * 0.5
              pa.y -= uy * 0.5
              pb.x += ux * 0.5
              pb.y += uy * 0.5
            }
          }
        }
      }
      // 最后再留足呼吸感：若还有节点间隙偏小，就整体等比放大（以主角为原点，所有距离同比放大，
      // 不改变力导向形成的相对位置），保证密集关系网也不会贴在一起。
      const TARGET_GAP = 88
      let minGapNow = Infinity
      for (let i = 0; i < ids.length; i += 1) {
        const a = points.get(ids[i])
        for (let j = i + 1; j < ids.length; j += 1) {
          const b = points.get(ids[j])
          minGapNow = Math.min(minGapNow, Math.hypot(a.x - b.x, a.y - b.y) - getR(ids[i]) - getR(ids[j]))
        }
      }
      if (Number.isFinite(minGapNow) && minGapNow < TARGET_GAP) {
        let grow = 1
        for (let i = 0; i < ids.length; i += 1) {
          const a = points.get(ids[i])
          for (let j = i + 1; j < ids.length; j += 1) {
            const b = points.get(ids[j])
            const dist = Math.hypot(a.x - b.x, a.y - b.y)
            if (dist < 0.01) continue
            const need = getR(ids[i]) + getR(ids[j]) + TARGET_GAP
            if (need / dist > grow) grow = need / dist
          }
        }
        for (const id of ids) {
          if (pinned(id)) continue
          const p = points.get(id)
          p.x *= grow
          p.y *= grow
        }
      }
      // 用真实包围盒作为 viewBox（不留大片空白，也不裁掉外围节点）
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const [id, p] of points) {
        const r = getR(id) + 52
        minX = Math.min(minX, p.x - r)
        maxX = Math.max(maxX, p.x + r)
        minY = Math.min(minY, p.y - r)
        maxY = Math.max(maxY, p.y + r)
      }
      const pad = 34
      let x0 = Math.floor(minX - pad)
      let y0 = Math.floor(minY - pad)
      let w = Math.ceil(maxX - minX + pad * 2)
      let h = Math.ceil(maxY - minY + pad * 2)
      if (w < 640) {
        x0 -= Math.ceil((640 - w) / 2)
        w = 640
      }
      if (h < 640) {
        y0 -= Math.ceil((640 - h) / 2)
        h = 640
      }
      return { points, radiusOf, viewBox: `${x0} ${y0} ${w} ${h}` }
    }

    function RelationsPage({ toast }) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [onlyAppeared, setOnlyAppeared] = useState(true)
      const [selectedId, setSelectedId] = useState('')
      const [hoverId, setHoverId] = useState('')
      const [hoverPos, setHoverPos] = useState(null)
      const [detailOpen, setDetailOpen] = useState(true)
      const [zoom, setZoom] = useState(1)
      const [pan, setPan] = useState({ x: 0, y: 0 })
      const dragRef = useRef(null)
      const graphRef = useRef(null)
      const [graphSize, setGraphSize] = useState({ w: 0, h: 0 })
      const lastDataSigRef = useRef('')

      const load = useCallback(async (silent) => {
        if (silent !== true) setLoading(true)
        try {
          const d = await rpc('relations.network')
          const signature = JSON.stringify(d)
          if (lastDataSigRef.current !== signature) {
            lastDataSigRef.current = signature
            setData(d)
          }
        } catch (e) {
          if (silent !== true) toast(String(e.message || e))
        } finally {
          if (silent !== true) setLoading(false)
        }
      }, [toast])

      useEffect(() => {
        void load()
      }, [load])

      // 量出关系画布实际有多大：关系名按屏幕像素定字号，100% 视图下也看得清，不随 viewBox 缩成蚂蚁字。
      useEffect(() => {
        const el = graphRef.current
        if (el === null) return
        const update = () => {
          const rect = el.getBoundingClientRect()
          const w = Math.round(rect.width * 10) / 10
          const h = Math.round(rect.height * 10) / 10
          setGraphSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
        }
        update()
        let observer = null
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(update)
          observer.observe(el)
        }
        window.addEventListener('resize', update)
        return () => {
          if (observer !== null) observer.disconnect()
          window.removeEventListener('resize', update)
        }
      }, [data, loading])

      useEffect(() => {
        const h = () => void load()
        window.addEventListener('novel-studio:refresh', h)
        return () => window.removeEventListener('novel-studio:refresh', h)
      }, [load])

      useEffect(() => {
        const tick = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          void load(true)
        }
        const timer = setInterval(tick, 5000)
        window.addEventListener('focus', tick)
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', tick)
        return () => {
          clearInterval(timer)
          window.removeEventListener('focus', tick)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', tick)
        }
      }, [load])

      const allNodes = useMemo(() => (data !== null && Array.isArray(data.nodes) ? data.nodes : []), [data])
      const allEdges = useMemo(() => (data !== null && Array.isArray(data.edges) ? data.edges : []), [data])
      const nodeById = useMemo(() => new Map(allNodes.map((n) => [n.id, n])), [allNodes])
      const stats = data !== null && data.stats !== undefined ? data.stats : { nodes: 0, appeared: 0, textAppeared: 0, edges: 0, chapters: 0, cards: 0, inferred: 0 }
      const textAppearedOf = (n) => (typeof n.textAppeared === 'boolean' ? n.textAppeared : n.appeared === true)
      const textChaptersOf = (n) => (Array.isArray(n.textChapters) ? n.textChapters : (textAppearedOf(n) ? (Array.isArray(n.chapters) ? n.chapters : []) : []))
      const textAppearedCount = allNodes.filter((n) => textAppearedOf(n)).length
      const hasTextAppeared = textAppearedCount > 0
      const allTextAppeared = allNodes.length > 0 && textAppearedCount === allNodes.length
      const filterDisabled = !hasTextAppeared || allTextAppeared
      const visibleNodes = useMemo(
        () => (onlyAppeared && hasTextAppeared ? allNodes.filter((n) => (typeof n.textAppeared === 'boolean' ? n.textAppeared : n.appeared === true)) : allNodes),
        [allNodes, onlyAppeared, hasTextAppeared],
      )
      const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes])
      const visibleEdges = useMemo(() => allEdges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target)), [allEdges, visibleIds])
      const centerId = useMemo(() => {
        if (data !== null && data.center && visibleIds.has(data.center)) return data.center
        const sorted = visibleNodes.slice().sort((a, b) => (b.role === 'protagonist' ? 1 : 0) - (a.role === 'protagonist' ? 1 : 0) || (b.mentions || 0) - (a.mentions || 0))
        return sorted.length > 0 ? sorted[0].id : ''
      }, [data, visibleIds, visibleNodes])
      const layout = useMemo(() => layoutRelationNetwork(visibleNodes, visibleEdges, centerId), [visibleNodes, visibleEdges, centerId])
      const edgeGeometry = useMemo(() => layoutRelationCurves(visibleNodes, visibleEdges, layout.points, layout.radiusOf), [visibleNodes, visibleEdges, layout])

      useEffect(() => {
        setZoom(1)
        setPan({ x: 0, y: 0 })
        setHoverPos(null)
        dragRef.current = null
      }, [layout.viewBox])

      const baseVB = useMemo(() => {
        const arr = String(layout.viewBox).split(/\s+/u).map(Number)
        return arr.length === 4 && arr.every(Number.isFinite) ? arr : [-300, -300, 600, 600]
      }, [layout.viewBox])
      const currentView = useMemo(() => {
        const [bx, by, bw, bh] = baseVB
        const cx = bx + bw / 2
        const cy = by + bh / 2
        const vw = bw / Math.max(0.01, zoom)
        const vh = bh / Math.max(0.01, zoom)
        return `${cx - vw / 2 + pan.x} ${cy - vh / 2 + pan.y} ${vw} ${vh}`
      }, [baseVB, zoom, pan])

      const zoomBy = (factor) => setZoom((z) => Math.max(0.8, Math.min(4, z * factor)))
      const resetView = () => {
        setZoom(1)
        setPan({ x: 0, y: 0 })
      }
      const onGraphWheel = (e) => {
        if (e.cancelable) e.preventDefault()
        setHoverPos(null)
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
        setZoom((z) => Math.max(0.8, Math.min(4, z * factor)))
      }
      const onGraphPointerDown = (e) => {
        if (e.button !== 0) return
        const t = e.target
        if (t !== null && typeof t.closest === 'function' && (t.closest('[data-node="1"]') || t.closest('button'))) return
        const el = graphRef.current
        if (el === null) return
        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        setHoverPos(null)
        dragRef.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y, w: rect.width, h: rect.height, zoom }
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // 某些宿主禁止 pointer capture，拖动仍可用
        }
      }
      const onGraphPointerMove = (e) => {
        const d = dragRef.current
        if (d === null) return
        const dx = e.clientX - d.sx
        const dy = e.clientY - d.sy
        if (Math.abs(dx) + Math.abs(dy) < 2) return
        const vw = baseVB[2] / Math.max(0.01, d.zoom)
        const vh = baseVB[3] / Math.max(0.01, d.zoom)
        setPan({ x: d.px - (dx * vw) / d.w, y: d.py - (dy * vh) / d.h })
      }
      const onGraphPointerUp = (e) => {
        if (dragRef.current === null) return
        dragRef.current = null
        try {
          e.currentTarget.releasePointerCapture(e.pointerId)
        } catch {
          // 同上
        }
      }

      /** 悬停卡片：跟着角色走，但落在外圈之外，不盖住关系线和节点。 */
      const showHover = (node) => {
        setHoverId(node.id)
        const el = graphRef.current
        const point = layout.points.get(node.id)
        if (el === null || point === undefined) {
          setHoverPos(null)
          return
        }
        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) {
          setHoverPos(null)
          return
        }
        const v = String(currentView).split(/\s+/u).map(Number)
        if (v.length !== 4 || !v.every(Number.isFinite) || v[2] <= 0 || v[3] <= 0) {
          setHoverPos(null)
          return
        }
        const scale = Math.min(rect.width / v[2], rect.height / v[3])
        const shownW = v[2] * scale
        const shownH = v[3] * scale
        const ox = (rect.width - shownW) / 2
        const oy = (rect.height - shownH) / 2
        const toScreen = (p) => ({ x: ox + (p.x - v[0]) * scale, y: oy + (p.y - v[1]) * scale })
        const centerPoint = layout.points.get(centerId) || { x: 0, y: 0 }
        const center = toScreen(centerPoint)
        const here = toScreen(point)
        const radius = (layout.radiusOf.get(node.id) || 26) * scale
        let outerRadius = radius
        for (const [id, p] of layout.points) {
          const sp = toScreen(p)
          outerRadius = Math.max(outerRadius, Math.hypot(sp.x - center.x, sp.y - center.y) + (layout.radiusOf.get(id) || 26) * scale)
        }
        const cardW = 228
        const cardH = 118
        const gap = 14
        const edge = 8
        const xMax = rect.width - cardW - edge
        const yMax = rect.height - cardH - edge
        const dx = point.x - centerPoint.x
        const dy = point.y - centerPoint.y
        const atCenter = Math.abs(dx) <= 0.5 && Math.abs(dy) <= 0.5
        const normalise = (l, t) => {
          let left = Math.max(edge, Math.min(xMax, l))
          let top = Math.max(edge, Math.min(yMax, t))
          // 左上角有缩放按钮，别把卡片压上去。
          if (left < 250 && top < 58) top = Math.max(top, Math.min(yMax, 58))
          return { left, top }
        }
        const distanceToCenter = (left, top) => {
          const nx = Math.max(left, Math.min(center.x, left + cardW))
          const ny = Math.max(top, Math.min(center.y, top + cardH))
          return Math.hypot(nx - center.x, ny - center.y)
        }
        const pick = (left, top) => {
          const pos = normalise(left, top)
          // 整张卡必须落在外圈之外，这样不会压到任何关系线或节点。
          if (distanceToCenter(pos.left, pos.top) < outerRadius + 1) return null
          return {
            left: pos.left,
            top: pos.top,
            dist: Math.hypot(pos.left + cardW / 2 - here.x, pos.top + cardH / 2 - here.y),
          }
        }
        const candidates = []
        if (!atCenter) {
          // 先试紧贴角色的外侧；侧边角色会得到一张跟着自己走的小卡。
          candidates.push(pick(dx >= 0 ? here.x + radius + gap : here.x - radius - gap - cardW, here.y - cardH / 2))
          candidates.push(pick(here.x - cardW / 2, dy < 0 ? here.y - radius - gap - cardH : here.y + radius + gap))
          // 再退到整个关系网的外侧；上/下边缘的角色也有地方放，且不压线。
          candidates.push(pick(center.x + outerRadius + gap, here.y - cardH / 2))
          candidates.push(pick(center.x - outerRadius - gap - cardW, here.y - cardH / 2))
          candidates.push(pick(here.x - cardW / 2, center.y - outerRadius - gap - cardH))
          candidates.push(pick(here.x - cardW / 2, center.y + outerRadius + gap))
        } else {
          candidates.push(pick(center.x + outerRadius + gap, center.y - cardH / 2))
          candidates.push(pick(center.x - outerRadius - gap - cardW, center.y - cardH / 2))
          candidates.push(pick(center.x - cardW / 2, center.y + outerRadius + gap))
        }
        let chosen = null
        for (const c of candidates) {
          if (c === null) continue
          if (chosen === null || c.dist < chosen.dist) chosen = c
        }
        if (chosen === null) {
          // 画布特别窄时退回角落，至少不压中间的关系线。
          const rightSide = atCenter ? true : dx > 0.5
          const bottomSide = dy > 0.5
          const left = rightSide ? Math.max(edge, xMax) : edge
          const top = bottomSide ? Math.max(edge, yMax) : Math.max(edge, Math.min(yMax, 58))
          chosen = { left, top }
        }
        setHoverPos({ id: node.id, left: chosen.left, top: chosen.top, width: cardW })
      }

      useEffect(() => {
        if (data === null) return
        if (selectedId !== '' && visibleIds.has(selectedId)) return
        const fallback = data.center && visibleIds.has(data.center) ? data.center : visibleNodes.length > 0 ? visibleNodes[0].id : ''
        setSelectedId(fallback)
      }, [data, visibleIds, visibleNodes, selectedId])

      const hoverFocus = hoverId !== '' && visibleIds.has(hoverId) ? hoverId : ''
      const hoverNeighbors = useMemo(() => {
        const set = new Set()
        if (hoverFocus === '') return set
        set.add(hoverFocus)
        for (const e of visibleEdges) {
          if (e.source === hoverFocus) set.add(e.target)
          else if (e.target === hoverFocus) set.add(e.source)
        }
        return set
      }, [hoverFocus, visibleEdges])

      const selectedNode = selectedId === '' ? null : nodeById.get(selectedId) || null
      const selectedEdges = useMemo(() => {
        if (data === null || selectedId === '') return []
        return allEdges
          .filter((e) => e.source === selectedId || e.target === selectedId)
          .sort((a, b) => {
            const ai = a.types.includes('inferred') ? 1 : 0
            const bi = b.types.includes('inferred') ? 1 : 0
            return ai - bi || (b.weight || 0) - (a.weight || 0) || a.id.localeCompare(b.id)
          })
      }, [allEdges, data, selectedId])

      // 关系名沿弧线找空位：避开所有角色圆和其他标签，带底色小胶囊，不再压在线与名字上。
      // 默认显示当前选中角色的关系名；悬停时只显示悬停角色的，最多 12 条，全部关系仍在右侧列表里。
      const labelFocusId = hoverFocus !== '' ? hoverFocus : selectedId
      const labelPlacements = useMemo(() => {
        if (data === null || labelFocusId === '') return []
        const vb = String(layout.viewBox).split(/\s+/u).map(Number)
        const bounds = vb.length === 4 && vb.every(Number.isFinite) ? { x: vb[0] + 4, y: vb[1] + 4, w: vb[2] - 8, h: vb[3] - 8 } : null
        const obstacles = []
        for (const n of visibleNodes) {
          const p = layout.points.get(n.id)
          if (p !== undefined) obstacles.push({ x: p.x, y: p.y, r: layout.radiusOf.get(n.id) || 26 })
        }
        const jobs = []
        for (const e of visibleEdges) {
          if (e.source !== labelFocusId && e.target !== labelFocusId) continue
          const g = edgeGeometry.get(e.id)
          if (g === undefined) continue
          const rels = Array.isArray(e.cardRelations) ? e.cardRelations : []
          const own = rels.filter((r) => r.from === labelFocusId)
          const pool = own.length > 0 ? own : rels
          if (pool.length === 0) continue
          const pick = pool.slice().sort((x, y) => String(x.label || x.detail || '').length - String(y.label || y.detail || '').length)[0]
          const raw = String((pick && (pick.label || pick.detail)) || '').trim()
          if (raw === '') continue
          const otherId = e.source === labelFocusId ? e.target : e.source
          const otherPoint = layout.points.get(otherId)
          const otherR = layout.radiusOf.get(otherId) || 26
          jobs.push({ e, g, raw, otherPoint, otherR })
        }
        jobs.sort((x, y) => {
          const xc = x.e.types.includes('card') ? 0 : 1
          const yc = y.e.types.includes('card') ? 0 : 1
          return xc - yc || (Number(y.e.weight) || 0) - (Number(x.e.weight) || 0) || x.e.id.localeCompare(y.e.id)
        })
        // 字号/胶囊按“屏幕像素”定：viewBox 在 500px 画布里缩到一半时，字号也自动放大到两倍单位，实际仍约 13px 高。
        // 缩放或展开/收起右侧详情导致画布宽度变化时，会重新适配。
        const curW = baseVB[2] / Math.max(0.01, zoom)
        const curH = baseVB[3] / Math.max(0.01, zoom)
        const svgScale = graphSize.w > 0 && graphSize.h > 0 ? Math.min(graphSize.w / curW, graphSize.h / curH) : 1
        const pxPerUnit = Math.max(0.12, svgScale)
        const MAX_LABELS = 12
        const fontSize = 13 / pxPerUnit
        const height = 27 / pxPerUnit
        const padX = 9 / pxPerUnit
        const gap = 5 / pxPerUnit
        const nodeGap = 5 / pxPerUnit
        const measure = (text) => {
          let w = 0
          for (const ch of Array.from(text)) w += ch.codePointAt(0) > 0x2e7f ? fontSize : fontSize * 0.6
          return w
        }
        const collides = (a, b) => a.x - a.w / 2 < b.x + b.w / 2 + gap && a.x + a.w / 2 + gap > b.x - b.w / 2 && a.y - a.h / 2 < b.y + b.h / 2 + gap && a.y + a.h / 2 + gap > b.y - b.h / 2
        const fits = (box) => {
          const left = box.x - box.w / 2
          const right = box.x + box.w / 2
          const top = box.y - box.h / 2
          const bottom = box.y + box.h / 2
          if (bounds !== null && (left < bounds.x || right > bounds.x + bounds.w || top < bounds.y || bottom > bounds.y + bounds.h)) return false
          for (const o of obstacles) {
            const nx = Math.max(left, Math.min(o.x, right))
            const ny = Math.max(top, Math.min(o.y, bottom))
            if (Math.hypot(nx - o.x, ny - o.y) < o.r + nodeGap) return false
          }
          for (const p of placed) {
            if (collides(box, p)) return false
          }
          return true
        }
        const placed = []
        const graphCenter = layout.points.get(centerId) || { x: 0, y: 0 }
        const spreadT = [0.5, 0.62, 0.38, 0.72, 0.28, 0.8, 0.2, 0.56, 0.44, 0.66, 0.34, 0.76]
        for (let ji = 0; ji < jobs.length; ji += 1) {
          const job = jobs[ji]
          if (placed.length >= MAX_LABELS) break
          const text = relationClip(job.raw, 10)
          const w = measure(text) + padX * 2
          // 每条边优先试不同的落点（有的靠这头、有的靠那头），避免全部挤在中心附近；撞上了再逐个换位置。
          const preferredT = spreadT[ji % spreadT.length]
          const tList = [preferredT, 0.5, 0.4, 0.6, 0.32, 0.68, 0.24, 0.76, 0.18, 0.82]
          for (let gt = 0.12; gt <= 0.881; gt += 0.04) tList.push(Math.round(gt * 100) / 100)
          let found = null
          for (const t of tList) {
            const u = 1 - t
            const x = u * u * job.g.ax + 2 * u * t * job.g.qx + t * t * job.g.bx
            const y = u * u * job.g.ay + 2 * u * t * job.g.qy + t * t * job.g.by
            const box = { x, y, w, h: height }
            if (fits(box)) {
              found = box
              break
            }
          }
          // 连到内圈角色的线很短，放大后的胶囊放不下（会压到中心或对方）。这时把关系名
          // 挪到“对面角色”旁边并朝外放，带一根同色引线指回该角色；不盖住任何节点，也看得清是谁的关系。
          let callout = false
          if (found === null && job.otherPoint !== undefined) {
            const baseAngle = Math.atan2(job.otherPoint.y - graphCenter.y, job.otherPoint.x - graphCenter.x)
            const halfDiag = Math.hypot(w / 2, height / 2)
            const offsets = [0]
            for (let oi = 1; oi <= 8; oi += 1) offsets.push(oi * Math.PI / 8, -oi * Math.PI / 8)
            const steps = [0, height * 0.6, height * 1.25, height * 1.9, height * 2.6]
            for (const extra of steps) {
              for (const da of offsets) {
                const angle = baseAngle + da
                const dist = job.otherR + nodeGap + halfDiag + extra
                const box = { x: job.otherPoint.x + Math.cos(angle) * dist, y: job.otherPoint.y + Math.sin(angle) * dist, w, h: height }
                if (fits(box)) {
                  found = box
                  callout = true
                  break
                }
              }
              if (found !== null) break
            }
          }
          if (found === null) continue
          placed.push({
            key: 'l' + job.e.id,
            edgeId: job.e.id,
            text,
            raw: job.raw,
            x: found.x,
            y: found.y,
            w: found.w,
            h: found.h,
            fontSize,
            rx: 7 / pxPerUnit,
            borderWidth: 1.2 / pxPerUnit,
            callout,
            tx: job.otherPoint === undefined ? found.x : job.otherPoint.x,
            ty: job.otherPoint === undefined ? found.y : job.otherPoint.y,
            color: job.e.types.includes('card') ? C.accent : C.warn,
          })
        }
        return placed
      }, [data, labelFocusId, visibleEdges, edgeGeometry, visibleNodes, layout.viewBox, layout.points, layout.radiusOf, baseVB, zoom, graphSize.w, graphSize.h, centerId])

      if (loading && data === null) return React.createElement(Empty, null, '读取中…')
      if (data === null) return React.createElement(Empty, null, '关系网读不到')

      const edgeEls = []
      for (const e of visibleEdges) {
        const a = layout.points.get(e.source)
        const b = layout.points.get(e.target)
        if (a === undefined || b === undefined) continue
        const g = edgeGeometry.get(e.id)
        if (g === undefined) continue
        const hovered = hoverFocus !== '' && (e.source === hoverFocus || e.target === hoverFocus)
        const focused = labelFocusId !== '' && (e.source === labelFocusId || e.target === labelFocusId)
        const card = e.types.includes('card')
        const inferred = e.types.includes('inferred')
        const cooccur = e.types.includes('cooccur')
        const color = card ? C.accent : inferred ? C.warn : C.sub
        const dash = inferred ? '2 5' : cooccur && !card ? '7 5' : undefined
        // 悬停或选中一个角色时，只让与它相关的线保持醒目的粗细和透明度，其余线淡出，避免一团乱麻。
        const opacity = labelFocusId !== '' ? (focused ? 0.95 : 0.07) : card ? 0.62 : 0.4
        const strokeWidth = (card ? 2 : 1.4) + Math.min(1.6, (Number(e.weight) || 1) * 0.18) + (hovered ? 0.8 : focused ? 0.45 : 0)
        edgeEls.push(
          React.createElement('path', {
            key: 'e' + e.id,
            d: g.d,
            fill: 'none',
            stroke: color,
            strokeWidth,
            strokeDasharray: dash,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            opacity,
            'data-relation-edge': '1',
            'data-edge-source': e.source,
            'data-edge-target': e.target,
          }),
        )
      }

      const labelEls = labelPlacements.map((l) =>
        React.createElement(
          'g',
          { key: l.key, 'data-edge-label': '1', 'data-edge-id': l.edgeId, pointerEvents: 'none' },
          React.createElement('title', null, l.raw),
          l.callout === true
            ? React.createElement('line', {
                x1: l.x,
                y1: l.y,
                x2: l.tx,
                y2: l.ty,
                stroke: l.color,
                strokeWidth: l.borderWidth * 1.3,
                strokeOpacity: 0.75,
                strokeLinecap: 'round',
                'data-edge-callout': '1',
              })
            : null,
          React.createElement('rect', {
            x: l.x - l.w / 2,
            y: l.y - l.h / 2,
            width: l.w,
            height: l.h,
            rx: l.rx,
            ry: l.rx,
            fill: C.card,
            stroke: l.color,
            strokeWidth: l.borderWidth,
            strokeOpacity: 0.7,
            style: { filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.12))' },
          }),
          React.createElement('text', {
            x: l.x,
            y: l.y + l.fontSize * 0.35,
            textAnchor: 'middle',
            fontSize: l.fontSize,
            fontWeight: 600,
            fill: C.text,
            pointerEvents: 'none',
          }, l.text),
        ),
      )

      const nodeEls = []
      for (const node of visibleNodes) {
        const p = layout.points.get(node.id)
        if (p === undefined) continue
        const r = layout.radiusOf.get(node.id) || 26
        const color = relationRoleColor(node.role)
        const fillColor = relationNodeFillColor(node.role)
        const dim = hoverFocus !== '' && !hoverNeighbors.has(node.id)
        const selected = node.id === selectedId
        const hovered = node.id === hoverFocus
        const displayName = node.name.length > 6 ? node.name.slice(0, 5) + '…' : node.name
        const fontSize = Math.min(16, Math.max(10, (r * 1.55) / Math.max(1, displayName.length)))
        const appearedInText = textAppearedOf(node)
        nodeEls.push(
          React.createElement(
            'g',
            {
              key: 'n' + node.id,
              'data-node': '1',
              'data-node-id': node.id,
              'data-node-name': node.name,
              style: { cursor: 'pointer' },
              onMouseEnter: () => showHover(node),
              onMouseLeave: () => {
                setHoverId('')
                setHoverPos(null)
              },
              onClick: () => {
                setSelectedId(node.id)
                setDetailOpen(true)
                setHoverId('')
                setHoverPos(null)
              },
            },
            React.createElement('circle', {
              cx: p.x,
              cy: p.y,
              r,
              fill: appearedInText ? fillColor : C.card,
              stroke: selected ? C.text : appearedInText ? 'rgba(0,0,0,0.28)' : color,
              strokeWidth: selected ? 2.8 : hovered ? 2.4 : 1.5,
              strokeDasharray: appearedInText ? undefined : '5 4',
              opacity: dim ? 0.36 : 1,
            }),
            React.createElement('text', {
              x: p.x,
              y: p.y + fontSize * 0.34,
              textAnchor: 'middle',
              fontSize,
              fontWeight: 700,
              fill: appearedInText ? 'var(--dsh-novel-node-text, #fff)' : C.text,
              pointerEvents: 'none',
              opacity: dim ? 0.36 : 1,
            }, displayName),
          ),
        )
      }

      const selectedRelationEls = selectedEdges.map((e) => {
        const otherId = e.source === selectedId ? e.target : e.source
        const other = nodeById.get(otherId)
        const otherName = other ? other.name : otherId
        const items = []
        const rels = Array.isArray(e.cardRelations) ? e.cardRelations : []
        const own = rels.filter((r) => r.from === selectedId)
        const pickedRels = own.length > 0 ? own : rels
        const seen = new Set()
        for (const r of pickedRels) {
          const detail = String(r.detail || r.label || '').trim()
          const keyText = String(r.from) + '|' + String(r.to) + '|' + detail
          if (detail === '' || seen.has(keyText)) continue
          seen.add(keyText)
          const fromName = nodeById.get(r.from)?.name || r.from
          const toName = nodeById.get(r.to)?.name || r.to
          items.push(
            React.createElement('div', { key: 'r' + String(items.length), style: { fontSize: 12.5, color: C.text, lineHeight: 1.75, wordBreak: 'break-all' } }, fromName + ' → ' + toName + '：' + relationClip(detail, 120)),
          )
        }
        if (e.cooccurCount > 0) {
          const chs = Array.isArray(e.cooccurChapters) ? e.cooccurChapters.slice(0, 12) : []
          items.push(
            React.createElement('div', { key: 'c' + String(items.length), style: { fontSize: 12, color: C.sub, lineHeight: 1.75 } },
              '同章出现 ' + String(e.cooccurCount) + ' 次' + (chs.length > 0 ? '（第' + chs.join('、') + '章）' : '')),
          )
        }
        if (e.inferred) {
          items.push(
            React.createElement('div', { key: 'i' + String(items.length), style: { fontSize: 12, color: C.warn, lineHeight: 1.75 } }, '间接补连：正文里暂无直接关系'),
          )
        }
        return React.createElement(
          'div',
          { key: e.id, style: { padding: '8px 0', borderBottom: '1px solid ' + C.border } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 } },
            React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700, color: C.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, otherName),
            other === undefined || !textAppearedOf(other)
              ? React.createElement('span', { style: { fontSize: 11, color: C.sub, border: '1px solid ' + C.border, borderRadius: 99, padding: '0 6px', flexShrink: 0 } }, '未出场')
              : null,
          ),
          ...items,
        )
      })

      const listEls = visibleNodes.map((n) => {
        const active = n.id === selectedId
        return React.createElement(
          'button',
          {
            key: 'list' + n.id,
            onClick: () => {
              setSelectedId(n.id)
              setDetailOpen(true)
            },
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              width: '100%',
              textAlign: 'left',
              border: 'none',
              background: active ? 'rgba(10,132,255,0.10)' : 'transparent',
              color: active ? C.accent : C.text,
              borderRadius: 6,
              padding: '5px 6px',
              fontSize: 13,
              cursor: 'pointer',
            },
          },
          React.createElement('span', { style: { width: 9, height: 9, borderRadius: 99, background: relationNodeFillColor(n.role), border: '1px solid ' + C.border, display: 'inline-block', flexShrink: 0, boxSizing: 'border-box' } }),
          React.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, n.name),
          React.createElement('span', { style: { fontSize: 11, color: C.sub, flexShrink: 0 } }, textAppearedOf(n) ? String(textChaptersOf(n).length) + ' 章' : '未出场'),
        )
      })

      const noTextBanner = onlyAppeared && textAppearedCount === 0 && allNodes.length > 0 ? '正文里还没有角色，先显示人物卡关系；先写正文或补剧情总结后这里才会按正文出场显示。' : ''

      const hoverNode = hoverId !== '' && hoverPos !== null && hoverPos.id === hoverId ? nodeById.get(hoverId) || null : null
      const hoverCardEl =
        hoverNode === null
          ? null
          : (() => {
              const hc = relationRoleColor(hoverNode.role)
              return React.createElement(
                'div',
                {
                  style: {
                    position: 'absolute',
                    left: hoverPos.left,
                    top: hoverPos.top,
                    width: hoverPos.width,
                    zIndex: 30,
                    pointerEvents: 'none',
                    background: C.card,
                    border: '1px solid ' + C.border,
                    borderLeft: '4px solid ' + hc,
                    borderRadius: 10,
                    boxShadow: '0 8px 24px rgba(0,0,0,0.14)',
                    padding: '9px 12px',
                    color: C.text,
                    lineHeight: 1.6,
                  },
                },
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 } },
                  React.createElement('span', { style: { fontSize: 14, fontWeight: 700, color: C.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, hoverNode.name),
                  React.createElement(Chip, { tone: hc }, relationRoleLabel(hoverNode.role)),
                  hoverNode.hasCard ? null : React.createElement(Chip, { tone: C.sub }, '未建卡'),
                ),
                hoverNode.identity === ''
                  ? null
                  : React.createElement(
                      'div',
                      { style: { fontSize: 12, color: C.text, opacity: 0.9, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } },
                      hoverNode.identity,
                    ),
                React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginTop: 3 } }, '正文 ' + String(textChaptersOf(hoverNode).length) + ' 章 · 提及 ' + String(hoverNode.mentions) + ' 次'),
                React.createElement('div', { style: { fontSize: 10.5, color: C.sub, opacity: 0.75, marginTop: 2 } }, '点击看完整关系'),
              )
            })()

      return React.createElement(
        'div',
        { style: { display: 'flex', gap: 12, height: '100%', minHeight: 0 } },
        React.createElement(
          'div',
          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, ...cardStyle, overflow: 'hidden' } },
          React.createElement(
            'div',
            { style: { padding: '8px 12px', borderBottom: '1px solid ' + C.border, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0, background: C.rail } },
            React.createElement('span', { style: { fontSize: 15, fontWeight: 700 } }, '🕸️ 角色关系网'),
            React.createElement(Chip, null, String(textAppearedCount) + ' 出场 / ' + String(stats.nodes) + ' 角色'),
            React.createElement(Chip, null, String(stats.edges) + ' 条线'),
            React.createElement(
              'label',
              {
                title: allTextAppeared
                  ? '当前所有角色都在正文里出场过，取消勾选也不会多出角色'
                  : !hasTextAppeared
                    ? '正文里还没有识别到角色，先显示人物卡关系'
                    : '',
                style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, color: C.sub, cursor: filterDisabled ? 'default' : 'pointer', opacity: filterDisabled ? 0.55 : 1 },
              },
              React.createElement('input', { type: 'checkbox', checked: onlyAppeared, disabled: filterDisabled, onChange: (e) => setOnlyAppeared(e.target.checked) }),
              '只看正文出场',
              filterDisabled && allNodes.length > 0
                ? React.createElement('span', { style: { fontSize: 11, color: C.sub, fontWeight: 400 } }, allTextAppeared ? '（当前全部已出场）' : '（正文暂无角色）')
                : null,
            ),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement('button', { onClick: () => void load(), disabled: loading, style: { ...btn(), padding: '4px 12px', fontSize: 12.5 } }, loading ? '读取中…' : '↻ 刷新'),
          ),
          noTextBanner === ''
            ? null
            : React.createElement('div', { style: { padding: '7px 12px', borderBottom: '1px solid ' + C.border, fontSize: 12, color: C.warn, background: 'rgba(255,159,10,0.06)' } }, noTextBanner),
          visibleNodes.length === 0
            ? React.createElement(Empty, null, '还没有角色。先建人物卡，或者写正文并生成剧情总结。\n角色来自：人物卡 + 剧情总结索引。')
            : React.createElement(
                'div',
                {
                  ref: graphRef,
                  onWheel: onGraphWheel,
                  onPointerDown: onGraphPointerDown,
                  onPointerMove: onGraphPointerMove,
                  onPointerUp: onGraphPointerUp,
                  onPointerCancel: onGraphPointerUp,
                  style: {
                    flex: 1,
                    minHeight: 0,
                    position: 'relative',
                    overflow: 'hidden',
                    cursor: 'grab',
                    touchAction: 'none',
                    background: 'radial-gradient(circle at 50% 50%, rgba(10,132,255,0.06), rgba(10,132,255,0) 70%), ' + C.card,
                  },
                },
                React.createElement(
                  'svg',
                  { viewBox: currentView, preserveAspectRatio: 'xMidYMid meet', style: { width: '100%', height: '100%', display: 'block', userSelect: 'none' } },
                  ...edgeEls,
                  ...labelEls,
                  ...nodeEls,
                ),
                React.createElement(
                  'div',
                  { style: { position: 'absolute', left: 12, top: 10, display: 'flex', alignItems: 'center', gap: 4, background: C.card, border: '1px solid ' + C.border, borderRadius: 8, padding: '4px 6px', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' } },
                  React.createElement('button', { onClick: () => zoomBy(1 / 1.25), style: { ...btn(), padding: '2px 9px', fontSize: 14 }, title: '缩小' }, '−'),
                  React.createElement('span', { style: { minWidth: 46, textAlign: 'center', fontSize: 12.5, color: C.sub } }, Math.round(zoom * 100) + '%'),
                  React.createElement('button', { onClick: () => zoomBy(1.25), style: { ...btn(), padding: '2px 9px', fontSize: 14 }, title: '放大' }, '＋'),
                  React.createElement('button', { onClick: resetView, style: { ...btn(), padding: '2px 8px', fontSize: 12 }, title: '适应窗口' }, '适应'),
                ),
                hoverCardEl,
              ),
          React.createElement(
            'div',
            { style: { flexShrink: 0, borderTop: '1px solid ' + C.border, padding: '6px 12px', display: 'flex', alignItems: 'center', gap: '4px 16px', flexWrap: 'wrap', fontSize: 12, color: C.sub, background: C.card } },
            ...[
              ['protagonist', '主角'],
              ['support', '配角'],
              ['villain', '反派'],
              ['extra', '未定'],
            ].map(([role, label]) =>
              React.createElement(
                'span',
                { key: 'legend-' + role, style: { whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 } },
                React.createElement('span', {
                  style: {
                    width: 9,
                    height: 9,
                    borderRadius: 99,
                    background: relationNodeFillColor(role),
                    border: '1px solid ' + C.border,
                    display: 'inline-block',
                    flexShrink: 0,
                    boxSizing: 'border-box',
                  },
                }),
                label,
              ),
            ),
            React.createElement('span', { style: { whiteSpace: 'nowrap' } }, '实线 = 人物卡关系 · 虚线 = 同章共现 · 点线 = 间接补连 · 浮动标签 = 人物卡关系名'),
            React.createElement('span', { style: { whiteSpace: 'nowrap' } }, '点角色 = 突出相关连线与关系名（最多 12 个，其余见右侧）· 其余线淡出 · 滚轮缩放 · 拖动空白处平移'),
            React.createElement('span', { style: { whiteSpace: 'nowrap' } }, '人物来自人物卡 + 剧情总结索引'),
          ),
        ),
        detailOpen
          ? React.createElement(
              'div',
              { style: { width: 440, flexShrink: 0, ...cardStyle, overflow: 'hidden', fontSize: 13, color: C.sub, lineHeight: 1.85, display: 'flex', minHeight: 0 } },
              React.createElement(
                'div',
                { style: { width: 160, flexShrink: 0, borderRight: '1px solid ' + C.border, display: 'flex', flexDirection: 'column', minHeight: 0 } },
                React.createElement('div', { style: { padding: '12px 10px 6px', fontSize: 12.5, fontWeight: 700, color: C.text, flexShrink: 0 } }, '图上的人（' + String(visibleNodes.length) + '）'),
                React.createElement('div', { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 6px 10px' } }, ...listEls),
              ),
              React.createElement(
                'div',
                { style: { flex: 1, minWidth: 0, overflowY: 'auto', padding: '14px 14px' } },
                selectedNode === null
                  ? React.createElement('div', null, '点图上的一个角色，看他的卡、出场章节和关系。')
                  : React.createElement(
                      'div',
                      null,
                      React.createElement(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
                        React.createElement('span', { style: { width: 12, height: 12, borderRadius: 99, background: relationNodeFillColor(selectedNode.role), border: '1px solid ' + C.border, display: 'inline-block', flexShrink: 0, boxSizing: 'border-box' } }),
                        React.createElement('span', { style: { fontSize: 16, fontWeight: 700, color: C.text } }, selectedNode.name),
                        React.createElement(Chip, { tone: relationRoleColor(selectedNode.role) }, relationRoleLabel(selectedNode.role)),
                        selectedNode.hasCard ? null : React.createElement(Chip, { tone: C.sub }, '未建卡'),
                      ),
                      selectedNode.identity === '' ? null : React.createElement('div', { style: { color: C.text, fontSize: 13 } }, selectedNode.identity),
                      selectedNode.aliases.length > 0 ? React.createElement('div', { style: { fontSize: 12.5 } }, '别称：' + selectedNode.aliases.join('、')) : null,
                      React.createElement('div', { style: { fontSize: 12.5 } }, '正文出场：' + (textChaptersOf(selectedNode).length > 0 ? '第' + textChaptersOf(selectedNode).join('、') + '章' : '还没出场') + ' · 提及 ' + String(selectedNode.mentions) + ' 次'),
                      React.createElement('div', { style: { marginTop: 12, marginBottom: 4, fontWeight: 700, color: C.text, fontSize: 13.5 } }, '和谁连着（' + String(selectedEdges.length) + '）'),
                      selectedEdges.length === 0 ? React.createElement('div', null, '还没有和其他角色连上线') : React.createElement('div', null, ...selectedRelationEls),
                    ),
              ),
            )
          : null,
        React.createElement(
          'button',
          {
            onClick: () => setDetailOpen((v) => !v),
            title: detailOpen ? '点一下收起右侧角色详情' : '点一下展开右侧角色详情',
            style: {
              width: 34,
              height: 96,
              alignSelf: 'center',
              flexShrink: 0,
              ...cardStyle,
              background: C.card,
              color: C.sub,
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              padding: 0,
              borderRadius: 12,
              boxShadow: '0 2px 10px rgba(0,0,0,0.08)',
            },
          },
          React.createElement('span', { style: { fontSize: 18, fontWeight: 700, lineHeight: 1 } }, detailOpen ? '›' : '‹'),
          React.createElement('span', { style: { fontSize: 12, writingMode: 'vertical-rl', letterSpacing: '1px' } }, '角色详情'),
        ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 设定页
    // ══════════════════════════════════════════════════════════
    function FilesPage({ toast }) {
      const [items, setItems] = useState([])
      const [others, setOthers] = useState([])
      const [loading, setLoading] = useState(true)
      const [picked, setPicked] = useState(null)
      // 哪些多文件项展开着（角色卡 / 剧情总结 / 其他）
      const [open, setOpen] = useState({})
      // 新建文件 / 智能归档
      const [createBox, setCreateBox] = useState(null) // { dir, name, text, customDir }
      // 「放在哪儿」的选项：从磁盘读真实目录，不再写死四个
      const [dirOptions, setDirOptions] = useState(null)
      const [archiveBox, setArchiveBox] = useState(null) // { text, busy, result }
      const [refreshKey, setRefreshKey] = useState(0)
      // 设定页也每 5 秒静默对一次磁盘，外部改了设定/新增了总结后自己更新
      const listSigRef = useRef('')
      // 点了哪个「缺失」的项：右边直接给添加界面
      const [missingKey, setMissingKey] = useState('')
      // 扫描识别结果
      const [scanBox, setScanBox] = useState(null)

      const loadChecklist = useCallback(async (silent) => {
        if (silent !== true) setLoading(true)
        try {
          const d = await rpc('files.checklist')
          const nextItems = d.items || []
          const nextOthers = d.others || []
          const sig = JSON.stringify({ items: nextItems, others: nextOthers })
          if (silent !== true || listSigRef.current !== sig) {
            listSigRef.current = sig
            setItems(nextItems)
            setOthers(nextOthers)
          }
        } catch (e) {
          if (silent !== true) toast(String(e.message || e))
        } finally {
          if (silent !== true) setLoading(false)
        }
      }, [toast])

      useEffect(() => {
        listSigRef.current = ''
        void loadChecklist()
      }, [loadChecklist, refreshKey])

      useEffect(() => {
        const tick = () => {
          if (document.visibilityState !== 'hidden') void loadChecklist(true)
        }
        const timer = window.setInterval(tick, 5000)
        window.addEventListener('focus', tick)
        document.addEventListener('visibilitychange', tick)
        return () => {
          window.clearInterval(timer)
          window.removeEventListener('focus', tick)
          document.removeEventListener('visibilitychange', tick)
        }
      }, [loadChecklist])

      /** 读一次作品里的真实目录，给「新建文件」当选项 */
      const loadDirs = useCallback(async () => {
        try {
          const d = await rpc('files.dirs')
          setDirOptions(Array.isArray(d.dirs) ? d.dirs : [])
        } catch {
          setDirOptions([])
        }
      }, [])

      useEffect(() => {
        void loadDirs()
      }, [loadDirs, refreshKey])

      const reload = () => setRefreshKey((k) => k + 1)

      // 顶栏刷新时也重读文件清单
      useEffect(() => {
        const h = () => setRefreshKey((k) => k + 1)
        window.addEventListener('novel-studio:refresh', h)
        return () => window.removeEventListener('novel-studio:refresh', h)
      }, [])

      /** 当前打开的文件有没有未保存的改动 */
      const fileDirty = picked !== null && picked.editing === true && picked.text !== picked.before

      const openFile = async (path, name, edit) => {
        // 上一个文件还没保存就先问一句
        if (fileDirty) {
          const ok = window.confirm('「' + String(picked.name) + '」的修改还没保存，确定要换一个文件吗？')
          if (!ok) return
        }
        try {
          const d = await rpc('file.read', { path })
          setPicked({ name: d.name, text: d.text, before: d.text, chars: d.chars, path: d.path, editing: edit === true })
          // 打开的是现成文件，右边那个「还没有…」面板就该让位
          setMissingKey('')
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 保存当前文件的修改 */
      const saveFile = async () => {
        if (picked === null) return
        try {
          const d = await rpc('file.save', { path: picked.path, text: picked.text })
          toast('已保存 ' + String(d.rel) + '（' + String(d.chars) + ' 字），原文件备份在 备份/')
          setPicked({ ...picked, before: picked.text, editing: false, chars: d.chars })
          // 占位模板改成正式内容后，清单里的 ✓ 要马上跟上
          reload()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 删掉当前这个设定文件（移进回收站的「设定文件」分区） */
      const deleteFile = async () => {
        if (picked === null) return
        if (!window.confirm('删除「' + String(picked.name) + '」？\n\n会移到回收站的「设定文件」分区（不会直接消失），也能手动去那个目录拿回来。')) return
        try {
          const d = await rpc('file.delete', { path: picked.path })
          setPicked(null)
          setMissingKey('')
          toast('已删除 ' + String(d.rel) + '，在 ' + String(d.trashPath).split(/[\\/]/u).slice(-2).join('/'))
          reload()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      // ── 角色立绘：卡片右边的图片框 ────────────────────────────
      // 只在打开 人物/ 下的 .json 卡片时出现；图存在卡片同目录的 立绘/ 里，
      // 卡片的「立绘」字段由后端自动增删，所以这里只负责读、加、删。
      const [pics, setPics] = useState(null) // { busy, items, dir, err }
      const [picZoom, setPicZoom] = useState(null) // 放大看的那张
      const picInputRef = useRef(null)
      const cardOpen =
        picked !== null && /\.json$/iu.test(String(picked.name)) && /[\\/]人物[\\/]/u.test(String(picked.path))
      const picPath = picked === null ? '' : String(picked.path)

      const picReload = async (silent) => {
        if (!cardOpen) {
          setPics(null)
          return
        }
        if (silent !== true) setPics({ busy: true, items: [], dir: '', err: '', othersCount: 0 })
        try {
          const d = await rpc('portraits.list', { path: picPath })
          setPics({ busy: false, items: d.items || [], dir: String(d.dir || ''), err: '', othersCount: Number(d.othersCount || 0) })
        } catch (e) {
          setPics({ busy: false, items: [], dir: '', err: String(e.message || e), othersCount: 0 })
        }
      }

      useEffect(() => {
        void picReload()
        // 换一张卡就重读一次；同一张卡不重复请求
      }, [cardOpen, picPath])

      /** 加图：读成 dataURL 再交给后端落盘 */
      const addPics = async (fileList) => {
        const files = Array.from(fileList || [])
        if (files.length === 0 || picked === null) return
        let okCount = 0
        for (const f of files) {
          if (f.size > 12 * 1024 * 1024) {
            toast('「' + String(f.name) + '」超过 12MB，先压一下再传')
            continue
          }
          const data = await new Promise((resolve) => {
            const fr = new FileReader()
            fr.onload = () => resolve(String(fr.result || ''))
            fr.onerror = () => resolve('')
            fr.readAsDataURL(f)
          })
          if (data === '') {
            toast('读不动「' + String(f.name) + '」')
            continue
          }
          try {
            await rpc('portraits.add', { path: picPath, name: String(f.name), data })
            okCount += 1
          } catch (e) {
            toast(String(e.message || e))
          }
        }
        await picReload(true)
        if (okCount > 0) {
          // 后端把「立绘」字段写进卡片了，右边正文也同步一下
          try {
            const d = await rpc('file.read', { path: picPath })
            setPicked((cur) => (cur === null ? cur : { ...cur, text: d.text, before: d.text, chars: d.chars }))
          } catch {
            /* 图已经挂上了，正文读不回来不影响 */
          }
          toast('已加 ' + String(okCount) + ' 张立绘')
        }
      }

      /** 删图：移到 备份/立绘/，卡片字段同步去掉 */
      const delPic = async (item) => {
        if (picked === null) return
        if (!window.confirm('删掉这张立绘？\n\n' + String(item.file) + '\n\n会移到 备份/立绘/，不是直接消失')) return
        try {
          await rpc('portraits.remove', { path: picPath, file: String(item.file) })
          await picReload(true)
          const d = await rpc('file.read', { path: picPath })
          setPicked((cur) => (cur === null ? cur : { ...cur, text: d.text, before: d.text, chars: d.chars }))
          toast('已删掉 ' + String(item.file))
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 扫描文件夹，让模型认领文件归属 */
      const doScan = async () => {
        setScanBox({ busy: true, list: [] })
        try {
          const d = await rpc('files.scan')
          setScanBox({ busy: false, list: d.assignments || [], scanned: d.scanned || 0, model: d.model || '' })
        } catch (e) {
          setScanBox(null)
          toast(String(e.message || e))
        }
      }

      const applyScan = async () => {
        const list = (scanBox === null ? [] : scanBox.list).filter((a) => a.skip !== true && a.on !== false)
        if (list.length === 0) return
        try {
          const d = await rpc('files.bind', { assignments: list })
          // 把认领到的类别自动展开，并说清「哪个文件归到了哪一项」——
          // 不然保存完左边看着没变化，容易被当成没生效。
          setOpen((prev) => {
            const next = { ...prev }
            for (const a of list) next[a.key] = true
            return next
          })
          const summary = list.slice(0, 4).map((a) => a.key + ' ← ' + a.name).join('；')
          toast('已认领 ' + String(d.saved) + ' 个：' + summary + (list.length > 4 ? ' …' : ''))
          setScanBox(null)
          reload()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 手动新建一个文件 */
      const doCreate = async () => {
        if (createBox === null) return
        const name = String(createBox.name || '').trim()
        if (name === '') {
          toast('要填文件名')
          return
        }
        const rel0 = createBox.dir === '__custom__' ? String(createBox.customDir === undefined ? '' : createBox.customDir).trim() : createBox.dir
        const dir = String(rel0 === undefined || rel0 === null ? '' : rel0).replace(/^\/+|\/+$/gu, '')
        const rel = dir === '' ? name : dir + '/' + name
        try {
          const d = await rpc('file.create', { path: rel, text: createBox.text || '' })
          toast('已新建 ' + String(d.rel))
          setCreateBox(null)
          reload()
          void openFile(d.path, name)
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 让模型判断该归到哪儿 */
      const doClassify = async () => {
        if (archiveBox === null) return
        if (String(archiveBox.text || '').trim() === '') {
          toast('先把内容贴进来')
          return
        }
        setArchiveBox({ ...archiveBox, busy: true, result: null })
        try {
          const d = await rpc('file.classify', { text: archiveBox.text })
          setArchiveBox({ ...archiveBox, busy: false, result: d })
        } catch (e) {
          setArchiveBox({ ...archiveBox, busy: false })
          toast(String(e.message || e))
        }
      }

      /** 确认归档 */
      const doApplyArchive = async () => {
        if (archiveBox === null || archiveBox.result === null) return
        const r = archiveBox.result
        const text = String(archiveBox.text || '')
        try {
          if (r.mode === 'create') {
            const target = r.target.endsWith('/') ? r.target + (r.note || '新文件.md') : r.target
            const d = await rpc('file.create', { path: target, text })
            toast('已新建 ' + String(d.rel))
          } else {
            const d = await rpc('file.append', { path: r.target, text })
            toast('已追加到 ' + String(d.rel) + '（+' + String(d.addedChars) + ' 字）')
          }
          setArchiveBox(null)
          reload()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const toggle = (key) => setOpen({ ...open, [key]: open[key] !== true })
      const isOpen = (key) => open[key] === true

      // 一行：清单项本身
      /** 拖到另一个类别上：改归属 */
      const moveFileTo = async (toKey, rel) => {
        try {
          const d = await rpc('files.move', { key: toKey, rel })
          toast(d.from === '' || d.from === toKey ? '已归到「' + toKey + '」' : '「' + String(d.rel.split('/').pop()) + '」：' + String(d.from) + ' → ' + toKey)
          setOpen((prev) => ({ ...prev, [toKey]: true }))
          reload()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      const row = (key, label, right, opts) => {        const o = opts === undefined ? {} : opts
        return React.createElement(
          'div',
          {
            key: 'r' + key,
            'data-setting-key': o.settingKey === undefined ? null : o.settingKey,
            onClick: o.onClick,
            draggable: o.dragRel !== undefined,
            onDragStart:
              o.dragRel === undefined
                ? undefined
                : (e) => {
                    e.dataTransfer.setData('text/plain', String(o.dragRel))
                    e.dataTransfer.effectAllowed = 'move'
                  },
            onDragOver:
              o.dropKey === undefined
                ? undefined
                : (e) => {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                  },
            onDrop:
              o.dropKey === undefined
                ? undefined
                : (e) => {
                    e.preventDefault()
                    const rel = e.dataTransfer.getData('text/plain')
                    if (rel !== '') void moveFileTo(o.dropKey, rel)
                  },
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: o.sub === true ? '4px 8px 4px 20px' : '6px 8px',
              borderBottom: '1px solid ' + C.border,
              cursor: o.dragRel === undefined ? 'pointer' : 'grab',
              background: o.active === true ? 'rgba(10,132,255,0.09)' : 'transparent',
            },
          },
          o.sub === true
            ? null
            : React.createElement('span', { style: { fontSize: 10, color: C.sub, width: 10, flexShrink: 0 } }, o.expandable === true ? (o.expanded === true ? '▾' : '▸') : ''),
          o.dotGlyph === undefined ? null : React.createElement('span', { style: { fontSize: 12, color: o.dotColor, flexShrink: 0, fontWeight: 700 } }, o.dotGlyph),
          React.createElement('span', { style: { fontSize: o.sub === true ? 11 : 12, fontWeight: o.sub === true ? 400 : 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: o.sub === true ? C.sub : 'inherit' } }, label),
          React.createElement('span', { style: { fontSize: 10, color: C.sub, flexShrink: 0 } }, right === undefined ? '' : right),
        )
      }

      const left = React.createElement(
        'div',
        { style: { width: 240, flexShrink: 0, overflow: 'auto', ...cardStyle } },
        loading
          ? React.createElement('div', { style: { padding: 14, color: C.sub, fontSize: 12 } }, '读取中…')
          : React.createElement(
              'div',
              null,
              React.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 5, padding: '5px 8px', background: C.rail, borderBottom: '1px solid ' + C.border } },
                React.createElement('span', { style: { fontSize: 11, fontWeight: 600, color: C.sub, flex: 1 } }, '设定文件'),
                React.createElement(
                  'button',
                  { onClick: () => setCreateBox({ dir: '', name: '', text: '', presetKey: '__custom__' }), style: { ...btn(), padding: '1px 7px', fontSize: 10.5 }, title: '新建一个文件（可按清单用途选择并自动填好）' },
                  '＋ 新建',
                ),
                React.createElement(
                  'button',
                  { onClick: () => setArchiveBox({ text: '', busy: false, result: null }), style: { ...btn(), padding: '1px 7px', fontSize: 10.5 }, title: '贴一段内容，让模型判断该放进哪个文件' },
                  '🪄 归档',
                ),
                React.createElement(
                  'button',
                  { onClick: () => void doScan(), disabled: scanBox !== null, style: { ...btn(), padding: '1px 7px', fontSize: 10.5 }, title: '扫描文件夹，让模型认领文件归属' },
                  '🔍 识别',
                ),
                React.createElement(
                  'button',
                  {
                    onClick: () => {
                      reload()
                      toast('已重新读取设定文件清单')
                    },
                    style: { ...btn(), padding: '1px 7px', fontSize: 10.5 },
                    title: '重新读取磁盘——外部改过文件后点这个',
                  },
                  '↻',
                ),
              ),
              ...items.map((it) => {
                const missing = it.exists !== true
                const placeholder = it.placeholder === true
                const notDone = missing || placeholder
                // 所有项都统一成「点一项 → 展开 → 点文件打开」，单文件也一样，
                // 这样行为一致，而且一个类别绑了多个文件时也能全列出来。
                const rows = [
                  row(it.key, it.key, it.path + (it.builtinDefault === true ? ' · 内置默认' : ''), {
                    settingKey: it.key,
                    dotColor: notDone ? C.danger : C.ok,
                    dotGlyph: notDone ? '✗' : '✓',
                    expandable: it.files.length > 0,
                    expanded: isOpen(it.key),
                    // 可以把别的文件拖到这一行上，改成属于它
                    dropKey: it.key,
                    onClick: () => {
                      if (missing && !placeholder) {
                        setPicked(null)
                        setMissingKey(it.key)
                        return
                      }
                      // 点了别的项，右边那个「还没有…」面板必须先让位，
                      // 否则它会一直盖在那儿，怎么点都换不出来。
                      setMissingKey('')
                      toggle(it.key)
                      // 顺手打开第一个文件——点类别就是要看内容，不用再点一次
                      if (it.files.length > 0 && !isOpen(it.key)) {
                        void openFile(it.files[0].path, it.files[0].name)
                      }
                    },
                  }),
                ]
                // 展开后列出具体的文件
                if (isOpen(it.key)) {
                  if (it.files.length === 0) {
                    rows.push(
                      row(it.key + '|__empty__', '（这里还没有文件）', '', {
                        sub: true,
                        dotGlyph: '✗',
                        dotColor: C.danger,
                        onClick: () => {
                          setPicked(null)
                          setMissingKey(it.key)
                        },
                      }),
                    )
                  }
                  for (const f of it.files) {
                    rows.push(
                      row(it.key + '|' + f.name, f.name.replace(/\.(json|md)$/iu, ''), '', {
                        sub: true,
                        active: picked !== null && picked.name === f.name,
                        dragRel: f.rel,
                        onClick: () => void openFile(f.path, f.name),
                      }),
                    )
                  }
                }
                return rows
              }),
              // 其他文件
              others.length === 0
                ? null
                : React.createElement(
                    'div',
                    null,
                    row('__others__', '其他文件', String(others.length) + ' 个', {
                      expandable: true,
                      expanded: isOpen('__others__'),
                      onClick: () => toggle('__others__'),
                    }),
                    ...(isOpen('__others__')
                      ? others.map((f) =>
                          row('__o__' + f.name, f.name, f.scope, {
                            sub: true,
                            active: picked !== null && picked.name === f.name,
                            dragRel: f.rel,
                            onClick: () => void openFile(f.path, f.name),
                          }),
                        )
                      : []),
                  ),
            ),
      )

      // 点了一个缺文件的项：右边直接给「添加」界面。
      // 注意要再判一次 exists —— 点的时候是缺的，中途可能已经被绑定/新建好了，
      // 那时还挂着「✗ 还没有…」就成了自相矛盾。
      const missingItem = missingKey === '' ? null : items.find((x) => x.key === missingKey && x.exists !== true && x.placeholder !== true) || null

      const missingUI =
        missingItem === null
          ? null
          : React.createElement(
              'div',
              { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, ...cardStyle, overflow: 'hidden' } },
              React.createElement(
                'div',
                { style: { padding: '8px 12px', borderBottom: '1px solid ' + C.border, fontSize: 12.5, fontWeight: 600, color: C.danger, flexShrink: 0 } },
                '✗ 还没有「' + missingItem.key + '」',
              ),
              React.createElement(
                'div',
                { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '28px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14 } },
                React.createElement('div', { style: { fontSize: 34, opacity: 0.25 } }, '📄'),
                React.createElement('div', { style: { fontSize: 12.5, color: C.sub, textAlign: 'center', lineHeight: 1.9, maxWidth: 420 } },
                  '这本书还没有「' + missingItem.key + '」。',
                  React.createElement('br'),
                  String(missingItem.note),
                  React.createElement('br'),
                  React.createElement('span', { style: { fontSize: 11, opacity: 0.8 } }, '默认路径：' + String(missingItem.path)),
                ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' } },
                  React.createElement(
                    'button',
                    {
                      onClick: () => {
                        // 服务端给了 createHint 就照它填（按名字认的类别，
                        // 默认建对应文件，而不是建一个空目录）
                        const hint = missingItem.createHint
                        const tpl = String(missingItem.template === undefined || missingItem.template === null ? '' : missingItem.template)
                        if (hint !== undefined && hint !== null) {
                          setCreateBox({ dir: String(hint.dir === undefined ? '' : hint.dir), name: String(hint.name === undefined ? '' : hint.name), text: tpl, presetKey: '__custom__' })
                          return
                        }
                        const dir = missingItem.path.includes('/') ? missingItem.path.slice(0, missingItem.path.lastIndexOf('/')) : ''
                        const name = missingItem.path.split('/').pop() || '新文件.md'
                        setCreateBox({ dir, name, text: tpl, presetKey: missingItem.key })
                      },
                      style: btn('primary'),
                    },
                    '＋ 现在建一个',
                  ),
                  React.createElement(
                    'button',
                    {
                      onClick: () => void doScan(),
                      style: btn(),
                    },
                    '🔍 让模型去文件夹里找',
                  ),
                  React.createElement(
                    'button',
                    { onClick: () => setMissingKey(''), style: btn() },
                    '知道了',
                  ),
                ),
              ),
            )

      const right = React.createElement(
        'div',
        { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, ...cardStyle, overflow: 'hidden' } },
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 11px', fontSize: 11, color: C.sub, borderBottom: '1px solid ' + C.border, flexShrink: 0, flexWrap: 'wrap' } },
          React.createElement('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-all' } },
            picked === null ? '点左边任意一项打开' : String(picked.name) + '　' + fmtChars(picked.text.replace(/\s/gu, '').length),
          ),
          picked === null
            ? null
            : picked.editing === true
              ? React.createElement(
                  React.Fragment,
                  null,
                  picked.text !== picked.before ? React.createElement(Chip, { tone: C.warn }, '未保存') : null,
                  React.createElement('button', { onClick: () => setPicked({ ...picked, text: picked.before, editing: false }), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '取消'),
                  React.createElement('button', { onClick: () => void saveFile(), disabled: picked.text === picked.before, style: { ...btn('primary'), padding: '2px 9px', fontSize: 11 } }, '保存'),
                )
              : React.createElement(
                  React.Fragment,
                  null,
                  React.createElement('button', { onClick: () => setPicked({ ...picked, editing: true }), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '✎ 编辑'),
                  React.createElement(
                    'button',
                    {
                      onClick: () => void deleteFile(),
                      style: { ...btn('danger'), padding: '2px 9px', fontSize: 11 },
                      title: '移到回收站的「设定文件」分区，不是直接删掉',
                    },
                    '🗑 删除',
                  ),
                  React.createElement('button', {
                    onClick: () => {
                      setPicked(null)
                    },
                    style: { ...btn(), padding: '2px 9px', fontSize: 11 },
                  }, '关闭'),
                ),
        ),
        picked !== null && picked.editing === true
          ? React.createElement('textarea', {
              value: picked.text,
              onChange: (e) => setPicked({ ...picked, text: e.target.value }),
              style: {
                flex: 1,
                minHeight: 0,
                resize: 'none',
                border: 'none',
                outline: 'none',
                padding: '10px 14px',
                fontSize: 12.5,
                lineHeight: 1.9,
                background: 'transparent',
                color: C.text,
                fontFamily: 'inherit',
              },
            })
          : React.createElement(
              'div',
              { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '10px 14px', fontSize: 12.5, lineHeight: 1.9, whiteSpace: 'pre-wrap' } },
              picked === null ? '' : picked.text,
            ),
      )

      // 扫描识别结果弹层
      const scanList = scanBox === null || scanBox.list === undefined ? [] : scanBox.list
      const onCount = scanList.filter((a) => a.skip !== true && a.on !== false).length
      const allOn = onCount > 0 && onCount === scanList.filter((a) => a.skip !== true).length
      const scanUI =
        scanBox === null
          ? null
          : React.createElement(
              'div',
              {
                style: { position: 'fixed', inset: 0, zIndex: 956, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget && scanBox.busy !== true) setScanBox(null)
                },
              },
              React.createElement(
                'div',
                { style: { width: 'min(600px, 100%)', maxHeight: '100%', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 20px 60px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
                React.createElement(
                  'div',
                  { style: { padding: '10px 14px', borderBottom: '1px solid ' + C.border, fontSize: 13.5, fontWeight: 700, flexShrink: 0 } },
                  '🔍 自动识别',
                ),
                React.createElement(
                  'div',
                  { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 14 } },
                  scanBox.busy === true
                    ? React.createElement('div', { style: { color: C.sub, fontSize: 12.5, padding: '20px 0', textAlign: 'center' } }, '正在扫描文件夹，让模型认领…')
                    : scanBox.list.length === 0
                      ? React.createElement('div', { style: { color: C.sub, fontSize: 12.5, lineHeight: 1.9 } },
                          '没有找到需要认领的文件。',
                          React.createElement('br'),
                          scanBox.scanned === 0 ? '（所有文件都已经归位了）' : '（扫了 ' + String(scanBox.scanned) + ' 个文件，模型一个都没认出来）',
                        )
                      : React.createElement(
                          'div',
                          null,
                          React.createElement(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                            React.createElement(
                              'button',
                              {
                                onClick: () =>
                                  setScanBox({
                                    ...scanBox,
                                    list: scanBox.list.map((a) => (a.skip === true ? a : { ...a, on: !allOn })),
                                  }),
                                style: { ...btn(), padding: '1px 8px', fontSize: 10.5 },
                              },
                              allOn ? '☐ 全不选' : '☑ 全选',
                            ),
                            React.createElement(
                              'span',
                              { style: { fontSize: 11.5, color: C.sub } },
                              '扫了 ' + String(scanBox.scanned) + ' 个文件，认出 ' + String(scanBox.list.length) + ' 个，已勾 ' + String(onCount) + ' 个',
                            ),
                          ),
                          ...scanBox.list.map((a, i) =>
                            React.createElement(
                              'div',
                              {
                                key: 'sc' + String(i),
                                style: {
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  padding: '6px 9px',
                                  marginBottom: 4,
                                  border: '1px solid ' + (a.skip === true ? C.border : C.border),
                                  borderRadius: 8,
                                  opacity: a.skip === true ? 0.55 : 1,
                                  background: a.skip === true ? 'transparent' : 'rgba(10,132,255,0.04)',
                                },
                              },
                              React.createElement('input', {
                                type: 'checkbox',
                                checked: a.skip !== true && a.on !== false,
                                disabled: a.skip === true,
                                onChange: () => setScanBox({ ...scanBox, list: scanBox.list.map((x, j) => (j === i ? { ...x, on: x.on === false } : x)) }),
                                style: { margin: 0, cursor: a.skip === true ? 'default' : 'pointer' },
                              }),
                              React.createElement(Chip, { tone: C.accent }, String(a.key)),
                              React.createElement('span', { style: { flex: 1, minWidth: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(a.name)),
                              a.skip === true
                                ? React.createElement('span', { style: { fontSize: 10.5, color: C.warn } }, '与「' + String(a.duplicateOf) + '」重复，跳过')
                                : React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, String(a.scope)),
                            ),
                          ),
                        ),
                ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { flex: 1, fontSize: 10.5, color: C.sub } }, scanBox.model === undefined || scanBox.model === '' ? '' : '模型：' + String(scanBox.model)),
                  React.createElement('button', { onClick: () => setScanBox(null), disabled: scanBox.busy === true, style: btn() }, '关闭'),
                  scanBox.busy === true || onCount === 0
                    ? null
                    : React.createElement('button', { onClick: () => void applyScan(), style: btn('primary') }, '认领选中的 ' + String(onCount) + ' 个'),
                ),
              ),
            )

      // 新建文件弹层
      const NEW_FILE_DIR_HINTS = {
        '': '根目录（大纲 / 写作规则 / 世界涌现 / 说明）',
        '设定': '设定/（核心设定 / 世界观 / 分卷大纲 / 立项 / 写作口径 / 道具与伏笔）',
        '追踪': '追踪/（时间线 / 角色状态）',
        '人物': '人物/（角色卡，一人一张 .json）',
        '剧情': '剧情/（每章剧情总结.md）',
      }
      const dirOptionLabel = (o) => NEW_FILE_DIR_HINTS[String(o.rel || '')] || o.label
      const createDirRel = (() => {
        if (createBox === null) return ''
        const raw = createBox.dir === '__custom__' ? String(createBox.customDir || '') : String(createBox.dir || '')
        return raw.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
      })()
      const createNameTrim = createBox === null ? '' : String(createBox.name || '').trim()
      const createRelPreview = [createDirRel, createNameTrim].filter((x) => x !== '').join('/')
      const createRecommendation = (() => {
        if (createBox === null || createNameTrim === '') return null
        const lower = createNameTrim.toLowerCase()
        const hit = items.find((it) => it.multi !== true && (String(it.path).split('/').pop() || '').toLowerCase() === lower)
        if (hit === undefined) return null
        const p = String(hit.path)
        const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
        return { key: hit.key, path: p, note: String(hit.note || ''), dir, inPlace: createDirRel === dir }
      })()
      const knownDirRels = (dirOptions !== null && dirOptions !== undefined && dirOptions.length > 0
        ? dirOptions
        : [{ rel: '' }, { rel: '设定' }, { rel: '人物' }, { rel: '剧情' }, { rel: '追踪' }]
      ).map((o) => String(o.rel || ''))
      const recommendationDirSelectable = createRecommendation !== null && knownDirRels.includes(createRecommendation.dir)
      const createPreviewText = createNameTrim === '' ? (createDirRel === '' ? '（还没填文件名）' : createDirRel + '/（还没填文件名）') : createRelPreview
      const pickCreatePreset = (key) => {
        if (createBox === null) return
        if (key === '__custom__') {
          setCreateBox({ ...createBox, presetKey: '__custom__' })
          return
        }
        const it = items.find((x) => x.key === key)
        if (it === undefined) return
        if (it.multi === true) {
          const dir = it.createHint !== undefined && it.createHint !== null && it.createHint.dir !== undefined ? String(it.createHint.dir) : String(it.path || '').replace(/\/+$/gu, '')
          setCreateBox({ ...createBox, presetKey: key, dir, name: '', text: '', customDir: '' })
          return
        }
        if (Array.isArray(it.files) && it.files.length > 0) {
          setCreateBox({ ...createBox, presetKey: key })
          return
        }
        const p = String(it.path || '')
        const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
        const name = p.split('/').pop() || ''
        setCreateBox({ ...createBox, presetKey: key, dir, name, text: String(it.template === undefined || it.template === null ? '' : it.template), customDir: '' })
      }
      const createPresetItem = createBox !== null && createBox.presetKey !== undefined && createBox.presetKey !== '__custom__' ? items.find((it) => it.key === createBox.presetKey) || null : null
      const createExistingFile = createPresetItem !== null && createPresetItem.multi !== true && Array.isArray(createPresetItem.files) && createPresetItem.files.length > 0 ? createPresetItem.files[0] : null
      const openPresetExisting = async () => {
        if (createExistingFile === null) return
        const f = createExistingFile
        setCreateBox(null)
        await openFile(f.path, f.name, true)
        setMissingKey('')
      }
      const createUI =
        createBox === null
          ? null
          : React.createElement(
              'div',
              {
                style: { position: 'fixed', inset: 0, zIndex: 955, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget) setCreateBox(null)
                },
              },
              React.createElement(
                'div',
                { style: { width: 'min(560px, 100%)', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 20px 60px rgba(0,0,0,0.35)', padding: 16 } },
                React.createElement('div', { style: { fontSize: 13.5, fontWeight: 700, marginBottom: 8 } }, '＋ 新建文件'),
                React.createElement(
                  'div',
                  { 'data-create-guide': '1', style: { fontSize: 11, color: C.sub, lineHeight: 1.75, background: C.bg, border: '1px solid ' + C.border, borderRadius: 8, padding: '7px 9px', marginBottom: 10 } },
                  React.createElement('div', { style: { fontWeight: 600, color: C.text, marginBottom: 2 } }, '放哪儿？先看目录约定'),
                  React.createElement('div', null, '根目录：大纲.md / 写作规则.md / 世界涌现.md / 说明.md'),
                  React.createElement('div', null, '设定/：分卷大纲 / 立项 / 核心设定 / 世界观 / 写作口径 / 道具与伏笔'),
                  React.createElement('div', null, '追踪/：时间线 / 角色状态　·　人物/：每个角色一张 .json 卡　·　剧情/：每章剧情总结'),
                  React.createElement('div', { style: { marginTop: 3, color: C.warn } }, '左侧清单已有的项目请直接点它打开编辑（✗ 表示还没写内容，不是要再建一个）；这里用于新建额外文件，比如 势力表.md。'),
                ),
                React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 6 } }, '想新建什么？可以直接选（也可以自定义文件名）'),
                React.createElement(
                  'select',
                  {
                    'data-create-preset': '1',
                    value: createBox.presetKey === undefined ? '__custom__' : createBox.presetKey,
                    onChange: (e) => pickCreatePreset(e.target.value),
                    style: { ...inputStyle, width: '100%', marginBottom: 6 },
                  },
                  React.createElement('option', { value: '__custom__' }, '自定义文件（自己在下面选目录、填文件名）'),
                  ...items.map((it) =>
                    React.createElement(
                      'option',
                      { key: 'p' + it.key, value: it.key },
                      it.key + ' → ' + String(it.path || '') + (it.multi === true ? '（目录类）' : Array.isArray(it.files) && it.files.length > 0 ? '（已有文件，打开编辑）' : '（可新建）'),
                    ),
                  ),
                ),
                React.createElement('div', { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.6, marginBottom: 10 } }, '已有文件的项目不会重复创建：选中后直接给「打开并编辑」；没有文件的项目会自动填好目录、文件名和模板。'),
                createExistingFile !== null
                  ? React.createElement(
                      'div',
                      { 'data-create-existing': '1', style: { border: '1px solid ' + C.border, borderRadius: 8, background: C.bg, padding: '10px 12px', marginBottom: 10, fontSize: 12, lineHeight: 1.85 } },
                      React.createElement('div', { style: { fontWeight: 700 } }, '「' + String(createPresetItem.key) + '」已经有文件，不需要重复新建'),
                      React.createElement('div', { style: { wordBreak: 'break-all', color: C.text } }, String(createExistingFile.rel || createExistingFile.name) + (createPresetItem.placeholder === true ? ' · 目前是空白模板，还没写内容' : createPresetItem.builtinDefault === true ? ' · 内置默认内容，可直接用' : ' · 已有内容')),
                      React.createElement('div', { style: { fontSize: 11, color: C.sub } }, '点右下角「打开并编辑」可以直接修改这份文件；关闭弹窗点左侧对应的清单项也可以打开。'),
                    )
                  : React.createElement(
                      React.Fragment,
                      null,
                      createPresetItem !== null && createPresetItem.multi === true
                        ? React.createElement('div', { style: { fontSize: 11, color: C.warn, marginBottom: 8, lineHeight: 1.7 } }, '「' + String(createPresetItem.key) + '」是目录类（一个目录多个文件）：请在文件名里自己起名（例：角色名.json 或 第3章 剧情总结.md），会创建到 ' + String(createPresetItem.path || '') + ' 下。')
                        : null,
                React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 6 } }, '放在哪儿'),
                React.createElement(
                  'select',
                  {
                    'data-create-dir': '1',
                    value: createBox.dir,
                    onChange: (e) => setCreateBox({ ...createBox, dir: e.target.value }),
                    style: { ...inputStyle, width: '100%', marginBottom: 10 },
                  },
                  ...(dirOptions === null || dirOptions.length === 0
                    ? [
                        { rel: '', label: '根目录' },
                        { rel: '设定', label: '设定/' },
                        { rel: '人物', label: '人物/' },
                        { rel: '剧情', label: '剧情/' },
                      ]
                    : dirOptions
                  ).map((o) => React.createElement('option', { key: 'd' + o.rel, value: o.rel }, dirOptionLabel(o))),
                  React.createElement('option', { value: '__custom__' }, '其它目录…（自己填）'),
                ),
                createBox.dir !== '__custom__'
                  ? null
                  : React.createElement('input', {
                      value: String(createBox.customDir === undefined ? '' : createBox.customDir),
                      onChange: (e) => setCreateBox({ ...createBox, customDir: e.target.value }),
                      placeholder: '相对作品根，例如 设定/势力 或 人物',
                      style: { ...inputStyle, width: '100%', marginBottom: 10 },
                    }),
                React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 6 } }, '文件名（带后缀 .md / .json / .txt）'),
                React.createElement('input', {
                  'data-create-name': '1',
                  value: createBox.name,
                  onChange: (e) => setCreateBox({ ...createBox, name: e.target.value }),
                  placeholder: '例如：势力表.md',
                  style: { ...inputStyle, width: '100%', marginBottom: 10 },
                }),
                createRecommendation === null
                  ? null
                  : React.createElement(
                      'div',
                      {
                        'data-create-recommend': '1',
                        style: {
                          fontSize: 11,
                          lineHeight: 1.7,
                          marginBottom: 10,
                          padding: '5px 8px',
                          borderRadius: 6,
                          background: createRecommendation.inPlace ? 'rgba(52,199,89,0.08)' : 'rgba(255,159,10,0.10)',
                          border: '1px solid ' + (createRecommendation.inPlace ? 'rgba(52,199,89,0.35)' : 'rgba(255,159,10,0.40)'),
                          color: C.text,
                        },
                      },
                      createRecommendation.inPlace
                        ? '✓ 位置正确：「' + createRecommendation.key + '」推荐放在 ' + createRecommendation.path + (createRecommendation.note ? '（' + createRecommendation.note + '）' : '')
                        : '推荐位置：「' + createRecommendation.key + '」应放在 ' + createRecommendation.path + '（当前选的是 ' + (createDirRel || '根目录') + '）。',
                      createRecommendation.inPlace
                        ? null
                        : React.createElement(
                            'button',
                            {
                              'data-create-use-recommended': '1',
                              onClick: () => setCreateBox({ ...createBox, dir: recommendationDirSelectable ? createRecommendation.dir : createRecommendation.dir === '' ? '' : '__custom__', customDir: recommendationDirSelectable ? '' : createRecommendation.dir }),
                              style: { ...btn(), padding: '1px 7px', fontSize: 10.5, marginLeft: 6 },
                            },
                            '改到推荐位置',
                          ),
                    ),
                React.createElement('div', { 'data-create-preview': '1', style: { fontSize: 11, color: C.sub, marginBottom: 8 } }, '将创建：' + createPreviewText),
                React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 6 } }, '初始内容（可留空，建完再写）'),
                React.createElement('textarea', {
                  value: createBox.text,
                  onChange: (e) => setCreateBox({ ...createBox, text: e.target.value }),
                  rows: 8,
                  style: { ...areaStyle, fontSize: 12 },
                }),
                    ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 } },
                  React.createElement('button', { onClick: () => setCreateBox(null), style: btn() }, '取消'),
                  createExistingFile !== null
                    ? React.createElement('button', { 'data-create-existing-open': '1', onClick: () => void openPresetExisting(), style: btn('primary') }, '打开并编辑')
                    : React.createElement('button', { onClick: () => void doCreate(), style: btn('primary') }, '创建'),
                ),
              ),
            )

      // 智能归档弹层
      const archiveUI =
        archiveBox === null
          ? null
          : React.createElement(
              'div',
              {
                style: { position: 'fixed', inset: 0, zIndex: 955, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget && archiveBox.busy !== true) setArchiveBox(null)
                },
              },
              React.createElement(
                'div',
                { style: { width: 'min(620px, 100%)', maxHeight: '100%', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 20px 60px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
                React.createElement(
                  'div',
                  { style: { padding: '10px 14px', borderBottom: '1px solid ' + C.border, fontSize: 13.5, fontWeight: 700, flexShrink: 0 } },
                  '🪄 智能归档',
                ),
                React.createElement(
                  'div',
                  { style: { padding: 14, overflow: 'auto' } },
                  React.createElement('div', { style: { fontSize: 11.5, color: C.sub, marginBottom: 6 } }, '把一段内容贴进来（比如从别处复制的人物资料、世界观、某章梗概），模型会判断它该放进哪个文件。'),
                  React.createElement('textarea', {
                    value: archiveBox.text,
                    onChange: (e) => setArchiveBox({ ...archiveBox, text: e.target.value }),
                    rows: 10,
                    placeholder: '粘贴内容…',
                    style: { ...areaStyle, fontSize: 12 },
                  }),
                  archiveBox.result === null
                    ? null
                    : React.createElement(
                        'div',
                        { style: { marginTop: 12, border: '1px solid ' + C.accent + '55', borderRadius: 8, padding: '10px 12px', background: 'rgba(10,132,255,0.06)' } },
                        React.createElement(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
                          React.createElement(Chip, { tone: C.accent }, archiveBox.result.mode === 'create' ? '新建' : '追加'),
                          React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600 } }, String(archiveBox.result.target) + (archiveBox.result.mode === 'create' && archiveBox.result.note ? archiveBox.result.note : '')),
                        ),
                        React.createElement('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.8 } }, String(archiveBox.result.reason)),
                      ),
                ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + C.border, flexShrink: 0 } },
                  React.createElement('span', { style: { flex: 1, fontSize: 10.5, color: C.sub } }, archiveBox.result === null ? '' : '模型：' + String(archiveBox.result.model)),
                  React.createElement('button', { onClick: () => setArchiveBox(null), disabled: archiveBox.busy === true, style: btn() }, '取消'),
                  archiveBox.result === null
                    ? React.createElement('button', { onClick: () => void doClassify(), disabled: archiveBox.busy === true, style: btn('primary') }, archiveBox.busy === true ? '判断中…' : '让模型判断')
                    : React.createElement('button', { onClick: () => void doApplyArchive(), style: btn('primary') }, '按这个归档'),
                ),
              ),
            )

      // 右边的立绘框：只在看 人物/*.json 时出现，正文左边、图片右边
      const picItems = pics === null || pics.items === undefined ? [] : pics.items
      const portraitUI = cardOpen
        ? React.createElement(
            'div',
            {
              style: {
                width: 200,
                flexShrink: 0,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                borderLeft: '1px solid ' + C.border,
                background: C.rail,
              },
            },
            React.createElement(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
              React.createElement(
                'span',
                { style: { flex: 1, minWidth: 0, fontSize: 11, fontWeight: 600, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                '🖼 立绘' + (picItems.length > 0 ? '（' + String(picItems.length) + '）' : ''),
              ),
              React.createElement(
                'button',
                {
                  onClick: () => {
                    if (picInputRef.current !== null) picInputRef.current.click()
                  },
                  style: { ...btn(), padding: '1px 7px', fontSize: 10.5 },
                  title: '从电脑里选图片，存进这张卡的 立绘/ 目录',
                },
                '＋ 图片',
              ),
              React.createElement('input', {
                ref: picInputRef,
                type: 'file',
                accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif',
                multiple: true,
                style: { display: 'none' },
                onChange: (e) => {
                  const fl = e.target.files
                  e.target.value = ''
                  void addPics(fl)
                },
              }),
            ),
            React.createElement(
              'div',
              { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 8 } },
              pics === null || pics.busy === true
                ? React.createElement('div', { style: { fontSize: 11, color: C.sub, padding: 6 } }, '读取中…')
                : pics.err !== ''
                  ? React.createElement('div', { style: { fontSize: 11, color: C.danger, lineHeight: 1.7, padding: 4 } }, String(pics.err))
                  : picItems.length === 0
                    ? React.createElement(
                        'div',
                        { style: { fontSize: 11, color: C.sub, lineHeight: 1.85, padding: 4 } },
                        '这个角色还没有立绘。',
                        React.createElement('br'),
                        '点右上「＋ 图片」选一张，会存进 立绘/ 并写进卡片的「立绘」字段。',
                      )
                    : picItems.map((it, i) =>
                        React.createElement(
                          'div',
                          {
                            key: 'pic' + String(i),
                            style: { marginBottom: 8, border: '1px solid ' + C.border, borderRadius: 8, overflow: 'hidden', background: C.card },
                          },
                          React.createElement('img', {
                            src: it.dataUrl,
                            alt: String(it.file),
                            title: '点开看大图',
                            onClick: () => setPicZoom(it),
                            style: { display: 'block', width: '100%', height: 160, objectFit: 'cover', cursor: 'zoom-in' },
                          }),
                          React.createElement(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 4, padding: '3px 6px' } },
                            React.createElement(
                              'span',
                              { style: { flex: 1, minWidth: 0, fontSize: 10, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                              String(it.file),
                            ),
                            React.createElement(
                              'button',
                              {
                                onClick: () => void delPic(it),
                                style: { ...btn('danger'), padding: '0 6px', fontSize: 10 },
                                title: '移到 备份/立绘/，不是直接删掉',
                              },
                              '✕',
                            ),
                          ),
                        ),
                      ),
            ),
            React.createElement(
              'div',
              { style: { flexShrink: 0, padding: '6px 9px', borderTop: '1px solid ' + C.border, fontSize: 10, color: C.sub, lineHeight: 1.65 } },
              '目录：' + String(pics === null || pics.dir === '' || pics.dir === undefined ? '立绘/' : String(pics.dir) + '/'),
              pics !== null && Number(pics.othersCount || 0) > 0
                ? React.createElement(
                    'div',
                    { style: { marginTop: 2, opacity: 0.85 } },
                    '同目录还有 ' + String(pics.othersCount) + ' 张没挂到这张卡（别的角色的图）',
                  )
                : null,
            ),
            picZoom === null
              ? null
              : React.createElement(
                  'div',
                  {
                    onClick: () => setPicZoom(null),
                    style: { position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, cursor: 'zoom-out' },
                  },
                  React.createElement('img', {
                    src: picZoom.dataUrl,
                    alt: String(picZoom.file),
                    style: { maxWidth: '96vw', maxHeight: '94vh', borderRadius: 8, boxShadow: '0 20px 60px rgba(0,0,0,0.5)' },
                  }),
                ),
          )
        : null

      return React.createElement(
        'div',
        { style: { display: 'flex', height: '100%', minHeight: 0, gap: 12 } },
        left,
        missingUI === null
          ? React.createElement(
              'div',
              { style: { flex: 1, minWidth: 0, display: 'flex', alignItems: 'stretch', minHeight: 0 } },
              right,
              portraitUI,
            )
          : missingUI,
        createUI,
        archiveUI,
        scanUI,
      )
    }


    // ══════════════════════════════════════════════════════════
    // 世界涌现页
    // ══════════════════════════════════════════════════════════
    function WorldEmergencePage({ toast }) {
      const [doc, setDoc] = useState(null)
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const textRef = useRef('')
      const beforeRef = useRef('')
      const saveRef = useRef(null)
      textRef.current = doc === null ? '' : doc.text
      beforeRef.current = doc === null ? '' : doc.before

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('world.get')
          setDoc({ text: d.text, before: d.text, exists: d.exists === true, path: d.path, rel: d.rel, chars: d.chars })
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [toast])

      useEffect(() => {
        void load()
      }, [load])

      useEffect(() => {
        const h = () => void load()
        window.addEventListener('novel-studio:refresh', h)
        return () => window.removeEventListener('novel-studio:refresh', h)
      }, [load])

      const save = useCallback(async () => {
        if (doc === null || busy) return
        setBusy(true)
        try {
          const d = await rpc('world.save', { text: textRef.current })
          setDoc((cur) =>
            cur === null
              ? cur
              : { ...cur, text: textRef.current, before: textRef.current, exists: true, path: d.path, rel: d.rel, chars: d.chars },
          )
          toast('已保存 ' + String(d.rel) + '（' + String(d.chars) + ' 字）' + (d.created === true ? '；已创建文件' : '；旧文件已备份'))
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }, [doc, busy, toast])
      saveRef.current = save

      useEffect(() => {
        leaveFlow.add('world-emergence', {
          get: () => ({
            dirty: textRef.current !== beforeRef.current,
            label: '世界涌现',
            save: () => (saveRef.current === null ? Promise.resolve() : saveRef.current()),
          }),
        })
        return () => leaveFlow.add('world-emergence', null)
      }, [])

      if (loading && doc === null) return React.createElement(Empty, null, '读取中…')
      const dirty = doc !== null && doc.text !== doc.before

      return React.createElement(
        'div',
        { style: { display: 'flex', gap: 12, height: '100%', minHeight: 0 } },
        React.createElement(
          'div',
          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, ...cardStyle, overflow: 'hidden' } },
          React.createElement(
            'div',
            { style: { padding: '8px 12px', borderBottom: '1px solid ' + C.border, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 } },
            React.createElement('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '🌊 世界涌现'),
            React.createElement(Chip, null, doc !== null && doc.exists === true ? '已落盘' : '未落盘'),
            React.createElement('span', { style: { fontSize: 11, color: C.sub } }, doc === null ? '' : String(doc.rel)),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement(
              'button',
              { onClick: () => void save(), disabled: busy || !dirty, style: btn(dirty ? 'primary' : '') },
              busy ? '保存中…' : dirty ? '保存' : '已保存',
            ),
            React.createElement('button', { onClick: () => void load(), disabled: busy, style: btn() }, '↻ 重读'),
          ),
          React.createElement('textarea', {
            value: doc === null ? '' : doc.text,
            onChange: (e) => setDoc((cur) => (cur === null ? cur : { ...cur, text: e.target.value })),
            spellCheck: false,
            style: {
              ...areaStyle,
              flex: 1,
              minHeight: 0,
              fontSize: 12,
              resize: 'none',
              margin: 0,
              padding: '10px 12px',
              border: 'none',
              borderRadius: 0,
              background: C.card,
              color: C.text,
            },
          }),
          React.createElement(
            'div',
            { style: { padding: '6px 12px', borderTop: '1px solid ' + C.border, fontSize: 10.5, color: C.sub, flexShrink: 0 } },
            '保存前自动备份旧文件。写稿时自动读取：候选稿、本章设定、走向建议都会带上它。',
          ),
        ),
        React.createElement(
          'div',
          { style: { width: 270, flexShrink: 0, ...cardStyle, padding: '12px 14px', fontSize: 11.5, color: C.sub, lineHeight: 1.85, overflow: 'auto' } },
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 700, color: C.text, marginBottom: 6 } }, '写稿时怎么读'),
          '· 强制：候选稿 → 开新章 → 写候选前，只给本章会出现的角色临时绑定「角色智能体」（按人物卡）；先排分场戏份，按场次轮流扮演；一个角色演完自己的戏份、后面没有他就结束/释放，再轮到其他角色（下一章重新绑定；预演失败/没有可扮演角色会停止写稿）',
          React.createElement('br'),
          '· 发布前审校：每篇候选写完后自动审校（主语、口语、生活逻辑、拖沓、是否照抄预演）→ 有问题先按清单修订并复检（最多 2 轮）→ 再做角色一致性校验；全部通过后才写入候选列表并显示',
          React.createElement('br'),
          '· 自动审校两轮后仍有严重问题，或角色校验修订后仍未通过的候选，不写入候选列表（原文和审校记录会留在 .dsh-novel-studio/候选稿审校/ 供排查）；旧候选仍显示「合稿时审」，合稿时按需审核并硬拦未通过项',
          React.createElement('br'),
          '· 角色智能体定义：世界涌现/角色智能体/<角色名>.json；本章绑定/释放记录：世界涌现/角色绑定/第N章 角色绑定.json（waiting → playing → idle/ended）',
          React.createElement('br'),
          '· 预演：世界涌现/第N章 角色预演.md + .meta.json；校验：世界涌现/角色校验/第N章/<候选名>.json',
          React.createElement('br'),
          '· 角色预演和写稿都会带上 写作规则.md；本章设定与走向建议也会带上 世界涌现.md',
          React.createElement('div', { style: { height: 10 } }),
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 700, color: C.text, marginBottom: 6 } }, '一句话'),
          '把故事演起来，而不是按部就班写出来：每个角色由自己的子智能体扮演，不能 OOC；主角是人物关系网的中心，看似无关的线也要沿时间线和关系链回到主线。',
        ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 设置页
    // ══════════════════════════════════════════════════════════
    /**
     * 目录选择器。
     *
     * 两个诉求：
     * 1. 不要手打路径——能点就点
     * 2. 打开就把「像作品的地方」列出来，不用一层层翻
     *
     * 顶部是扫描到的候选（dir.discover），下面是当前位置的子文件夹（dir.list）。
     */
    function DirPicker({ kind, initial, onPick, onClose, toast }) {
      const [list, setList] = useState(null)
      const [found, setFound] = useState(null)
      const [scanning, setScanning] = useState(true)
      const [loading, setLoading] = useState(true)
      const [picked, setPicked] = useState(String(initial || ''))
      const [err, setErr] = useState('')
      /** 路径栏里正在编辑的路径：可以手打或粘贴一个绝对路径跳过去 */
      const [pathDraft, setPathDraft] = useState(String(initial || ''))
      /**
       * 「↓ 下一级」用的栈：每按一次「↑ 上一级」就把刚才待的目录压进来，
       * 下一级再弹出来跳回去。走别的路（点「进入」、手打路径、浏览…）就清空，
       * 免得跳到一个跟现在没关系的地方。
       */
      const downRef = useRef([])
      const [canDown, setCanDown] = useState(false)
      /** 正在等系统的文件夹选择窗口 */
      const [browsing, setBrowsing] = useState(false)
      const [makingBusy, setMakingBusy] = useState(false)

      /**
       * @param keepStack true 时不动「下一级」的栈（上一级 / 下一级自己用）
       */
      const load = async (target, keepStack) => {
        setLoading(true)
        setErr('')
        try {
          const d = await rpc('dir.list', { path: target })
          setList(d)
          setPathDraft(String(d.path))
          if (target === '' || target === undefined) setPicked(d.path)
          if (keepStack !== true) {
            downRef.current = []
            setCanDown(false)
          }
        } catch (e) {
          const raw = String(e.message || e)
          // 「读不到这个目录：D:\…\◆????」这种八成是路径里带进了乱码字符，
          // 直接说清楚，别让作者去查权限。
          setErr(
            raw.includes('\uFFFD') || /[\u25C6\uFFFD]/u.test(raw)
              ? '这个路径里有乱码字符（多半是粘贴进来的），点「📂 浏览…」重新选一次'
              : raw,
          )
          setList(null)
        } finally {
          setLoading(false)
        }
      }

      /** 「↑ 上一级」：记住现在这层，再上去 */
      const historyUp = () => {
        if (list === null || list.path === undefined) return
        const parent = list.parent === undefined ? '' : String(list.parent)
        if (parent === '') return
        downRef.current.push(String(list.path))
        void (async () => {
          await load(parent, true)
          setCanDown(downRef.current.length > 0)
        })()
      }

      /** 「↓ 下一级」：回到刚才那一层 */
      const historyDown = () => {
        const target = downRef.current.pop()
        if (target === undefined) return
        void (async () => {
          await load(target, true)
          setCanDown(downRef.current.length > 0)
        })()
      }

      /** 弹系统的文件夹选择窗口，挑完直接跳过去 */
      const browse = async () => {
        setBrowsing(true)
        try {
          const d = await rpc('dir.browse', { title: '选择' + wantedLabel })
          if (d.canceled === true) {
            if (d.reason !== undefined && d.reason !== '') toast('没打开选择窗口：' + String(d.reason))
            return
          }
          void load(String(d.path))
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBrowsing(false)
        }
      }

      /**
       * 选中一个目录当作品用。
       *
       * 作者的做法是在系统「选择文件夹」窗口里点「新建文件夹」，然后选它——
       * 那个文件夹是空的，插件不能因此不认。不是作品就把骨架补上（已有的不动）。
       */
      const pickDir = async (target, isProject) => {
        try {
          if (isProject !== true) {
            const r = await rpc('work.init', { path: target })
            if (Array.isArray(r.created) && r.created.length > 0) {
              toast('已补好骨架：' + r.created.join(' '))
            }
          }
          onPick(String(target))
          onClose()
        } catch (e) {
          toast(String(e.message || e))
        }
      }

      /** 把界面上那个「还不存在」的目录真建出来，连骨架一起，然后选中它 */
      const createMissing = async () => {
        if (list === null || list.missing !== true) return
        setMakingBusy(true)
        try {
          const r = await rpc('work.create', { parent: String(list.parent), name: String(list.name) })
          toast('已建好：' + String(r.name))
          onPick(String(r.path))
          onClose()
        } catch (e) {
          const msg = String(e.message || e)
          toast(msg.includes('已经存在') ? '这个文件夹已经存在了，直接选它就行' : msg)
        } finally {
          setMakingBusy(false)
        }
      }

      const discover = async (from) => {
        setScanning(true)
        try {
          const d = await rpc('dir.discover', { from: from === undefined ? '' : from })
          setFound(d)
        } catch {
          setFound(null)
        } finally {
          setScanning(false)
        }
      }

      useEffect(() => {
        void discover()
        void load(String(initial || ''))
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const wanted = kind === 'candidates' ? 'candidates' : 'project'
      const wantedLabel = wanted === 'candidates' ? '候选目录' : '作品根'

      const rowStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '7px 9px',
        borderRadius: 7,
        border: '1px solid ' + C.border,
        marginBottom: 4,
      }

      /**
       * 一行扫描结果。
       *
       * 选「候选目录」时扫出来的几乎都是作品根——不能因为类型不匹配就不给点，
       * 应该点了一下子推导到它下面的 候选稿/第N章。
       */
      const hitRow = (it) => {
        const direct = it.kind === wanted
        const canDerive = wanted === 'candidates' && it.kind === 'project'
        const canUse = direct || canDerive
        const use = () => {
          void (async () => {
            if (direct) {
              setPicked(String(it.path))
              onPick(String(it.path))
              onClose()
              return
            }
            // 作品根 → 推导它的候选目录
            try {
              const r = await rpc('dir.candidateOf', { projectDir: String(it.path) })
              setPicked(String(r.candidateDir))
              onPick(String(r.candidateDir))
              onClose()
              if (typeof toast === 'function') {
                toast('已选「' + String(r.name) + '」的候选目录：第' + String(r.nextChapter) + '章')
              }
            } catch (e) {
              if (typeof toast === 'function') toast(String(e.message || e))
            }
          })()
        }
        return React.createElement(
          'div',
          { key: 'hit-' + String(it.path), style: { ...rowStyle, background: 'rgba(10,132,255,0.05)' } },
          React.createElement('span', { style: { fontSize: 13 } }, it.kind === 'project' ? '📚' : '🗂'),
          React.createElement(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            React.createElement('div', { style: { fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(it.name)),
            React.createElement('div', { style: { fontSize: 10, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(it.path)),
          ),
          it.current === true ? React.createElement(Chip, { tone: C.accent }, '当前在写') : null,
          React.createElement(Chip, { tone: it.kind === wanted ? C.ok : C.sub }, String(it.kindLabel)),
          canUse
            ? React.createElement(
                'button',
                {
                  onClick: use,
                  style: { ...btn(), padding: '1px 9px', fontSize: 10.5, color: C.accent, borderColor: C.accent + '55' },
                },
                direct ? '用这个' : '用它的候选目录',
              )
            : null,
        )
      }

      return React.createElement(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          },
          onClick: () => onClose(),
        },
        React.createElement(
          'div',
          {
            onClick: (e) => e.stopPropagation(),
            style: {
              width: 'min(720px, 100%)',
              maxHeight: '82vh',
              display: 'flex',
              flexDirection: 'column',
              background: C.bg,
              color: C.fg,
              borderRadius: 14,
              border: '1px solid ' + C.border,
              boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
              overflow: 'hidden',
            },
          },
          // 标题栏
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderBottom: '1px solid ' + C.border } },
            React.createElement('div', { style: { fontSize: 13, fontWeight: 700 } }, '选择' + wantedLabel),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement('button', { onClick: () => onClose(), style: { ...btn(), padding: '2px 9px', fontSize: 11 } }, '关闭'),
          ),
          // 内容
          React.createElement(
            'div',
            { style: { padding: '10px 14px', overflowY: 'auto', flex: 1 } },

            // 扫描结果
            React.createElement('div', { style: { fontSize: 11, fontWeight: 700, color: C.sub, marginBottom: 6 } }, '扫描到的位置' + (scanning ? '（正在扫…）' : found !== null && found.found !== undefined ? '（' + found.found.length + ' 个）' : '')),
            found === null || found.found === undefined || found.found.length === 0
              ? React.createElement('div', { style: { fontSize: 11, color: C.sub, marginBottom: 10 } }, scanning ? '识别中…' : '这附近没找到作品，往下翻目录，或直接在下面选。')
              : React.createElement(
                  'div',
                  { style: { marginBottom: 10 } },
                  ...found.found.map((it) => hitRow(it)),
                ),

            // 路径栏：手打 / 粘贴绝对路径直接跳过去，外加前进后退
            React.createElement(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, margin: '12px 0 6px' } },
              React.createElement('div', { style: { fontSize: 11, fontWeight: 700, color: C.sub, flexShrink: 0 } }, '当前位置'),
              React.createElement('input', {
                value: pathDraft,
                onChange: (e) => setPathDraft(e.target.value),
                onKeyDown: (e) => {
                  if (e.key !== 'Enter') return
                  e.preventDefault()
                  void load(pathDraft)
                },
                placeholder: '粘贴一个绝对路径，回车跳过去',
                spellCheck: false,
                style: { ...inputStyle, flex: 1, minWidth: 0, fontSize: 11, padding: '3px 8px' },
              }),
              // 回车即跳（不再单独放「前往」按钮，占地方）
              React.createElement(
                'button',
                {
                  onClick: historyUp,
                  disabled: loading || list === null || list.parent === undefined || String(list.parent) === '',
                  style: { ...btn(), padding: '2px 8px', fontSize: 10.5 },
                  title: '到上一层',
                },
                '↑ 上一级',
              ),
              React.createElement(
                'button',
                {
                  onClick: historyDown,
                  disabled: loading || canDown !== true,
                  style: { ...btn(), padding: '2px 8px', fontSize: 10.5 },
                  title: '回到刚才那一层（按过「↑ 上一级」之后可用）',
                },
                '↓ 下一级',
              ),
              // 手动挑：弹系统的「选择文件夹」窗口，选完自动跳过去
              React.createElement(
                'button',
                {
                  onClick: () => void browse(),
                  disabled: browsing === true,
                  style: { ...btn(), padding: '2px 8px', fontSize: 10.5, color: C.accent, borderColor: C.accent + '55' },
                  title: '打开系统的文件夹选择窗口，手动挑一个目录',
                },
                browsing === true ? '选择中…' : '📂 浏览…',
              ),
            ),


            err !== ''
              ? React.createElement('div', { style: { fontSize: 11, color: C.danger || C.warn, marginBottom: 8 } }, err)
              : null,

            // 系统「选择文件夹」窗口允许直接输入新名字后确定，返回的路径可能还没落盘。
            // 这时不报错，问一句要不要就地建出来（连骨架一起）。
            list !== null && list.missing === true
              ? React.createElement(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8, padding: '8px 10px', border: '1px solid ' + C.ok + '55', background: 'rgba(52,199,89,0.08)', borderRadius: 8 } },
                  React.createElement('span', { style: { fontSize: 11.5, lineHeight: 1.7 } }, '「' + String(list.name) + '」还不存在，是要新建这个作品文件夹吗？'),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement(
                    'button',
                    {
                      onClick: () => void createMissing(),
                      disabled: makingBusy === true,
                      style: { ...btn('primary'), padding: '3px 12px', fontSize: 11 },
                    },
                    makingBusy === true ? '建…' : '建好它',
                  ),
                )
              : null,

            loading
              ? React.createElement('div', { style: { fontSize: 11, color: C.sub, padding: 12 } }, '读取中…')
              : list === null
                ? null
                : list.items.length === 0
                  ? React.createElement('div', { style: { fontSize: 11, color: C.sub, padding: '6px 0' } }, '这层没有子文件夹')
                  : React.createElement(
                      'div',
                      null,
                      ...list.items.map((it) =>
                        React.createElement(
                          'div',
                          { key: 'd-' + String(it.path), style: rowStyle },
                          React.createElement('span', { style: { fontSize: 13 } }, '📁'),
                          React.createElement(
                            'div',
                            {
                              onClick: () => void load(String(it.path)),
                              style: { flex: 1, minWidth: 0, cursor: 'pointer' },
                            },
                            React.createElement(
                              'div',
                              { style: { fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 } },
                              React.createElement('span', null, String(it.name)),
                              it.kindLabel === '' ? null : React.createElement(Chip, { tone: it.kind === wanted ? C.ok : C.sub }, String(it.kindLabel)),
                            ),
                          ),
                          React.createElement('button', { onClick: () => void load(String(it.path)), style: { ...btn(), padding: '1px 8px', fontSize: 10.5 } }, '进入'),
                          React.createElement(
                            'button',
                            {
                              onClick: () => {
                                setPicked(String(it.path))
                                void pickDir(String(it.path), it.kind === 'project')
                              },
                              style: { ...btn(), padding: '1px 8px', fontSize: 10.5, color: C.accent, borderColor: C.accent + '55' },
                            },
                            '选它',
                          ),
                        ),
                      ),
                    ),
          ),
          // 底部
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + C.border } },
            React.createElement('div', { style: { flex: 1, fontSize: 10.5, color: C.sub, wordBreak: 'break-all' } }, picked === '' ? '还没选' : picked),
            list !== null && list.path !== undefined
              ? React.createElement(
                  'button',
                  {
                    onClick: () => {
                      void pickDir(String(list.path), list.kind === 'project')
                    },
                    style: { ...btn('primary') },
                  },
                  list.kind === 'project' ? '用当前目录' : '用这个目录（自动补好骨架）',
                )
              : null,
          ),
        ),
      )
    }

    function SettingsPage({ state, onRefresh, toast }) {
      const cfg = state !== null && state.config !== undefined ? state.config : {}
      const [candidateDir, setCandidateDir] = useState(String(cfg.candidateDir || ''))
      const [projectDir, setProjectDir] = useState(String(cfg.projectDir || ''))
      const [busy, setBusy] = useState(false)
      // 目录选择器：null = 关着，'candidates' / 'project' = 正在选哪一项
      const [picker, setPicker] = useState(null)
      const [fontSize, setFontSize] = useState(Number(cfg.readFontSize === undefined ? 13.5 : cfg.readFontSize))
      const [uiScale, setUiScale] = useState(Number(cfg.uiScale === undefined ? 1 : cfg.uiScale))
      const [theme, setTheme] = useState(normalizeThemePref(cfg.theme))
      const [brightness, setBrightness] = useState(normalizeThemeBrightness(cfg.themeBrightness))
      const brightnessTimerRef = useRef(null)
      const activeTheme = useTheme()

      useEffect(() => {
        setCandidateDir(String(cfg.candidateDir || ''))
        setProjectDir(String(cfg.projectDir || ''))
        setFontSize(Number(cfg.readFontSize === undefined ? 13.5 : cfg.readFontSize))
        setUiScale(Number(cfg.uiScale === undefined ? 1 : cfg.uiScale))
        setTheme(normalizeThemePref(cfg.theme))
        setBrightness(normalizeThemeBrightness(cfg.themeBrightness))
      }, [cfg.candidateDir, cfg.projectDir, cfg.readFontSize, cfg.uiScale, cfg.theme, cfg.themeBrightness])

      useEffect(() => () => {
        if (brightnessTimerRef.current !== null) clearTimeout(brightnessTimerRef.current)
      }, [])

      const previewBrightness = (v) => {
        const next = normalizeThemeBrightness(v)
        setBrightness(next)
        setThemeBrightness(next)
        if (brightnessTimerRef.current !== null) clearTimeout(brightnessTimerRef.current)
        brightnessTimerRef.current = setTimeout(() => {
          brightnessTimerRef.current = null
          void (async () => {
            try {
              await rpc('config.save', { themeBrightness: next })
              toast('界面亮度已设为 ' + String(Math.round(next * 100)) + '%')
              onRefresh()
            } catch (e) {
              toast(configSaveTip(e, '亮度已切换'))
            }
          })()
        }, 450)
      }

      const save = async () => {
        setBusy(true)
        try {
          await rpc('config.save', { candidateDir, projectDir })
          toast('配置已保存')
          onRefresh()
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      return React.createElement(
        'div',
        { style: { maxWidth: 640, height: '100%', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 4, paddingBottom: 18, boxSizing: 'border-box' } },
        picker === null
          ? null
          : React.createElement(DirPicker, {
              kind: picker,
              initial: picker === 'candidates' ? candidateDir : projectDir,
              onPick: (v) => {
                if (picker === 'candidates') setCandidateDir(v)
                else setProjectDir(v)
              },
              onClose: () => setPicker(null),
              toast,
            }),
        React.createElement(
          'div',
          { style: { ...cardStyle, padding: 14 } },
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, marginBottom: 4 } }, '候选目录'),
          React.createElement('div', { style: { fontSize: 11, color: C.sub, marginBottom: 7, lineHeight: 1.7 } }, '抽卡时候选稿落在哪儿。形如：…\\作品\\.dsh-novel-studio\\候选稿\\第12章'),
          React.createElement(
            'div',
            { style: { display: 'flex', gap: 8 } },
            React.createElement('input', { value: candidateDir, onChange: (e) => setCandidateDir(e.target.value), style: { ...inputStyle, flex: 1, minWidth: 0 } }),
            React.createElement('button', { onClick: () => setPicker('candidates'), style: { ...btn(), whiteSpace: 'nowrap' } }, '📂 浏览'),
          ),
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, margin: '14px 0 4px' } }, '作品根（可选）'),
          React.createElement('div', { style: { fontSize: 11, color: C.sub, marginBottom: 7, lineHeight: 1.7 } }, '留空则从候选目录自动向上探测。填了就以它为准。'),
          React.createElement(
            'div',
            { style: { display: 'flex', gap: 8 } },
            React.createElement('input', { value: projectDir, onChange: (e) => setProjectDir(e.target.value), style: { ...inputStyle, flex: 1, minWidth: 0 } }),
            React.createElement('button', { onClick: () => setPicker('project'), style: { ...btn(), whiteSpace: 'nowrap' } }, '📂 浏览'),
            projectDir !== ''
              ? React.createElement('button', { onClick: () => setProjectDir(''), style: { ...btn(), whiteSpace: 'nowrap' } }, '清空')
              : null,
          ),
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, margin: '16px 0 4px' } }, '阅读字号'),
          React.createElement('div', { style: { fontSize: 11, color: C.sub, marginBottom: 7, lineHeight: 1.7 } }, '候选稿段落和正文编辑区的字大小。觉得字小就调大。'),
          React.createElement(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            ...[
              { v: 12, label: '小' },
              { v: 13.5, label: '标准' },
              { v: 15, label: '大' },
              { v: 17, label: '特大' },
              { v: 19, label: '巨大' },
            ].map((o) =>
              React.createElement(
                'button',
                {
                  key: 'fs' + String(o.v),
                  onClick: () => {
                    setFontSize(o.v)
                    void (async () => {
                      try {
                        await rpc('config.save', { readFontSize: o.v })
                        toast('阅读字号已设为' + o.label)
                        onRefresh()
                      } catch (e) {
                        toast(String(e.message || e))
                      }
                    })()
                  },
                  style: {
                    ...btn(),
                    padding: '4px 12px',
                    fontSize: 12,
                    background: Math.abs(fontSize - o.v) < 0.1 ? C.accent : 'transparent',
                    color: Math.abs(fontSize - o.v) < 0.1 ? '#fff' : C.text,
                    borderColor: Math.abs(fontSize - o.v) < 0.1 ? C.accent : C.border,
                  },
                },
                o.label,
              ),
            ),
          ),
          React.createElement(
            'div',
            { style: { fontSize: 11, color: C.sub, marginTop: 6 } },
            '预览：' + '这一段的字会按 ' + String(fontSize) + 'px 显示。',
          ),
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, margin: '16px 0 4px' } }, '界面缩放'),
          React.createElement('div', { style: { fontSize: 11, color: C.sub, marginBottom: 7, lineHeight: 1.7 } }, '整体缩放导航、说明文字；窗口小时选 80% / 90% 更省地方。改完立即生效，不用重启。'),
          React.createElement(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            ...[
              { v: 0.8, label: '80%' },
              { v: 0.9, label: '90%' },
              { v: 1, label: '标准' },
              { v: 1.1, label: '110%' },
              { v: 1.2, label: '120%' },
              { v: 1.35, label: '135%' },
            ].map((o) =>
              React.createElement(
                'button',
                {
                  key: 'us' + String(o.v),
                  onClick: () => {
                    void (async () => {
                      try {
                        await rpc('config.save', { uiScale: o.v })
                        toast('界面缩放已设为 ' + o.label)
                        onRefresh()
                      } catch (e) {
                        toast(String(e.message || e))
                      }
                    })()
                  },
                  style: {
                    ...btn(),
                    padding: '4px 12px',
                    fontSize: 12,
                    background: Math.abs(uiScale - o.v) < 0.01 ? C.accent : 'transparent',
                    color: Math.abs(uiScale - o.v) < 0.01 ? '#fff' : C.text,
                    borderColor: Math.abs(uiScale - o.v) < 0.01 ? C.accent : C.border,
                  },
                },
                o.label,
              ),
            ),
          ),
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, margin: '16px 0 4px' } }, '界面颜色'),
          React.createElement(
            'div',
            { style: { fontSize: 11, color: C.sub, marginBottom: 7, lineHeight: 1.7 } },
            '浅色、深色，或跟随系统。当前模式：' +
              (theme === 'system'
                ? '跟随系统（系统当前' + (activeTheme.effective === 'dark' ? '深色' : '浅色') + '）'
                : theme === 'light'
                  ? '浅色'
                  : '深色') +
              '；实际显示：' +
              (activeTheme.effective === 'dark' ? '深色' : '浅色') +
              '。改完立即生效，不用重启。',
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            ...THEME_OPTIONS.map((o) =>
              React.createElement(
                'button',
                {
                  key: 'theme' + o.v,
                  onClick: () => {
                    setTheme(o.v)
                    setThemePref(o.v)
                    void (async () => {
                      try {
                        await rpc('config.save', { theme: o.v })
                        toast('界面颜色已设为 ' + o.label)
                        onRefresh()
                      } catch (e) {
                        toast(configSaveTip(e, '界面已切换'))
                      }
                    })()
                  },
                  style: {
                    ...btn(),
                    padding: '4px 12px',
                    fontSize: 12,
                    background: theme === o.v ? C.accent : 'transparent',
                    color: theme === o.v ? '#fff' : C.text,
                    borderColor: theme === o.v ? C.accent : C.border,
                  },
                },
                o.icon + ' ' + o.label,
              ),
            ),
          ),
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 600, margin: '16px 0 4px' } }, '亮度'),
          React.createElement('div', { style: { fontSize: 11, color: C.sub, marginBottom: 7, lineHeight: 1.7 } }, '整体明暗，越低越柔和（背景和文字一起变暗）。拖动时立即预览，松开自动保存。'),
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            React.createElement('span', { style: { fontSize: 11, color: C.sub, flexShrink: 0 } }, '柔和'),
            React.createElement('input', {
              type: 'range',
              min: 60,
              max: 110,
              step: 1,
              value: Math.round(brightness * 100),
              onChange: (e) => previewBrightness(Number(e.target.value) / 100),
              style: { flex: 1, minWidth: 0, accentColor: C.accent, cursor: 'pointer' },
            }),
            React.createElement('span', { style: { fontSize: 11, color: C.sub, flexShrink: 0 } }, '明亮'),
            React.createElement('span', { style: { fontSize: 12, color: C.text, width: 42, textAlign: 'right', flexShrink: 0 } }, String(Math.round(brightness * 100)) + '%'),
          ),
          React.createElement('button', { onClick: () => void save(), disabled: busy, style: { ...btn('primary'), marginTop: 14 } }, busy ? '保存中…' : '保存配置'),
        ),
        state !== null && state.project !== null
          ? React.createElement(
              'div',
              { style: { ...cardStyle, padding: 14, marginTop: 12, fontSize: 11.5, color: C.sub, lineHeight: 1.9, wordBreak: 'break-all' } },
              '当前作品：' + String(state.project.name),
              React.createElement('br'),
              '作品根：' + String(state.project.dir),
              React.createElement('br'),
              '识别方式：' + (state.project.source === 'setting' ? '设置里手填' : '自动探测'),
            )
          : null,
      )
    }

    // ══════════════════════════════════════════════════════════
    // 总览 / 书架
    // ══════════════════════════════════════════════════════════
    function OverviewPage({ state, onRefresh, toast, onGoto, onPickBook }) {
      const h = React.createElement
      const [shelf, setShelf] = useState(null)
      const [loading, setLoading] = useState(true)
      const [busyDir, setBusyDir] = useState('')
      const [notice, setNotice] = useState('')

      const notify = useCallback(
        (msg) => {
          setNotice(String(msg))
          toast(String(msg))
        },
        [toast],
      )

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('overview.shelf', {})
          setShelf(d)
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [notify])

      useEffect(() => {
        void load()
      }, [load])

      // 顶部换书 / 本页切换作品后，当前作品目录变了就重读书架
      const curDir = state !== null && state.project !== null ? String(state.project.dir) : ''
      const prevDir = useRef(curDir)
      useEffect(() => {
        if (prevDir.current === curDir) return
        prevDir.current = curDir
        void load()
      }, [curDir, load])

      // 顶部「刷新」会派发这个事件
      useEffect(() => {
        const fn = () => {
          void load()
        }
        window.addEventListener('novel-studio:refresh', fn)
        return () => window.removeEventListener('novel-studio:refresh', fn)
      }, [load])

      const enterBook = async (b, page) => {
        if (busyDir !== '') return
        setBusyDir(b.dir)
        try {
          if (curDir !== String(b.dir)) {
            const r = await rpc('book.switch', { projectDir: b.dir })
            if (typeof onRefresh === 'function') await onRefresh()
            toast('已切到「' + String(r.name) + '」，下一章候选目录：第' + String(r.nextChapter) + '章')
          }
          if (page !== undefined && page !== null && typeof onGoto === 'function') onGoto(page)
          else if (typeof onGoto === 'function') onGoto((b.nextStep && b.nextStep.page) || 'chapters')
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusyDir('')
        }
      }

      const noticeBar =
        notice === ''
          ? null
          : h(
              'div',
              { style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 10px', marginBottom: 8, borderRadius: 8, border: '1px solid ' + C.border, background: 'rgba(10,132,255,0.06)', fontSize: 11.5, color: C.text, lineHeight: 1.7, flexShrink: 0 } },
              h('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word' } }, notice),
              h('button', { onClick: () => setNotice(''), style: { ...btn('ghost'), padding: '0 4px', fontSize: 11, flexShrink: 0 } }, '×'),
            )

      const header = h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8, flexShrink: 0 } },
        h('div', { style: { fontSize: 14, fontWeight: 700 } }, '🏠 总览'),
        h('div', { style: { fontSize: 11.5, color: C.sub } }, '书架 · 真实进度 · 下一步 · 双击书卡直接切换'),
        h('div', { style: { flex: 1 } }),
        h(
          'button',
          {
            onClick: () => {
              if (typeof onPickBook === 'function') onPickBook()
            },
            style: btn(),
            title: '选择另一个作品目录作为当前书',
          },
          '📂 选择 / 添加作品',
        ),
        h('button', { onClick: () => void load(), disabled: loading, style: btn() }, loading ? '读取中…' : '↻ 刷新'),
      )

      const books = shelf !== null && Array.isArray(shelf.books) ? shelf.books : []
      const totals = shelf !== null && shelf.totals !== undefined ? shelf.totals : null
      const current = books.find((b) => b.isCurrent) || null

      let bodyNode = null
      if (shelf === null) {
        bodyNode = h(Empty, null, loading ? '正在整理书架…' : '还没有读到书架')
      } else if (books.length === 0) {
        bodyNode = h(
          'div',
          { style: { ...cardStyle, padding: 18, marginTop: 8, fontSize: 12.5, color: C.sub, lineHeight: 1.9 } },
          h('div', { style: { fontSize: 13.5, fontWeight: 700, color: C.text, marginBottom: 6 } }, '书架里还没认出作品'),
          h('div', null, shelf.hint || '当前作品所在的上一层目录里，没有找到其他作品；也可以直接选择作品目录。'),
          h(
            'button',
            {
              onClick: () => {
                if (typeof onPickBook === 'function') onPickBook()
              },
              style: { ...btn('primary'), marginTop: 8 },
            },
            '📂 选择作品目录',
          ),
        )
      } else {
        const summary = h(
          'div',
          { style: { ...cardStyle, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8, flexShrink: 0 } },
          h('span', { style: { fontWeight: 700, fontSize: 12.5 } }, '📚 ' + String(books.length) + ' 本书'),
          h(Chip, null, String(totals.chapters) + ' 章'),
          h(Chip, null, fmtChars(totals.chars)),
          totals.pendingCandidates > 0 ? h(Chip, { tone: C.warn }, '待审改稿 ' + String(totals.pendingCandidates)) : null,
          totals.missingSummaries > 0 ? h(Chip, null, '缺总结 ' + String(totals.missingSummaries)) : null,
          totals.finalChapters > 0 ? h(Chip, { tone: C.ok }, '已定稿 ' + String(totals.finalChapters) + ' 章') : null,
          totals.staleFinalChapters > 0 ? h(Chip, { tone: C.warn }, '需重新定稿 ' + String(totals.staleFinalChapters) + ' 章') : null,
          h('div', { style: { flex: 1 } }),
          h(
            'span',
            { style: { fontSize: 10.5, color: C.sub, maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: shelf.shelfRoot },
            '书架：' + String(shelf.shelfRoot),
          ),
        )

        const heroBadges = []
        if (current.summaries.missing > 0) heroBadges.push(h(Chip, { key: 'm', tone: C.warn }, '缺总结 ' + String(current.summaries.missing)))
        if (current.revision.pendingCandidates > 0) heroBadges.push(h(Chip, { key: 'p', tone: C.warn }, '待审改稿 ' + String(current.revision.pendingCandidates)))
        if (current.revision.finalChapters > 0) heroBadges.push(h(Chip, { key: 'f', tone: C.ok }, '已定稿 ' + String(current.revision.finalChapters) + ' 章'))
        if (current.revision.staleFinalChapters > 0) heroBadges.push(h(Chip, { key: 's', tone: C.warn }, '需重新定稿 ' + String(current.revision.staleFinalChapters) + ' 章'))
        const quickLinks = [
          ['chapters', '📖 章节'],
          ['drafts', '✍️ 候选稿'],
          ['revision', '📝 修稿'],
          ['plot', '📈 情节'],
          ['files', '📁 设定'],
          ['relations', '🕸️ 关系网'],
        ]
        const hero =
          current === null
            ? null
            : h(
                'div',
                { style: { ...cardStyle, padding: 12, marginBottom: 8, flexShrink: 0, borderColor: C.accent + '55', background: 'rgba(10,132,255,0.04)' } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 11, color: C.sub } }, '正在写'),
                  h('span', { style: { fontSize: 15, fontWeight: 700 } }, current.name),
                  h(Chip, { tone: C.accent }, '当前'),
                  h('div', { style: { flex: 1 } }),
                  h(
                    'button',
                    {
                      onClick: () => void enterBook(current, current.nextStep.page),
                      disabled: busyDir !== '',
                      style: btn('primary'),
                      title: current.nextStep.label,
                    },
                    '▶ 下一步：' + String(current.nextStep.label),
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 8, fontSize: 11.5, color: C.sub } },
                  h(
                    'span',
                    null,
                    String(current.chapters) + ' 章 · ' + fmtChars(current.chars) +
                      (current.lastModified ? ' · 最近写入 ' + fmtTime(current.lastModified) : ''),
                  ),
                  ...heroBadges,
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 } },
                  ...quickLinks.map(([pid, label]) =>
                    h(
                      'button',
                      {
                        key: pid,
                        onClick: () => {
                          if (typeof onGoto === 'function') onGoto(pid)
                        },
                        style: { ...btn(), padding: '3px 9px', fontSize: 11.5 },
                      },
                      label,
                    ),
                  ),
                ),
              )

        const grid = h(
          'div',
          { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 10, alignContent: 'start', paddingRight: 4 } },
          ...books.map((b) => {
            const badges = []
            if (b.summaries.missing > 0) badges.push(h(Chip, { key: 'm', tone: C.warn }, '缺总结 ' + String(b.summaries.missing)))
            if (b.revision.pendingCandidates > 0) badges.push(h(Chip, { key: 'p', tone: C.warn }, '待审改稿 ' + String(b.revision.pendingCandidates)))
            if (b.revision.finalChapters > 0) badges.push(h(Chip, { key: 'f', tone: C.ok }, '定稿 ' + String(b.revision.finalChapters) + ' 章'))
            if (b.revision.staleFinalChapters > 0) badges.push(h(Chip, { key: 's', tone: C.warn }, '需重新定稿 ' + String(b.revision.staleFinalChapters) + ' 章'))
            if (badges.length === 0) {
              badges.push(
                h(
                  'span',
                  { key: 'ok', style: { fontSize: 10.5, color: C.sub } },
                  b.chapters === 0 ? '还没有正文' : '✓ 没有待补事项',
                ),
              )
            }
            return h(
              'div',
              {
                key: b.dir,
                'data-shelf-book': b.dir,
                title: '双击卡片：切换到这本书并进入它的下一步',
                onDoubleClick: (e) => {
                  if (busyDir !== '') return
                  if (e.target !== null && e.target !== undefined && typeof e.target.closest === 'function' && e.target.closest('button') !== null) return
                  void enterBook(b)
                },
                style: { ...cardStyle, padding: 10, display: 'flex', flexDirection: 'column', gap: 6, borderColor: b.isCurrent ? C.accent + '88' : C.border, cursor: 'pointer', userSelect: 'none' },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 13, fontWeight: 700, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: b.name }, b.name),
                b.isCurrent ? h(Chip, { tone: C.accent }, '当前') : null,
              ),
              h(
                'div',
                { style: { fontSize: 11, color: C.sub, lineHeight: 1.6 } },
                (b.chapters === 0 ? '还没有正文' : String(b.chapters) + ' 章 · ' + fmtChars(b.chars)) +
                  (b.lastModified ? ' · 最近写入 ' + fmtTime(b.lastModified) : ''),
              ),
              h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', minHeight: 18, alignItems: 'center' } }, ...badges),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 'auto' } },
                h(
                  'button',
                  {
                    onClick: () => void enterBook(b, b.nextStep.page),
                    disabled: busyDir !== '',
                    style: { ...btn('primary'), padding: '4px 10px', fontSize: 11.5 },
                    title: b.nextStep.label,
                  },
                  busyDir === b.dir ? '切换中…' : '进入 · ' + String(b.nextStep.label),
                ),
                h(
                  'button',
                  {
                    onClick: () => {
                      if (b.isCurrent) {
                        if (typeof onGoto === 'function') onGoto('revision')
                      } else {
                        void enterBook(b, 'revision')
                      }
                    },
                    disabled: busyDir !== '',
                    style: { ...btn(), padding: '3px 8px', fontSize: 11 },
                  },
                  '📝 修稿',
                ),
                b.isCurrent
                  ? null
                  : h(
                      'button',
                      {
                        onClick: () => void enterBook(b, 'chapters'),
                        disabled: busyDir !== '',
                        style: { ...btn(), padding: '3px 8px', fontSize: 11 },
                      },
                      '📖 章节',
                    ),
              ),
            )
          }),
        )
        bodyNode = h(
          'div',
          { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } },
          summary,
          hero,
          h('div', { style: { fontSize: 12, fontWeight: 700, margin: '2px 2px 6px', flexShrink: 0 } }, '书架 · 全部作品（' + String(books.length) + '）'),
          grid,
        )
      }

      return h('div', { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } }, header, noticeBar, bodyNode)
    }

    // ══════════════════════════════════════════════════════════
    // 审稿 · 逻辑审核 + 责编审读（只出报告与建议，不改正文）
    // ══════════════════════════════════════════════════════════
    /** 从审稿页「带去修稿」的交接：不自动调用模型，只预填修稿要求 */
    const revisionHandoff = { chapter: 0, instruction: '' }
    const REVIEW_SEV = {
      high: { label: '严重', color: C.danger },
      medium: { label: '中等', color: C.warn },
      low: { label: '轻微', color: C.sub },
    }
    const REVIEW_CONF = { high: '较确定', medium: '有一定依据', low: '推测 / 证据不足' }

    function ReviewPage({ state, onRefresh, toast, onGoto }) {
      const h = React.createElement
      const chapters = state !== null && state.chapters !== undefined ? state.chapters || [] : []
      const bookKey = state !== null && state.project !== null ? String(state.project.dir) : ''
      const [q, setQ] = useState('')
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState('')
      const [fbDraft, setFbDraft] = useState({})
      const [fbBusy, setFbBusy] = useState('')
      const [showJudged, setShowJudged] = useState({})

      const notify = useCallback(
        (msg) => {
          setNotice(String(msg))
          toast(String(msg))
        },
        [toast],
      )

      // 换书：清空当前章报告
      const bookSeenRef = useRef(bookKey)
      useEffect(() => {
        if (bookSeenRef.current === bookKey) return
        bookSeenRef.current = bookKey
        setData(null)
        setNotice('')
      }, [bookKey])

      const openChapter = async (ch) => {
        if (busy !== '') return
        setBusy('load')
        setNotice('')
        setFbDraft({})
        setFbBusy('')
        setShowJudged({})
        try {
          const d = await rpc('review.list', { chapter: ch })
          setData(d)
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const closeChapter = () => {
        if (busy !== '') return
        setData(null)
        setNotice('')
        setFbDraft({})
        setFbBusy('')
        setShowJudged({})
      }

      const runRole = async (role) => {
        if (data === null || busy !== '') return
        const meta = (data.roles || []).find((r) => r.id === role) || { label: role }
        setBusy(role)
        setNotice('⏳ ' + String(meta.label) + ' 进行中，可能要 1–3 分钟；只出报告，不改正文。生成期间请不要切页。')
        try {
          const d = await rpc('review.run', { chapter: data.chapter, role })
          setData(d)
          setNotice('')
          toast(String(meta.label) + ' 报告已生成：' + String((d.report && d.report.issues ? d.report.issues.length : 0)) + ' 条问题')
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const sendToRevision = (issue, roleLabel) => {
        if (data === null) return
        const ask = issue.suggestion || issue.why || issue.title || ''
        revisionHandoff.chapter = data.chapter
        revisionHandoff.instruction = (
          '按' + String(roleLabel) + '的建议修改：' + String(issue.title || '') + '。' +
          String(ask) +
          (issue.quote ? '（针对原文：“' + String(issue.quote) + '”）' : '')
        ).slice(0, 1900)
        if (typeof onGoto === 'function') onGoto('revision')
      }

      /** 记录作者对某条审稿意见的反馈；写进跨书误判库，之后所有书的审稿都会带入提示词。 */
      const saveIssueFeedback = async (report, roleMeta, issue, key, clear) => {
        if (data === null || fbBusy !== '') return
        const saved = issue.feedback !== null && issue.feedback !== undefined ? issue.feedback : null
        const draft = fbDraft[key] || { verdict: saved !== null ? String(saved.verdict || '') : '', reason: saved !== null ? String(saved.reason || '') : '' }
        const verdict = clear === true ? '' : String(draft.verdict || '')
        const reason = clear === true ? '' : String(draft.reason || '').trim()
        if (verdict !== '' && verdict !== 'correct' && verdict !== 'wrong') {
          notify('先选「判断正确」或「判断有误（误报）」')
          return
        }
        if (reason.length > 600) {
          notify('原因太长了（最多 600 字），请精简一下')
          return
        }
        setFbBusy(key)
        try {
          const d = await rpc('review.feedback', {
            chapter: data.chapter,
            role: roleMeta.id,
            reportId: report.id,
            issueId: issue.id,
            verdict,
            reason,
          })
          setData(d)
          setFbDraft((prev) => {
            const next = { ...prev }
            delete next[key]
            return next
          })
          toast(
            verdict === ''
              ? '已清除这条审稿反馈'
              : '已记录审稿反馈：' + (verdict === 'wrong' ? '判断有误（误报，已收进误判库）' : '判断正确') + '。之后所有书的审稿都会参考这条纠错',
          )
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setFbBusy('')
        }
      }

      const noticeBar =
        notice === ''
          ? null
          : h(
              'div',
              { style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 10px', marginBottom: 8, borderRadius: 8, border: '1px solid ' + C.border, background: 'rgba(10,132,255,0.06)', fontSize: 11.5, color: C.text, lineHeight: 1.7, flexShrink: 0 } },
              h('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word' } }, notice),
              h('button', { onClick: () => setNotice(''), style: { ...btn('ghost'), padding: '0 4px', fontSize: 11, flexShrink: 0 } }, '×'),
            )

      // ── 章节列表 ──
      if (data === null) {
        const kw = q.trim()
        const lower = kw.toLowerCase()
        const filtered =
          kw === ''
            ? chapters
            : chapters.filter((c) => ('第' + String(c.chapter) + '章 ' + String(c.title || '')).toLowerCase().includes(lower))
        return h(
          'div',
          { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, marginBottom: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 14, fontWeight: 700 } }, '🔎 审稿 · 逻辑审核 + 责编审读'),
            h('div', { style: { fontSize: 11.5, color: C.sub } }, '选一章开始：只出带原文证据的报告与建议，不会改正文'),
            h('div', { style: { flex: 1 } }),
            h('input', { value: q, onChange: (e) => setQ(e.target.value), placeholder: '搜章号或标题…', style: { ...inputStyle, width: 190 } }),
          ),
          noticeBar,
          chapters.length === 0
            ? h(Empty, null, '还没有正文。先去「候选稿」开新章，或到「章节」页看看。')
            : filtered.length === 0
              ? h(Empty, null, '没有匹配「' + kw + '」的章节')
              : h(
                  'div',
                  { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 4 } },
                  ...filtered.map((c) =>
                    h(
                      'button',
                      {
                        key: 'revch' + String(c.chapter),
                        onClick: () => void openChapter(c.chapter),
                        disabled: busy !== '',
                        style: { ...cardStyle, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', textAlign: 'left', color: C.text, background: C.card, opacity: busy === 'load' ? 0.6 : 1 },
                      },
                      h('span', { style: { fontWeight: 700, fontSize: 13, minWidth: 55 } }, '第' + String(c.chapter) + '章'),
                      h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 } }, String(c.title || '（无标题）')),
                      h('span', { style: { fontSize: 11, color: C.sub, flexShrink: 0 } }, fmtChars(c.chars)),
                    ),
                  ),
                ),
        )
      }

      // ── 单章审稿 ──
      const roles =
        Array.isArray(data.roles) && data.roles.length > 0
          ? data.roles
          : [
              { id: 'logic', label: '逻辑审核', icon: '🧩', short: '设定冲突、时间线、人物行为、因果漏洞' },
              { id: 'editor', label: '责编审读', icon: '📝', short: '文风、对白、节奏、阅读体验、重复' },
            ]
      const reports = Array.isArray(data.reports) ? data.reports : []
      const latest = {}
      for (const r of reports) if (latest[r.role] === undefined) latest[r.role] = r

      const renderIssue = (it, roleMeta, report) => {
        const sev = REVIEW_SEV[it.severity] || REVIEW_SEV.medium
        const conf = REVIEW_CONF[it.confidence] || REVIEW_CONF.medium
        const copyBody =
          '【' + roleMeta.label + '】' + String(it.title || '') + '\n原文证据：' + String(it.quote || '（无）') +
          '\n依据：' + String(it.why || '') + '\n建议：' + String(it.suggestion || '')
        const fbKey = String(report.id) + ':' + roleMeta.id + ':' + String(it.id)
        const savedFb =
          it.feedback !== null && it.feedback !== undefined && typeof it.feedback === 'object' && (it.feedback.verdict === 'correct' || it.feedback.verdict === 'wrong')
            ? it.feedback
            : null
        const draft = fbDraft[fbKey] || { verdict: savedFb === null ? '' : String(savedFb.verdict), reason: savedFb === null ? '' : String(savedFb.reason || '') }
        const feedbackEditing = draft.verdict === 'correct' || draft.verdict === 'wrong'
        const fbSaving = fbBusy === fbKey
        const setFeedbackDraft = (patch) => setFbDraft((prev) => ({ ...prev, [fbKey]: { ...draft, ...patch } }))
        const verdictBtn = (value, label, color) =>
          h(
            'button',
            {
              'data-feedback-verdict': value,
              'aria-pressed': draft.verdict === value,
              onClick: () => setFeedbackDraft({ verdict: value }),
              disabled: fbSaving,
              style: {
                ...btn(),
                padding: '2px 8px',
                fontSize: 10.5,
                background: draft.verdict === value ? (value === 'correct' ? 'rgba(52,199,89,0.16)' : 'rgba(255,59,48,0.10)') : 'transparent',
                borderColor: draft.verdict === value ? color : C.border,
                color: draft.verdict === value ? color : C.text,
                fontWeight: draft.verdict === value ? 700 : 500,
              },
            },
            label,
          )
        const feedbackChildren = [
          h(
            'div',
            { key: 'fbrow', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 10.5, color: C.sub, fontWeight: 600 } }, '这条审稿准不准？'),
            verdictBtn('correct', '✅ 判断正确', '#1f8a4c'),
            verdictBtn('wrong', '❌ 判断有误（误报）', C.danger),
            savedFb !== null
              ? h(
                  'span',
                  { 'data-feedback-saved': '1', style: { fontSize: 10.5, color: C.sub } },
                  '已记录：' + (savedFb.verdict === 'wrong' ? '误报' : '判断正确') + (savedFb.reason ? ' · ' + savedFb.reason : ''),
                )
              : null,
          ),
        ]
        if (feedbackEditing) {
          feedbackChildren.push(
            h('textarea', {
              key: 'fbreason',
              'data-feedback-reason': '1',
              value: draft.reason,
              maxLength: 600,
              rows: 2,
              onChange: (e) => setFeedbackDraft({ reason: e.target.value }),
              placeholder: '补充原因（可选）：比如“前文交代过，这里不是矛盾”“只是传闻，不代表私下不能和解”“这条判断是对的，原因是……”。保存后，下次同类审稿会参考。',
              style: { ...areaStyle, fontSize: 11.5, lineHeight: 1.65, padding: '5px 8px', resize: 'vertical', minHeight: 44 },
            }),
            h(
              'div',
              { key: 'fbacts', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              h(
                'button',
                {
                  'data-feedback-save': '1',
                  onClick: () => void saveIssueFeedback(report, roleMeta, it, fbKey, false),
                  disabled: fbSaving,
                  style: { ...btn('primary'), padding: '2px 9px', fontSize: 10.5 },
                },
                fbSaving ? '保存中…' : '保存反馈',
              ),
              savedFb !== null
                ? h(
                    'button',
                    {
                      'data-feedback-clear': '1',
                      onClick: () => void saveIssueFeedback(report, roleMeta, it, fbKey, true),
                      disabled: fbSaving,
                      style: { ...btn(), padding: '2px 8px', fontSize: 10.5 },
                    },
                    '清除反馈',
                  )
                : null,
              h('span', { style: { fontSize: 10.5, color: C.sub } }, '保存后会让 AI 知道这条判断对不对；之后所有书的审稿都会减少同类误报'),
            ),
          )
        } else {
          feedbackChildren.push(h('div', { key: 'fbhint', style: { fontSize: 10.5, color: C.sub } }, '选一项并写原因；保存后，误报会进入跨书「🚫 误判库」，之后所有书的审稿都会参考这条纠错。'))
        }
        return h(
          'div',
          {
            key: roleMeta.id + '-' + String(report.id) + '-' + String(it.id),
            'data-review-issue': String(it.id),
            'data-review-role': roleMeta.id,
            style: { border: '1px solid ' + C.border, borderLeft: '3px solid ' + sev.color, borderRadius: 8, padding: '7px 10px', marginBottom: 6, background: C.bg },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 10.5, color: '#fff', background: sev.color, borderRadius: 99, padding: '0 6px', fontWeight: 700 } }, sev.label),
            h(Chip, { tone: C.accent }, String(it.category || '其他')),
            h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, String(it.title || '')),
            h('span', { style: { fontSize: 10.5, color: C.sub } }, '把握：' + conf),
            h('div', { style: { flex: 1 } }),
            h(
              'button',
              {
                onClick: () => {
                  void (async () => {
                    try {
                      await copyText(copyBody)
                      toast('已复制这条审稿建议')
                    } catch (e) {
                      notify(String(e.message || e))
                    }
                  })()
                },
                style: { ...btn(), padding: '2px 7px', fontSize: 10.5 },
              },
              '📋 复制',
            ),
            h(
              'button',
              {
                'data-memory-add': 'review',
                onClick: () => {
                  void (async () => {
                    const book = state !== null && state.project !== null ? String(state.project.name || '') : ''
                    try {
                      const d = await rpc('memory.add', {
                        title: '审稿问题 · ' + String(it.title || ''),
                        content:
                          '【' + roleMeta.label + '】' + sev.label + ' / ' + String(it.category || '其他') +
                          '\n原文证据：' + (it.quote ? '“' + String(it.quote) + '”' : '（无）') +
                          '\n为什么是问题：' + String(it.why || '') +
                          '\n修改建议：' + String(it.suggestion || '') +
                          '\n把握：' + conf +
                          (it.quoteVerified === false ? '\n（注意：引文未在正文中逐字找到）' : ''),
                        source: roleMeta.id === 'logic' ? '审稿·逻辑审核' : '审稿·责编审读',
                        category: roleMeta.id === 'logic' ? '逻辑' : '文风',
                        book,
                      })
                      toast(d.skipped === true ? '总数据库里已有同一条' : '已收入总数据库：以后可在「🗄 总数据库」总结学习')
                    } catch (e) {
                      notify(String(e.message || e))
                    }
                  })()
                },
                style: { ...btn(), padding: '2px 7px', fontSize: 10.5 },
                title: '把这条审稿问题与建议收入跨书的总数据库，之后可集中总结学习',
              },
              '🗄 入库',
            ),
            h(
              'button',
              {
                onClick: () => sendToRevision(it, roleMeta.label),
                disabled: busy !== '',
                style: { ...btn('primary'), padding: '2px 8px', fontSize: 10.5 },
                title: '把这条建议作为修稿要求带到修稿页（只填要求，不自动调用模型）',
              },
              '🛠 带去修稿',
            ),
          ),
          it.quote
            ? h(
                'div',
                { style: { marginTop: 5, padding: '4px 8px', borderLeft: '2px solid ' + (it.quoteVerified === false ? C.warn : C.border), background: C.card, borderRadius: 4 } },
                h(
                  'div',
                  { style: { fontSize: 10.5, color: it.quoteVerified === false ? C.warn : C.sub } },
                  it.quoteVerified === false ? '⚠ 未在正文中逐字找到这段引文（可能被改写/省略）' : '原文证据',
                ),
                h('div', { style: { fontSize: 12, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, '“' + String(it.quote) + '”'),
              )
            : null,
          it.why ? h('div', { style: { fontSize: 12, lineHeight: 1.8, marginTop: 5, wordBreak: 'break-word' } }, h('b', null, '依据：'), String(it.why)) : null,
          it.suggestion ? h('div', { style: { fontSize: 12, lineHeight: 1.8, marginTop: 3, wordBreak: 'break-word' } }, h('b', null, '怎么改：'), String(it.suggestion)) : null,
          h(
            'div',
            { 'data-review-feedback': fbKey, style: { marginTop: 6, paddingTop: 6, borderTop: '1px dashed ' + C.border, display: 'flex', flexDirection: 'column', gap: 5 } },
            ...feedbackChildren,
          ),
        )
      }

      const panels = roles.map((roleMeta) => {
        const report = latest[roleMeta.id]
        const isBusy = busy === roleMeta.id
        const allIssues = report !== undefined && Array.isArray(report.issues) ? report.issues.filter((it) => it !== null && typeof it === 'object') : []
        const hasVerdict = (it) => it.feedback !== null && it.feedback !== undefined && typeof it.feedback === 'object' && (it.feedback.verdict === 'correct' || it.feedback.verdict === 'wrong')
        const judgedRows = allIssues.filter(hasVerdict)
        const activeIssues = allIssues.filter((it) => !hasVerdict(it))
        const wrongJudged = judgedRows.filter((it) => it.feedback.verdict === 'wrong').length
        const correctJudged = judgedRows.length - wrongJudged
        const judgedOpen = report !== undefined && showJudged[report.id] === true
        return h(
          'div',
          { key: roleMeta.id, 'data-review-panel': roleMeta.id, style: { ...cardStyle, padding: 12, marginBottom: 10 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 13.5, fontWeight: 700 } }, String(roleMeta.icon || '') + ' ' + String(roleMeta.label)),
            h('span', { style: { fontSize: 11, color: C.sub } }, String(roleMeta.short || '')),
            h('div', { style: { flex: 1 } }),
            h(
              'button',
              { onClick: () => void runRole(roleMeta.id), disabled: busy !== '', style: btn(report === undefined ? 'primary' : undefined) },
              isBusy ? '⏳ 审核中…' : report === undefined ? '▶ 运行' + String(roleMeta.label) : '↻ 重新' + String(roleMeta.label),
            ),
          ),
          report === undefined
            ? h('div', { style: { marginTop: 8, fontSize: 12, color: C.sub, lineHeight: 1.9 } }, '还没有' + String(roleMeta.label) + '报告。点右上角「运行' + String(roleMeta.label) + '」，模型看完会给出问题、原文证据和修改建议。')
            : h(
                'div',
                { style: { marginTop: 8 } },
                h(
                  'div',
                  { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 } },
                  h(Chip, null, fmtTime(report.createdAt)),
                  h(Chip, null, '基于 ' + String(report.chapterChars || 0) + ' 字'),
                  report.model ? h(Chip, null, String(report.model)) : null,
                  h(Chip, { tone: C.accent }, '建议 ' + String((report.issues || []).length) + ' 条'),
                  (report.issues || []).filter((it) => it !== null && typeof it === 'object' && it.feedback !== null && typeof it.feedback === 'object' && (it.feedback.verdict === 'correct' || it.feedback.verdict === 'wrong')).length > 0
                    ? h(Chip, { tone: C.ok }, '已反馈 ' + String((report.issues || []).filter((it) => it !== null && typeof it === 'object' && it.feedback !== null && typeof it.feedback === 'object' && (it.feedback.verdict === 'correct' || it.feedback.verdict === 'wrong')).length) + ' 条')
                    : null,
                  report.stale ? h(Chip, { tone: C.warn, title: '正文在你出报告后改过；报告仍供参考，但请以最新正文为准' }, '⚠ 基于旧版正文') : null,
                  report.parseOk === false ? h(Chip, { tone: C.warn }, '未按格式返回') : null,
                ),
                h('div', { style: { fontSize: 12.5, lineHeight: 1.9, fontWeight: 600, marginBottom: 6, wordBreak: 'break-word' } }, String(report.summary || '')),
                report.strengths && report.strengths.length > 0
                  ? h(
                      'div',
                      { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8, alignItems: 'center' } },
                      h('span', { style: { fontSize: 11, color: C.sub } }, '值得保留：'),
                      ...report.strengths.map((s, i) => h(Chip, { key: 'st' + String(i), tone: C.ok }, s)),
                    )
                  : null,
                report.parseOk === false
                  ? h(
                      'div',
                      { style: { whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.85, background: C.bg, border: '1px solid ' + C.border, borderRadius: 8, padding: 10, maxHeight: 320, overflow: 'auto' } },
                      String(report.raw || '（没有原始输出）'),
                    )
                  : h(
                      'div',
                      null,
                      allIssues.length === 0 ? h('div', { style: { fontSize: 12, color: C.sub, padding: '6px 0' } }, '模型没有报出问题。') : null,
                      ...activeIssues.map((it) => renderIssue(it, roleMeta, report)),
                      judgedRows.length > 0
                        ? h(
                            'div',
                            { 'data-judged-section': report.id, style: { marginTop: 8, paddingTop: 6, borderTop: '1px dashed ' + C.border } },
                            activeIssues.length === 0 && !judgedOpen
                              ? h('div', { style: { fontSize: 12, color: C.sub, lineHeight: 1.8, marginBottom: 6 } }, '所有问题都已判定。误报已收进「🚫 误判库」，以后所有书的审稿都会参考。')
                              : null,
                            h(
                              'button',
                              {
                                'data-judged-toggle': '1',
                                'data-report-id': report.id,
                                onClick: () => setShowJudged((prev) => ({ ...prev, [report.id]: !judgedOpen })),
                                style: { ...btn(), fontSize: 11, padding: '3px 9px' },
                                title: judgedOpen ? '收起已判定的问题' : '展开已判定的问题，可以修改或清除反馈',
                              },
                              (judgedOpen ? '▾ 收起已判定 ' : '▸ 展开已判定 ') + String(judgedRows.length) + ' 条（误报 ' + String(wrongJudged) + ' · 判断正确 ' + String(correctJudged) + '）',
                            ),
                            judgedOpen
                              ? h('div', { 'data-judged-list': report.id, style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 } }, ...judgedRows.map((it) => renderIssue(it, roleMeta, report)))
                              : null,
                          )
                        : null,
                    ),
              ),
        )
      })

      return h(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingBottom: 8, flexShrink: 0 } },
          h('button', { onClick: closeChapter, disabled: busy !== '', style: btn() }, '← 章节列表'),
          h('div', { style: { fontWeight: 700, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 360 } }, '第' + String(data.chapter) + '章 ' + String(data.title || '')),
          h(Chip, null, fmtChars(data.chars)),
          h('div', { style: { flex: 1 } }),
          h(
            'button',
            {
              onClick: () => {
                if (typeof onGoto === 'function') onGoto('revision')
              },
              style: btn(),
            },
            '📝 去修稿页',
          ),
        ),
        noticeBar,
        h(
          'div',
          { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginBottom: 6, flexShrink: 0 } },
        '审核只出报告与建议，不改正文；报告基于当前正文生成，正文改动后旧报告会标「基于旧版」。逻辑审核会读全书大纲、设定/追踪、人物卡、全书章节剧情总结与上一章/下一章正文（过长有截断），责编审读会读偏好档案/写作规则/口径节选；都会连同本章正文发给当前模型。每条意见可反馈「判断正确 / 判断有误（误报）」并写原因；保存后卡片自动收进「已判定」，误报进入跨书「🚫 误判库」，之后所有书的审稿都会带入这些纠错。当前显示每个角色最新一份报告（历史报告共 ' + String(reports.length) + ' 份，已存本地）。',
        ),
        h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', paddingRight: 4 } }, ...panels),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 修稿：人工修稿 + 版本历史 + AI 改稿候选
    // ══════════════════════════════════════════════════════════
    const REVISION_QUICK = [
      { label: '✂️ 精简', text: '删掉重复解释、注水和套话，保留全部剧情信息与人物口吻；不改变情节走向，不新增内容。' },
      { label: '🎬 加画面', text: '把关键段落的动作、神态、对话写具体，少直接说情绪，增强画面感和节奏；不新增设定或剧情事实。' },
      { label: '🐞 捉虫', text: '只修正逻辑矛盾、时间线或设定冲突、错别字和别扭表达；不改动本来通顺好看的句子，不重写整章。' },
      { label: '🧹 降 AI 味', text: '去掉 AI 腔、模板化过渡和对称排比，改成自然、口语化的网文表达；保持原有事实与大致篇幅。' },
    ]

    /** 把一行切成句内 diff 的 token：中文逐字、英文/数字成词、空白成段、标点单独。 */
    function diffTokenize(text) {
      return String(text === undefined || text === null ? '' : text).match(/[\u3400-\u9fff]|[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/gu) || []
    }

    /**
     * 句内 LCS：给一对“旧段 → 新段”标出真正改动的字词，而不是整段涂色。
     * 返回 leftParts（旧）与 rightParts（新），每段 { text, changed }；
     * 文本过长（token 乘积 > 150 万）返回 null，由上层退回整行高亮。
     */
    function diffInlinePair(oldText, newText) {
      const a = diffTokenize(oldText)
      const b = diffTokenize(newText)
      const n = a.length
      const m = b.length
      const left = []
      const right = []
      const push = (arr, text, changed) => {
        if (text === '') return
        const last = arr[arr.length - 1]
        if (last !== undefined && last.changed === changed) last.text += text
        else arr.push({ text, changed })
      }
      if (n === 0 || m === 0) {
        push(left, String(oldText || ''), true)
        push(right, String(newText || ''), true)
        return { leftParts: left, rightParts: right }
      }
      if (n * m > 1500000) return null
      const w = m + 1
      const dp = new Uint32Array((n + 1) * w)
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
        }
      }
      let i = 0
      let j = 0
      while (i < n && j < m) {
        if (a[i] === b[j]) {
          push(left, a[i], false)
          push(right, b[j], false)
          i += 1
          j += 1
        } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
          push(left, a[i], true)
          i += 1
        } else {
          push(right, b[j], true)
          j += 1
        }
      }
      while (i < n) {
        push(left, a[i], true)
        i += 1
      }
      while (j < m) {
        push(right, b[j], true)
        j += 1
      }
      return { leftParts: left, rightParts: right }
    }

    /** 行级 LCS diff：返回排好序的 equal / del / add 行，并给成对的改段附上句内 parts。 */
    function diffTextLines(oldText, newText) {
      const linesOf = (t) => {
        const s = String(t === undefined || t === null ? '' : t).replace(/\r\n?/gu, '\n').replace(/\n+$/u, '')
        return s === '' ? [] : s.split('\n')
      }
      const a = linesOf(oldText)
      const b = linesOf(newText)
      const n = a.length
      const m = b.length
      const rows = []
      if (n * m > 2500000) {
        for (let i = 0; i < n; i += 1) rows.push({ type: 'del', text: a[i], aLine: i + 1, parts: [{ text: a[i], changed: true }] })
        for (let j = 0; j < m; j += 1) rows.push({ type: 'add', text: b[j], bLine: j + 1, parts: [{ text: b[j], changed: true }] })
        return { rows, added: m, removed: n, truncated: true }
      }
      const w = m + 1
      const dp = new Uint32Array((n + 1) * w)
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
        }
      }
      let i = 0
      let j = 0
      while (i < n && j < m) {
        if (a[i] === b[j]) {
          rows.push({ type: 'equal', text: a[i], aLine: i + 1, bLine: j + 1 })
          i += 1
          j += 1
        } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
          rows.push({ type: 'del', text: a[i], aLine: i + 1 })
          i += 1
        } else {
          rows.push({ type: 'add', text: b[j], bLine: j + 1 })
          j += 1
        }
      }
      while (i < n) {
        rows.push({ type: 'del', text: a[i], aLine: i + 1 })
        i += 1
      }
      while (j < m) {
        rows.push({ type: 'add', text: b[j], bLine: j + 1 })
        j += 1
      }
      let added = 0
      let removed = 0
      for (const r of rows) {
        if (r.type === 'add') added += 1
        else if (r.type === 'del') removed += 1
      }
      // 对每个改动块：把删除行与新增行按顺序配对，做句内 diff。
      // 没配上的行、以及超长退回的行，就把整行标成高亮改动。
      let bi = 0
      while (bi < rows.length) {
        if (rows[bi].type === 'equal') {
          rows[bi].parts = [{ text: rows[bi].text, changed: false }]
          bi += 1
          continue
        }
        let bj = bi
        while (bj < rows.length && rows[bj].type !== 'equal') bj += 1
        const dels = []
        const adds = []
        for (let k = bi; k < bj; k += 1) {
          if (rows[k].type === 'del') dels.push(k)
          else adds.push(k)
        }
        const pairs = Math.min(dels.length, adds.length)
        for (let p = 0; p < pairs; p += 1) {
          const dr = rows[dels[p]]
          const ar = rows[adds[p]]
          const inline = diffInlinePair(dr.text, ar.text)
          if (inline === null) {
            dr.parts = [{ text: dr.text, changed: true }]
            ar.parts = [{ text: ar.text, changed: true }]
          } else {
            dr.parts = inline.leftParts.length > 0 ? inline.leftParts : [{ text: dr.text, changed: true }]
            ar.parts = inline.rightParts.length > 0 ? inline.rightParts : [{ text: ar.text, changed: true }]
            dr.inlinePaired = true
            ar.inlinePaired = true
          }
        }
        for (let p = pairs; p < dels.length; p += 1) rows[dels[p]].parts = [{ text: rows[dels[p]].text, changed: true }]
        for (let p = pairs; p < adds.length; p += 1) rows[adds[p]].parts = [{ text: rows[adds[p]].text, changed: true }]
        bi = bj
      }
      return { rows, added, removed, truncated: false }
    }

    function RevisionDiff({ leftText, rightText }) {
      const d = useMemo(() => diffTextLines(leftText, rightText), [leftText, rightText])
      return React.createElement(
        'div',
        { style: { flex: 1, minHeight: 0, overflow: 'auto', border: '1px solid ' + C.border, borderRadius: 8, background: C.bg } },
        React.createElement(
          'div',
          { style: { padding: '6px 12px', fontSize: 11.5, color: C.sub, borderBottom: '1px solid ' + C.border, position: 'sticky', top: 0, background: C.card, zIndex: 1, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' } },
          React.createElement('span', { style: { color: '#2e9e5b', fontWeight: 700 } }, '＋ 新增 ' + String(d.added) + ' 行'),
          React.createElement('span', { style: { color: C.danger, fontWeight: 700 } }, '－ 删除 ' + String(d.removed) + ' 行'),
          d.added > 0 || d.removed > 0
            ? React.createElement(
                'span',
                { 'data-testid': 'inline-diff-legend', style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
                React.createElement('mark', { style: { background: '#ffe066', color: '#2b1a00', fontWeight: 700, padding: '0 5px', borderRadius: 2, fontSize: 11 } }, '马克笔'),
                '= 段落内被改动的字词',
              )
            : null,
          d.added === 0 && d.removed === 0 ? React.createElement('span', null, '两版内容相同') : null,
          d.truncated ? React.createElement('span', { style: { color: C.warn } }, '（文本过长，按整段替换显示）') : null,
          React.createElement('span', { style: { marginLeft: 'auto' } }, '左列旧 · 右列新'),
        ),
        ...d.rows.map((r, idx) =>
          React.createElement(
            'div',
            {
              key: 'revdiff' + String(idx),
              'data-diff-row': r.type,
              style: {
                display: 'flex',
                fontSize: 12,
                lineHeight: 1.75,
                background: r.type === 'add' ? 'rgba(46,158,91,0.14)' : r.type === 'del' ? 'rgba(220,60,60,0.13)' : 'transparent',
                borderLeft: '3px solid ' + (r.type === 'add' ? '#2e9e5b' : r.type === 'del' ? C.danger : 'transparent'),
              },
            },
            React.createElement('span', { style: { width: 42, flexShrink: 0, textAlign: 'right', padding: '1px 6px', fontSize: 10.5, color: C.sub, borderRight: '1px solid ' + C.border, opacity: 0.8 } }, r.aLine === undefined ? '' : String(r.aLine)),
            React.createElement('span', { style: { width: 42, flexShrink: 0, textAlign: 'right', padding: '1px 6px', fontSize: 10.5, color: C.sub, borderRight: '1px solid ' + C.border, opacity: 0.8 } }, r.bLine === undefined ? '' : String(r.bLine)),
            React.createElement('span', { style: { width: 18, flexShrink: 0, textAlign: 'center', fontWeight: 700, color: r.type === 'add' ? '#2e9e5b' : r.type === 'del' ? C.danger : C.sub } }, r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' '),
            React.createElement(
              'span',
              { 'data-diff-text': r.type, style: { flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: '1px 8px 1px 0', color: r.type === 'equal' ? C.sub : C.text } },
              r.text === ''
                ? ' '
                : Array.isArray(r.parts) && r.parts.length > 0
                  ? r.parts.map((part, pi) =>
                      part.changed === true
                        ? React.createElement('mark', {
                            key: 'm' + String(pi),
                            'data-inline-change': '1',
                            style: { background: '#ffe066', color: '#2b1a00', fontWeight: 700, padding: '0 2px', borderRadius: 2, boxShadow: '0 0 0 1px rgba(200,145,0,0.35)' },
                          }, part.text)
                        : React.createElement('span', { key: 't' + String(pi) }, part.text),
                    )
                  : r.text,
            ),
          ),
        ),
      )
    }

    function FeedbackPage({ toast }) {
      const h = React.createElement
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [q, setQ] = useState('')
      const [filter, setFilter] = useState('wrong')
      const [busyId, setBusyId] = useState('')

      const load = useCallback(async (silent) => {
        if (silent !== true) setLoading(true)
        try {
          const d = await rpc('review.feedback.list', {})
          setData(d)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          if (silent !== true) setLoading(false)
        }
      }, [toast])
      useEffect(() => {
        void load()
      }, [load])
      useEffect(() => {
        const onRefresh = () => void load(true)
        window.addEventListener('novel-studio:refresh', onRefresh)
        return () => window.removeEventListener('novel-studio:refresh', onRefresh)
      }, [load])

      const removeOne = async (id) => {
        if (busyId !== '') return
        setBusyId(id)
        try {
          const d = await rpc('review.feedback.remove', { id })
          setData(d)
          toast('已从误判库移除这条反馈，原报告里的对应反馈也已清除')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusyId('')
        }
      }

      if (loading && data === null) return h(Empty, null, '读取中…')
      const entries = data !== null && Array.isArray(data.entries) ? data.entries : []
      const stats = data !== null && data.stats ? data.stats : { total: entries.length, wrong: entries.filter((e) => e.verdict === 'wrong').length, correct: entries.filter((e) => e.verdict === 'correct').length }
      const kw = q.trim().toLowerCase()
      const shown = entries.filter((e) => {
        if (filter !== 'all' && e.verdict !== filter) return false
        if (kw === '') return true
        return [e.book, e.chapterTitle, e.title, e.category, e.quote, e.reason, e.roleLabel, e.why].some((x) => String(x || '').toLowerCase().includes(kw))
      })
      const tab = (id, label) =>
        h(
          'button',
          {
            'data-feedback-filter': id,
            onClick: () => setFilter(id),
            style: { ...btn(), padding: '4px 11px', fontSize: 12, borderColor: filter === id ? C.accent : C.border, color: filter === id ? C.accent : C.text, background: filter === id ? 'rgba(10,132,255,0.08)' : 'transparent', fontWeight: filter === id ? 700 : 500 },
          },
          label,
        )
      return h(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0, marginBottom: 6 } },
          h('div', { style: { fontSize: 14, fontWeight: 700 } }, '🚫 误判库 · 跨书审稿纠错'),
          h('div', { style: { fontSize: 11.5, color: C.sub } }, '单独存放你判定为「误报」或「判断正确」的意见；之后审任何一本书都会参考这些纠错。'),
          h('div', { style: { flex: 1 } }),
          h('button', { onClick: () => void load(), disabled: loading, style: btn() }, loading ? '读取中…' : '↻ 刷新'),
        ),
        h(
          'div',
          { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginBottom: 8, flexShrink: 0 } },
          '每条都保留出处：哪本书、哪一章/哪段原文、AI 原判问题与依据、作者原因、审核角色。误判按最新一次判定合并，同一问题不会因重新审稿重复堆积。' +
            (data !== null && data.dir ? ' 存放位置：' + String(data.dir) : ''),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8, flexShrink: 0 } },
          tab('wrong', '❌ 误报 ' + String(stats.wrong || 0)),
          tab('correct', '✅ 判断正确 ' + String(stats.correct || 0)),
          tab('all', '全部 ' + String(stats.total || 0)),
          h('div', { style: { flex: 1 } }),
          h('input', { value: q, onChange: (e) => setQ(e.target.value), placeholder: '搜书名、章节、问题、原文或原因…', style: { ...inputStyle, width: 250 } }),
        ),
        shown.length === 0
          ? h(
              Empty,
              null,
              entries.length === 0
                ? '误判库还是空的。审稿时在任意意见下面点「❌ 判断有误（误报）」并写原因，就会单独收进这里；之后所有书的审稿都会参考。'
                : '没有匹配的反馈，换个关键词或筛选条件试试。',
            )
          : h(
              'div',
              { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 4 } },
              ...shown.map((e) => {
                const wrong = e.verdict === 'wrong'
                const tone = wrong ? C.danger : '#1f8a4c'
                return h(
                  'div',
                  { key: e.id, 'data-feedback-entry': e.id, 'data-feedback-entry-kind': e.verdict, style: { ...cardStyle, padding: '10px 12px', borderLeft: '3px solid ' + tone } },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
                    h('span', { style: { fontSize: 10.5, color: '#fff', background: tone, borderRadius: 99, padding: '0 7px', fontWeight: 700 } }, wrong ? '误报' : '判断正确'),
                    h('span', { style: { fontSize: 13, fontWeight: 700 } }, '《' + String(e.book || '未知作品') + '》 第' + String(e.chapter || '?') + '章 ' + String(e.chapterTitle || '')),
                    e.roleLabel ? h(Chip, { tone: C.sub }, String(e.roleLabel)) : null,
                    e.category ? h(Chip, { tone: C.accent }, String(e.category)) : null,
                    h('div', { style: { flex: 1 } }),
                    h('span', { style: { fontSize: 10.5, color: C.sub } }, fmtTime(e.updatedAt)),
                    h(
                      'button',
                      {
                        'data-feedback-delete': e.id,
                        onClick: () => void removeOne(e.id),
                        disabled: busyId !== '',
                        style: { ...btn('ghost'), padding: '2px 7px', fontSize: 10.5, color: C.danger },
                        title: '从误判库移除，并清除原报告里的对应反馈',
                      },
                      busyId === e.id ? '移除中…' : '移除',
                    ),
                  ),
                  h('div', { style: { fontSize: 12.5, fontWeight: 700, lineHeight: 1.75, marginBottom: 4, wordBreak: 'break-word' } }, String(e.title || '（未命名问题）')),
                  h(
                    'div',
                    { style: { marginBottom: 5, padding: '4px 8px', borderLeft: '2px solid ' + C.border, background: C.bg, borderRadius: 4 } },
                    h('div', { style: { fontSize: 10.5, color: C.sub } }, '出处 · 原文段落'),
                    h('div', { style: { fontSize: 12, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, e.quote ? '“' + String(e.quote) + '”' : '（这条没有提供原文引用）'),
                  ),
                  h(
                    'div',
                    { style: { marginBottom: 5, padding: '4px 8px', borderLeft: '3px solid #ffd23f', background: 'rgba(255,210,63,0.12)', borderRadius: 4 } },
                    h('div', { style: { fontSize: 10.5, color: C.sub, fontWeight: 600 } }, '作者原因'),
                    h('div', { style: { fontSize: 12, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, e.reason ? String(e.reason) : '（作者没有写原因，只选择了判断）'),
                  ),
                  e.why ? h('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.7, wordBreak: 'break-word' } }, h('b', null, 'AI 原判依据：'), String(e.why)) : null,
                  e.suggestion ? h('div', { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.7, marginTop: 2, wordBreak: 'break-word' } }, h('b', null, 'AI 原建议：'), String(e.suggestion)) : null,
                )
              }),
            ),
      )
    }

    function RevisionPage({ state, onRefresh, toast }) {
      const h = React.createElement
      const chapters = state !== null && state.chapters !== undefined ? state.chapters || [] : []
      const bookKey = state !== null && state.project !== null ? String(state.project.dir) : ''
      const readFS =
        state !== null && state.config !== undefined && state.config.readFontSize !== undefined ? Number(state.config.readFontSize) : 12.5
      const [q, setQ] = useState('')
      const [rev, setRev] = useState(null)
      const [text, setText] = useState('')
      const [baseText, setBaseText] = useState('')
      const [baseRevisionId, setBaseRevisionId] = useState('')
      const [busy, setBusy] = useState('')
      const [instruction, setInstruction] = useState('')
      const [diff, setDiff] = useState(null)
      const [notice, setNotice] = useState('')
      const dirty = rev !== null && text !== baseText

      const notify = useCallback(
        (msg) => {
          setNotice(String(msg))
          toast(String(msg))
        },
        [toast],
      )

      const applyRev = useCallback((d) => {
        setRev(d)
        setText(d.text)
        setBaseText(d.text)
        setBaseRevisionId(d.currentRevisionId)
      }, [])

      // 换书：清空当前章的修稿状态，避免把上一本的界面留在这一本
      const bookSeenRef = useRef(bookKey)
      useEffect(() => {
        if (bookSeenRef.current === bookKey) return
        bookSeenRef.current = bookKey
        setRev(null)
        setText('')
        setBaseText('')
        setBaseRevisionId('')
        setDiff(null)
        setNotice('')
        setInstruction('')
      }, [bookKey])

      // 从「审稿」页点「带去修稿」过来：打开对应章节并预填修稿要求（不自动调用模型）
      useEffect(() => {
        if (revisionHandoff.chapter <= 0) return
        const hc = revisionHandoff.chapter
        const hi = revisionHandoff.instruction
        revisionHandoff.chapter = 0
        revisionHandoff.instruction = ''
        setBusy('load')
        void (async () => {
          try {
            const d = await rpc('revision.get', { chapter: hc })
            applyRev(d)
            setInstruction(hi)
          } catch (e) {
            notify(String(e.message || e))
          } finally {
            setBusy('')
          }
        })()
      }, [applyRev, notify])

      const openChapter = async (ch, force) => {
        if (busy !== '') return
        if (dirty && force !== true) {
          if (!window.confirm('第' + String(rev.chapter) + '章有未保存的修改，切换会丢失。继续？')) return
        }
        setBusy('load')
        setDiff(null)
        setNotice('')
        try {
          const d = await rpc('revision.get', { chapter: ch })
          applyRev(d)
          setInstruction('')
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const closeChapter = () => {
        if (busy !== '') return
        if (dirty) {
          if (!window.confirm('编辑框里还有未保存的修改，返回章节列表会丢失。继续？')) return
        }
        setRev(null)
        setText('')
        setBaseText('')
        setBaseRevisionId('')
        setDiff(null)
        setNotice('')
        setInstruction('')
      }

      const save = async () => {
        if (rev === null || busy !== '') return null
        if (text.trim() === '') {
          notify('正文是空的，不能保存')
          return null
        }
        if (text === baseText) {
          toast('没有需要保存的修改')
          return rev
        }
        setBusy('save')
        try {
          const d = await rpc('revision.save', { chapter: rev.chapter, text, baseRevisionId })
          applyRev(d)
          setDiff(null)
          notify('已保存为 v' + String(d.currentSeq) + (d.unchanged ? '（内容没有变化）' : '，旧稿已备份，可随时还原'))
          if (onRefresh) onRefresh()
          return d
        } catch (e) {
          notify(String(e.message || e))
          return null
        } finally {
          setBusy('')
        }
      }

      // 离开页面/收起工作台/切页时的未保存守卫
      const liveRef = useRef(null)
      liveRef.current = { rev, dirty, save }
      useEffect(() => {
        leaveFlow.add('revision', {
          get: () => {
            const cur = liveRef.current
            if (cur === null || cur.rev === null) return { dirty: false }
            return {
              dirty: cur.dirty,
              label: '第' + String(cur.rev.chapter) + '章修稿',
              save: () => (cur.save === null ? Promise.resolve() : cur.save()),
            }
          },
        })
        return () => leaveFlow.add('revision', null)
      }, [])

      const restoreVersion = async (targetId) => {
        if (rev === null || busy !== '') return
        if (dirty && !window.confirm('编辑框里还有未保存的修改，还原会丢掉它们。继续还原？')) return
        if (
          !window.confirm(
            '把这个版本还原进正文？\n\n会生成一个新的「还原」版本，当前内容和历史都不会删，之后还能再改回来。',
          )
        )
          return
        setBusy('restore')
        try {
          const d = await rpc('revision.restore', {
            chapter: rev.chapter,
            targetRevisionId: targetId,
            baseRevisionId,
          })
          applyRev(d)
          setDiff(null)
          notify('已还原并写入 v' + String(d.currentSeq) + '（旧版仍留在历史里）')
          if (onRefresh) onRefresh()
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const toggleFinal = async () => {
        if (rev === null || busy !== '') return
        if (!rev.isFinal && dirty) {
          notify('编辑框里还有未保存的修改：先保存，再标记最终定稿')
          return
        }
        const nextFinal = !rev.isFinal
        const ask = nextFinal
          ? '把当前版本 v' + String(rev.currentSeq) + ' 标记为最终定稿？\n\n之后若再修改，会自动取消定稿状态，需要重新确认。'
          : '取消最终定稿状态？'
        if (!window.confirm(ask)) return
        setBusy('final')
        try {
          const d = await rpc('revision.finalize', {
            chapter: rev.chapter,
            revisionId: rev.currentRevisionId,
            final: nextFinal,
          })
          applyRev(d)
          notify(nextFinal ? '已标记最终定稿：v' + String(d.currentSeq) : '已取消最终定稿状态')
          if (onRefresh) onRefresh()
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const showVersion = async (v) => {
        if (rev === null || busy !== '') return
        setBusy('version')
        try {
          const d = await rpc('revision.version', { chapter: rev.chapter, revisionId: v.id })
          setDiff({
            kind: 'version',
            title: '版本对比 · 第' + String(rev.chapter) + '章',
            leftLabel: 'v' + String(d.seq) + ' ' + String(d.label),
            rightLabel: '当前编辑内容',
            leftText: d.text,
            rightText: text,
            version: v,
            leftSeq: d.seq,
            leftCreatedAt: d.createdAt,
          })
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const runAi = async () => {
        if (rev === null || busy !== '') return
        if (dirty) {
          notify('先保存当前修改，再让 AI 改稿（候选必须对得上确定的版本）')
          return
        }
        const ins = instruction.trim()
        if (ins === '') {
          notify('先写修改要求，或点上面的快捷指令')
          return
        }
        setBusy('ai')
        setNotice('AI 正在生成改稿候选，请稍等（可能要 1–3 分钟）…')
        try {
          const d = await rpc('revision.candidate.create', {
            chapter: rev.chapter,
            baseRevisionId: rev.currentRevisionId,
            instruction: ins,
          })
          const candidate = d.candidate
          applyRev(d)
          setDiff({
            kind: 'candidate',
            title: 'AI 改稿候选',
            candidateId: candidate.id,
            instruction: candidate.instruction,
            leftLabel: '当前正文（v' + String(d.currentSeq) + '）',
            rightLabel: 'AI 候选（基于 v' + String(d.currentSeq) + '）',
            leftText: d.text,
            rightText: candidate.text,
            stale: false,
            createdAt: candidate.createdAt,
            model: candidate.model,
          })
          const refFiles = d.revisionRef !== null && d.revisionRef !== undefined && Array.isArray(d.revisionRef.files) ? d.revisionRef.files : []
          notify(
            'AI 改稿候选已生成：看完差异后「采用并写入」或「放弃候选」' +
            (refFiles.length > 0 ? '（本次参考：' + refFiles.join('、') + '）' : '（本次未找到写作包/规则资料，只按修改要求改）'),
          )
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const openCandidate = async (meta) => {
        if (rev === null || busy !== '') return
        setBusy('candidate')
        try {
          const d = await rpc('revision.candidate.get', { chapter: rev.chapter, id: meta.id })
          const c = d.candidate
          setDiff({
            kind: 'candidate',
            title: 'AI 改稿候选',
            candidateId: c.id,
            instruction: c.instruction,
            leftLabel: '当前正文（v' + String(rev.currentSeq) + '）',
            rightLabel: 'AI 候选（基于 v' + String(c.baseSeq) + '）',
            leftText: rev.text,
            rightText: c.text,
            stale: c.stale === true || c.status !== 'pending',
            createdAt: c.createdAt,
            model: c.model,
          })
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const applyCandidate = async () => {
        if (diff === null || diff.kind !== 'candidate' || busy !== '') return
        if (diff.stale) {
          notify('这份候选已过期，不能采用；请放弃它，基于最新正文重新生成')
          return
        }
        if (dirty) {
          notify('编辑框里还有未保存的修改：先返回保存或放弃，再采用候选')
          return
        }
        if (!window.confirm('采用这份 AI 改稿并写入正文？\n\n会创建一个新版本，旧稿仍可还原。')) return
        const adoptedInstruction = String(diff.instruction === undefined ? '' : diff.instruction)
        const adoptedChapter = rev.chapter
        const adoptedTitle = String(rev.title || '')
        const adoptedBook = state !== null && state.project !== null ? String(state.project.name || '') : ''
        setBusy('apply')
        try {
          const d = await rpc('revision.candidate.apply', { chapter: rev.chapter, id: diff.candidateId })
          applyRev(d)
          setDiff(null)
          notify('已采用 AI 改稿，写入 v' + String(d.currentSeq) + '（旧版仍可还原）')
          if (onRefresh) onRefresh()
          // 把「作者要求 + 采用结果」自动收进总数据库，供以后总结学习；失败不影响改稿结果
          void rpc('memory.add', {
            title: '修稿采用记录 · 第' + String(adoptedChapter) + '章' + (adoptedTitle === '' ? '' : ' ' + adoptedTitle),
            content:
              '作者要求：' + (adoptedInstruction === '' ? '（未记录要求）' : adoptedInstruction) +
              '\n采用结果：AI 改稿被作者采纳，写入正文版本 v' + String(d.currentSeq) + '；旧版仍可还原。\n问题类型：修改正文 / AI 改稿。可回头查看修稿页的版本差异，总结这类要求为什么有效。',
            source: '修稿·AI采用',
            category: '流程',
            book: adoptedBook,
          }).catch(() => {})
        } catch (e) {
          notify(String(e.message || e))
          try {
            const fresh = await rpc('revision.get', { chapter: rev.chapter })
            applyRev(fresh)
          } catch {
            // 刷新失败就保留当前编辑器内容，让作者能先复制下来
          }
          setDiff(null)
        } finally {
          setBusy('')
        }
      }

      const discardCandidate = async (id) => {
        if (rev === null || busy !== '') return
        if (!window.confirm('放弃这份 AI 改稿候选？\n\n只是丢掉候选，不会改正文。')) return
        setBusy('discard')
        try {
          const d = await rpc('revision.candidate.discard', { chapter: rev.chapter, id })
          applyRev(d)
          if (diff !== null && diff.candidateId === id) setDiff(null)
          toast('已放弃候选')
        } catch (e) {
          notify(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const noticeBar =
        notice === ''
          ? null
          : h(
              'div',
              { 'data-testid': 'revision-notice', style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 10px', marginBottom: 8, borderRadius: 8, border: '1px solid ' + C.border, background: 'rgba(10,132,255,0.06)', fontSize: 11.5, color: C.text, lineHeight: 1.7, flexShrink: 0 } },
              h('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word' } }, notice),
              h('button', { onClick: () => setNotice(''), style: { ...btn('ghost'), padding: '0 4px', fontSize: 11, flexShrink: 0 } }, '×'),
            )

      // ── 章节列表 ──
      if (rev === null) {
        const kw = q.trim()
        const lower = kw.toLowerCase()
        const filtered =
          kw === ''
            ? chapters
            : chapters.filter((c) => {
                const hay = ('第' + String(c.chapter) + '章 ' + String(c.title || '')).toLowerCase()
                return hay.includes(lower)
              })
        return h(
          'div',
          { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, marginBottom: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 14, fontWeight: 700 } }, '📝 修稿 · 版本'),
            h('div', { style: { fontSize: 11.5, color: C.sub } }, '选一章开始：每次保存都是一个新版本，可以对比、还原、定稿；AI 改稿只出候选'),
            h('div', { style: { flex: 1 } }),
            h('input', {
              value: q,
              onChange: (e) => setQ(e.target.value),
              placeholder: '搜章号或标题…',
              style: { ...inputStyle, width: 190 },
            }),
          ),
          noticeBar,
          chapters.length === 0
            ? h(Empty, null, '还没有正文。先去「候选稿」开新章，或到「章节」页看看。')
            : filtered.length === 0
              ? h(Empty, null, '没有匹配「' + kw + '」的章节')
              : h(
                  'div',
                  { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 4 } },
                  ...filtered.map((c) =>
                    h(
                      'button',
                      {
                        key: 'revch' + String(c.chapter),
                        onClick: () => void openChapter(c.chapter),
                        disabled: busy !== '',
                        style: { ...cardStyle, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', textAlign: 'left', color: C.text, background: C.card, opacity: busy === 'load' ? 0.6 : 1 },
                      },
                      h('span', { style: { fontWeight: 700, fontSize: 13, minWidth: 55 } }, '第' + String(c.chapter) + '章'),
                      h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 } }, String(c.title || '（无标题）')),
                      c.status ? h(Chip, null, String(c.status)) : null,
                      h('span', { style: { fontSize: 11, color: C.sub, flexShrink: 0 } }, fmtChars(c.chars)),
                    ),
                  ),
                ),
        )
      }

      // ── 修稿工作区 ──
      const versions = rev.versions || []
      const pendingCands = (rev.candidates || []).filter((c) => c.status === 'pending')
      const currentV = versions.find((v) => v.id === rev.currentRevisionId) || null
      const parentV = currentV !== null && currentV.parentId ? versions.find((v) => v.id === currentV.parentId) || null : null
      const initialV = versions.find((v) => v.id === rev.initialRevisionId) || null

      const aiCard = h(
        'div',
        { style: { ...cardStyle, padding: 10, display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0, maxHeight: '48%', minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h('div', { style: { fontWeight: 700, fontSize: 12.5 } }, '🤖 AI 改稿'),
          h('span', { style: { fontSize: 10.5, color: C.sub } }, '只出候选，不直接改正文'),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
          ...REVISION_QUICK.map((qp) =>
            h(
              'button',
              {
                key: qp.label,
                onClick: () => setInstruction(qp.text),
                style: {
                  ...btn(),
                  padding: '2px 8px',
                  fontSize: 11,
                  borderColor: instruction === qp.text ? C.accent : C.border,
                  color: instruction === qp.text ? C.accent : C.text,
                  background: instruction === qp.text ? 'rgba(10,132,255,0.08)' : 'transparent',
                },
              },
              qp.label,
            ),
          ),
        ),
        h('textarea', {
          'data-testid': 'revision-instruction',
          value: instruction,
          onChange: (e) => setInstruction(e.target.value),
          rows: 2,
          placeholder: '想怎么改？比如：把这段对白改得更口语；删掉重复的心理描写……',
          style: { ...areaStyle, fontSize: 11.5, lineHeight: 1.7, padding: '5px 7px', resize: 'vertical', minHeight: 46, maxHeight: 130 },
        }),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h(
            'button',
            {
              onClick: () => void runAi(),
              disabled: busy !== '',
              style: btn('primary'),
              title: dirty ? '请先保存当前修改，再让 AI 改稿' : '以当前保存的正文为底稿生成改稿候选',
            },
            busy === 'ai' ? '⏳ AI 生成中…（可能要 1–3 分钟）' : '✨ 生成改稿候选',
          ),
          dirty ? h('span', { style: { fontSize: 10.5, color: C.warn } }, '先保存当前修改') : null,
        ),
              h('div', { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.6 } }, '生成期间不要切页；候选不会动正式正文。改稿会自动读取全书写作包（设定、前情、大纲、人物卡、时间线、角色状态、当前追踪）、写作规则全文、世界涌现和总数据库学习总结（有哪份用哪份）；你的修改要求优先。改完会先检查逻辑和口语化，而不是只换华丽词。'),
        h(
          'div',
          { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 5 } },
          pendingCands.length === 0
            ? h('div', { style: { fontSize: 11, color: C.sub } }, '没有待审候选')
            : pendingCands.map((c) =>
                h(
                  'div',
                  { key: c.id, 'data-candidate-id': c.id, style: { border: '1px solid ' + (c.stale ? C.warn + '66' : C.border), borderRadius: 8, padding: '5px 7px', background: c.stale ? 'rgba(255,159,10,0.06)' : 'transparent' } },
                  h('div', { style: { fontSize: 11.5, fontWeight: 600, lineHeight: 1.5, wordBreak: 'break-word' } }, (c.stale ? '⚠ 已过期 · ' : '') + String(c.instruction || '（无要求）').slice(0, 90)),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 5, marginTop: 4, flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: 10.5, color: C.sub } }, '基于 v' + String(c.baseSeq) + ' · ' + fmtTime(c.createdAt) + ' · ' + String(c.chars) + ' 字'),
                    h('div', { style: { flex: 1 } }),
                    h('button', { onClick: () => void openCandidate(c), disabled: busy !== '', style: { ...btn(), padding: '1px 7px', fontSize: 10.5 } }, c.stale ? '查看' : '看差异'),
                    h('button', { onClick: () => void discardCandidate(c.id), disabled: busy !== '', style: { ...btn('ghost'), padding: '1px 6px', fontSize: 10.5 } }, '放弃'),
                  ),
                ),
              ),
        ),
      )

      const versionCard = h(
        'div',
        { style: { ...cardStyle, padding: 10, display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h('div', { style: { fontWeight: 700, fontSize: 12.5 } }, '🕘 版本历史'),
          h('span', { style: { fontSize: 10.5, color: C.sub } }, String(versions.length) + ' 个版本'),
          h('div', { style: { flex: 1 } }),
          h(
            'button',
            {
              onClick: () => void restoreVersion(parentV.id),
              disabled: busy !== '' || parentV === null,
              style: { ...btn(), padding: '1px 7px', fontSize: 10.5 },
              title: parentV === null ? '没有更早的版本' : '还原到上一版 v' + String(parentV.seq),
            },
            '↶ 撤回上次',
          ),
          h(
            'button',
            {
              onClick: () => void restoreVersion(initialV.id),
              disabled: busy !== '' || initialV === null || initialV.id === rev.currentRevisionId,
              style: { ...btn(), padding: '1px 7px', fontSize: 10.5 },
              title: '还原到这一章最初进入修稿时的正文',
            },
            '⏮ 最初稿',
          ),
        ),
        h(
          'div',
          { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 5 } },
          ...versions.map((v) =>
            h(
              'div',
              { key: v.id, 'data-version-seq': String(v.seq), style: { border: '1px solid ' + (v.isCurrent ? C.accent + '88' : C.border), borderRadius: 8, padding: '5px 7px', background: v.isCurrent ? 'rgba(10,132,255,0.06)' : 'transparent' } },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
                h('span', { style: { fontWeight: 700, fontSize: 11.5 } }, 'v' + String(v.seq)),
                h('span', { style: { fontSize: 11.5 } }, String(v.label || v.kindLabel)),
                v.isCurrent ? h(Chip, { tone: C.accent }, '当前') : null,
                v.isFinal ? h(Chip, { tone: C.ok }, '定稿') : null,
                h('div', { style: { flex: 1 } }),
                h('button', { onClick: () => void showVersion(v), disabled: busy !== '', style: { ...btn(), padding: '1px 7px', fontSize: 10.5 } }, '对比当前'),
                v.isCurrent
                  ? null
                  : h('button', { onClick: () => void restoreVersion(v.id), disabled: busy !== '', style: { ...btn(), padding: '1px 7px', fontSize: 10.5 } }, '还原'),
              ),
              h(
                'div',
                { style: { fontSize: 10.5, color: C.sub, marginTop: 2, lineHeight: 1.6 } },
                fmtTime(v.createdAt) + ' · ' + String(v.chars) + ' 字' +
                  (v.instruction ? ' · 要求：' + String(v.instruction).slice(0, 44) : '') +
                  (v.note ? ' · ' + String(v.note) : ''),
              ),
            ),
          ),
        ),
      )

      const body = h(
        'div',
        { style: { flex: 1, minHeight: 0, display: 'flex', gap: 10 } },
        h('textarea', {
          'data-testid': 'revision-editor',
          value: text,
          onChange: (e) => setText(e.target.value),
          spellCheck: false,
          style: { ...areaStyle, flex: 1, minWidth: 0, minHeight: 0, resize: 'none', fontSize: readFS + 1, lineHeight: 2, padding: 10 },
        }),
        h('div', { style: { width: 330, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 } }, aiCard, versionCard),
      )

      let modal = null
      if (diff !== null) {
        const footer =
          diff.kind === 'candidate'
            ? [
                h('span', { key: 'hint', style: { fontSize: 11, color: dirty ? C.warn : C.sub } }, dirty ? '编辑框里还有未保存的修改：先返回保存或放弃，再采用候选' : '采用会创建新版本，旧稿仍可还原'),
                h('div', { key: 'sp', style: { flex: 1 } }),
                h('button', { key: 'discard', onClick: () => void discardCandidate(diff.candidateId), disabled: busy !== '', style: btn('danger') }, '放弃候选'),
                h(
                  'button',
                  { key: 'apply', onClick: () => void applyCandidate(), disabled: busy !== '', style: btn('primary') },
                  diff.stale ? '已过期，不能采用' : busy === 'apply' ? '写入中…' : '✅ 采用并写入正文',
                ),
              ]
            : [
                h('span', { key: 'hint', style: { fontSize: 11, color: C.sub } }, '还原会生成一个新版本，不会删除任何历史'),
                h('div', { key: 'sp', style: { flex: 1 } }),
                h('button', { key: 'close', onClick: () => setDiff(null), disabled: busy !== '', style: btn() }, '关闭'),
                diff.version && rev !== null && diff.version.id !== rev.currentRevisionId
                  ? h(
                      'button',
                      {
                        key: 'restore',
                        onClick: () => {
                          const vid = diff.version.id
                          setDiff(null)
                          void restoreVersion(vid)
                        },
                        disabled: busy !== '',
                        style: btn('primary'),
                      },
                      '还原到此版',
                    )
                  : null,
              ]
        modal = h(
          'div',
          { style: { position: 'fixed', inset: 0, zIndex: 950, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 } },
          h(
            'div',
            { 'data-testid': 'revision-diff', style: { width: 'min(980px, 96vw)', height: 'min(760px, 92vh)', background: C.card, color: C.text, border: '1px solid ' + C.border, borderRadius: 12, boxShadow: '0 24px 70px rgba(0,0,0,0.45)', padding: 14, display: 'flex', flexDirection: 'column', gap: 8 } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('div', { style: { fontWeight: 700, fontSize: 13.5 } }, String(diff.title)),
              h(Chip, { tone: '#2e9e5b' }, '新增：' + String(diff.rightLabel)),
              h(Chip, null, '基准：' + String(diff.leftLabel)),
              h('div', { style: { flex: 1 } }),
              h('button', { onClick: () => setDiff(null), disabled: busy !== '', style: btn() }, diff.kind === 'candidate' ? '← 返回修改' : '关闭'),
            ),
            diff.kind === 'candidate'
              ? h(
                  'div',
                  { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.7 } },
                  '你的要求：' + String(diff.instruction || '（空）') +
                    (diff.model ? ' · ' + String(diff.model) : '') +
                    (diff.stale ? ' ｜ ⚠ 此候选基于旧版本，已过期，不能采用' : ' ｜ 采用后才会写入正文；放弃或返回都不会改正文'),
                )
              : h(
                  'div',
                  { style: { fontSize: 11.5, color: C.sub, lineHeight: 1.7 } },
                  '左侧是 v' + String(diff.leftSeq) + ' ' + String(diff.leftLabel) + '（' + fmtTime(diff.leftCreatedAt) + '），右侧是当前编辑框里的内容' + (dirty ? '（还有未保存修改）' : '') + '。没改的字句不变。',
                ),
            h(RevisionDiff, { leftText: diff.leftText, rightText: diff.rightText }),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, ...footer),
          ),
        )
      }

      return h(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingBottom: 8, flexShrink: 0 } },
          h('button', { onClick: closeChapter, disabled: busy !== '', style: btn() }, '← 章节列表'),
          h('div', { style: { fontWeight: 700, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 340 }, title: rev.path || '' }, '第' + String(rev.chapter) + '章 ' + String(rev.title || '')),
          h(Chip, { tone: C.accent }, '当前 v' + String(rev.currentSeq)),
          h(Chip, null, fmtChars(text.replace(/\s/gu, '').length)),
          dirty
            ? h('span', { style: { fontSize: 11, padding: '1px 7px', borderRadius: 99, border: '1px solid ' + C.warn, background: C.warn, color: '#fff', fontWeight: 600 } }, '● 未保存')
            : h(Chip, { tone: C.ok }, '已保存'),
          rev.isFinal ? h(Chip, { tone: C.ok }, '✅ 最终定稿') : rev.finalStale ? h(Chip, { tone: C.warn, title: '曾定稿于 v' + String(rev.finalSeq) + '，之后又改过' }, '⚠ 曾定稿，需重新定稿') : null,
          h('div', { style: { flex: 1 } }),
          h(
            'button',
            { onClick: () => void openChapter(rev.chapter, true), disabled: busy !== '', style: { ...btn(), padding: '3px 9px', fontSize: 11.5 }, title: '丢掉编辑框里没保存的改动，从磁盘重新读当前正文和版本' },
            '↻ 重新载入',
          ),
          h('button', { onClick: () => void toggleFinal(), disabled: busy !== '', style: rev.isFinal ? btn() : btn() }, busy === 'final' ? '处理中…' : rev.isFinal ? '取消定稿' : '✅ 标记最终定稿'),
          h('button', { onClick: () => void save(), disabled: busy !== '' || !dirty, style: btn('primary') }, busy === 'save' ? '保存中…' : '💾 保存为新版本'),
        ),
        noticeBar,
        body,
        modal,
      )
    }

    // ══════════════════════════════════════════════════════════
    // 🗄 总数据库：跨书经验 + 学习总结
    // ══════════════════════════════════════════════════════════
    const MEMORY_CATS = ['写法', '避坑', '逻辑', '文风', '结构', '节奏', '审稿', '流程', '其他']

    function MemoryPage({ state, toast }) {
      const h = React.createElement
      const [view, setView] = useState(null)
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState('')
      const [q, setQ] = useState('')
      const [fSource, setFSource] = useState('all')
      const [fCat, setFCat] = useState('all')
      const [fStatus, setFStatus] = useState('all')
      const [form, setForm] = useState(null)
      const [sumIdx, setSumIdx] = useState(0)
      const bookName = state !== null && state.project !== null ? String(state.project.name || '') : ''

      const load = useCallback(
        async (quiet) => {
          if (quiet !== true) setLoading(true)
          try {
            const d = await rpc('memory.list')
            setView(d)
            setSumIdx(0)
          } catch (e) {
            toast(String(e.message || e))
          } finally {
            setLoading(false)
          }
        },
        [toast],
      )
      useEffect(() => {
        void load()
      }, [load])

      const entries = view === null ? [] : Array.isArray(view.entries) ? view.entries : []
      const summaries = view === null ? [] : Array.isArray(view.summaries) ? view.summaries : []
      const stats = view === null || view.stats === undefined ? { total: 0, pending: 0, learned: 0 } : view.stats
      const curSummary = summaries[sumIdx] === undefined ? summaries[0] === undefined ? null : summaries[0] : summaries[sumIdx]
      const sources = [...new Set(entries.map((e) => String(e.source || '其他')))]
      const cats = [...new Set(entries.map((e) => String(e.category || '其他')))]
      const kw = q.trim().toLowerCase()
      const filtered = entries.filter((e) => {
        if (fSource !== 'all' && String(e.source || '其他') !== fSource) return false
        if (fCat !== 'all' && String(e.category || '其他') !== fCat) return false
        if (fStatus === 'pending' && e.learnedAt) return false
        if (fStatus === 'learned' && !e.learnedAt) return false
        if (kw === '') return true
        return (String(e.title || '') + '\n' + String(e.content || '') + '\n' + String(e.book || '')).toLowerCase().includes(kw)
      })

      const saveForm = async () => {
        if (form === null || busy !== '') return
        if (String(form.title).trim() === '' || String(form.content).trim() === '') {
          toast('标题和内容都要填')
          return
        }
        setBusy('add')
        try {
          const d = await rpc('memory.add', {
            title: String(form.title).trim(),
            content: String(form.content).trim(),
            category: form.category,
            source: '手动',
            book: String(form.book || '').trim(),
          })
          setForm(null)
          await load(true)
          toast(d.skipped === true ? '总数据库里已有同一条' : '已收入总数据库')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const summarize = async () => {
        if (view === null || busy !== '') return
        if (entries.length === 0) {
          toast('总数据库还是空的，先收入几条经验')
          return
        }
        const pending = Number(stats.pending || 0)
        const ask =
          pending > 0
            ? '要总结学习吗？\n\n会把全部 ' + String(entries.length) + ' 条经验（其中 ' + String(pending) + ' 条待总结）发给当前模型归纳成一份学习总结。\n不会改任何书的正文或偏好档案。'
            : '没有新收入的经验，要基于全部 ' + String(entries.length) + ' 条重新总结一遍吗？\n\n会调用一次模型，生成一份新的学习总结。'
        if (!window.confirm(ask)) return
        setBusy('summarize')
        setNotice('⏳ 正在总结学习…可能要 1–2 分钟；不会改正文和偏好档案。')
        try {
          const d = await rpc('memory.summarize', {})
          await load(true)
          setNotice('')
          toast('学习总结已生成：归纳了 ' + String(d.used) + ' 条经验' + (d.omitted > 0 ? '，另有 ' + String(d.omitted) + ' 条超出上限未纳入' : ''))
        } catch (e) {
          setNotice(String(e.message || e))
          toast(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const applySummary = async () => {
        if (curSummary === null || busy !== '') return
        if (!state || state.project === null || state.project === undefined) {
          toast('还没选作品：先到总览选一本要写入的书')
          return
        }
        if (!window.confirm('把这份学习总结追加到当前书的偏好档案？\n\n不会覆盖已有内容；写入后，这本书之后的写作包 / 审稿会读到这段总结。')) return
        setBusy('apply')
        try {
          const block = '<!-- 来源：总数据库 · ' + String(curSummary.file) + ' -->\n## 总数据库学习总结\n\n' + String(curSummary.text).trim()
          const d = await rpc('profile.append', { text: block })
          toast(d.skipped === true ? '这段总结已经在当前偏好档案里了' : '已写入当前书偏好档案（' + String(d.chars) + ' 字）')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const removeSummary = async () => {
        if (curSummary === null || busy !== '') return
        if (!window.confirm('删除这份学习总结？\n\n只删这份总结；经验条目和它们的「已总结」标记会保留。删除后不可恢复。')) return
        setBusy('summary-delete')
        try {
          await rpc('memory.summaryRemove', { file: curSummary.file })
          setSumIdx(0)
          await load(true)
          toast('已删除这份学习总结')
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      const toggleLearned = async (e) => {
        if (busy !== '') return
        setBusy('toggle')
        try {
          await rpc('memory.update', { id: e.id, patch: { learnedAt: e.learnedAt ? '' : new Date().toISOString() } })
          await load(true)
        } catch (err) {
          toast(String(err.message || err))
        } finally {
          setBusy('')
        }
      }

      const removeEntry = async (e) => {
        if (busy !== '') return
        if (!window.confirm('删除这条经验？\n\n「' + String(e.title) + '」\n删除后不可恢复；已生成的学习总结不会变。')) return
        setBusy('remove')
        try {
          await rpc('memory.remove', { id: e.id })
          await load(true)
          toast('已删除这条经验')
        } catch (err) {
          toast(String(err.message || err))
        } finally {
          setBusy('')
        }
      }

      const noticeBar =
        notice === ''
          ? null
          : h(
              'div',
              { style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 10px', marginBottom: 6, borderRadius: 8, border: '1px solid ' + C.border, background: 'rgba(10,132,255,0.06)', fontSize: 11.5, lineHeight: 1.7, flexShrink: 0 } },
              h('span', { style: { flex: 1, wordBreak: 'break-word' } }, notice),
              h('button', { onClick: () => setNotice(''), style: { ...btn('ghost'), padding: '0 4px', fontSize: 11 } }, '×'),
            )

      return h(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0, marginBottom: 6 } },
          h('div', { style: { fontSize: 14, fontWeight: 700 } }, '🗄 总数据库'),
          h('div', { style: { fontSize: 11.5, color: C.sub } }, '跨书共用 · 经验 → 总结学习 → 手动写入偏好档案'),
          h('div', { style: { flex: 1 } }),
          h('button', { onClick: () => setForm({ title: '', content: '', category: '写法', book: bookName }), disabled: busy !== '', style: btn('primary') }, '＋ 新建一条'),
          h('button', { onClick: () => void load(), disabled: loading || busy !== '', style: btn() }, loading ? '读取中…' : '↻ 刷新'),
        ),
        h(
          'div',
          { style: { fontSize: 10.5, color: C.sub, lineHeight: 1.7, marginBottom: 6, flexShrink: 0 } },
          '偏好档案按类型 / 书分开；总数据库跨书共用，不自动混进去。拆书开篇 / 报告 / 跨书融合、审稿问题、修稿 AI 采用记录都可收入总库，再点「✨ 总结学习」归纳；需要时手动写入当前书的偏好档案。位置：' + String(view === null ? '' : view.dir || ''),
        ),
        noticeBar,
        form === null
          ? null
          : h(
              'div',
              { style: { ...cardStyle, padding: 10, marginBottom: 8, flexShrink: 0 } },
              h('div', { style: { fontSize: 12.5, fontWeight: 700, marginBottom: 5 } }, '＋ 新经验条目'),
              h('input', { value: form.title, onChange: (e) => setForm({ ...form, title: e.target.value }), placeholder: '标题（例如：开篇第一段先给动作再给设定）', style: { ...inputStyle, width: '100%', marginBottom: 5 } }),
              h('textarea', { value: form.content, onChange: (e) => setForm({ ...form, content: e.target.value }), placeholder: '经验内容：什么场景 → 怎么做 / 别怎么做；可带例子', style: { ...inputStyle, width: '100%', minHeight: 78, marginBottom: 5, resize: 'vertical', lineHeight: 1.7 } }),
              h(
                'div',
                { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 11, color: C.sub } }, '分类'),
                h('select', { value: form.category, onChange: (e) => setForm({ ...form, category: e.target.value }), style: { ...inputStyle, padding: '2px 6px' } }, ...MEMORY_CATS.map((c) => h('option', { key: c, value: c }, c))),
                h('input', { value: form.book, onChange: (e) => setForm({ ...form, book: e.target.value }), placeholder: '来源作品（可空）', style: { ...inputStyle, width: 160 } }),
                h('div', { style: { flex: 1 } }),
                h('button', { onClick: () => setForm(null), disabled: busy !== '', style: btn() }, '取消'),
                h('button', { onClick: () => void saveForm(), disabled: busy !== '', style: btn('primary') }, '保存到总库'),
              ),
            ),
        summaries.length > 0
          ? h(
              'div',
              { 'data-memory-summary': '1', style: { ...cardStyle, padding: 10, marginBottom: 8, flexShrink: 0 } },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 5 } },
                h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '✨ 学习总结'),
                h(
                  'select',
                  { value: String(sumIdx), onChange: (e) => setSumIdx(Number(e.target.value)), style: { ...inputStyle, padding: '2px 6px', maxWidth: 300 } },
                  ...summaries.map((s, i) => h('option', { key: s.file, value: String(i) }, (i === 0 ? '最新 · ' : '') + String(s.title))),
                ),
                h('span', { style: { fontSize: 10.5, color: C.sub } }, '共 ' + String(summaries.length) + ' 份'),
                h('div', { style: { flex: 1 } }),
                h('button', { onClick: () => void removeSummary(), disabled: busy !== '' || curSummary === null, style: { ...btn('danger'), padding: '2px 8px', fontSize: 10.5 }, title: '只删这份总结；经验条目保留' }, '🗑 删除这份总结'),
                h('button', { onClick: () => void applySummary(), disabled: busy !== '' || curSummary === null, style: btn('primary'), title: '追加到当前书的偏好档案，不覆盖已有内容' }, '📥 写入当前书偏好档案'),
              ),
              h(
                'div',
                { style: { fontSize: 11.5, lineHeight: 1.85, whiteSpace: 'pre-wrap', maxHeight: 240, overflowY: 'auto', border: '1px solid ' + C.border, borderRadius: 8, padding: 8, background: C.bg } },
                curSummary === null ? '' : String(curSummary.text),
              ),
              h('div', { style: { fontSize: 10.5, color: C.sub, marginTop: 4 } }, '当前会写入：' + (bookName === '' ? '（还没选作品）' : '《' + bookName + '》当前绑定的偏好档案')),
            )
          : h('div', { style: { fontSize: 11, color: C.sub, lineHeight: 1.7, marginBottom: 8, flexShrink: 0 } }, '还没有学习总结。收入几条经验后点下方「✨ 总结学习」，会调用一次模型把它们归纳成可复用写法、检查点和避坑清单。'),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6, flexShrink: 0 } },
          h('input', { value: q, onChange: (e) => setQ(e.target.value), placeholder: '搜标题/内容/书名…', style: { ...inputStyle, width: 190 } }),
          h('select', { value: fSource, onChange: (e) => setFSource(e.target.value), style: { ...inputStyle, padding: '2px 6px' } }, h('option', { value: 'all' }, '全部来源'), ...sources.map((s) => h('option', { key: s, value: s }, s))),
          h('select', { value: fCat, onChange: (e) => setFCat(e.target.value), style: { ...inputStyle, padding: '2px 6px' } }, h('option', { value: 'all' }, '全部分类'), ...cats.map((s) => h('option', { key: s, value: s }, s))),
          h(
            'select',
            { value: fStatus, onChange: (e) => setFStatus(e.target.value), style: { ...inputStyle, padding: '2px 6px' } },
            h('option', { value: 'all' }, '全部状态'),
            h('option', { value: 'pending' }, '待总结'),
            h('option', { value: 'learned' }, '已总结'),
          ),
          h('div', { style: { flex: 1 } }),
          h(
            'button',
            { 'data-memory-summarize': '1', onClick: () => void summarize(), disabled: busy !== '' || entries.length === 0, style: btn('primary') },
            busy === 'summarize' ? '⏳ 总结中…' : '✨ 总结学习（' + String(stats.pending) + ' 条待总结）',
          ),
        ),
        h('div', { style: { fontSize: 11, color: C.sub, marginBottom: 6, flexShrink: 0 } }, '共 ' + String(entries.length) + ' 条 · 待总结 ' + String(stats.pending) + ' · 已总结 ' + String(stats.learned) + '；当前显示 ' + String(filtered.length) + ' 条'),
        loading
          ? h(Empty, null, '读取总数据库…')
          : entries.length === 0
            ? h(Empty, null, '总数据库还是空的。点右上角「＋ 新建一条」；或在「📋 偏好档案 → 📊 作品分析」把开篇 / 报告 / 跨书融合收入总库；审稿问题和修稿采用记录也会进来。')
            : filtered.length === 0
              ? h(Empty, null, '没有匹配的条目')
              : h(
                  'div',
                  { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 4 } },
                  ...filtered.map((e) =>
                    h(
                      'div',
                      { key: e.id, 'data-memory-id': e.id, style: { ...cardStyle, padding: '8px 10px', flexShrink: 0 } },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: 12.5, fontWeight: 700, flex: 1, minWidth: 120, wordBreak: 'break-word' } }, String(e.title || '')),
                        h(Chip, { tone: C.accent }, String(e.source || '其他')),
                        h(Chip, null, String(e.category || '其他')),
                        e.book ? h(Chip, null, String(e.book)) : null,
                        h(Chip, { tone: e.learnedAt ? C.ok : C.warn }, e.learnedAt ? '已总结' : '待总结'),
                      ),
                      h(
                        'details',
                        { style: { marginTop: 5 } },
                        h('summary', { style: { fontSize: 11, color: C.sub, cursor: 'pointer', userSelect: 'none' } }, '查看内容（' + String(String(e.content || '').length) + ' 字）'),
                        h('div', { style: { fontSize: 11.5, lineHeight: 1.8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 4, maxHeight: 220, overflowY: 'auto', background: C.bg, border: '1px solid ' + C.border, borderRadius: 6, padding: 8 } }, String(e.content || '')),
                      ),
                      h(
                        'div',
                        { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: 10, color: C.sub } }, fmtTime(e.createdAt) + (e.learnedAt ? ' · 总结于 ' + fmtTime(e.learnedAt) : '')),
                        h('div', { style: { flex: 1 } }),
                        h('button', { onClick: () => void toggleLearned(e), disabled: busy !== '', style: { ...btn(), padding: '1px 8px', fontSize: 10.5 } }, e.learnedAt ? '↺ 标回待总结' : '✓ 标记已总结'),
                        h('button', { onClick: () => void removeEntry(e), disabled: busy !== '', style: { ...btn('danger'), padding: '1px 8px', fontSize: 10.5 } }, '删除'),
                      ),
                    ),
                  ),
                ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 角色状态 / 时间线 / 写作包（独立查看页，随正文同步）
    // ══════════════════════════════════════════════════════════
    const TRACKING_BRANCH_COLORS = ['#0a84ff', '#ff9f0a', '#bf5af2', '#34c759', '#ff375f', '#64d2ff', '#a2845e']

    function useTrackingOverview(toast) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const load = useCallback(async () => {
        try {
          const d = await rpc('tracking.overview')
          setData(d)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [toast])
      useEffect(() => { void load() }, [load])
      useEffect(() => {
        const on = () => void load()
        window.addEventListener('novel-studio:refresh', on)
        return () => window.removeEventListener('novel-studio:refresh', on)
      }, [load])
      useEffect(() => {
        if (data !== null && (data.running === true || (Array.isArray(data.pending) && data.pending.length > 0))) {
          const timer = window.setTimeout(() => void load(), 1600)
          return () => window.clearTimeout(timer)
        }
      }, [data, load])
      return { data, loading, load }
    }

    function TrackingSyncControls({ state, data, busy, chapter, setChapter, onSync, onRefresh }) {
      const chapters = state === null || state.chapters === undefined ? [] : state.chapters || []
      const latest = chapters.length === 0 ? 0 : Math.max(...chapters.map((c) => Number(c.chapter) || 0))
      useEffect(() => {
        if (chapters.length > 0 && !chapters.some((c) => Number(c.chapter) === Number(chapter))) setChapter(latest)
      }, [chapters, chapter, latest, setChapter])
      const active = chapters.find((c) => Number(c.chapter) === Number(chapter)) || null
      const chaptersState = data !== null && data.chapters !== undefined ? data.chapters : {}
      const row = chaptersState[String(chapter)] || null
      const running = data !== null && data.running === true
      const status = running ? '自动追踪中…' : row !== null && row.ok === true ? '第' + String(chapter) + '章已同步' : row !== null && row.ok === false ? '上次同步失败' : '尚未同步'
      return React.createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
        React.createElement(Chip, { tone: running ? C.accent : C.ok, title: row !== null && row.ok === false ? String(row.error || '') : '' }, status),
        chapters.length === 0
          ? null
          : React.createElement(
              'select',
              {
                value: String(chapter),
                onChange: (e) => setChapter(Number(e.target.value)),
                style: { ...inputStyle, padding: '3px 6px', fontSize: 11.5, maxWidth: 170 },
                title: '选择要补同步的章节',
              },
              ...chapters.map((c) => {
                const st = chaptersState[String(c.chapter)] || null
                return React.createElement('option', { key: c.chapter, value: String(c.chapter) }, '第' + String(c.chapter) + '章 ' + String(c.title || '') + (st !== null && st.ok === true ? ' ✓' : st !== null && st.ok === false ? ' ⚠' : ' ·'))
              }),
            ),
        React.createElement(
          'button',
          {
            onClick: () => void onSync(Number(chapter)),
            disabled: busy || chapters.length === 0 || running,
            style: btn('primary'),
            title: '重新生成本章剧情总结，并同步角色状态 / 时间线 / 人物卡 / 道具；需要调用一次模型',
          },
          busy === 'sync' ? '同步中…' : '↻ 同步本章',
        ),
        React.createElement('button', { onClick: () => void onRefresh(), disabled: busy === 'sync', style: btn() }, '刷新'),
        React.createElement('span', { style: { fontSize: 10.5, color: C.sub } }, active !== null ? '第' + String(chapter) + '章 ' + String(active.title || '') : '还没有正文'),
      )
    }

    function StatePage({ state, toast }) {
      const { data, loading, load } = useTrackingOverview(toast)
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState('')
      const [chapter, setChapter] = useState(0)
      const draftRef = useRef('')
      const saveRef = useRef(null)
      draftRef.current = draft
      const startEdit = () => { setDraft(data === null ? '' : String(data.state.text || '')); setEditing(true) }
      const saveEdit = useCallback(async () => {
        if (busy) return
        setBusy('save')
        try {
          const r = await rpc('tracking.save', { kind: 'state', text: draftRef.current })
          setEditing(false)
          toast(r.changed === true ? '角色状态已保存，旧文件已备份' : '角色状态没有变化')
          await load()
        } catch (e) {
          toast('保存失败：' + String(e.message || e))
        } finally {
          setBusy('')
        }
      }, [busy, load, toast])
      saveRef.current = saveEdit
      useEffect(() => {
        leaveFlow.add('tracking-state-editor', () => ({
          dirty: editing && data !== null && draftRef.current !== String(data.state.text || ''),
          label: '角色状态（手工编辑）',
          save: () => (saveRef.current === null ? Promise.resolve() : saveRef.current()),
        }))
        return () => leaveFlow.add('tracking-state-editor', null)
      }, [editing, data])
      const sync = useCallback(async (ch) => {
        if (!Number.isInteger(ch) || ch <= 0) { toast('还没有可同步的正文，先写一章'); return }
        setBusy('sync')
        try {
          const r = await rpc('tracking.sync', { chapter: ch, force: true })
          toast('第' + String(ch) + '章已同步：状态 ' + String(r.states || 0) + ' 条 · 时间线 ' + String(r.timeline || 0) + ' 条 · 人物卡 +' + String(r.cardsCreated || 0) + '/' + String(r.cardsUpdated || 0) + ' · 道具 ' + String(r.props || 0) + ' 条')
        } catch (e) {
          toast('同步失败：' + String(e.message || e))
        } finally {
          setBusy('')
          await load()
        }
      }, [load, toast])
      const rows = data !== null && data.state !== undefined && Array.isArray(data.state.rows) ? data.state.rows : []
      const fields = ['位置', '身体', '情绪', '目标', '已知信息']
      const el = React.createElement
      if (data === null) return el(Empty, null, loading ? '读取角色状态…' : '角色状态读取失败')
      return el(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 8 } },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 } },
          el('div', { style: { fontSize: 14, fontWeight: 700 } }, '🧍 角色状态'),
          el('div', { style: { fontSize: 11, color: C.sub } }, '每个角色在第 N 章结束时的位置 / 身体 / 情绪 / 目标 / 已知信息'),
          el('div', { style: { flex: 1 } }),
          editing
            ? el('button', { onClick: () => { setEditing(false); setDraft('') }, disabled: busy === 'save', style: btn() }, '取消')
            : null,
          editing
            ? el('button', { onClick: () => void saveEdit(), disabled: busy === 'save', style: btn('primary') }, busy === 'save' ? '保存中…' : '保存')
            : el('button', { onClick: startEdit, disabled: busy !== '', style: btn('primary') }, '✎ 编辑记录'),
        ),
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 0, fontSize: 11, color: C.sub, lineHeight: 1.7 } },
          '正文保存、合稿、修稿后会自动更新；也可手动补同步。当前文件：',
          el('span', { style: { fontFamily: 'monospace' } }, String(data.state.rel || '追踪/角色状态.md')),
          data.state.exists === false ? el(Chip, { tone: C.warn }, '还没落盘，保存时会创建') : null,
        ),
        editing
          ? el(
              'div',
              { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 } },
              el('div', { style: { fontSize: 11, color: C.sub } }, '直接编辑 Markdown 表格；保存后立即用于写作包和查看页。'),
              el('textarea', {
                value: draft,
                onChange: (e) => setDraft(e.target.value),
                spellCheck: false,
                style: { ...areaStyle, flex: 1, minHeight: 0, resize: 'none', padding: '10px 12px', fontFamily: 'monospace', fontSize: 12 },
              }),
            )
          : el(
              'div',
              { style: { flexShrink: 0, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              el(TrackingSyncControls, { state, data, busy, chapter, setChapter, onSync: sync, onRefresh: load }),
            ),
        editing
          ? null
          : el(
              'div',
              { style: { flex: 1, minHeight: 0, overflow: 'auto', paddingRight: 4 } },
              rows.length === 0
                ? el(
                    Empty,
                    null,
                    '还没有角色状态记录。正文保存并自动追踪后会出现；也可以点右上角「编辑」手写，或先点「同步本章」。',
                  )
                : el(
                    'div',
                    { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 10 } },
                    ...rows.map((r, i) =>
                      el(
                        'div',
                        { key: String(r['角色'] || i), style: { ...cardStyle, padding: '10px 12px', borderLeft: '3px solid ' + C.accent, minWidth: 0 } },
                        el(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 } },
                          el('span', { style: { fontSize: 13.5, fontWeight: 700 } }, String(r['角色'] || '未命名')),
                          el(Chip, null, '当前状态'),
                        ),
                        ...fields.map((f) =>
                          el(
                            'div',
                            { key: f, style: { display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.7, borderTop: '1px solid ' + C.border, padding: '4px 0' } },
                            el('span', { style: { color: C.sub, width: 58, flexShrink: 0 } }, f),
                            el('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word', whiteSpace: 'pre-wrap' } }, String(r[f] || '—')),
                          ),
                        ),
                      ),
                    ),
                  ),
            ),
      )
    }

    function TimelineGraph({ events, threads, selected, onSelect }) {
      const el = React.createElement
      const chapters = [...new Set(events.map((e) => e.chapter))].sort((a, b) => a - b)
      const branches = threads.filter((t) => t !== '主线')
      const offsets = new Map([['主线', 0]])
      branches.forEach((t, i) => {
        const lane = Math.floor(i / 2) + 1
        const side = i % 2 === 0 ? -1 : 1
        offsets.set(t, side * lane * 96)
      })
      const allOffsets = [...offsets.values()]
      const minOff = Math.min(0, ...allOffsets)
      const maxOff = Math.max(0, ...allOffsets)
      const nodeW = 220
      const nodeH = 74
      const topGap = 32
      const mainY = topGap + nodeH / 2 - minOff
      const height = mainY + maxOff + nodeH / 2 + 46
      const colW = 280
      const leftPad = 40
      const width = Math.max(760, leftPad * 2 + (Math.max(1, chapters.length) - 1) * colW + nodeW)
      const centers = new Map(chapters.map((ch, i) => [ch, leftPad + nodeW / 2 + i * colW]))
      const colorOf = (t) => (t === '主线' ? TRACKING_BRANCH_COLORS[0] : TRACKING_BRANCH_COLORS[1 + ((branches.indexOf(t) % (TRACKING_BRANCH_COLORS.length - 1) + (TRACKING_BRANCH_COLORS.length - 1)) % (TRACKING_BRANCH_COLORS.length - 1))])
      const nodes = []
      for (const ch of chapters) {
        const cx = centers.get(ch)
        for (const t of threads) {
          const evs = events.filter((e) => e.chapter === ch && e.thread === t)
          if (evs.length === 0) continue
          const cy = mainY + (offsets.get(t) || 0)
          nodes.push({ id: String(ch) + '|' + t, chapter: ch, title: evs[0].title, thread: t, cx, cy, x: cx - nodeW / 2, y: cy - nodeH / 2, w: nodeW, h: nodeH, events: evs })
        }
      }
      const byId = new Map(nodes.map((n) => [n.id, n]))
      const paths = []
      // 主线脊柱
      for (let i = 1; i < chapters.length; i += 1) {
        const x1 = centers.get(chapters[i - 1])
        const x2 = centers.get(chapters[i])
        paths.push(el('path', { key: 'main' + i, d: 'M ' + x1 + ' ' + mainY + ' C ' + (x1 + 60) + ' ' + mainY + ', ' + (x2 - 60) + ' ' + mainY + ', ' + x2 + ' ' + mainY, fill: 'none', stroke: colorOf('主线'), strokeWidth: 2.5, opacity: 0.75 }))
      }
      // 支线汇入本章主线锚点 + 同一支线跨章相连
      for (const n of nodes) {
        if (n.thread === '主线') continue
        const cx = centers.get(n.chapter)
        const color = colorOf(n.thread)
        paths.push(el('path', { key: 'join' + n.id, d: 'M ' + cx + ' ' + mainY + ' C ' + cx + ' ' + (mainY + n.cy) / 2 + ', ' + n.cx + ' ' + (mainY + n.cy) / 2 + ', ' + n.cx + ' ' + n.cy, fill: 'none', stroke: color, strokeWidth: 1.5, opacity: 0.7, strokeDasharray: '4 4' }))
      }
      for (const t of branches) {
        let prev = null
        for (const ch of chapters) {
          const cur = byId.get(String(ch) + '|' + t) || null
          if (prev !== null && cur !== null) {
            paths.push(el('path', { key: 'lane' + t + ch, d: 'M ' + prev.cx + ' ' + prev.cy + ' C ' + (prev.cx + 70) + ' ' + prev.cy + ', ' + (cur.cx - 70) + ' ' + cur.cy + ', ' + cur.cx + ' ' + cur.cy, fill: 'none', stroke: colorOf(t), strokeWidth: 1.5, opacity: 0.55, strokeDasharray: '5 5' }))
          }
          prev = cur
        }
      }
      const dots = chapters.filter((ch) => !nodes.some((n) => n.chapter === ch && n.thread === '主线')).map((ch) => el('circle', { key: 'dot' + ch, cx: centers.get(ch), cy: mainY, r: 4, fill: colorOf('主线'), opacity: 0.7 }))
      return el(
        'div',
        { style: { overflowX: 'auto', overflowY: 'hidden', background: C.bg, border: '1px solid ' + C.border, borderRadius: 10, padding: '2px 0' } },
        el(
          'svg',
          { width, height, viewBox: '0 0 ' + width + ' ' + height, style: { display: 'block', minWidth: width, fontFamily: 'inherit' } },
          ...paths,
          ...dots,
          ...nodes.map((n) => {
            const color = colorOf(n.thread)
            const sel = selected === n.id
            const first = n.events[0]
            const label = '第' + String(n.chapter) + '章 · ' + (n.thread === '主线' ? '主线' : n.thread.replace(/^支线·?/u, '支线 · ') || '支线')
            const timePrefix = first.time === '' ? '' : first.time + '：'
            const text = timePrefix + first.event
            const line1 = text.length > 16 ? text.slice(0, 16) : text
            const line2 = text.length > 16 ? (text.length > 32 ? text.slice(16, 32) + '…' : text.slice(16)) : ''
            return el(
              'g',
              { key: n.id, onClick: () => onSelect(n.id), style: { cursor: 'pointer' } },
              el('title', null, n.events.map((e) => (e.time ? e.time + '：' : '') + e.event).join('\n')),
              el('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 11, fill: C.card, stroke: color, strokeWidth: sel ? 2.6 : 1.4, opacity: 1 }),
              el('rect', { x: n.x, y: n.y, width: n.w, height: 17, rx: 8, fill: color, opacity: 0.16 }),
              el('text', { x: n.x + 11, y: n.y + 13, fontSize: 10.2, fontWeight: 700, fill: color }, label.slice(0, 22)),
              el('text', { x: n.x + 11, y: n.y + 36, fontSize: 11, fill: C.text }, line1),
              line2 === '' ? null : el('text', { x: n.x + 11, y: n.y + 54, fontSize: 11, fill: C.text }, line2),
              n.events.length > 1 ? el('text', { x: n.x + n.w - 10, y: n.y + 13, textAnchor: 'end', fontSize: 9.5, fill: color }, '+' + String(n.events.length - 1)) : null,
            )
          }),
        ),
      )
    }

    function TimelinePage({ state, toast }) {
      const { data, loading, load } = useTrackingOverview(toast)
      const [view, setView] = useState('graph')
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState('')
      const [chapter, setChapter] = useState(0)
      const [selected, setSelected] = useState('')
      const draftRef = useRef('')
      const saveRef = useRef(null)
      draftRef.current = draft
      const startEdit = () => { setDraft(data === null ? '' : String(data.timeline.text || '')); setEditing(true) }
      const saveEdit = useCallback(async () => {
        if (busy) return
        setBusy('save')
        try {
          const r = await rpc('tracking.save', { kind: 'timeline', text: draftRef.current })
          setEditing(false)
          toast(r.changed === true ? '时间线已保存，旧文件已备份' : '时间线没有变化')
          await load()
        } catch (e) {
          toast('保存失败：' + String(e.message || e))
        } finally {
          setBusy('')
        }
      }, [busy, load, toast])
      saveRef.current = saveEdit
      useEffect(() => {
        leaveFlow.add('tracking-timeline-editor', () => ({
          dirty: editing && data !== null && draftRef.current !== String(data.timeline.text || ''),
          label: '时间线（手工编辑）',
          save: () => (saveRef.current === null ? Promise.resolve() : saveRef.current()),
        }))
        return () => leaveFlow.add('tracking-timeline-editor', null)
      }, [editing, data])
      const sync = useCallback(async (ch) => {
        if (!Number.isInteger(ch) || ch <= 0) { toast('还没有可同步的正文，先写一章'); return }
        setBusy('sync')
        try {
          const r = await rpc('tracking.sync', { chapter: ch, force: true })
          toast('第' + String(ch) + '章已同步：状态 ' + String(r.states || 0) + ' 条 · 时间线 ' + String(r.timeline || 0) + ' 条 · 人物卡 +' + String(r.cardsCreated || 0) + '/' + String(r.cardsUpdated || 0) + ' · 道具 ' + String(r.props || 0) + ' 条')
        } catch (e) {
          toast('同步失败：' + String(e.message || e))
        } finally {
          setBusy('')
          await load()
        }
      }, [load, toast])
      const el = React.createElement
      if (data === null) return el(Empty, null, loading ? '读取时间线…' : '时间线读取失败')
      const events = data.timeline !== undefined && Array.isArray(data.timeline.events) ? data.timeline.events : []
      const threads = data.timeline !== undefined && Array.isArray(data.timeline.threads) ? data.timeline.threads : ['主线']
      const chapters = [...new Set(events.map((e) => e.chapter))].sort((a, b) => a - b)
      const firstThreads = threads.slice(0, 7)
      const selectedEvent = events.find((e) => e.id === selected) || null
      const selectedNodeEvents = selected === '' ? [] : events.filter((e) => String(e.chapter) + '|' + e.thread === selected)
      return el(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 8 } },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 } },
          el('div', { style: { fontSize: 14, fontWeight: 700 } }, '🧭 时间线'),
          el('div', { style: { fontSize: 11, color: C.sub } }, '主线贯通，支线分叉再汇回；随正文同步'),
          el('div', { style: { flex: 1 } }),
          editing
            ? el('button', { onClick: () => { setEditing(false); setDraft('') }, disabled: busy === 'save', style: btn() }, '取消')
            : null,
          editing
            ? el('button', { onClick: () => void saveEdit(), disabled: busy === 'save', style: btn('primary') }, busy === 'save' ? '保存中…' : '保存')
            : el('button', { onClick: startEdit, disabled: busy !== '', style: btn('primary') }, '✎ 编辑记录'),
        ),
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 0, fontSize: 11, color: C.sub, lineHeight: 1.7 } },
          '自动同步主线与支线；当前文件：',
          el('span', { style: { fontFamily: 'monospace' } }, String(data.timeline.rel || '追踪/时间线.md')),
          data.timeline.exists === false ? el(Chip, { tone: C.warn }, '还没落盘，保存时会创建') : null,
        ),
        editing
          ? el(
              'div',
              { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 } },
              el('div', { style: { fontSize: 11, color: C.sub } }, '支线写法：- [支线·支线名][角色：角色名] 时间：事件；不写标签默认主线。保存后下方网状图会按新内容重绘。'),
              el('textarea', {
                value: draft,
                onChange: (e) => setDraft(e.target.value),
                spellCheck: false,
                style: { ...areaStyle, flex: 1, minHeight: 0, resize: 'none', padding: '10px 12px', fontFamily: 'monospace', fontSize: 12 },
              }),
            )
          : el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 0 } },
              el(TrackingSyncControls, { state, data, busy, chapter, setChapter, onSync: sync, onRefresh: load }),
              el('div', { style: { display: 'flex', border: '1px solid ' + C.border, borderRadius: 8, overflow: 'hidden' } },
                el('button', { onClick: () => setView('graph'), style: { ...btn(view === 'graph' ? 'primary' : ''), border: 'none', borderRadius: 0, padding: '5px 10px' } }, '🕸 网状图'),
                el('button', { onClick: () => setView('list'), style: { ...btn(view === 'list' ? 'primary' : ''), border: 'none', borderRadius: 0, padding: '5px 10px' } }, '☰ 记录'),
              ),
            ),
        editing
          ? null
          : el(
              'div',
              { style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 4 } },
              events.length === 0
                ? el(Empty, null, '时间线还没有记录。正文保存后会自动追踪；也可以点「同步本章」或右上角「编辑」手写。')
                : view === 'graph'
                  ? el(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                      el(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: C.sub } },
                        el('span', { style: { fontWeight: 600, color: C.text } }, String(chapters.length) + ' 章 · ' + String(events.length) + ' 个事件'),
                        ...firstThreads.map((t, i) =>
                          el('span', { key: t, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
                            el('span', { style: { width: 8, height: 8, borderRadius: 99, background: i === 0 ? TRACKING_BRANCH_COLORS[0] : TRACKING_BRANCH_COLORS[1 + ((i - 1) % (TRACKING_BRANCH_COLORS.length - 1))] } }),
                            t,
                          ),
                        ),
                        threads.length > 7 ? el('span', null, '…另有 ' + String(threads.length - 7) + ' 条支线') : null,
                      ),
                      el(TimelineGraph, { events, threads, selected, onSelect: setSelected }),
                      selectedNodeEvents.length > 0
                        ? el(
                            'div',
                            { style: { ...cardStyle, padding: '10px 12px' } },
                            el('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 } },
                              el('span', { style: { fontWeight: 700, fontSize: 12.5 } }, '第' + String(selectedNodeEvents[0].chapter) + '章 ' + String(selectedNodeEvents[0].title || '')),
                              el(Chip, null, selectedNodeEvents[0].thread),
                            ),
                            ...selectedNodeEvents.map((ev) =>
                              el('div', { key: ev.id, style: { fontSize: 12, lineHeight: 1.8, borderTop: '1px solid ' + C.border, padding: '5px 0' } },
                                ev.time ? el('span', { style: { color: C.sub, marginRight: 6 } }, ev.time) : null,
                                ev.event,
                                ...(ev.characters.length > 0 ? ev.characters.map((name) => el(Chip, { key: name, style: { marginLeft: 4 } }, name)) : []),
                              ),
                            ),
                          )
                        : el('div', { style: { fontSize: 11, color: C.sub } }, '点图中任意节点，查看该章该条线的完整事件。'),
                    )
                  : el(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                      ...chapters.map((ch) => {
                        const evs = events.filter((e) => e.chapter === ch)
                        return el(
                          'div',
                          { key: ch, style: { ...cardStyle, padding: '10px 12px' } },
                          el('div', { style: { fontSize: 12.5, fontWeight: 700, marginBottom: 2 } }, '第' + String(ch) + '章 ' + String(evs[0].title || '')),
                          ...evs.map((ev) =>
                            el('div', { key: ev.id, style: { display: 'flex', gap: 8, alignItems: 'flex-start', borderTop: '1px solid ' + C.border, padding: '6px 0' } },
                              el('span', { style: { flexShrink: 0, fontSize: 10.5, color: ev.thread === '主线' ? TRACKING_BRANCH_COLORS[0] : C.sub, border: '1px solid ' + C.border, borderRadius: 99, padding: '0 6px', marginTop: 1 } }, ev.thread),
                              el('div', { style: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 1.75, wordBreak: 'break-word' } },
                                ev.time ? el('span', { style: { color: C.sub, marginRight: 6 } }, ev.time) : null,
                                ev.event,
                                ...(ev.characters.length > 0 ? ev.characters.map((name) => el('span', { key: name, style: { marginLeft: 5, fontSize: 10.5, color: C.sub } }, '· ' + name)) : []),
                              ),
                            ),
                          ),
                        )
                      }),
                    ),
            ),
      )
    }

    function PackPage({ state, toast }) {
      const chapters = state === null || state.chapters === undefined ? [] : state.chapters || []
      const latest = chapters.length === 0 ? 1 : Math.max(...chapters.map((c) => Number(c.chapter) || 1))
      const [chapter, setChapter] = useState(latest)
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [tab, setTab] = useState('full')
      const load = useCallback(async () => {
        setLoading(true)
        try {
          const d = await rpc('pack.preview', { chapter: Number(chapter) || 1, full: true })
          setData(d)
        } catch (e) {
          toast(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [chapter, toast])
      useEffect(() => { void load() }, [load])
      useEffect(() => {
        const on = () => void load()
        window.addEventListener('novel-studio:refresh', on)
        return () => window.removeEventListener('novel-studio:refresh', on)
      }, [load])
      const el = React.createElement
      const sections = data !== null && Array.isArray(data.sections) ? data.sections : []
      const extras = data !== null && Array.isArray(data.extras) ? data.extras : []
      const text = data === null ? '' : tab === 'full' ? String(data.fullText || '') : String(data.text || '')
      return el(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 8 } },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 } },
          el('div', { style: { fontSize: 14, fontWeight: 700 } }, '📦 写作包'),
          el('div', { style: { fontSize: 11, color: C.sub } }, '实际投喂材料：核心写作包 + 世界涌现 + 写作规则 + 角色预演'),
          el('div', { style: { flex: 1 } }),
          el('span', { style: { fontSize: 11.5, color: C.sub } }, '章'),
          el('input', {
            type: 'number', min: 1, value: chapter,
            onChange: (e) => setChapter(Math.max(1, Number(e.target.value) || 1)),
            style: { ...inputStyle, width: 62, padding: '3px 6px' },
          }),
          el('button', { onClick: () => void load(), disabled: loading, style: btn('primary') }, loading ? '读取中…' : '↻ 读取'),
          el('button', { onClick: () => { void copyText(text).then(() => toast('已复制 ' + String(text.length) + ' 字符')).catch((e) => toast(String(e.message || e))) }, disabled: text === '', style: btn() }, '复制'),
        ),
        data === null
          ? el(Empty, null, loading ? '读取写作包…' : '写作包读取失败')
          : el(
              'div',
              { style: { display: 'flex', gap: 10, flex: 1, minHeight: 0 } },
              el(
                'div',
                { style: { width: 285, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 } },
                el(
                  'div',
                  { style: { ...cardStyle, padding: '9px 11px', flexShrink: 0, fontSize: 11.5, color: C.sub, lineHeight: 1.75 } },
                  el('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
                    el(Chip, { tone: C.accent }, '核心包 ' + String(data.chars || 0) + ' 字'),
                    el(Chip, null, '完整材料 ' + String(data.fullChars || 0) + ' 字'),
                  ),
                  '本章用到的人物：' + (data.info && data.info.people && Array.isArray(data.info.people.used) ? data.info.people.used.join('、') : '—'),
                ),
                el(
                  'div',
                  { style: { ...cardStyle, padding: '9px 11px', flex: 1, minHeight: 0, overflow: 'auto' } },
                  el('div', { style: { fontSize: 11, fontWeight: 700, color: C.sub, marginBottom: 4 } }, '核心写作包 · ' + String(sections.length) + ' 节'),
                  ...sections.map((s) => el('div', { key: s.id, style: { display: 'flex', gap: 6, alignItems: 'baseline', padding: '3px 0', borderTop: '1px solid ' + C.border, fontSize: 11.5, lineHeight: 1.6 } },
                    el('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word' } }, String(s.label || s.id)),
                    s.trimmed === true ? el('span', { style: { fontSize: 10, color: C.warn } }, '已裁') : null,
                    el('span', { style: { fontSize: 10.5, color: C.sub, flexShrink: 0 } }, String(s.chars || 0) + ' 字'),
                  )),
                  el('div', { style: { fontSize: 11, fontWeight: 700, color: C.sub, margin: '8px 0 4px' } }, '额外注入 · ' + String(extras.length) + ' 块'),
                  ...extras.map((x) => el('div', { key: x.key, style: { display: 'flex', gap: 6, alignItems: 'baseline', padding: '3px 0', borderTop: '1px solid ' + C.border, fontSize: 11.5, lineHeight: 1.6 } },
                    el('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word' } }, String(x.label || x.key)),
                    el('span', { style: { fontSize: 10.5, color: C.sub, flexShrink: 0 } }, String(x.chars || 0) + ' 字'),
                  )),
                ),
              ),
              el(
                'div',
                { style: { ...cardStyle, flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' } },
                el(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 2, padding: '6px 8px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
                  el('button', { onClick: () => setTab('full'), style: { ...btn(tab === 'full' ? 'primary' : ''), padding: '3px 10px', fontSize: 11.5 } }, '完整注入材料'),
                  el('button', { onClick: () => setTab('pack'), style: { ...btn(tab === 'pack' ? 'primary' : ''), padding: '3px 10px', fontSize: 11.5 } }, '核心写作包'),
                  el('div', { style: { flex: 1 } }),
                  el('span', { style: { fontSize: 10.5, color: C.sub } }, '第 ' + String(data.chapter || chapter) + ' 章 · ' + String(text.length) + ' 字符'),
                ),
                el('pre', { style: { flex: 1, minHeight: 0, overflow: 'auto', margin: 0, padding: '10px 12px', background: C.bg, color: C.text, fontFamily: 'inherit', fontSize: 11.8, lineHeight: 1.85, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, text),
              ),
            ),
      )
    }

    // ══════════════════════════════════════════════════════════
    // 外壳
    // ══════════════════════════════════════════════════════════
    const PAGES = [
      { id: 'overview', icon: '🏠', label: '总览' },
      { id: 'chapters', icon: '📖', label: '章节' },
      { id: 'drafts', icon: '✍️', label: '候选稿' },
      { id: 'revision', icon: '📝', label: '修稿' },
      { id: 'review', icon: '🔎', label: '审稿' },
      { id: 'feedback', icon: '🚫', label: '误判库' },
      { id: 'trash', icon: '🗑', label: '回收站' },
      { id: 'plot', icon: '📈', label: '情节' },
      { id: 'relations', icon: '🕸️', label: '关系网' },
      { id: 'state', icon: '🧍', label: '角色状态' },
      { id: 'timeline', icon: '🧭', label: '时间线' },
      { id: 'pack', icon: '📦', label: '写作包' },
      { id: 'rules', icon: '📌', label: '指令' },
      { id: 'profile', icon: '📋', label: '偏好档案' },
      { id: 'memory', icon: '🗄', label: '总数据库' },
      { id: 'emergence', icon: '🌊', label: '世界涌现' },
      { id: 'files', icon: '📁', label: '设定' },
      { id: 'settings', icon: '⚙️', label: '设置' },
    ]

    function Studio() {
      const [page, setPage] = useState('overview')
      const [state, setState] = useState(null)
      const [loading, setLoading] = useState(true)
      const [notice, setNotice] = useState('')
      const [bookPicker, setBookPicker] = useState(false)
      const [refreshing, setRefreshing] = useState(false)
      // 切页面时的未保存确认（就地弹，不依赖外层浮层）
      const [pageAsk, setPageAsk] = useState(null)
      // 版本检查：null=检查中；outdated=有新版本（黄灯）；latest=最新（绿灯）
      const [update, setUpdate] = useState(null)
      const [updateBusy, setUpdateBusy] = useState(false)
      const themePref = state !== null && state.config !== undefined ? normalizeThemePref(state.config.theme) : 'system'
      const themeBrightnessPref = state !== null && state.config !== undefined ? normalizeThemeBrightness(state.config.themeBrightness) : 0.9
      const theme = useTheme()
      useEffect(() => {
        setThemePref(themePref)
      }, [themePref])
      useEffect(() => {
        setThemeBrightness(themeBrightnessPref)
      }, [themeBrightnessPref])

      /** 切页前先问：有脏就挂起，没有就直接切 */
      const gotoPage = (id) => {
        if (id === page) return
        const dirty = typeof leaveFlow.dirtyOnes === 'function' ? leaveFlow.dirtyOnes() : []
        if (dirty.length === 0) {
          setPage(id)
          return
        }
        setPageAsk({ target: id, dirty })
      }

      const refresh = useCallback(async () => {
        try {
          const d = await rpc('state', { force: true })
          setState(d)
        } catch (e) {
          setNotice(String(e.message || e))
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => {
        void refresh()
      }, [refresh])

      /** 向宿主查 npm 上的最新版本。返回结果，方便点击后 toast 说明。 */
      const checkUpdate = useCallback(async (force) => {
        setUpdateBusy(true)
        let d = null
        try {
          d = await rpc('update.check', { force: force === true })
        } catch (e) {
          d = { ok: false, status: 'unknown', error: String(e.message || e) }
        }
        setUpdate(d)
        setUpdateBusy(false)
        return d
      }, [])

      useEffect(() => {
        void checkUpdate(false)
        // 版本号在左下角常驻显示；每 30 分钟重新查一次，点击版本号也能立即重查。
        const timer = window.setInterval(() => {
          void checkUpdate(false)
        }, 30 * 60 * 1000)
        return () => window.clearInterval(timer)
      }, [checkUpdate])

      const toast = useCallback((msg) => {
        setNotice(msg)
        window.setTimeout(() => setNotice(''), 6000)
      }, [])

      const title = state !== null && state.project !== null ? state.project.name : '未识别作品'
      const totals = state !== null && state.totals !== undefined ? state.totals : { chapters: 0, chars: 0 }

      // 界面缩放：用 zoom 整体放大导航与小字
      const scale = state !== null && state.config !== undefined && state.config.uiScale !== undefined ? Number(state.config.uiScale) : 1
      const safeScale = Number.isFinite(scale) && scale >= 0.8 && scale <= 1.6 ? scale : 1

      const updateStatus = update === null ? 'checking' : String(update.status || 'unknown')
      const updateDot =
        updateStatus === 'outdated'
          ? { color: C.warn, title: '发现新版本 v' + String(update.latest) + '（当前 v' + String(update.current) + '），点击重新检查' }
          : updateStatus === 'latest'
            ? { color: C.ok, title: '已是最新版本 v' + String(update.current) + '，点击重新检查' }
            : updateStatus === 'checking'
              ? { color: C.sub, title: '正在检查更新…' }
              : { color: C.sub, title: '暂时没查到最新版本' + (update !== null && update.error ? '：' + String(update.error) : '') + '，点击重试' }

      return React.createElement(
        'div',
        { style: { ...theme.vars, colorScheme: theme.effective, display: 'flex', height: '100%', minHeight: 0, background: C.bg, color: C.text, fontSize: 13, zoom: safeScale } },
        bookPicker
          ? React.createElement(DirPicker, {
              kind: 'project',
              initial: state !== null && state.project !== null ? String(state.project.dir) : '',
              onPick: (v) => {
                void (async () => {
                  try {
                    const r = await rpc('book.switch', { projectDir: v })
                    toast('已切到「' + String(r.name) + '」，下一章候选目录：第' + String(r.nextChapter) + '章')
                    await refresh()
                  } catch (e) {
                    toast(String(e.message || e))
                  }
                })()
              },
              onClose: () => setBookPicker(false),
              toast,
            })
          : null,
        // 左导航
        React.createElement(
          'div',
          { style: { width: 148, flexShrink: 0, borderRight: '1px solid ' + C.border, background: C.card, display: 'flex', flexDirection: 'column', padding: '8px 6px' } },
          React.createElement('div', { style: { fontSize: 12.5, fontWeight: 700, padding: '2px 8px 10px' } }, '📚 小说工坊'),
          ...PAGES.map((p) =>
            React.createElement(
              'button',
              {
                key: p.id,
                'data-page': p.id,
                onClick: () => gotoPage(p.id),
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  textAlign: 'left',
                  border: 'none',
                  background: page === p.id ? 'rgba(10,132,255,0.12)' : 'transparent',
                  color: page === p.id ? C.accent : C.text,
                  fontWeight: page === p.id ? 600 : 400,
                  borderRadius: 8,
                  padding: '6px 8px',
                  fontSize: 12,
                  cursor: 'pointer',
                  marginBottom: 2,
                },
              },
              React.createElement('span', null, p.icon),
              React.createElement('span', null, p.label),
            ),
          ),
          React.createElement('div', { style: { flex: 1 } }),
          React.createElement('div', { style: { fontSize: 10.5, color: C.sub, padding: '6px 8px', lineHeight: 1.7 } }, String(totals.chapters) + ' 章 · ' + fmtChars(totals.chars)),
          React.createElement(
            'button',
            {
              onClick: () => {
                void (async () => {
                  const d = await checkUpdate(true)
                  if (d.status === 'outdated') {
                    toast('发现新版本 v' + String(d.latest) + '（当前 v' + String(d.current) + '）；请到 DSH 插件管理中更新')
                  } else if (d.status === 'latest') {
                    toast('已是最新版本 v' + String(d.current))
                  } else {
                    toast('暂时没查到最新版本，稍后再试')
                  }
                })()
              },
              disabled: updateBusy,
              title: updateDot.title,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                border: 'none',
                background: 'transparent',
                color: C.sub,
                padding: '0 8px 4px',
                fontSize: 9.5,
                lineHeight: 1.5,
                cursor: 'pointer',
                textAlign: 'left',
                opacity: 0.78,
              },
            },
            React.createElement('span', {
              style: {
                width: 7,
                height: 7,
                borderRadius: 99,
                background: updateDot.color,
                flexShrink: 0,
                boxShadow: updateStatus === 'outdated' ? '0 0 0 2px rgba(255,159,10,0.2)' : 'none',
              },
            }),
            React.createElement('span', null, VERSION_TEXT),
          ),
          React.createElement('button', { onClick: () => leaveFlow.request(() => setOpen(false)), style: { ...btn('ghost'), fontSize: 11.5, textAlign: 'left' } }, '← 收起工作台'),
        ),
        // 右内容
        React.createElement(
          'div',
          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: '1px solid ' + C.border, background: C.card, flexShrink: 0 } },
            React.createElement(
              'button',
              {
                onClick: () => setBookPicker(true),
                title: '换一本 / 查看识别到的作品',
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  border: '1px solid ' + C.border,
                  background: C.bg,
                  color: C.text,
                  borderRadius: 8,
                  padding: '3px 9px',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  maxWidth: 320,
                },
              },
              React.createElement('span', null, '📚'),
              React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
              React.createElement('span', { style: { fontSize: 10, color: C.sub } }, '▾'),
            ),
            React.createElement('span', { style: { fontSize: 11, color: C.sub } }, String(totals.chapters) + ' 章 · ' + fmtChars(totals.chars)),
            React.createElement('div', { style: { flex: 1 } }),
            React.createElement(
              'button',
              {
                onClick: () => {
                  void (async () => {
                    setRefreshing(true)
                    try {
                      await refresh()
                      // 当前页若有自己独立的数据源（回收站、设定…），也让它重读
                      window.dispatchEvent(new CustomEvent('novel-studio:refresh'))
                      toast('已重新读取：' + String(totals.chapters) + ' 章 · ' + fmtChars(totals.chars))
                    } finally {
                      setRefreshing(false)
                    }
                  })()
                },
                disabled: refreshing,
                style: { ...btn(), padding: '3px 10px', fontSize: 11.5 },
              },
              refreshing ? '↻ 读取中…' : '↻ 刷新',
            ),
          ),
          notice === '' ? null : React.createElement('div', { style: { padding: '7px 16px', fontSize: 11.5, color: C.sub, borderBottom: '1px solid ' + C.border, background: 'rgba(10,132,255,0.06)' } }, notice),
          React.createElement(
            'div',
            { style: { flex: 1, minHeight: 0, padding: 10, overflow: 'hidden' } },
            loading
              ? React.createElement(Empty, null, '读取中…')
              : page === 'overview'
                ? React.createElement(OverviewPage, { state, onRefresh: refresh, toast, onGoto: gotoPage, onPickBook: () => setBookPicker(true) })
              : page === 'chapters'
                ? React.createElement(ChapterPage, { state, onRefresh: refresh, toast })
                : page === 'revision'
                  ? React.createElement(RevisionPage, { state, onRefresh: refresh, toast })
                  : page === 'review'
                    ? React.createElement(ReviewPage, { state, onRefresh: refresh, toast, onGoto: gotoPage })
                  : page === 'feedback'
                    ? React.createElement(FeedbackPage, { toast })
                : page === 'drafts'
                  ? React.createElement(DraftsPage, { state, onRefresh: refresh, toast })
                  : page === 'trash'
                    ? React.createElement(TrashPage, { toast })
                    : page === 'plot'
                    ? React.createElement(PlotPage, { toast, state })
                    : page === 'relations'
                      ? React.createElement(RelationsPage, { toast })
                    : page === 'state'
                      ? React.createElement(StatePage, { state, toast })
                    : page === 'timeline'
                      ? React.createElement(TimelinePage, { state, toast })
                    : page === 'pack'
                      ? React.createElement(PackPage, { state, toast })
                    : page === 'rules'
                      ? React.createElement(RulesPage, { toast })
                    : page === 'profile'
                      ? React.createElement(ProfilePage, { state, onRefresh: refresh, toast })
                      : page === 'memory'
                        ? React.createElement(MemoryPage, { state, toast })
                      : page === 'emergence'
                        ? React.createElement(WorldEmergencePage, { toast })
                      : page === 'files'
                        ? React.createElement(FilesPage, { toast })
                        : React.createElement(SettingsPage, { state, onRefresh: refresh, toast }),
          ),
        ),
        // 切页面的未保存确认（就地渲染，不依赖外层浮层）
        pageAsk === null
          ? null
          : React.createElement(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 960,
                  background: 'rgba(0,0,0,0.38)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 20,
                },
              },
              React.createElement(
                'div',
                {
                  style: {
                    width: 'min(420px, 100%)',
                    background: C.card,
                    color: C.text,
                    border: '1px solid ' + C.border,
                    borderRadius: 12,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
                    padding: 18,
                  },
                },
                React.createElement('div', { style: { fontSize: 13.5, fontWeight: 700, marginBottom: 6 } }, '⚠️ 还有没保存的修改'),
                ...pageAsk.dirty.map((g) =>
                  React.createElement('div', { key: g.id, style: { fontSize: 12, color: C.sub, lineHeight: 1.9 } }, '· ' + String(g.label)),
                ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' } },
                  React.createElement('button', { onClick: () => setPageAsk(null), style: btn() }, '取消'),
                  React.createElement(
                    'button',
                    {
                      onClick: () => {
                        const target = pageAsk.target
                        setPageAsk(null)
                        setPage(target)
                      },
                      style: btn('danger'),
                    },
                    '不保存',
                  ),
                  React.createElement(
                    'button',
                    {
                      onClick: async () => {
                        const ask = pageAsk
                        setPageAsk(null)
                        for (const g of ask.dirty) {
                          try {
                            await g.save()
                          } catch {
                            // 单处保存失败不挡切换
                          }
                        }
                        setPage(ask.target)
                      },
                      style: btn('primary'),
                    },
                    '保存并离开',
                  ),
                ),
              ),
            ),
      )
    }

    /** 侧栏入口按钮 */
    /**
     * 侧栏底部的入口。
     *
     * 这个插槽是「设置旁边的可选动作」，水平排一排，同槽还有别的插件。
     * 所以不能设 width:100%——那会独占整行，把别人挤成竖排。
     * 也不能让文字换行，用 nowrap + flexShrink:0 保持自己的宽度。
     * 侧栏收成 56px 轨道时（wide=false）只留图标。
     */
    function Entry(props) {
      const open = useOpen()
      const wide = props !== null && props !== undefined && props.wide === false ? false : true
      return React.createElement(
        'button',
        {
          onClick: () => setOpen(!open),
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            flexShrink: 0,
            whiteSpace: 'nowrap',
            border: 'none',
            background: open ? 'rgba(10,132,255,0.12)' : 'transparent',
            color: open ? C.accent : 'inherit',
            padding: '6px 7px',
            borderRadius: 7,
            fontSize: 12,
            lineHeight: 1.2,
            cursor: 'pointer',
          },
          title: '小说工坊（点一下打开）',
        },
        React.createElement('span', { style: { fontSize: 13 } }, '📚'),
        wide ? React.createElement('span', null, '小说工坊') : null,
      )
    }

    exports.inject = ['slots']
    exports.apply = function (ctx) {
      ctx.slots.inject('sidebar.footer.action', () =>
        ctx.slots.register({ name: 'sidebar.footer.action', id: 'novel-studio', order: 9, label: () => '小说工坊' }, () => React.createElement(Entry)),
      )
      ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register({ name: 'shell.overlay', id: 'novel-studio-panel', order: 25 }, () =>
          React.createElement(Shell, null),
        ),
      )
    }

    /** 浮层外壳：只管开合，内容交给 Studio */
    function Shell() {
      const open = useOpen()
      const theme = useTheme()
      const [pending, setPending] = useState(leaveFlow.pending)
      /**
       * 第一次打开之前不渲染 Studio（省掉开页面就发请求），
       * 打开过一次之后就**永不卸载**，只用 display 收起。
       * 一卸载，当前页面、开着的候选稿、正在跑的写稿循环全都会被打回初始状态，
       * 表现为「点回来又变成章节页、生成也停了」。
       */
      const [everOpen, setEverOpen] = useState(open === true)

      useEffect(() => leaveFlow.subscribe(() => setPending(leaveFlow.pending)), [])

      useEffect(() => {
        if (open === true && everOpen !== true) setEverOpen(true)
      }, [open, everOpen])

      if (everOpen !== true) return null

      // 未保存确认层：保存 / 不保存 / 取消
      const ask =
        pending === null
          ? null
          : React.createElement(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 980,
                  background: 'rgba(0,0,0,0.45)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 20,
                },
              },
              React.createElement(
                'div',
                {
                  style: {
                    width: 'min(420px, 100%)',
                    background: C.card,
                    color: C.text,
                    border: '1px solid ' + C.border,
                    borderRadius: 12,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
                    padding: 18,
                  },
                },
                React.createElement('div', { style: { fontSize: 13.5, fontWeight: 700, marginBottom: 8 } }, '⚠️ 还有没保存的修改'),
                ...pending.dirty.map((g) =>
                  React.createElement('div', { key: g.id, style: { fontSize: 12.5, color: C.sub, lineHeight: 1.9 } }, '· ' + String(g.label)),
                ),
                React.createElement(
                  'div',
                  { style: { display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' } },
                  React.createElement('button', { onClick: () => leaveFlow.cancel(), style: btn() }, '取消'),
                  React.createElement('button', { onClick: () => leaveFlow.resolveSave(false), style: btn('danger') }, '不保存'),
                  React.createElement('button', { onClick: () => leaveFlow.resolveSave(true), style: btn('primary') }, '保存并离开'),
                ),
              ),
            )
      return React.createElement(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 900,
            background: 'rgba(0,0,0,0.35)',
            display: open === true ? 'flex' : 'none',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          },
          onMouseDown: (e) => {
            if (e.target === e.currentTarget) leaveFlow.request(() => setOpen(false))
          },
        },
        React.createElement(
          'div',
          {
            style: {
              ...theme.vars,
              colorScheme: theme.effective,
              width: 'min(1200px, 90vw)',
              height: 'min(820px, 88vh)',
              background: C.card,
              color: C.text,
              borderRadius: 14,
              border: '1px solid ' + C.border,
              boxShadow: '0 24px 70px rgba(0,0,0,0.35)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            },
          },
          React.createElement(Studio),
          ask,
        ),
      )
    }

    // 注意：不能写 module.exports = {...}——那会把上面挂在 exports 上的
    // apply / inject 一起覆盖掉，宿主就再也拿不到注册入口（表现为「没有 UI 入口」）。
    exports.Entry = Entry
    exports.Studio = Studio
    exports.Shell = Shell
    exports.rpc = rpc

    return module.exports
  },
})
