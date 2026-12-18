import { h, nextTick, onBeforeUnmount, ref, shallowRef, Teleport, Transition, watch } from 'vue'
import ChatBubble, { ChatTypingIndicator } from './ChatBubble.js'
import ChatComposer from './ChatComposer.js'
import { useNewsChat } from './MarketAnalysisChat.js'
import VoicePanel from './VoicePanel.js'
import { ReportResizeHandle } from './ReportResizeHandle.js'
import { inlineDate } from './display-time.js'
import { formatBriefingTime, formatEasternTimestamp } from './chart-data.js'
import { controlIcon } from './control-icon.js'
import { apiErrorText } from './api-billing.js'

const endpoint = '/api/watchlist/news'
const refreshEvery = 3 * 60 * 60 * 1000
const briefingCacheKey = 'arbitrade.watchlistNews.briefing.v1'
const previewKey = 'arbitrade.watchlistNews.previewLimit'
const previewSizes = [3, 5, 8]

function savedPreviewSize() {
  try {
    const size = Number(localStorage.getItem(previewKey))
    if (previewSizes.includes(size)) return size
  } catch { /* Storage can be unavailable in private browsing. */ }
  return 5
}
const tickerList = new Intl.ListFormat('en-US')

function allHeadlines(data) {
  return [...(data?.items ?? []), ...(data?.more_items ?? [])]
}

function storySubjects(item) {
  return item.subject ? [item.subject, ...item.tickers] : item.tickers
}

function headlineTickers(items) {
  const tickers = [...new Set(items.flatMap(storySubjects))]
  const remaining = tickers.length - 2
  if (remaining <= 0) return tickerList.format(tickers)
  return tickerList.format([...tickers.slice(0, 2), `${remaining} more`])
}

function usableHeadlines(items) {
  return Array.isArray(items) && items.every(item => typeof item?.id === 'string' &&
    typeof item.headline === 'string' && Array.isArray(item.tickers) && item.tickers.every(t => typeof t === 'string'))
}

function usableBriefing(data) {
  return ['ok', 'partial', 'stale'].includes(data?.status) && Number.isFinite(Date.parse(data.updated_at)) &&
    usableHeadlines(data.items) && (data.more_items === undefined || usableHeadlines(data.more_items))
}

function readCachedBriefing(starred) {
  try {
    const saved = JSON.parse(localStorage.getItem(briefingCacheKey))
    // The server syncs starred symbols after mount. Restore the last view until its scope is known.
    if (typeof saved?.starred === 'string' && (starred == null || saved.starred === starred) &&
        usableBriefing(saved.briefing)) return saved.briefing
  } catch { /* Storage may be unavailable or contain an incomplete snapshot. */ }
  return null
}

function saveBriefing(starred, briefing) {
  if (starred == null) return briefing
  const saved = readCachedBriefing(starred)
  if (saved && Date.parse(saved.updated_at) > Date.parse(briefing.updated_at)) return saved
  try {
    localStorage.setItem(briefingCacheKey, JSON.stringify({ starred, briefing }))
  } catch { /* The current briefing stays available in memory. */ }
  return briefing
}

function published(value) {
  return h('time', { datetime: value }, formatEasternTimestamp(value))
}

function storySources(sources) {
  return h('section', { class: 'watchlist-news-sources', 'aria-label': 'Story sources' }, [
    h('h3', 'Sources'),
    h('ul', sources.map(source => h('li', { key: source.url }, [
      h('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer' }, source.title),
      h('small', [source.publisher, ' · ', published(source.published_at)]),
    ]))),
  ])
}

