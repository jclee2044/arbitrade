const turn = 2 * Math.PI
const gridWidth = 66
const gridHeight = 184
const maxGlow = .32

const rgb = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16))

function colorPools() {
  return [
    { x: .10, y: .08, spanX: .73, spanY: .26, drift: 7.1, phase: .60, tint: 5.8, flare: 4.4, a: '#8FC4DD', b: '#D7F5FF' },
    { x: .91, y: .19, spanX: .70, spanY: .23, drift: 8.6, phase: 2.83, tint: 7.0, flare: 5.3, a: '#417FA7', b: '#79AED1' },
    { x: .07, y: .41, spanX: .73, spanY: .24, drift: 6.8, phase: 3.55, tint: 5.1, flare: 4.7, a: '#AADBF1', b: '#65A2CB' },
    { x: .94, y: .53, spanX: .77, spanY: .23, drift: 6.2, phase: 5.48, tint: 6.7, flare: 5.8, a: '#D7F5FF', b: '#82BAD7' },
    { x: .09, y: .73, spanX: .72, spanY: .23, drift: 8.9, phase: 1.65, tint: 7.4, flare: 4.1, a: '#79AED1', b: '#B4D8EA' },
    { x: .96, y: .90, spanX: .75, spanY: .23, drift: 7.6, phase: 4.32, tint: 6.2, flare: 6.1, a: '#417FA7', b: '#8FC4DD' },
  ].map(pool => {
    const [red, green, blue] = rgb(pool.a)
    const [endRed, endGreen, endBlue] = rgb(pool.b)
    return {
      ...pool,
      driftRate: turn / pool.drift,
      tintRate: turn / pool.tint,
      flareRate: turn / pool.flare,
      spreadX: 1 / (pool.spanX * pool.spanX),
      spreadY: 1 / (pool.spanY * pool.spanY),
      red, green, blue,
      deltaRed: endRed - red,
      deltaGreen: endGreen - green,
      deltaBlue: endBlue - blue,
    }
  })
}

function createGradient(width = gridWidth, height = gridHeight) {
  const accents = [
    { x: .78, y: .13, color: '#A48BD8', period: 11.2, phase: .4 },
    { x: .14, y: .36, color: '#D3BCEB', period: 9.6, phase: 2.8 },
    { x: .78, y: .61, color: '#58C9BD', period: 10.8, phase: 1.3 },
    { x: .20, y: .85, color: '#F5BCCF', period: 12.7, phase: 4.6 },
  ].map(({ color, period, ...accent }) => {
    const [red, green, blue] = rgb(color)
    return { ...accent, rate: turn / period, red, green, blue }
  })
  return { width, height, pools: colorPools(), accents, bend: new Float64Array(height) }
}

const accentShare = strength => .08 + .04 * strength / (.95 + strength)

