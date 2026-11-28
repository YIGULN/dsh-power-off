// dsh-power-off — client half
// Renders a power button in the composer toolbar (conversation.input.left slot),
// to the right of the "AI 控制电脑" pill. Polls the host state route and
// drives the armed / countdown / cancelled states.

window.__ModuleLoader__.load({
  id: 'dsh-power-off',
  factory: (require) => {
    const React = require('react')

    const SLOT_NAME = 'conversation.input.left'
    const ENTRY_ID = 'dsh-power-off'
    const ENTRY_ORDER = 25 // just after dsh-windows-mcp's 24
    const STATE_PATH = '/api/dsh-power-off/state'
    const ARM_PATH = '/api/dsh-power-off/arm'
    const DISARM_PATH = '/api/dsh-power-off/disarm'
    const CANCEL_PATH = '/api/dsh-power-off/cancel'
    const STYLE_ID = 'dsh-power-off-style'

    // ---- CSS ----
    const CSS = [
      '.dspo-btn{display:inline-flex;align-items:center;justify-content:center;',
      'width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);',
      'background:transparent;color:var(--dsw-alias-label-secondary);opacity:.5;',
      'cursor:pointer;flex:none;',
      'transition:background-color .1s ease,color .22s ease,opacity .22s ease;}',
      '.dspo-btn:hover{background:var(--dsw-alias-interactive-bg-hover);opacity:.85}',
      '.dspo-btn:active{transform:translateY(.5px)}',
      '.dspo-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);outline-offset:1px}',
      '.dspo-icon{width:16px;height:16px;flex:none}',
      // armed (green, lit): icon only — no ring, no fill
      '.dspo-btn[data-state="armed"]{color:var(--dsw-alias-state-success-primary);opacity:1;background:transparent}',
      '.dspo-btn[data-state="armed"]:hover,.dspo-btn[data-state="armed"]:active{background:transparent;opacity:1}',
      // countdown (pulsing green, still icon only)
      '.dspo-btn[data-state="countdown"]{color:var(--dsw-alias-state-success-primary);opacity:1;',
      'background:transparent;animation:dspo-pulse 1.3s ease-in-out infinite}',
      '.dspo-btn[data-state="countdown"]:hover{background:transparent}',
      // fired (OS shutting down)
      '.dspo-btn[data-state="fired"]{color:var(--dsw-alias-state-success-primary);opacity:1;background:transparent}',
      // cancelled (brief amber flash)
      '.dspo-btn[data-state="cancelled"]{color:var(--dsw-alias-state-warn-primary);opacity:1;background:transparent}',
      // busy (optimistic write in flight)
      '.dspo-btn[data-busy="1"]{opacity:.6;cursor:progress}',
      '@keyframes dspo-pulse{0%,100%{opacity:1}50%{opacity:.42}}',
      '@media (prefers-reduced-motion: reduce){.dspo-btn{animation:none;transition:none}}',
    ].join('')

    function injectStyle() {
      try {
        if (document.getElementById(STYLE_ID)) return
        const el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = CSS
        document.head.appendChild(el)
      } catch (e) {
        console.error('[dsh-power-off] style inject failed', e)
      }
    }

    // ---- power icon (custom SVG) ----
    function powerIcon() {
      return React.createElement('svg', {
        className: 'dspo-icon',
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, [
        // vertical line (the "on" bar)
        React.createElement('path', { key: 'line', d: 'M8 2.5v6' }),
        // arc: circle with a gap at the top
        React.createElement('path', { key: 'arc', d: 'M5.42 4.81A4.5 4.5 0 1 0 10.58 4.81' }),
      ])
    }

    // ---- helpers ----
    function apiUrl(path) {
      try {
        return new URL(path, document.baseURI).pathname
      } catch {
        return path
      }
    }

    function post(path) {
      return fetch(apiUrl(path), {
        method: 'POST',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      }).then((r) => r.ok ? r.json() : Promise.reject(new Error('http ' + r.status)))
    }

    // ---- state mapping ----
    function displayState(view, flash) {
      const s = view.state
      if (!s) return 'off'
      if (s.state === 'fired') return 'fired'
      if (s.state === 'countdown') return 'countdown'
      if (s.armed) return 'armed'
      if (flash && flash.type === 'cancelled' && Date.now() - flash.at < 2000) return 'cancelled'
      return 'off'
    }

    function tooltip(view) {
      const s = view.state
      if (!s) return '自动关机（未激活）'
      if (s.state === 'fired') return '系统正在关机…'
      if (s.state === 'countdown') {
        const remain = Math.max(0, Math.ceil((s.deadline - Date.now()) / 1000))
        return `任务完成，${remain} 秒后关机 · 点击取消`
      }
      if (s.armed) return '已激活：任务完成后自动关机 · 点击取消'
      if (s.lastSkip && Date.now() - s.lastSkip.at < 6000) return s.lastSkip.reason
      return '自动关机（未激活）· 点击激活'
    }

    // ---- component ----
    function PowerButton(props) {
      const [view, setView] = React.useState({ phase: 'loading', state: null })
      const [flash, setFlash] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const busyRef = React.useRef(false)

      const load = React.useCallback(() => {
        fetch(apiUrl(STATE_PATH), { cache: 'no-store', headers: { accept: 'application/json' } })
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error('http ' + r.status))))
          .then((s) => {
            if (busyRef.current) return // don't clobber optimistic state
            setView({ phase: 'ok', state: s })
          })
          .catch((e) => {
            if (busyRef.current) return
            setView((v) => ({ phase: 'error', state: v.state, error: e.message }))
          })
      }, [])

      // poll every 1s
      React.useEffect(() => {
        injectStyle()
        load()
        const t = window.setInterval(load, 1000)
        return () => window.clearInterval(t)
      }, [load])

      // flash expiry
      React.useEffect(() => {
        if (!flash) return
        const t = window.setTimeout(() => setFlash(null), 2200)
        return () => window.clearTimeout(t)
      }, [flash])

      const s = view.state
      const ds = displayState(view, flash)

      function onClick() {
        if (busyRef.current) return
        if (!s) return // still loading; ignore
        busyRef.current = true
        setBusy(true)
        let p
        if (s.state === 'countdown') {
          p = post(CANCEL_PATH) // cancel the OS countdown
        } else if (s.armed) {
          p = post(DISARM_PATH) // cancel auto-shutdown
        } else {
          p = post(ARM_PATH) // arm
        }
        p.then((res) => {
          if (res && res.ok === false) {
            // cancelled
            setFlash({ type: 'cancelled', at: Date.now() })
          }
          // refresh from host
          load()
        }).catch((e) => {
          console.error('[dsh-power-off] action failed', e)
          load()
        }).finally(() => {
          busyRef.current = false
          setBusy(false)
        })
      }

      return React.createElement('button', {
        className: 'dspo-btn',
        type: 'button',
        'data-state': ds,
        'data-busy': busy ? '1' : undefined,
        role: 'switch',
        'aria-checked': ds === 'armed' || ds === 'countdown' || ds === 'fired',
        'aria-label': tooltip(view),
        title: tooltip(view),
        onClick,
      }, powerIcon())
    }

    // ---- slot registration ----
    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          ctx.slots.inject(SLOT_NAME, () =>
            ctx.slots.register(
              {
                name: SLOT_NAME,
                id: ENTRY_ID,
                order: ENTRY_ORDER,
                label: () => '自动关机',
                inject: (sessionId) => ({ sessionId }),
              },
              (props) => React.createElement(PowerButton, props),
            )
          )
        } catch (e) {
          console.error('[dsh-power-off] slot register failed', e)
        }
      },
    }
  },
})
