const app = document.getElementById('app')
const viewport = window.visualViewport

if (app && viewport) {
  const phone = matchMedia('(width <= 700px)')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const appleTouch = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const layout = document.documentElement
  const deskKeyboard = 'data-desk-chat-keyboard'
  const reportKeyboard = 'data-report-chat-keyboard'
  const deskField = '.workspace .rail-ai .chart-chat .chat-composer-field'
  const reportField = '#market-analysis-view .analysis-chat .chat-composer-field'
  const aiHome = ':scope > .workspace[data-mobile-page="ai"]:not(.parked):not(:has(.chart-chat[data-expanded]))'
  let field, chat, workspace, frame, panelMotion, tap, focusScroll
  let scrollReturn
  let restingHeight = layout.clientHeight
  let layoutWidth = layout.clientWidth
  let settleUntil = 0

  const state = new MutationObserver(queue)

  function queue() {
    frame ??= requestAnimationFrame(update)
  }

  function stopScrollReturn() {
    if (!scrollReturn) return
    const { desk, frame } = scrollReturn
    cancelAnimationFrame(frame)
    desk.style.removeProperty('--desk-chat-return-space')
    delete desk.dataset.deskChatRestoring
    delete desk.dataset.deskChatScroll
    scrollReturn = null
  }

  function restoreScroll(desk, top) {
    stopScrollReturn()
    const from = desk.scrollTop
    if (reducedMotion.matches || Math.abs(from - top) < 1) {
      desk.style.removeProperty('--desk-chat-return-space')
      delete desk.dataset.deskChatScroll
      desk.scrollTop = top
      return
    }
    desk.dataset.deskChatRestoring = ''
    desk.dataset.deskChatScroll = top
    const start = performance.now()
    const returning = scrollReturn = { desk, frame: requestAnimationFrame(step) }
    function step(time) {
      if (!phone.matches || !desk.querySelector(aiHome)) return stopScrollReturn()
      const progress = Math.max(0, Math.min(1, (time - start) / 260))
      if (progress >= 1 || reducedMotion.matches) {
        stopScrollReturn()
        desk.scrollTop = top
        return
      }
      desk.scrollTop = top + (from - top) * (1 - progress) ** 3
      returning.frame = requestAnimationFrame(step)
    }
  }

  function resizePanel(height, time) {
    const rail = chat.closest('.rail-ai')
    const top = rail.getBoundingClientRect().top - app.getBoundingClientRect().top
    const target = Math.max(0, Math.round(height - top))
    if (panelMotion?.target !== target) {
      // Follow a stream of native keyboard measurements more closely than a
      // single late resize so the composer doesn't trail the keyboard.
      const following = panelMotion && time - panelMotion.start < panelMotion.duration
      panelMotion = { from: rail.getBoundingClientRect().height, target, start: time, duration: following ? 90 : 180 }
    }
    const { from, start, duration } = panelMotion
    const progress = reducedMotion.matches ? 1 : Math.min(1, (time - start) / duration)
    const eased = 1 - (1 - progress) ** 3
    app.style.setProperty('--desk-chat-panel-height', `${from + (target - from) * eased}px`)
    if (progress < 1) queue()
    return progress === 1
  }

  function update(time) {
    frame = undefined
    const focused = field?.isConnected && document.activeElement === field
    const wasOpen = app.hasAttribute(deskKeyboard) || app.hasAttribute(reportKeyboard)
    if (layout.clientWidth !== layoutWidth || (!focused && !wasOpen)) {
      layoutWidth = layout.clientWidth
      restingHeight = layout.clientHeight
    }

    // Safari shrinks the visible area and may pan it to reveal the input.
    // Ignore browser toolbar movement, minor viewport changes and pinch zoom.
    const visibleHeight = viewport.height
    const covered = Math.max(restingHeight, layout.clientHeight) - visibleHeight
    const report = chat?.matches('.analysis-chat')
    const expanded = !report && chat?.hasAttribute('data-expanded')
    const desk = report ? null : workspace?.closest('#desk')
    const available = chat?.isConnected && (report ? workspace.hasAttribute('data-open') :
      workspace.matches('[data-mobile-page="ai"]:not(.parked)'))
    const fullChat = phone.matches && available && expanded
    const open = phone.matches && available && (focused || wasOpen) &&
      Math.abs(viewport.scale - 1) < .01 && covered > 100

    if (fullChat && (focused || wasOpen) && window.scrollY) window.scrollTo(0, 0)

    if (open || wasOpen || panelMotion) {
      const log = chat?.querySelector(report ? '.analysis-chat-log' : '.desk-chat-log')
      const atLatest = log && log.scrollHeight - log.clientHeight - log.scrollTop <= 2
      if (open) {
        if (scrollReturn && scrollReturn.desk === desk) {
          focusScroll = Number(desk.dataset.deskChatScroll)
          stopScrollReturn()
        }
        if (!report && !app.hasAttribute(deskKeyboard)) {
          const backgroundHeight = chat.closest('.study-rail').getBoundingClientRect().height
          app.style.setProperty('--desk-chat-background-height', `${backgroundHeight}px`)
        }
        if (desk && !expanded && focused) desk.dataset.deskChatScroll ??= focusScroll ?? desk.scrollTop
        app.style.setProperty('--desk-chat-visible-height', `${visibleHeight}px`)
        // Full chat stays at the top of the screen. A transient Safari focus
        // offset must not become a downward translation of the masthead.
        app.style.setProperty('--desk-chat-viewport-top', `${fullChat ? 0 : viewport.offsetTop}px`)
        app.toggleAttribute(reportKeyboard, report)
        app.toggleAttribute(deskKeyboard, !report)
        if (!expanded && !report && focused) {
          // Keep the cards in document order and reveal only the covered part
          // of the composer inside the tools pane.
          const composer = field.form.getBoundingClientRect()
          const coveredByKeyboard = composer.bottom + 8 - desk.getBoundingClientRect().bottom
          if (coveredByKeyboard > 0) desk.scrollTop += Math.ceil(coveredByKeyboard)
        }
      } else {
        const returning = desk?.dataset.deskChatScroll != null && !expanded && available
        // Hold the keyboard-induced scroll range through the viewport resize.
        // The cards can then slide back even if AI home fits on one screen.
        if (returning && !reducedMotion.matches) desk.style.setProperty('--desk-chat-return-space', `${desk.scrollTop}px`)
        app.removeAttribute(reportKeyboard)
        app.removeAttribute(deskKeyboard)
        app.style.removeProperty('--desk-chat-background-height')
        app.style.removeProperty('--desk-chat-visible-height')
        app.style.removeProperty('--desk-chat-viewport-top')
        if (returning) {
          restoreScroll(desk, Number(desk.dataset.deskChatScroll))
          focusScroll = undefined
        }
      }
      if (desk?.dataset.deskChatScroll != null && (expanded || (!open && !available))) {
        delete desk.dataset.deskChatScroll
        focusScroll = undefined
      }
      if (fullChat) {
        const nav = app.querySelector('.mobile-nav')
        const finished = resizePanel(open ? visibleHeight : app.clientHeight - nav.offsetHeight, time)
        if (finished && !open) panelMotion = null
      } else {
        panelMotion = null
      }
      if (!panelMotion) app.style.removeProperty('--desk-chat-panel-height')
      if (atLatest) log.scrollTop = log.scrollHeight
    }

    if (!focused && !open && !panelMotion) {
      state.disconnect()
      field = chat = workspace = null
      focusScroll = undefined
    }
    if (phone.matches && focused && expanded && performance.now() < settleUntil) queue()
  }

  function watchKeyboardOpening() {
    // WebKit can update the viewport after focus without a fresh resize event.
    settleUntil = performance.now() + 650
    queue()
  }

  if (appleTouch) {
    app.addEventListener('touchstart', event => {
      tap = null
      if (!phone.matches || app.hasAttribute(deskKeyboard) || event.touches.length !== 1 ||
          !event.target.matches(deskField) || !event.target.closest('.chart-chat[data-expanded]')) return
      const { clientX, clientY, identifier } = event.touches[0]
      tap = { target: event.target, clientX, clientY, identifier, time: performance.now() }
    }, { passive: true })
    app.addEventListener('touchcancel', () => { tap = null })
    app.addEventListener('touchend', event => {
      const start = tap
      tap = null
      const touch = event.changedTouches[0]
      if (!start || event.touches.length || touch?.identifier !== start.identifier ||
          performance.now() - start.time > 450 || Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 12 ||
          !event.cancelable || !start.target.isConnected) return
      event.preventDefault()
      watchKeyboardOpening()
      const input = start.target
      // Focus during the user gesture with the textarea temporarily above the
      // keyboard's reach, so Safari doesn't pan the page to reveal it.
      input.dataset.deskFocus = ''
      input.getBoundingClientRect()
      if (input === document.activeElement) input.blur()
      input.focus({ preventScroll: true })
      requestAnimationFrame(() => { delete input.dataset.deskFocus })
    }, { passive: false })
  }

  app.addEventListener('desk-chat-return', event => {
    const desk = event.target
    event.preventDefault()
    if (app.hasAttribute(deskKeyboard)) desk.dataset.deskChatScroll = event.detail
    else restoreScroll(desk, event.detail)
  })
  app.addEventListener('wheel', stopScrollReturn, { passive: true })
  app.addEventListener('pointerdown', event => {
    stopScrollReturn()
    if (event.target.matches(deskField) && !event.target.closest('.chart-chat[data-expanded]') &&
        !app.hasAttribute(deskKeyboard)) {
      focusScroll = event.target.closest('#desk').scrollTop
    }
    // Tapping an already-focused field can reopen the keyboard without focusin.
    if (event.target === field && event.target.matches(deskField)) watchKeyboardOpening()
  })
  app.addEventListener('focusin', event => {
    if (event.target.matches(deskField)) watchKeyboardOpening()
    if (event.target.matches(deskField + ', ' + reportField) && field !== event.target) {
      state.disconnect()
      field = event.target
      chat = field.closest('.chart-chat, .analysis-chat')
      workspace = chat.closest('.workspace, #market-analysis-view')
      if (workspace.id !== 'market-analysis-view' && !chat.hasAttribute('data-expanded')) {
        focusScroll ??= workspace.closest('#desk').scrollTop
      }
      if (workspace.id === 'market-analysis-view') {
        state.observe(workspace, { attributeFilter: ['data-open'], childList: true, subtree: true })
      } else {
        state.observe(chat, { attributeFilter: ['data-expanded'] })
        state.observe(workspace, { attributeFilter: ['class', 'data-mobile-page'] })
      }
      state.observe(app, { childList: true })
    }
    queue()
  })
  app.addEventListener('focusout', queue)
  app.addEventListener('input', event => {
    if (event.target === field && app.hasAttribute(deskKeyboard)) queue()
  })
  viewport.addEventListener('resize', queue)
  viewport.addEventListener('scroll', queue)
  window.addEventListener('resize', queue)
  window.addEventListener('scroll', queue, { passive: true })
  phone.addEventListener('change', queue)
}
