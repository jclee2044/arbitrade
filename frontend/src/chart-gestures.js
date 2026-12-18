import { touchCrosshair } from './touch-crosshair.js'

const holdDelay = 500
const touchSlop = 5
const quickTapDuration = 250
const doubleTapSlop = 32

// Wheel/pinch input and its release tail share the same horizontal transform.
export function chartGestures(chart, host, volumeSeries, latestCandleTime, relativeStrength, prices, selectCandle, focusTicker) {
  let frame, release, lastInput = 0, timeDrag, priceDrag, pinch, studyTouch, ownsStudyTouch = false
  let wheelAnchor, safariAnchor, panTouchId
  let plotTouch, holdTimer, lastPlotTap
  const crosshair = touchCrosshair(chart, host, prices)
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
  function endPlotTouch() {
    clearTimeout(holdTimer)
    plotTouch = null
    crosshair.hide()
  }
  function stop(resetTap = true) {
    if (resetTap) lastPlotTap = undefined
    endPlotTouch()
    pinch = studyTouch = null
    ownsStudyTouch = false
    clearTimeout(release)
    cancelAnimationFrame(frame)
    wheelAnchor = safariAnchor = null
    lastInput = 0
    const drag = timeDrag || priceDrag
    if (drag && host.hasPointerCapture(drag.id)) host.releasePointerCapture(drag.id)
    timeDrag = priceDrag = null
  }
  // Lightweight Charts puts its resize handle in the full-width separator cell.
  const onDivider = event => Boolean(event.target.closest?.('td[colspan="3"]'))
  function paneScale(pane) {
    const strength = relativeStrength()
    if (pane.paneIndex() === strength.pane?.paneIndex()) return { scale: strength.scale, anchor: 'zero' }
    const anchor = pane.paneIndex() === volumeSeries.getPane().paneIndex() ? 'floor' : 'center'
    return { scale: pane.priceScale('right'), anchor }
  }
  function priceScaleAt(event, includeStudyPlot = false) {
    const rect = host.getBoundingClientRect()
    const overAxis = event.clientX - rect.left >= chart.timeScale().width()
    if (!overAxis && !includeStudyPlot) return null
    const pane = chart.panes().find(pane => {
      if (!overAxis && paneScale(pane).anchor === 'center') return false
      const bounds = pane.getHTMLElement()?.getBoundingClientRect()
      return bounds && event.clientY >= bounds.top && event.clientY < bounds.bottom
    })
    return pane ? paneScale(pane) : null
  }
  function scalePrices({ scale, anchor }, range, factor) {
    if (anchor === 'floor') {
      const top = range.to * factor
      if (Number.isFinite(top) && top > 0) scale.setVisibleRange({ from: 0, to: top })
      return
    }
    const center = anchor === 'zero' ? 0 : (range.from + range.to) / 2
    const from = center + (range.from - center) * factor
    const to = center + (range.to - center) * factor
    if (Number.isFinite(from) && Number.isFinite(to) && from < to) scale.setVisibleRange({ from, to })
  }
  function pointerDown(event) {
    if (event.pointerType === 'touch' && (ownsStudyTouch || pinch)) return
    stop(event.pointerType !== 'touch' || !crosshair.plotPoint(event))
    if (onDivider(event) || event.button !== 0) return
    if (window.matchMedia('(max-width: 700px)').matches) {
      const time = chart.timeScale(), bounds = host.getBoundingClientRect()
      const right = bounds.left + time.width()
      if (event.clientY >= bounds.bottom - time.height() && event.clientX < right) {
        const range = time.getVisibleLogicalRange()
        if (!range) return
        timeDrag = { id: event.pointerId, right, startDistance: right - event.clientX, range, anchor: mobileZoomAnchor(range) }
        host.setPointerCapture(event.pointerId)
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
    }
    const scale = priceScaleAt(event), range = scale?.scale.getVisibleRange()
    if (!range) return
    priceDrag = { id: event.pointerId, y: event.clientY, scale, range }
    host.setPointerCapture(event.pointerId)
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  function pointerMove(event) {
    if (timeDrag?.id === event.pointerId) {
      const factor = timeDrag.startDistance / Math.max(1, timeDrag.right - event.clientX)
      chart.timeScale().setVisibleLogicalRange(zoomAround(timeDrag.range, factor, timeDrag.anchor))
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (!priceDrag || event.pointerId !== priceDrag.id) return
    scalePrices(priceDrag.scale, priceDrag.range, Math.exp(clamp((event.clientY - priceDrag.y) * 0.012, -4, 4)))
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  function pointerUp(event) {
    if (event.pointerId !== (timeDrag || priceDrag)?.id) return
    stop()
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  function resetPrices(event) {
    if (onDivider(event)) return
    const scale = priceScaleAt(event)
    if (!scale) return
    stop()
    scale.scale.setAutoScale(true)
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  function mobileZoomAnchor(range, x = chart.timeScale().width() / 2) {
    if (!range) return null
    const scale = chart.timeScale(), width = scale.width()
    // Candle centers sit half a bar inside the range. The final plot pixel is width - 1.
    const fraction = (width - 1 - x) / width
    const index = range.to + 0.5 - fraction * (range.to - range.from + 1)
    const time = scale.coordinateToTime(x) ?? latestCandleTime()
    const referenceIndex = time == null ? null : scale.timeToIndex(time)
    return { x, fraction, index, time, referenceIndex }
  }
  function zoomAround(range, factor, anchor) {
    const scale = chart.timeScale()
    const count = clamp((range.to - range.from + 1) * factor, 2, scale.width() / scale.options().minBarSpacing)
    // Prepending history can renumber the reference candle during a gesture.
    const currentIndex = anchor.time == null ? null : scale.timeToIndex(anchor.time)
    const shift = currentIndex == null || anchor.referenceIndex == null ? 0 : currentIndex - anchor.referenceIndex
    const index = anchor.index + shift
    const to = index - 0.5 + anchor.fraction * count
    return { from: to - count + 1, to }
  }
  function move(kind, amount, x, zoomAnchor) {
    const scale = chart.timeScale()
    const range = scale.getVisibleLogicalRange()
    if (!range || range.to <= range.from) return false
    const span = range.to - range.from
    let next
    if (kind === 'zoom' && window.matchMedia('(max-width: 700px)').matches) {
      next = zoomAround(range, Math.exp(amount), zoomAnchor ?? mobileZoomAnchor(range))
    } else if (kind === 'zoom') {
      const anchor = scale.coordinateToLogical(x)
      if (anchor == null) return false
      const width = clamp(span * Math.exp(amount), 8, scale.width() / scale.options().minBarSpacing)
      const offset = (anchor - range.from) / span
      next = { from: anchor - width * offset, to: anchor + width * (1 - offset) }
    } else {
      next = { from: range.from + amount, to: range.to + amount }
    }
    scale.setVisibleLogicalRange(next)
    // The chart applies this range on its next frame, so reading it back here
    // would still return the old range and incorrectly stop the release tail.
    return Math.abs(next.from - range.from) + Math.abs(next.to - range.to) > 0.00001
  }
  function wheel(event) {
    const volumeScroll = !event.ctrlKey && Math.abs(event.deltaY) >= Math.abs(event.deltaX)
    const priceScale = priceScaleAt(event, volumeScroll)
    if (priceScale && event.deltaY) {
      stop()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientHeight : 1
      const range = priceScale.scale.getVisibleRange()
      if (range) scalePrices(priceScale, range, Math.exp(clamp(event.deltaY * unit * 0.012, -0.6, 0.6)))
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    const kind = event.ctrlKey || Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? 'zoom' : 'pan'
    const delta = kind === 'zoom' ? event.deltaY : event.deltaX
    const scale = chart.timeScale()
    const x = event.clientX - host.getBoundingClientRect().left
    if (!delta || !scale.getVisibleLogicalRange() || x < 0 || x > scale.width()) return
    const now = performance.now()
    const elapsed = lastInput && now - lastInput < 150 ? clamp(now - lastInput, 40, 120) : 40
    let anchor = now - lastInput < 150 ? wheelAnchor : null
    if (kind === 'zoom' && !anchor && window.matchMedia('(max-width: 700px)').matches) {
      anchor = mobileZoomAnchor(scale.getVisibleLogicalRange())
    }
    stop()
    wheelAnchor = kind === 'zoom' ? anchor : null
    lastInput = now
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scale.width() : 1
    const amount = kind === 'zoom'
      ? clamp(delta * unit * 0.0088, -0.48, 0.48)
      : delta * unit * 0.8 / scale.options().barSpacing
    event.preventDefault()
    event.stopImmediatePropagation()
    move(kind, amount, x, anchor)
    // A new event replaces this tail, including OS-generated momentum events.
    // Small trailing deltas therefore leave only a small additional release.
    let velocity = amount / elapsed * 0.30
    const decay = kind === 'zoom' ? 300 : 360
    release = setTimeout(() => {
      let previous = performance.now(), age = 0
      function coast(time) {
        const dt = Math.min(40, time - previous)
        previous = time
        age += dt
        const remaining = Math.exp(-dt / decay)
        const step = velocity * decay * (1 - remaining)
        velocity *= remaining
        if (!move(kind, step, x, anchor) || age >= 2200 || Math.abs(velocity) < (kind === 'zoom' ? 0.000005 : 0.0002)) return
        frame = requestAnimationFrame(coast)
      }
      frame = requestAnimationFrame(coast)
    }, 0)
  }
  // Lock the axis from the starting finger positions until both fingers lift.
  function startPinch(event) {
    if (onDivider(event) || !window.matchMedia('(max-width: 700px)').matches) return
    const first = event.touches[0]
    if (event.touches.length === 1) {
      panTouchId = null
      const point = crosshair.plotPoint(first)
      const visible = point?.scale.getVisibleLogicalRange()
      if (visible) {
        const free = lastPlotTap && event.timeStamp - lastPlotTap.time <= 450
        const doubleTap = free && lastPlotTap.quick &&
          Math.hypot(first.clientX - lastPlotTap.x, first.clientY - lastPlotTap.y) <= doubleTapSlop
        stop()
        const { scale } = point
        const position = scale.scrollPosition()
        scale.scrollToPosition(position, false)
        chart.clearCrosshairPosition()
        const priceScale = prices.priceScale()
        const range = priceScale.options().autoScale ? null : priceScale.getVisibleRange()
        const price = range && prices.coordinateToPrice(point.y)
        const nextPrice = range && prices.coordinateToPrice(point.y + 1)
        const pricePerPixel = price != null && nextPrice != null ? price - nextPrice : 0
        plotTouch = { id: first.identifier, x: first.clientX, y: first.clientY, contact: first,
          started: event.timeStamp, free, doubleTap, scale, position, spacing: scale.options().barSpacing,
          priceScale, range, pricePerPixel, mode: free ? 'inspect' : 'pending' }
        if (free) {
          crosshair.show(first, true)
        } else {
          // Own the contact from the start so the library's shorter hold cannot take over.
          holdTimer = setTimeout(() => {
            plotTouch.mode = 'inspect'
            crosshair.show(plotTouch.contact, false)
          }, holdDelay)
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      const info = priceScaleAt(first, true)
      if (!info || info.anchor === 'center') return
      const range = info.scale.getVisibleRange(), time = chart.timeScale()
      const timeRange = time.getVisibleLogicalRange()
      if (!range || !timeRange) return
      stop()
      // This touch bypasses the chart's normal touch-start, which stops kinetic scroll.
      time.setVisibleLogicalRange(timeRange)
      ownsStudyTouch = true
      studyTouch = { y: first.clientY, info, range }
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    endPlotTouch()
    if (event.touches.length !== 2) return
    const [a, b] = event.touches
    const scale = chart.timeScale()
    const pane = chart.panes().find(candidate => {
      const box = candidate.getHTMLElement()?.getBoundingClientRect()
      const right = box && (paneScale(candidate).anchor !== 'center' ? box.right : box.left + scale.width())
      return box && [a, b].every(t => t.clientX >= box.left && t.clientX < right &&
        t.clientY >= box.top && t.clientY < box.bottom)
    })
    if (!pane) {
      if (ownsStudyTouch) { studyTouch = null; event.stopImmediatePropagation() }
      return
    }
    stop()
    const info = paneScale(pane)
    ownsStudyTouch = info.anchor !== 'center'
    event.stopImmediatePropagation()
    const dx = Math.abs(a.clientX - b.clientX), dy = Math.abs(a.clientY - b.clientY)
    const vertical = ownsStudyTouch || dy > dx
    const distance = vertical ? dy : dx
    const range = vertical ? info.scale.getVisibleRange() : scale.getVisibleLogicalRange()
    if (!range || distance < 4) return
    pinch = { vertical, distance, range, panTouchId, info,
      anchor: vertical ? null : mobileZoomAnchor(range) }
    if (!vertical) {
      pinch.left = host.getBoundingClientRect().left
      pinch.contacts = [a, b].map(t => ({ id: t.identifier, x: t.clientX - pinch.left }))
      pinch.factor = 1
      pinch.spacing = scale.options().barSpacing
    }
    event.preventDefault()
  }
  function movePinch(event) {
    if (plotTouch) {
      const touch = event.touches[0]
      if (event.touches.length === 1 && touch.identifier === plotTouch.id) {
        const dx = touch.clientX - plotTouch.x, dy = touch.clientY - plotTouch.y
        const moved = Math.hypot(dx, dy) > touchSlop
        if (moved) plotTouch.doubleTap = false
        if (plotTouch.mode === 'pending') {
          plotTouch.contact = touch
          if (moved) {
            clearTimeout(holdTimer)
            plotTouch.mode = 'pan'
          }
        }
        if (plotTouch.mode === 'inspect') crosshair.show(touch, plotTouch.free)
        if (plotTouch.mode === 'pan') {
          const { scale, position, spacing, priceScale, range, pricePerPixel } = plotTouch
          scale.scrollToPosition(position - dx / spacing, false)
          if (pricePerPixel) {
            const shift = dy * pricePerPixel
            priceScale.setVisibleRange({ from: range.from + shift, to: range.to + shift })
          }
        }
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (ownsStudyTouch) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (studyTouch && event.touches.length === 1) {
        const dy = event.touches[0].clientY - studyTouch.y
        scalePrices(studyTouch.info, studyTouch.range, Math.exp(clamp(dy * .012, -4, 4)))
      }
    }
    if (!pinch) {
      if (!ownsStudyTouch && event.touches.length === 1) panTouchId = event.touches[0].identifier
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (pinch.releasing || event.touches.length !== 2) return
    const [a, b] = event.touches
    const { vertical, distance, range, info } = pinch
    const separation = vertical ? a.clientY - b.clientY : a.clientX - b.clientX
    const factor = clamp(distance / Math.max(4, Math.abs(separation)), 0.1, 10)
    if (vertical) scalePrices(info, range, factor)
    else {
      // Compare the same fingers even if the browser reorders the touch list.
      const contacts = pinch.contacts
      const positions = contacts.map(({ id }) => (a.identifier === id ? a : b).clientX - pinch.left)
      if (pinch.pan !== false) {
        const [first, second] = positions.map((position, i) => position - contacts[i].x)
        if (pinch.pan || (Math.abs(first) > 2 && Math.abs(second) > 2 && Math.abs(first - second) <= 4)) {
          pinch.pan = true
          pinch.offset = -(first + second) / (2 * pinch.spacing)
          chart.timeScale().setVisibleLogicalRange({ from: range.from + pinch.offset, to: range.to + pinch.offset })
          return
        }
        if (Math.abs(first - second) <= 4) return
        pinch.pan = false
      }
      const moved = contacts.map((contact, i) => Math.abs(positions[i] - contact.x) > 2)
      if (!moved[0] && !moved[1]) return
      const held = contacts.find((contact, i) => !moved[i])
      const x = held ? held.x : chart.timeScale().width() / 2
      if (x !== pinch.anchor.x) {
        // Rebase at the last requested range so planting or lifting the pivot mid-zoom is continuous.
        const previous = zoomAround(range, pinch.factor, pinch.anchor)
        pinch.anchor = mobileZoomAnchor(previous, x)
      }
      contacts.forEach((contact, i) => { if (moved[i]) contact.x = positions[i] })
      pinch.factor = factor
      chart.timeScale().setVisibleLogicalRange(zoomAround(range, factor, pinch.anchor))
    }
  }
  function endPinch(event) {
    if (plotTouch) {
      const touch = Array.from(event.changedTouches).find(t => t.identifier === plotTouch.id)
      if (!touch) return
      const point = crosshair.plotPoint(touch)
      const duration = event.timeStamp - plotTouch.started
      const released = event.type === 'touchend'
      const stationary = Math.hypot(touch.clientX - plotTouch.x, touch.clientY - plotTouch.y) <= touchSlop
      const tap = released && stationary && plotTouch.mode === 'pending' && duration < holdDelay
      const doubleTap = released && !event.touches.length && point && plotTouch.doubleTap && stationary && duration <= quickTapDuration
      const select = tap || (plotTouch.mode === 'inspect' && !plotTouch.free)
      const time = released && select && point?.scale.coordinateToTime(point.x)
      endPlotTouch()
      if (event.cancelable) event.preventDefault()
      event.stopImmediatePropagation()
      if (time) selectCandle(time)
      if (tap && point) lastPlotTap = { time: event.timeStamp, x: touch.clientX, y: touch.clientY, quick: duration <= quickTapDuration }
      // Focus during the touch release so the phone can open its keyboard.
      if (doubleTap) focusTicker?.()
      return
    }
    studyTouch = null
    if (ownsStudyTouch) {
      pinch = null
      event.stopImmediatePropagation()
      if (!event.touches.length) ownsStudyTouch = false
    } else if (pinch) {
      pinch.releasing = true
      if (event.cancelable) event.preventDefault()
    }
  }
  // The chart cleans up its first finger on the document element. Keep pinch
  // ownership through that handler, including any tap it emits on release.
  function finishPlotPinch(event) {
    if (!pinch?.releasing || !host.contains(event.target)) return
    if (Array.from(event.changedTouches).some(touch => touch.identifier === pinch.panTouchId)) {
      // Ending a pan that began before the pinch can queue kinetic scrolling.
      // Reapply the last zoom request before paint, even if its frame is pending.
      const scale = chart.timeScale()
      const range = pinch.vertical || pinch.pan ? scale.getVisibleLogicalRange() : zoomAround(pinch.range, pinch.factor, pinch.anchor)
      if (range) scale.setVisibleLogicalRange(range)
    }
    if (!event.touches.length) pinch = null
  }
  const touchOptions = { capture: true, passive: false }
  host.addEventListener('touchstart', startPinch, touchOptions)
  host.addEventListener('touchmove', movePinch, touchOptions)
  host.addEventListener('touchend', endPinch, true)
  host.addEventListener('touchcancel', endPinch, true)
  window.addEventListener('touchend', finishPlotPinch)
  window.addEventListener('touchcancel', finishPlotPinch)
  // Safari trackpads report cumulative gesture scale separately from touch events.
  let previousScale
  function startGesture(event) {
    if (!window.matchMedia('(pointer: fine)').matches || ownsStudyTouch || pinch) return
    stop()
    if (window.matchMedia('(max-width: 700px)').matches) safariAnchor = mobileZoomAnchor(chart.timeScale().getVisibleLogicalRange())
    previousScale = event.scale
  }
  function changeGesture(event) {
    if (!(previousScale > 0 && event.scale > 0)) return
    const x = event.clientX - host.getBoundingClientRect().left
    move('zoom', Math.log(previousScale / event.scale), clamp(x, 0, chart.timeScale().width()), safariAnchor)
    previousScale = event.scale
  }
  function endGesture() {
    previousScale = null
  }
  host.addEventListener('gesturestart', startGesture)
  host.addEventListener('gesturechange', changeGesture)
  host.addEventListener('gestureend', endGesture)
  host.addEventListener('wheel', wheel, { capture: true, passive: false })
  host.addEventListener('pointerdown', pointerDown, { capture: true })
  host.addEventListener('pointermove', pointerMove, { capture: true })
  host.addEventListener('pointerup', pointerUp, { capture: true })
  host.addEventListener('pointercancel', pointerUp, { capture: true })
  host.addEventListener('dblclick', resetPrices, { capture: true })
  window.addEventListener('blur', stop)
  document.addEventListener('visibilitychange', stop)
  return {
    stop,
    isPlotPinching: () => Boolean(pinch && !ownsStudyTouch),
    dispose() {
      stop()
      crosshair.dispose()
      host.removeEventListener('touchstart', startPinch, true)
      host.removeEventListener('touchmove', movePinch, true)
      host.removeEventListener('touchend', endPinch, true)
      host.removeEventListener('touchcancel', endPinch, true)
      window.removeEventListener('touchend', finishPlotPinch)
      window.removeEventListener('touchcancel', finishPlotPinch)
      host.removeEventListener('gesturestart', startGesture)
      host.removeEventListener('gesturechange', changeGesture)
      host.removeEventListener('gestureend', endGesture)
      host.removeEventListener('wheel', wheel, { capture: true })
      host.removeEventListener('pointerdown', pointerDown, { capture: true })
      host.removeEventListener('pointermove', pointerMove, { capture: true })
      host.removeEventListener('pointerup', pointerUp, { capture: true })
      host.removeEventListener('pointercancel', pointerUp, { capture: true })
      host.removeEventListener('dblclick', resetPrices, { capture: true })
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', stop)
    },
  }
}
