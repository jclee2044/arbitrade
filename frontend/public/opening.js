(() => {
  const svgNamespace = 'http://www.w3.org/2000/svg'

  function animateDiamond(screen, backdrop) {
    const emblem = screen.querySelector('.opening-emblem')
    const svg = emblem.querySelector('.opening-gem')
    const facets = document.createElementNS(svgNamespace, 'g')
    const facetCount = 10
    const step = 2 * Math.PI / facetCount
    const ring = (radius, y, offset = 0) => Array.from({ length: facetCount }, (_, i) => {
      const angle = (i + offset) * step
      return [radius * Math.sin(angle), y, radius * Math.cos(angle)]
    })
    const crown = ring(8.6, -8, .5)
    const girdle = ring(13, -2)
    const tip = [0, 11, 0]
    const palette = ['#8fc4dd', '#d7f5ff', '#65a2cb', '#aadbf1', '#417fa7']
    const faces = []

    function facet(vertices, color) {
      const polygon = document.createElementNS(svgNamespace, 'polygon')
      polygon.setAttribute('fill', color)
      polygon.setAttribute('stroke', color)
      polygon.setAttribute('stroke-width', '.06')
      polygon.setAttribute('stroke-linejoin', 'round')
      facets.append(polygon)
      faces.push({ vertices, polygon })
    }

    svg.replaceChildren(facets)
    for (let i = 0; i < facetCount; i++) {
      const next = (i + 1) % facetCount
      facet([crown[i], girdle[i], girdle[next]], palette[i % palette.length])
      facet([crown[i], girdle[next], crown[next]], palette[(i + 2) % palette.length])
      facet([girdle[i], tip, girdle[next]], palette[(i + 1) % palette.length])
    }
    const sparkle = document.createElementNS(svgNamespace, 'path')
    sparkle.setAttribute('d', 'M0 -1 Q.09 -.12 .83 0 Q.09 .09 0 1 Q-.09 .09 -.83 0 Q-.09 -.12 0 -1Z')
    sparkle.setAttribute('fill', '#f9ffff')
    facets.append(sparkle)
    const rimGradient = document.createElementNS(svgNamespace, 'linearGradient')
    rimGradient.id = 'arbitrade-opening-rim'
    rimGradient.setAttribute('gradientUnits', 'userSpaceOnUse')
    rimGradient.setAttribute('x1', '0')
    rimGradient.setAttribute('x2', '0')
    for (const [offset, color] of [['0', '#084c3d'], ['1', palette[3]]]) {
      const stop = document.createElementNS(svgNamespace, 'stop')
      stop.setAttribute('offset', offset)
      stop.setAttribute('stop-color', color)
      rimGradient.append(stop)
    }
    const defs = document.createElementNS(svgNamespace, 'defs')
    defs.append(rimGradient)
    const rim = document.createElementNS(svgNamespace, 'path')
    rim.classList.add('opening-rim')
    rim.setAttribute('fill', palette[3])
    rim.setAttribute('fill-rule', 'evenodd')
    svg.append(defs, rim)

    // A flick gives the gem an initial angular velocity. Viscous drag and
    // constant friction then oppose that motion until the gem comes to rest.
    // Calibrate the impulse so the resting orientation faces forward again.
    const turns = 1
    const duration = 1.12
    const drag = 3.1
    const interval = 1500
    const revealDuration = 960
    const decayAtRest = Math.exp(-drag * duration)
    const impulse = turns * 2 * Math.PI / ((1 - decayAtRest) / drag - decayAtRest * duration)
    const friction = impulse * decayAtRest
    let start, frame, timer, revealStart, finishReveal, masthead, startCenter
    let offset = 0

    function angleAt(now) {
      const time = Math.min(duration, Math.max(0, (now - start) / 1000))
      const distance = -impulse * Math.expm1(-drag * time) / drag - friction * time
      return offset - distance
    }

    function paint(now) {
      const angle = angleAt(now)
      const sin = Math.sin(angle)
      const cos = Math.cos(angle)

      for (const { vertices, polygon } of faces) {
        const points = vertices.map(([x, y, z]) => [x * cos + z * sin, y])
        const [[ax, ay], [bx, by], [cx, cy]] = points
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        polygon.style.display = area < 0 ? '' : 'none'
        if (area < 0) polygon.setAttribute('points', points.map(point => point.join(',')).join(' '))
      }

      const [x, y, z] = crown[1]
      const depth = (z * cos - x * sin) / 8.6
      const glint = Math.min(1, Math.max(0, depth) / .6) ** 1.4
      sparkle.setAttribute('opacity', glint)
      sparkle.setAttribute('transform', `translate(${x * cos + z * sin} ${y}) scale(${2.8 + 2 * glint})`)

      if (finishReveal) {
        const progress = Math.min(1, Math.max(0, (now - revealStart) / revealDuration))
        const widest = ring => Math.max(...ring.map(([x, , z]) => x * cos + z * sin))
        paintReveal(progress, widest(crown), widest(girdle))
        if (progress === 1) {
          frame = requestAnimationFrame(finishReveal)
          return
        }
      }
      if (finishReveal || now - start < duration * 1000) frame = requestAnimationFrame(paint)
      else timer = setTimeout(flick, Math.max(0, interval - (performance.now() - start)))
    }

    const smooth = value => value * value * (3 - 2 * value)

    function paintReveal(progress, topWidth, shoulderWidth) {
      const width = screen.clientWidth
      const height = screen.clientHeight
      const baseUnit = emblem.offsetWidth / 28
      // Leave room for the tapered outline to reach the viewport corners.
      const size = 1.16 * Math.max(height / 15, width / 15, (height + width) / 19)
      const grade = smooth(progress)
      const scale = Math.pow(size / baseUnit, grade)
      const unit = baseUnit * scale
      const center = startCenter + (.5 - startCenter) * grade
      const centerY = center * height + unit
      const inset = .93 + .06 * grade
      const outline = [[-topWidth, -8], [topWidth, -8], [shoulderWidth, -2], [0, 11], [-shoulderWidth, -2]]
      const inside = outline.map(([x, y]) => [x * inset, y * inset])
      const cutout = [...inside, inside[0]].map(([x, y]) =>
        `${(width / 2 + x * unit).toFixed(2)}px ${(centerY + y * unit).toFixed(2)}px`)
      const fade = smooth(Math.min(1, Math.max(0, (progress - .25) / .41)))
      const mastheadEdge = masthead?.getBoundingClientRect().bottom ?? 0
      const distanceToMasthead = centerY - 8 * unit - mastheadEdge

      emblem.style.top = `${center * 100}%`
      emblem.style.transform = `translate(-50%, -50%) scale(${scale})`
      backdrop.style.setProperty('--opening-window',
        `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${cutout.join(', ')}, 0 0)`)
      backdrop.style.setProperty('--opening-masthead-edge', `${mastheadEdge}px`)
      const nearMasthead = 1 - Math.min(1, Math.max(0, distanceToMasthead / 32))
      backdrop.style.setProperty('--opening-edge-fill', smooth(Math.max(nearMasthead, Math.min(progress / .68, 1))))
      rimGradient.setAttribute('y1', (mastheadEdge - centerY) / unit)
      rimGradient.setAttribute('y2', (mastheadEdge + 24 - centerY) / unit)
      facets.setAttribute('opacity', 1 - fade)
      rim.setAttribute('d', `M${outline.join('L')}ZM${inside.join('L')}Z`)
      rim.setAttribute('opacity', fade)
    }

    function flick() {
      start = performance.now()
      paint(start)
    }

    function stop() {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }

    function expand(done) {
      if (!emblem.offsetWidth) return false
      stop()
      // The stylesheet can still be arriving when the opening script first runs.
      const center = parseFloat(getComputedStyle(screen).getPropertyValue('--opening-emblem-center'))
      startCenter = Number.isFinite(center) ? center / 100 : .405
      masthead = document.querySelector('#app .masthead')
      revealStart = performance.now()
      offset = angleAt(revealStart)
      start = revealStart
      finishReveal = done
      screen.setAttribute('data-leaving', '')
      paint(revealStart)
      return true
    }

    function reset() {
      stop()
      finishReveal = undefined
      offset = 0
      backdrop.style.removeProperty('--opening-window')
      backdrop.style.removeProperty('--opening-masthead-edge')
      backdrop.style.removeProperty('--opening-edge-fill')
      facets.removeAttribute('opacity')
      rim.removeAttribute('d')
      emblem.style.removeProperty('top')
      emblem.style.removeProperty('transform')
      screen.removeAttribute('data-leaving')
      flick()
    }

    flick()
    emblem.setAttribute('data-spinning', '')
    return { expand, reset, stop }
  }

  function rotateMessages(message, animated) {
    const messages = [
      message.textContent,
      'Shushing the volatility…',
      'Cross-examining the moving averages…',
      'Building a position in patience…',
      'Stress-testing the market’s audacity…',
      'Compounding patience…',
      'Negotiating the bid–ask spread…',
      'Straightening the yield curve…',
      'Checking the bears’ footnotes…',
      'Auditing the invisible hand…',
      'Filtering market noise…',
      'Consulting the 200-day average…',
      'Testing Tuesday’s alpha…',
      'Checking the breakout’s references…',
      'Summarizing the candles…',
      'Questioning the trendline…',
      'Measuring the cost of overthinking…',
      'Checking the rumor mill’s math…',
      'Repricing the market’s confidence…',
      'Enforcing leverage’s curfew…',
    ]
    for (let i = messages.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const line = messages[i]
      messages[i] = messages[j]
      messages[j] = line
    }
    message.textContent = messages[0]
    if (!animated) return () => {}

    const interval = 2000
    let index = 0
    let timer = setTimeout(advance, interval)

    function advance() {
      index = (index + 1) % messages.length
      message.textContent = messages[index]
      message.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' })
      timer = setTimeout(advance, interval)
    }

    return () => clearTimeout(timer)
  }

  const screen = document.getElementById('arbitrade-opening')
  const app = document.getElementById('app')
  const backdrop = document.querySelector('.opening-backdrop')
  const message = screen.querySelector('.opening-message')
  const motion = matchMedia('(prefers-reduced-motion: no-preference)')
  const start = performance.mark('arbitrade-opening-start').startTime
  const minimum = 2000
  let leaving = false, frame
  screen.setAttribute('data-managed', '')
  backdrop.setAttribute('data-managed', '')
  app.inert = true
  const diamond = motion.matches && CSS.supports('clip-path', 'polygon(evenodd, 0 0, 100% 0, 0 100%)')
    ? animateDiamond(screen, backdrop) : null
  const stopMessages = rotateMessages(message, motion.matches)

  function removeScreen() {
    if (!ready()) return check()
    observer.disconnect()
    document.removeEventListener('visibilitychange', check)
    clearTimeout(minimumTimer)
    clearTimeout(slowTimer)
    stopMessages()
    app.removeAttribute('data-opening-preparing')
    app.inert = false
    backdrop.remove()
    screen.remove()
    performance.mark('arbitrade-workspace-visible')
  }

  function reveal() {
    if (leaving) return
    leaving = true
    if (diamond && motion.matches) {
      if (!diamond.expand(removeScreen)) {
        leaving = false
        check()
      }
      return
    }
    diamond?.stop()
    removeScreen()
  }

  function ready() {
    return !document.hidden && performance.now() - start >= minimum && app.hasAttribute('data-v-app') &&
      !app.querySelector('[data-opening-pending]') && Boolean(app.querySelector('#desk')?.clientHeight &&
        screen.clientWidth && screen.clientHeight)
  }

  function check() {
    if (!ready()) {
      cancelAnimationFrame(frame)
      frame = undefined
      app.removeAttribute('data-opening-preparing')
      if (leaving) {
        leaving = false
        diamond?.reset()
      }
      return
    }
    if (leaving || frame !== undefined) return
    // Let the workspace lay out and paint behind the cover before exposing it.
    if (diamond && motion.matches) app.setAttribute('data-opening-preparing', '')
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (ready()) reveal()
      })
    })
  }

  const observer = new MutationObserver(check)
  observer.observe(app, { subtree: true, childList: true, attributes: true,
    attributeFilter: ['data-v-app', 'data-opening-pending'] })
  document.addEventListener('visibilitychange', check)
  const minimumTimer = setTimeout(check, minimum)
  const slowTimer = setTimeout(() => {
    stopMessages()
    message.textContent = 'Still waiting for workspace data…'
    message.removeAttribute('aria-hidden')
    check()
  }, 15000)
  check()
})()