export default {
  props: { active: Boolean, open: Boolean, starred: String, deskVoiceActive: Boolean, market: Object },
  emits: ['open', 'back'],
  setup(props, { emit }) {
    const previewLimit = ref(savedPreviewSize()), showSettings = ref(false)
    const briefing = shallowRef(null), listLoading = ref(''), expanded = ref(false)
    const selected = shallowRef(null), story = shallowRef(null), detailError = ref('')
    const question = ref(''), pending = ref(''), chatError = ref(''), turns = ref([])
    const voiceActive = ref(false), voiceCaptions = ref([])
    const headlinesBack = ref(null), headlinesPanel = ref(null), previewHeading = ref(null)
    const back = ref(null), log = ref(null), panel = ref(null), previewContent = ref(null)
    const replyHeight = ref(null)
    const newsChat = useNewsChat(() => props.open, props.market, () => props.deskVoiceActive)
    let listRequest, detailRequest, chatRequest, openedStoryFrom, openedHeadlinesFrom
    let swipe, timer, nextCheck = 0

    function clearSwipe() {
      swipe?.view.removeAttribute('data-dragging')
      swipe?.view.style.removeProperty('--news-drag-x')
      swipe = null
    }

    function startSwipe(event) {
      clearSwipe()
      if (!window.matchMedia('(width <= 700px)').matches || event.touches.length !== 1
        || event.target.closest('.watchlist-story-grip, .analysis-height-grip')) return
      const view = event.currentTarget.parentElement
      const { clientX: x, clientY: y } = event.touches[0]
      if (x - view.getBoundingClientRect().left <= 24) swipe = { view, x, y, dragging: false }
    }

    function moveSwipe(event) {
      if (!swipe) return
      if (!event.cancelable || event.touches.length !== 1 || window.getSelection()?.type === 'Range') return clearSwipe()
      const { clientX, clientY } = event.touches[0]
      const right = clientX - swipe.x
      const vertical = Math.abs(clientY - swipe.y)
      if (!swipe.dragging) {
        if (Math.max(Math.abs(right), vertical) < 8) return
        if (right <= vertical * 1.5) return clearSwipe()
        swipe.dragging = true
      }
      event.preventDefault()
      swipe.view.setAttribute('data-dragging', '')
      swipe.view.style.setProperty('--news-drag-x', `${Math.max(0, right)}px`)
    }

    function endSwipe(event) {
      if (!swipe?.dragging || event.touches.length || window.getSelection()?.type === 'Range') return clearSwipe()
      const { clientX, clientY } = event.changedTouches[0]
      const right = clientX - swipe.x
      if (right < 64 || right <= Math.abs(clientY - swipe.y) * 1.5) return clearSwipe()
      if (event.cancelable) event.preventDefault()
      backFromNews()
    }

    function checkWhenDue() {
      clearTimeout(timer)
      if (!props.active || props.starred == null || document.hidden || !document.hasFocus() || listRequest) return
      const remaining = nextCheck - Date.now()
      if (remaining > 0) timer = setTimeout(checkWhenDue, remaining)
      else loadBriefing('automatic')
    }

    async function loadBriefing(mode = 'read') {
      if (listRequest || !props.active || props.starred == null) return
      clearTimeout(timer)
      const current = listRequest = new AbortController()
      const read = mode === 'read'
      listLoading.value = read ? 'read' : 'refresh'
      let delay = refreshEvery
      try {
        const response = await fetch(read ? endpoint : endpoint + '?' + mode + '=true', {
          method: read ? 'GET' : 'POST', signal: current.signal,
        })
        if (!response.ok) throw new Error()
        const result = await response.json()
        if (listRequest !== current) return
        const header = response.headers.get('X-News-Refresh-Seconds')
        if (header !== null && /^\d+$/.test(header)) {
          delay = Math.min(refreshEvery, Math.max(read ? 0 : 1000, Number(header) * 1000))
        }
        if (read && result.status === 'not_checked') {
          delay = 0
          briefing.value = result
          return
        }
        if (!usableBriefing(result)) throw new Error()
        briefing.value = saveBriefing(props.starred, result)
      } catch {
        if (listRequest !== current || current.signal.aborted) return
        const previous = briefing.value
        briefing.value = previous?.updated_at
          ? { ...previous, status: 'stale' }
          : { status: 'unavailable', items: [] }
      } finally {
        if (listRequest === current) {
          listRequest = undefined
          listLoading.value = ''
          nextCheck = Date.now() + delay
          checkWhenDue()
        }
      }
    }

    document.addEventListener('visibilitychange', checkWhenDue)
    window.addEventListener('focus', checkWhenDue)
    window.addEventListener('blur', checkWhenDue)
    window.addEventListener('pageshow', checkWhenDue)

    watch([() => props.active, () => props.starred], ([active, starred], [, previous]) => {
      if (starred !== previous) {
        listRequest?.abort()
        listRequest = undefined
        listLoading.value = ''
        briefing.value = readCachedBriefing(starred)
        nextCheck = 0
      }
      if (active && starred != null) loadBriefing()
      else clearTimeout(timer)
    }, { immediate: true })

    watch(previewContent, (content, _, onCleanup) => {
      if (!content) return
      const frame = content.parentElement
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
      let height = 0, slide
      const size = new ResizeObserver(([entry]) => {
        const nextHeight = entry.borderBoxSize[0].blockSize
        if (nextHeight === height) return
        const from = slide?.playState === 'running' ? getComputedStyle(frame).height : `${height}px`
        slide?.cancel()
        if (height && nextHeight && !reducedMotion.matches) {
          slide = frame.animate([{ height: from }, { height: `${nextHeight}px` }], {
            duration: 300, easing: 'cubic-bezier(.22,.68,.2,1)',
          })
        }
        height = nextHeight
      })
      size.observe(content, { box: 'border-box' })
      onCleanup(() => {
        slide?.cancel()
        size.disconnect()
      })
    }, { flush: 'post' })

    function clearStory() {
      clearSwipe()
      detailRequest?.abort()
      chatRequest?.abort()
      detailRequest = chatRequest = undefined
      selected.value = story.value = null
      detailError.value = chatError.value = question.value = pending.value = ''
      turns.value = []
      voiceActive.value = false
      voiceCaptions.value = []
      replyHeight.value = null
    }

    watch(() => props.open, open => {
      if (open) return
      clearStory()
      showSettings.value = false
      expanded.value = false
      openedHeadlinesFrom = null
    })
    watch(panel, (element, _, onCleanup) => {
      if (!element) return
      const chat = element.querySelector('.watchlist-story-chat')
      function updateClearance() {
        element.style.setProperty('--watchlist-story-clearance', `${chat.offsetHeight}px`)
      }
      updateClearance()
      const size = new ResizeObserver(updateClearance)
      size.observe(chat, { box: 'border-box' })
      onCleanup(() => size.disconnect())
    }, { flush: 'post' })
    watch([panel, headlinesPanel, selected], ([reader, headlines, item], _, onCleanup) => {
      const element = item ? reader : headlines
      const viewport = window.visualViewport
      if (!element || !viewport) return
      const phone = window.matchMedia('(width <= 700px)')
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
      const appleTouch = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
      const layout = document.documentElement
      const view = element.closest('#watchlist-news-view')
      const app = view.closest('#app')
      let restingHeight = viewport.height, layoutWidth = layout.clientWidth
      let frame, slide, settleUntil = 0, tap

      function clearKeyboard() {
        slide = undefined
        element.removeAttribute('data-keyboard')
        view.style.removeProperty('--watchlist-keyboard-height')
        view.style.removeProperty('--watchlist-article-keep')
        app.style.removeProperty('--watchlist-keyboard-pan')
        app.style.removeProperty('--watchlist-keyboard-edge')
      }

      function slideHeight(target, time) {
        if (slide?.target !== target) {
          const following = slide && time < slide.start + slide.duration
          slide = { from: view.clientHeight, target, start: time, duration: following ? 90 : 180 }
        }
        const progress = reducedMotion.matches ? 1 : Math.min(1, (time - slide.start) / slide.duration)
        if (progress === 1) return target
        queue()
        return slide.from + (target - slide.from) * (1 - (1 - progress) ** 3)
      }

      function update(time) {
        frame = undefined
        const focused = document.activeElement?.matches('.chat-composer-field') &&
          element.contains(document.activeElement)
        const wasOpen = element.hasAttribute('data-keyboard')
        const height = viewport.height
        if (layout.clientWidth !== layoutWidth || (!focused && !wasOpen)) {
          layoutWidth = layout.clientWidth
          if (Math.abs(viewport.scale - 1) < .01) restingHeight = height
        }
        const covered = Math.max(restingHeight, layout.clientHeight) - height
        const available = phone.matches && Math.abs(viewport.scale - 1) < .01 && view.hasAttribute('data-open')
        const keyboard = available && covered > 100 && (focused || wasOpen)
        if (available && (keyboard || wasOpen)) {
          const top = view.offsetTop
          const bottom = keyboard ? height : app.querySelector('.mobile-nav')?.getBoundingClientRect().top ?? app.clientHeight
          const target = Math.max(0, bottom - top)
          const currentHeight = slideHeight(target, time)
          const transcript = reader ? log.value : element.querySelector('.analysis-chat-log')
          const atLatest = transcript && transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 2
          // Keep the reader at its resting screen position if Safari pans its visual viewport.
          app.style.setProperty('--watchlist-keyboard-pan', `${viewport.offsetTop}px`)
          app.style.setProperty('--watchlist-keyboard-edge', `${viewport.offsetTop + top + currentHeight}px`)
          view.style.setProperty('--watchlist-keyboard-height', `${currentHeight}px`)
          view.style.setProperty('--watchlist-article-keep', `${Math.max(0, restingHeight / 3 - top)}px`)
          element.setAttribute('data-keyboard', '')
          if (atLatest) transcript.scrollTop = transcript.scrollHeight
          if (!keyboard && currentHeight === target) clearKeyboard()
        } else if (wasOpen) clearKeyboard()
        if (phone.matches && focused && view.hasAttribute('data-open') && time < settleUntil) queue()
      }

      function queue() {
        frame ??= requestAnimationFrame(update)
      }

      function watchOpening() {
        settleUntil = performance.now() + 650
        queue()
      }

      function startTap(event) {
        tap = null
        if (!phone.matches || element.hasAttribute('data-keyboard') || event.touches.length !== 1 ||
          !event.target.matches('.chat-composer-field')) return
        const { clientX, clientY, identifier } = event.touches[0]
        tap = { input: event.target, clientX, clientY, identifier, time: performance.now() }
      }

      function finishTap(event) {
        const start = tap
        tap = null
        const touch = event.changedTouches[0]
        if (!start || !event.cancelable || event.touches.length || touch?.identifier !== start.identifier ||
          performance.now() - start.time > 450 || Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 12) return
        event.preventDefault()
        const { input } = start
        // Focus during the gesture with the input near the reader header, so WebKit has
        // no reason to scroll the article to reveal it before the keyboard size is known.
        input.setAttribute('data-story-focus-lift', '')
        input.style.setProperty('--watchlist-focus-lift', `${view.offsetTop - input.getBoundingClientRect().top}px`)
        input.getBoundingClientRect()
        if (input === document.activeElement) input.blur()
        input.focus({ preventScroll: true })
        requestAnimationFrame(() => {
          input.style.removeProperty('--watchlist-focus-lift')
          input.removeAttribute('data-story-focus-lift')
        })
      }

      if (appleTouch) {
        element.addEventListener('touchstart', startTap, { passive: true })
        element.addEventListener('touchend', finishTap, { passive: false })
      }
      element.addEventListener('focusin', watchOpening)
      element.addEventListener('focusout', queue)
      viewport.addEventListener('resize', queue)
      viewport.addEventListener('scroll', queue)
      window.addEventListener('resize', queue)
      onCleanup(() => {
        element.removeEventListener('touchstart', startTap)
        element.removeEventListener('touchend', finishTap)
        element.removeEventListener('focusin', watchOpening)
        element.removeEventListener('focusout', queue)
        viewport.removeEventListener('resize', queue)
        viewport.removeEventListener('scroll', queue)
        window.removeEventListener('resize', queue)
        cancelAnimationFrame(frame)
        clearKeyboard()
      })
    }, { flush: 'post' })
    onBeforeUnmount(() => {
      document.removeEventListener('visibilitychange', checkWhenDue)
      window.removeEventListener('focus', checkWhenDue)
      window.removeEventListener('blur', checkWhenDue)
      window.removeEventListener('pageshow', checkWhenDue)
      clearTimeout(timer)
      listRequest?.abort()
      listRequest = undefined
      clearStory()
    })

    async function loadStory() {
      const entry = selected.value
      detailRequest?.abort()
      const current = detailRequest = new AbortController()
      detailError.value = ''
      try {
        const response = await fetch(`${endpoint}/${encodeURIComponent(entry.id)}`, { method: 'POST', signal: current.signal })
        const data = await response.json()
        if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '')
        if (detailRequest === current) story.value = data
      } catch (error) {
        if (detailRequest === current && !current.signal.aborted) {
          detailError.value = error.message && error.message !== 'Failed to fetch'
            ? error.message : 'Could not load this story. Try again.'
        }
      } finally {
        if (detailRequest === current) detailRequest = undefined
      }
    }

    function openHeadlines(event) {
      openedHeadlinesFrom = event.currentTarget
      expanded.value = true
      emit('open')
      nextTick(() => headlinesBack.value?.focus({ preventScroll: true }))
    }

    function openStory(entry, event) {
      openedStoryFrom = event.currentTarget
      clearStory()
      selected.value = entry
      emit('open')
      nextTick(() => back.value?.focus({ preventScroll: true }))
      loadStory()
    }

    function backFromNews() {
      const opener = openedStoryFrom
      if (expanded.value && selected.value) {
        clearStory()
        nextTick(() => (opener?.isConnected ? opener : headlinesBack.value)?.focus({ preventScroll: true }))
        return
      }
      const focus = expanded.value ? openedHeadlinesFrom : opener
      emit('back')
      nextTick(() => (focus?.isConnected ? focus : previewHeading.value)?.focus({ preventScroll: true }))
    }

    async function scrollReplies() {
      await nextTick()
      if (log.value) log.value.scrollTop = log.value.scrollHeight
    }

    function conversationHistory() {
      return { history: turns.value.slice(-4), voice_captions: voiceCaptions.value }
    }

    function voiceContext() {
      return story.value && { story: { id: story.value.id, ...conversationHistory() } }
    }

    async function send() {
      const text = question.value.trim()
      if (!story.value || !text || chatRequest || voiceActive.value) return
      const current = chatRequest = new AbortController()
      const ident = story.value.id
      if (replyHeight.value === 0 || !turns.value.length) replyHeight.value = null
      pending.value = text
      question.value = chatError.value = ''
      scrollReplies()
      try {
        const response = await fetch(`${endpoint}/${encodeURIComponent(ident)}/chat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: current.signal,
          body: JSON.stringify({ question: text, ...conversationHistory() }),
        })
        const data = await response.json()
        if (!response.ok || !data.answer) throw new Error(typeof data.detail === 'string' ? data.detail : '')
        if (chatRequest === current) turns.value.push({ question: text, answer: data.answer.slice(0, 6000) })
      } catch (error) {
        if (chatRequest === current && !current.signal.aborted) {
          if (!question.value) question.value = text
          chatError.value = error.message && error.message !== 'Failed to fetch'
            ? error.message : 'Could not reach Company Reporter. Try again.'
        }
      } finally {
        if (chatRequest === current) {
          chatRequest = undefined
          pending.value = ''
          scrollReplies()
        }
      }
    }

    function headlines(items) {
      const data = briefing.value
      const status = data?.status
      const message = status === 'unavailable' ? 'News is temporarily unavailable.'
        : status === 'stale' ? 'Showing the last available briefing.'
        : status === 'not_checked' ? 'Refresh to check for watchlist news.'
        : !data ? 'Loading headlines…'
        : !items.length ? 'No new relevant updates to report.' : ''
      return [
        items.length ? h('ol', { class: 'watchlist-news-list' }, items.map(item => h('li', { key: item.id }, [
          h('button', { type: 'button', onClick: event => openStory(item, event) }, [
            h('span', { class: 'watchlist-news-row-text' }, [
              h('strong', item.headline),
              h('small', [h('span', storySubjects(item).join(' · ')), ' · ', published(item.event_at || item.published_at)]),
            ]),
            controlIcon('forward'),
          ]),
        ]))) : null,
        message ? h('p', { class: 'watchlist-news-status', role: 'status' }, message) : null,
        status === 'unavailable' || status === 'stale'
          ? h('button', { class: 'watchlist-news-retry', type: 'button', disabled: !!listLoading.value,
            onClick: () => loadBriefing('manual') }, 'Check again') : null,
      ]
    }

    function briefingDate() {
      const stamp = briefing.value?.updated_at
      if (!stamp) return null
      const label = listLoading.value === 'refresh' ? 'Updating…'
        : listLoading.value === 'read' ? 'Loading saved headlines…'
        : h('time', { datetime: stamp }, 'As of ' + inlineDate(formatBriefingTime(stamp)))
      return h('div', { class: 'ai-briefing-date', role: 'status' }, label)
    }

    function refreshButton() {
      return h('button', {
        class: 'watchlist-news-refresh ai-refresh', type: 'button', title: 'Refresh watchlist news',
        'aria-label': 'Refresh watchlist news', 'aria-busy': !!listLoading.value, disabled: !!listLoading.value,
        onClick: () => loadBriefing('manual'),
      }, controlIcon('twinRefresh'))
    }

    function preview() {
      const items = allHeadlines(briefing.value)
      const hasMore = items.length > previewLimit.value
      const tickers = hasMore ? headlineTickers(items) : ''
      return h('section', { class: 'watchlist-news-frame', 'aria-labelledby': 'watchlist-news-heading' },
        h('div', { class: 'watchlist-news-content', ref: previewContent }, [
          h('header', { class: 'watchlist-news-header' }, [
            h('h2', { id: 'watchlist-news-heading' }, h('button', {
              type: 'button', ref: previewHeading,
              'aria-controls': 'watchlist-news-view', 'aria-expanded': props.open && expanded.value,
              onClick: openHeadlines,
            }, ['Watchlist news', h('span', { class: 'market-preview-arrow' }, controlIcon('forward'))])),
            briefingDate(),
          ]),
          ...headlines(items.slice(0, previewLimit.value)),
          hasMore ? h('button', {
            class: 'watchlist-news-more', type: 'button',
            'aria-label': tickers ? `View all headlines for ${tickers}` : 'View all headlines',
            'aria-controls': 'watchlist-news-view', 'aria-expanded': props.open && expanded.value,
            onClick: openHeadlines,
          }, [h('span', tickers || 'More headlines'), controlIcon('forward')]) : null,
        ]))
    }

    function headlinesPage() {
      const data = briefing.value
      return h('section', { class: 'watchlist-news-headlines', ref: headlinesPanel, 'aria-labelledby': 'watchlist-news-headlines-title',
        hidden: !!selected.value }, [
        h('header', { class: 'watchlist-news-reader-header' }, [
          h('button', { type: 'button', ref: headlinesBack, 'aria-label': 'Back to AI', onClick: backFromNews }, controlIcon('back')),
          h('div', { class: 'watchlist-news-headlines-heading' }, [
            h('h2', { id: 'watchlist-news-headlines-title' }, 'Watchlist news'),
            briefingDate(),
          ]),
          refreshButton(),
          h('button', { type: 'button', title: 'Watchlist news settings', 'aria-label': 'Watchlist news settings',
            'aria-expanded': showSettings.value, 'aria-controls': 'news-settings',
            onClick: () => { showSettings.value = !showSettings.value } }, controlIcon('settings')),
        ]),
        h('div', { id: 'news-settings', hidden: !showSettings.value }, [
          h('label', ['Headlines on the AI tab', h('select', { value: previewLimit.value, onChange: event => {
            previewLimit.value = Number(event.target.value)
            try { localStorage.setItem(previewKey, event.target.value) } catch { /* Keep the in-memory choice. */ }
          } }, previewSizes.map(size => h('option', { value: size }, String(size))))]),
        ]),
        h('div', { class: 'watchlist-news-headlines-scroll' }, [
          h('div', { class: 'watchlist-news-frame' }, [
            ...headlines(allHeadlines(data)),
          ]),
        ]),
        selected.value ? null : newsChat(),
      ])
    }

    function chat() {
      const hasMessages = Boolean(turns.value.length || pending.value)
      return h('section', { class: 'watchlist-story-chat', 'aria-label': 'Story chat' }, [
        h('div', { class: 'watchlist-story-replies', 'data-open': hasMessages || undefined,
          onTransitionend: event => {
            if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows') scrollReplies()
          },
        }, [h('div', { class: 'watchlist-story-replies-inner' }, [
            hasMessages ? h(ReportResizeHandle, {
              class: 'watchlist-story-grip', axis: 'height', label: 'Resize story chat',
              controls: 'watchlist-story-log', target: grip => grip.parentElement.querySelector('.watchlist-story-log'),
              bounds: () => {
                const reader = panel.value
                const transcript = log.value
                if (!reader || !transcript) return [0, 0]
                const frame = transcript.closest('.watchlist-story-chat')
                const chrome = frame.offsetHeight - transcript.offsetHeight
                const available = Math.max(0, reader.clientHeight - chrome - 100)
                return [0, reader.hasAttribute('data-keyboard') ? Math.min(76, available) : available]
              },
              resize: height => { replyHeight.value = height }, commit: scrollReplies,
            }) : null,
            h('div', { ref: log, id: 'watchlist-story-log', class: 'watchlist-story-log',
              style: { height: replyHeight.value === null ? undefined : `${replyHeight.value}px` },
              inert: !hasMessages || replyHeight.value === 0, role: 'log', 'aria-label': 'Story conversation' }, [
              ...turns.value.flatMap((turn, index) => [
                h(ChatBubble, { key: `q${index}`, speaker: 'You', text: turn.question }),
                h(ChatBubble, { key: `a${index}`, speaker: 'Assistant', text: turn.answer, markdown: true }),
              ]),
              pending.value ? h(ChatBubble, { key: 'pending', speaker: 'You', text: pending.value }) : null,
              pending.value ? h(ChatTypingIndicator, { key: 'typing' }) : null,
            ]),
        ])]),
        chatError.value ? h('p', { role: 'alert' }, apiErrorText(chatError.value)) : null,
        h(VoicePanel, { key: selected.value.id, idPrefix: 'story-voice', conversationContext: voiceContext,
          disabled: !story.value || !!pending.value || props.deskVoiceActive,
          onSession: value => { voiceActive.value = value },
          onTranscript: value => { voiceCaptions.value = value },
        }, { default: ({ details, call, active }) => [
          details,
          h(ChatComposer, {
            label: 'Ask about this story', placeholder: 'Ask about this story…', modelValue: question.value,
            disabled: !story.value || voiceActive.value, voiceActive: active,
            'onUpdate:modelValue': value => { question.value = value }, sendDisabled: !!pending.value, onSubmit: send,
          }, { voice: () => call }),
        ] }),
      ])
    }

    function reader() {
      const item = story.value
      return h('section', { class: 'watchlist-news-reader', ref: panel, 'aria-labelledby': 'watchlist-news-reader-title' }, [
        h('header', { class: 'watchlist-news-reader-header' }, [
          h('button', { type: 'button', ref: back, 'aria-label': 'Back to headlines', onClick: backFromNews }, controlIcon('back')),
          h('h2', { id: 'watchlist-news-reader-title' }, 'Watchlist news'),
        ]),
        h('div', { class: 'watchlist-news-reading' }, [
          h('article', [
            h('small', { class: 'watchlist-news-story-meta' }, [
              h('strong', storySubjects(selected.value).join(' · ')), ' · ', published(selected.value.event_at || selected.value.published_at),
            ]),
            h('h3', { class: 'watchlist-news-headline' }, selected.value.headline),
            detailError.value ? h('p', { role: 'alert' }, [
              detailError.value, ' ', h('button', { type: 'button', onClick: loadStory }, 'Retry'),
            ]) : !item ? h('p', { role: 'status' }, 'Opening story…') : [
              h('p', item.summary),
              h('h4', 'Why it matters'), h('p', item.why),
              item.watch ? [h('h4', 'What to watch'), h('p', item.watch)] : null,
              storySources(item.sources),
            ],
          ]),
        ]),
        chat(),
      ])
    }

    function newsPage() {
      return h('div', { class: 'watchlist-news-page',
        onTouchstartCapture: startSwipe, onTouchmoveCapture: moveSwipe,
        onTouchendCapture: endSwipe, onTouchcancelCapture: clearSwipe,
        onKeydown: event => {
          if (event.key === 'Escape' && !event.isComposing) {
            event.stopPropagation()
            backFromNews()
          }
        },
      }, [expanded.value ? headlinesPage() : null, selected.value ? reader() : null])
    }

    return () => [
      preview(),
      h(Teleport, { to: '#watchlist-news-view', defer: true }, [
        h(Transition, { name: 'watchlist-news-slide' }, {
          default: () => props.open ? newsPage() : null,
        }),
      ]),
    ]
  },
}