function paintGradient(gradient, seconds, base, highlights) {
  const { width, height, pools, accents, bend } = gradient
  for (const pool of pools) {
    const drift = seconds * pool.driftRate + pool.phase
    const tint = .5 + .5 * Math.cos(seconds * pool.tintRate - pool.phase)
    pool.strength = .38 + .96 * (.5 + .5 * Math.cos(seconds * pool.flareRate + pool.phase + .85))
    pool.liveX = pool.x + .17 * Math.sin(drift)
    pool.liveY = pool.y + .081 * Math.cos(drift + .7)
    pool.liveRed = pool.red + pool.deltaRed * tint
    pool.liveGreen = pool.green + pool.deltaGreen * tint
    pool.liveBlue = pool.blue + pool.deltaBlue * tint
  }
  for (const accent of accents) {
    const phase = seconds * accent.rate + accent.phase
    accent.active = .22 + .60 * (.5 + .5 * Math.cos(phase))
    accent.liveX = accent.x + .16 * Math.sin(phase)
    accent.liveY = accent.y + .09 * Math.cos(phase + .7)
  }
  for (let row = 0; row < height; row++) {
    const y = row / (height - 1)
    bend[row] = .16 * Math.sin(turn * (y * .82 + seconds / 13.5)) + .06 * Math.cos(turn * (y * 1.6 - seconds / 17))
  }

  for (let row = 0; row < height; row++) {
    const y = row / (height - 1)
    for (let column = 0; column < width; column++) {
      const x = column / (width - 1) + bend[row]
      let red = 0
      let green = 0
      let blue = 0
      let weight = 0
      for (const pool of pools) {
        const dx = x - pool.liveX
        const dy = y - pool.liveY
        const falloff = .24 + dx * dx * pool.spreadX + dy * dy * pool.spreadY
        const contribution = pool.strength / (falloff * falloff)
        red += pool.liveRed * contribution
        green += pool.liveGreen * contribution
        blue += pool.liveBlue * contribution
        weight += contribution
      }
      let accentWeight = 0
      let accentRed = 0
      let accentGreen = 0
      let accentBlue = 0
      for (const accent of accents) {
        const dx = x - accent.liveX
        const dy = y - accent.liveY
        const fade = .72 + 2.6 * dx * dx + 12 * dy * dy
        const contribution = accent.active / (fade * fade)
        accentWeight += contribution
        accentRed += accent.red * contribution
        accentGreen += accent.green * contribution
        accentBlue += accent.blue * contribution
      }
      const amount = accentShare(accentWeight)
      const primary = (1 - amount) / weight
      const tint = amount / accentWeight
      const r = red * primary + accentRed * tint
      const g = green * primary + accentGreen * tint
      const b = blue * primary + accentBlue * tint
      // The glow adds light in the same hue, limited by each color's headroom.
      const headroom = Math.min(1, (255 / Math.max(r, g, b) - 1) / maxGlow) * 255
      const left = (row * 2 * width + column) * 4
      const right = (row * 2 * width + 2 * width - 1 - column) * 4
      base[left] = base[right] = highlights[left] = highlights[right] = r
      base[left + 1] = base[right + 1] = highlights[left + 1] = highlights[right + 1] = g
      base[left + 2] = base[right + 2] = highlights[left + 2] = highlights[right + 2] = b
      base[left + 3] = base[right + 3] = 255
      highlights[left + 3] = highlights[right + 3] = headroom
    }
  }
}

function makeMesh(bands) {
  const columns = [0, .29, .64, 1]
  for (let band = 1; band < bands; band++) {
    const [first, second] = band % 2 ? [.34, .67] : [.27, .62]
    columns.push(band + first, band + second, band + 1)
  }
  const rows = [0, .133, .267, .411, .566, .711, .866, 1]
  const vertices = []
  for (let row = 0; row < rows.length; row++) {
    for (let column = 0; column < columns.length; column++) {
      const seed = column <= 3 ? row * 4 + column : 32 + row * 29 + column
      const phase = seed * 2.399963229728653
      vertices.push({
        homeX: columns[column] / bands,
        homeY: rows[row],
        phase,
        rate: turn / (6.8 + (row * 2 + column * 5) % 7 * .68),
        swingX: column === 0 || column === 3 || column === columns.length - 1 ? 0 : .072 / bands,
        swingY: row === 0 || row === rows.length - 1 ? 0 : .036,
        x: 0,
        y: 0,
      })
    }
  }
  const faces = []
  const add = indices => {
    const angle = faces.length * 2.399963229728653 + .2
    faces.push({
      indices,
      normalX: Math.cos(angle),
      normalY: Math.sin(angle),
      direction: angle,
    })
  }
  for (let band = 0; band < bands; band++) {
    for (let row = 0; row < rows.length - 1; row++) {
      for (let local = 0; local < 3; local++) {
        const column = 3 * band + local
        const a = row * columns.length + column
        const b = a + 1
        const d = a + columns.length
        const c = d + 1
        if ((row * 3 + column) % 5 === 1) add([a, b, c, d])
        else if ((row + column) % 2 === 0) {
          add([a, b, c])
          add([a, c, d])
        } else {
          add([a, b, d])
          add([b, c, d])
        }
      }
    }
  }
  return { vertices, faces }
}

function moveVertices(vertices, seconds, width, height) {
  // Adjacent faces share these coordinates, including at the visible panel edge.
  for (const vertex of vertices) {
    const phase = seconds * vertex.rate + vertex.phase
    vertex.x = width * (vertex.homeX + vertex.swingX * (.78 * Math.sin(phase) + .22 * Math.cos(phase * .66 + .9)))
    vertex.y = height * (vertex.homeY + vertex.swingY * (.81 * Math.cos(phase + .48) + .19 * Math.sin(phase * .71 - .35)))
  }
}

function paintFaces(mesh, seconds, scene, glow, paintWidth) {
  const { vertices, faces } = mesh
  const lightX = Math.sin(seconds * turn / 7.9 + .6)
  const lightY = .83 * Math.cos(seconds * turn / 10.4 + .18)
  scene.fillStyle = '#000'
  glow.fillStyle = '#fff'
  for (const { indices, normalX, normalY, direction } of faces) {
    if (indices.every(index => vertices[index].x >= paintWidth)) continue
    const beam = .62 * (normalX * lightX + normalY * lightY) + .38 * Math.sin(seconds * .9 + direction)
    const context = beam < 0 ? scene : glow
    context.globalAlpha = beam < 0 ? .21 * -beam : Math.min(maxGlow, .27 * beam ** 1.25)
    context.beginPath()
    const start = vertices[indices[0]]
    context.moveTo(start.x, start.y)
    for (let i = 1; i < indices.length; i++) {
      const vertex = vertices[indices[i]]
      context.lineTo(vertex.x, vertex.y)
    }
    context.closePath()
    context.fill()
  }
  scene.globalAlpha = glow.globalAlpha = 1
}

function colorTexture(field) {
  const canvas = document.createElement('canvas')
  canvas.width = field.width * 2
  canvas.height = field.height
  const context = canvas.getContext('2d')
  return { canvas, context, image: context.createImageData(canvas.width, canvas.height) }
}

function colorPattern(target, texture, transform) {
  texture.context.putImageData(texture.image, 0, 0)
  const pattern = target.createPattern(texture.canvas, 'repeat')
  pattern.setTransform(transform)
  return pattern
}

function attachFacets(railBody, drawer) {
  const rail = railBody.closest('.study-rail')
  const railScroll = railBody.closest('#rail-content')
  const workspace = rail.closest('.workspace')
  const desktop = matchMedia('(width > 700px)')
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const field = createGradient()
  let mesh, railLayer, drawerLayer, cards
  let baseTexture, glowTexture, glowCanvas, glowContext, textureTransform
  let bandPixels, bands, height
  let frame = null
  let previousTime = null
  let seconds = 0
  let scale = 1

  function layerFor(surface) {
    const clip = document.createElement('div')
    clip.className = 'desktop-ai-facet-clip'
    clip.setAttribute('aria-hidden', 'true')
    const canvas = document.createElement('canvas')
    canvas.className = 'desktop-ai-facets'
    clip.append(canvas)
    surface.prepend(clip)
    return { clip, canvas, context: canvas.getContext('2d', { alpha: false }) }
  }

  function draw(full = false) {
    // Both panels use this one antialiased scene. The drawer clips it as it moves.
    const { canvas, context } = drawerLayer
    const paintWidth = full ? canvas.width :
      Math.min(canvas.width, Math.max(bandPixels, Math.ceil((drawer.clientWidth + 64) * scale)))
    for (const layer of [context, glowContext]) {
      layer.save()
      layer.beginPath()
      layer.rect(0, 0, paintWidth, height)
      layer.clip()
    }
    paintGradient(field, seconds, baseTexture.image.data, glowTexture.image.data)
    context.fillStyle = colorPattern(context, baseTexture, textureTransform)
    context.fillRect(0, 0, paintWidth, height)
    glowContext.clearRect(0, 0, paintWidth, height)
    moveVertices(mesh.vertices, seconds, canvas.width, height)
    paintFaces(mesh, seconds, context, glowContext, paintWidth)

    glowContext.globalCompositeOperation = 'source-in'
    glowContext.fillStyle = colorPattern(glowContext, glowTexture, textureTransform)
    glowContext.fillRect(0, 0, paintWidth, height)
    context.globalCompositeOperation = 'lighter'
    context.drawImage(glowCanvas, 0, 0, paintWidth, height, 0, 0, paintWidth, height)
    glowContext.restore()
    context.restore()
    railLayer.context.drawImage(canvas, 0, 0, bandPixels, height, 0, 0, bandPixels, height)
  }

  function fit() {
    if (!railLayer?.context || !drawerLayer?.context || !glowContext) return
    const width = rail.getBoundingClientRect().width
    if (width < 40) return
    const density = Math.min(devicePixelRatio || 1, 1.5)
    const nextBandPixels = Math.round(width * density)
    const nextHeight = Math.round(railLayer.canvas.getBoundingClientRect().height * density)
    if (!nextHeight) return
    const nextBands = Math.max(2, Math.ceil(document.documentElement.clientWidth / width))
    if (mesh && nextBands === bands && nextHeight === height && nextBandPixels === bandPixels &&
        scale === nextBandPixels / width) return

    bands = nextBands
    bandPixels = nextBandPixels
    height = nextHeight
    scale = bandPixels / width
    mesh = makeMesh(bands)
    textureTransform = new DOMMatrix([bandPixels / field.width, 0, 0, height / field.height, 0, 0])
    for (const [layer, pixels] of [[railLayer, bandPixels], [drawerLayer, bandPixels * bands]]) {
      layer.canvas.width = pixels
      layer.canvas.height = height
      layer.canvas.style.width = `${pixels / scale}px`
    }
    glowCanvas.width = drawerLayer.canvas.width
    glowCanvas.height = height
    draw(true)
  }

  function alignRail() {
    railLayer?.clip.style.setProperty('--facet-scroll', `${railScroll.scrollTop}px`)
  }

  function tick(now) {
    if (previousTime !== null) seconds += Math.min((now - previousTime) / 1000, .05)
    previousTime = now
    draw()
    frame = requestAnimationFrame(tick)
  }

  function captureCards(event) {
    if (!desktop.matches || motion.matches || drawer.hasAttribute('data-open') ||
        !event.target.closest('.market-analysis-card')) return
    cards?.remove()
    const bounds = railBody.getBoundingClientRect()
    const clipTop = railScroll.getBoundingClientRect().top
    cards = document.createElement('div')
    cards.className = 'analysis-outgoing-cards'
    cards.setAttribute('aria-hidden', 'true')
    cards.inert = true
    const copy = railBody.cloneNode(true)
    copy.querySelector('.desktop-ai-facet-clip')?.remove()
    copy.querySelector('#summary-title')?.classList.add('analysis-outgoing-summary-title')
    for (const element of copy.querySelectorAll('[id]')) element.removeAttribute('id')
    copy.style.width = `${bounds.width}px`
    copy.style.top = `${bounds.top - clipTop}px`
    copy.style.padding = getComputedStyle(railBody).padding
    cards.append(copy)
    drawer.append(cards)
    const snapshot = cards
    snapshot.addEventListener('animationend', () => snapshot.remove(), { once: true })
    requestAnimationFrame(() => { if (!drawer.hasAttribute('data-open')) snapshot.remove() })
  }

  function sync() {
    const open = drawer.hasAttribute('data-open')
    const aiVisible = rail.dataset.activeMenu === 'ai' && !workspace.matches('.rail-closed, .parked')
    const active = desktop.matches && (aiVisible || open)
    if (active && !railLayer) {
      railLayer = layerFor(railBody)
      drawerLayer = layerFor(drawer)
      baseTexture = colorTexture(field)
      glowTexture = colorTexture(field)
      glowCanvas = document.createElement('canvas')
      glowContext = glowCanvas.getContext('2d')
      fit()
      alignRail()
    }
    if (active && mesh && !motion.matches && !document.hidden) {
      if (frame === null) frame = requestAnimationFrame(tick)
    } else if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = previousTime = null
    }
    if (!open || motion.matches || !desktop.matches) cards?.remove()

    if (!desktop.matches && railLayer) {
      railLayer.clip.remove()
      drawerLayer.clip.remove()
      mesh = railLayer = drawerLayer = baseTexture = glowTexture = glowCanvas = glowContext = null
    }
  }

  const state = new MutationObserver(sync)
  state.observe(rail, { attributeFilter: ['data-active-menu'] })
  state.observe(workspace, { attributeFilter: ['class'] })
  state.observe(drawer, { attributeFilter: ['data-open'] })
  new ResizeObserver(fit).observe(rail)
  window.addEventListener('resize', fit)
  railScroll.addEventListener('scroll', alignRail, { passive: true })
  railBody.addEventListener('click', captureCards, true)
  desktop.addEventListener('change', sync)
  motion.addEventListener('change', sync)
  document.addEventListener('visibilitychange', sync)
  sync()
}

// The dashboard mounts these surfaces once and keeps them through tab changes.
const app = document.getElementById('app')
if (app) {
  const mounted = new MutationObserver(connect)
  function connect() {
    const rail = app.querySelector('.pane-ai .rail-ai')
    const drawer = app.querySelector('#market-analysis-view')
    if (!rail || !drawer) return
    mounted.disconnect()
    attachFacets(rail, drawer)
  }
  mounted.observe(app, { childList: true, subtree: true })
  connect()
}
