const tau = 2 * Math.PI
const clamp = value => Math.min(1, Math.max(0, value))
const smooth = value => value * value * (3 - 2 * value)
const ramp = (start, end, value) => smooth(clamp((value - start) / (end - start)))
const color = hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))
const mix = (a, b, ratio) => a + (b - a) * ratio

function palette(hex) {
  const stops = hex.map(color)
  const lookup = new Uint8ClampedArray(1024 * 3)
  for (let step = 0; step < 1024; step++) {
    const position = step * (stops.length - 1) / 1023
    const i = Math.min(stops.length - 2, Math.floor(position))
    const ratio = position - i
    const prior = stops[Math.max(0, i - 1)]
    const next = stops[Math.min(stops.length - 1, i + 2)]
    for (let channel = 0; channel < 3; channel++) {
      const a = stops[i][channel]
      const b = stops[i + 1][channel]
      const da = (b - prior[channel]) * .5
      const db = (next[channel] - a) * .5
      lookup[step * 3 + channel] = a + ratio * (da + ratio * (3 * (b - a) - 2 * da - db + ratio * (2 * (a - b) + da + db)))
    }
  }
  return lookup
}

const blues = palette(['173556', '2A527D', '417FA7', '669EC3', '79AED1', 'AADBF1', 'D7F5FF'])
// Use the earlier soft blues through the midtones and reserve sky blue for the highlights.
function softHighlightPalette() {
  const stops = [370, 478, 580, 690].map(level => blues.slice(level * 3, level * 3 + 3))
  stops.push(color('C1E5F7'))
  const lightness = stops.map(rgb => {
    const [r, g, b] = Array.from(rgb, c => ((c / 255 + .055) / 1.055) ** 2.4)
    return 116 * Math.cbrt(.2126 * r + .7152 * g + .0722 * b) - 16
  })
  const colors = new Uint8ClampedArray(1024 * 3)
  let segment = 0
  for (let i = 0; i < 1024; i++) {
    const level = mix(lightness[0], lightness.at(-1), i / 1023)
    while (segment < stops.length - 2 && level > lightness[segment + 1]) segment++
    const t = (level - lightness[segment]) / (lightness[segment + 1] - lightness[segment])
    for (let c = 0; c < 3; c++) colors[i * 3 + c] = mix(stops[segment][c], stops[segment + 1][c], t)
  }
  return colors
}
const softHighlights = softHighlightPalette()
function ocean(x, y) {
  const u = 2 * x - 1 + .30 * Math.sin(5.1 * y + .6)
  const v = 2.4 * y - 1.2 + .17 * Math.sin(5.6 * x - .4)
  return .51 + .22 * Math.sin(2.4 * u - 3.2 * v)
    + .13 * Math.sin(3.1 * u + 3.7 * v + .6) + .08 * Math.cos(6 * u + 3 * v)
}
const hues = ['96ADE7', 'BEA3E7', 'DFA6D3', 'F5BCCF', 'EB9F96', 'F3BE93',
  'EAD08D', 'BDD5AA', 'ACE1C7', '58C9B0', '58B9C7', '86C9E3']
const accents = palette([hues.at(-1), ...hues, hues[0], hues[1]])
function accentAt(hue) {
  return 3 * Math.round((1 + hues.length * (hue - Math.floor(hue))) * 1023 / (hues.length + 2))
}

function noise(x, y) {
  const col = Math.floor(x), row = Math.floor(y)
  const u = smooth(x - col), v = smooth(y - row)
  function corner(i, j) {
    const hash = Math.sin(i * 127.1 + j * 311.7) * 43758.5453
    return hash - Math.floor(hash)
  }
  return mix(mix(corner(col, row), corner(col + 1, row), u),
    mix(corner(col, row + 1), corner(col + 1, row + 1), u), v)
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
        rate: tau / (6.8 + (row * 2 + column * 5) % 7 * .68),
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
function makeBuffer() {
  const buffer = document.createElement('canvas')
  return buffer.getContext('2d', { willReadFrequently: true })
}

function createSeafloor(bands, startTime) {
  const tintMap = makeBuffer()
  const facets = makeBuffer()
  const softLight = makeBuffer()

  const mesh = makeMesh(bands)
  const interval = 1.05
  const pocketCount = 7
  // Each rail-width section has its own births. Clouds can drift across shared edges.
  const pockets = Array.from({ length: bands }, (_, band) => ({
    band, clouds: [], recent: [], nextBirth: startTime - (pocketCount - .5 + band / bands) * interval
  }))
  const sizes = []
  let sizeBatch = 0
  function nextSize() {
    if (!sizes.length) {
      sizes.push(2 * Math.random(), 2 + Math.random(), 3 + 2 * Math.random(),
        sizeBatch++ % 4 === 0 ? 5 : 3 + 2 * Math.random())
    }
    return sizes.splice(Math.floor(Math.random() * sizes.length), 1)[0]
  }

  function choosePosition({clouds, recent}) {
    // Spread new pockets away from the other clouds and their recent locations.
    let best, bestScore = -1
    const maxY = recent.slice(-3).some(p => p.y > .67) ? .67 : .94
    for (let trial = 0; trial < 45; trial++) {
      const x = .09 + .82 * Math.random(), y = mix(.07, maxY, Math.random())
      const distance = p => Math.hypot(x - p.x, 1.2 * (y - p.y))
      const activeGap = Math.min(2, ...clouds.map(distance))
      const recentGap = Math.min(.5, ...recent.map(distance))
      const score = activeGap + .25 * recentGap
      if (score > bestScore) { best = { x, y }; bestScore = score; }
    }
    recent.push(best)
    if (recent.length > 18) recent.shift()
    return best
  }

  // A cloud keeps the same material coordinates on its facet for its whole life.
  const cross = (ax, ay, bx, by) => ax * by - ay * bx
  function anchorAt(x, y) {
    for (const face of mesh.faces) {
      const corners = face.indices.map(i => mesh.vertices[i])
      const a = corners[0]
      for (let i = 1; i < corners.length - 1; i++) {
        const b = corners[i], c = corners[i + 1]
        const bx = b.homeX - a.homeX, by = b.homeY - a.homeY
        const cx = c.homeX - a.homeX, cy = c.homeY - a.homeY
        const area = cross(bx, by, cx, cy)
        const u = cross(x - a.homeX, y - a.homeY, cx, cy) / area
        const v = cross(bx, by, x - a.homeX, y - a.homeY) / area
        if (u < 0 || v < 0 || u + v > 1) continue
        let longest = -1, edgeAngle = 0
        corners.forEach((p, j) => {
          const q = corners[(j + 1) % corners.length]
          const dx = bands * (q.homeX - p.homeX), dy = 1.2 * (q.homeY - p.homeY)
          const length = dx * dx + dy * dy
          if (length > longest) { longest = length; edgeAngle = Math.atan2(dy, dx); }
        })
        return {a, b, c, u, v, face, edgeAngle}
      }
    }
    throw new Error('Cloud center is outside the gemstone mesh')
  }

  function followFacet(ctx, anchor, width, height) {
    const {a, b, c, u, v} = anchor
    const bx = (b.homeX - a.homeX) * width, by = (b.homeY - a.homeY) * height
    const cx = (c.homeX - a.homeX) * width, cy = (c.homeY - a.homeY) * height
    const det = cross(bx, by, cx, cy)
    const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - a.x, ey = c.y - a.y
    ctx.setTransform((dx * cy - ex * by) / det, (dy * cy - ey * by) / det,
      (ex * bx - dx * cx) / det, (ey * bx - dy * cx) / det,
      a.x + u * dx + v * ex, a.y + u * dy + v * ey)
  }

  function makeCloud(birth, pocket) {
    const position = choosePosition(pocket)
    const anchor = anchorAt((pocket.band + position.x) / bands, position.y)
    const texture = document.createElement('canvas')
    texture.width = 96
    texture.height = 72
    const brush = texture.getContext('2d')
    const pixels = brush.createImageData(96, 72)
    const seed = Math.random() * 60, bend = Math.random() * tau
    const hue = Math.random(), curl = .12 + .30 * Math.random()
    const lobes = 2.2 + 3.8 * Math.random()
    for (let j = 0; j < 72; j++) for (let i = 0; i < 96; i++) {
      const u = (i + .5) / 48 - 1, v = (j + .5) / 36 - 1
      const detail = noise(3 * u + seed, 2 * v + seed)
      const spine = curl * Math.sin(lobes * u + bend) + .35 * (detail - .5)
      const depth = (v - spine) / (.35 + .43 * detail)
      const core = Math.exp(-3.2 * (u * u + depth * depth))
      const veil = Math.exp(-1.65 * (u * u + 1.35 * (v - spine * .35) ** 2))
      const density = (.63 * core + .37 * veil)
        * (1 - ramp(.45, 1, Math.abs(u))) * (1 - ramp(.42, 1, Math.abs(v)))
      const tone = accentAt(hue + .37 * u - .16 * v + .28 * (detail - .5))
      const k = 4 * (j * 96 + i)
      for (let c = 0; c < 3; c++) pixels.data[k + c] = accents[tone + c]
      pixels.data[k + 3] = 255 * density
    }
    brush.putImageData(pixels, 0, 0)
    return { ...position, anchor, birth, texture, angle: anchor.edgeAngle + .28 * (Math.random() - .5),
      size: nextSize(), span: .44 + .08 * Math.random(), breadth: .27 + .035 * Math.random() }
  }

  function paintMasks(time, width, height) {
    moveVertices(mesh.vertices, time, width, height)
    const angle = tau * time / 4.8 + .35
    tintMap.clearRect(0, 0, width, height)
    tintMap.globalCompositeOperation = 'source-over'
    for (const pocket of pockets) {
      while (pocket.nextBirth <= time) {
        if (pocket.clouds.length === pocketCount) pocket.clouds.shift()
        pocket.clouds.push(makeCloud(pocket.nextBirth, pocket))
        pocket.nextBirth += interval
      }
      for (const cloud of pocket.clouds) {
        const age = clamp((time - cloud.birth) / (pocketCount * interval))
        const fade = ramp(0, .34, age) * (1 - ramp(.66, 1, age))
        const scale = cloud.size * smooth(Math.min(1, fade * 2))
        if (scale < .001) continue
        tintMap.save()
        const beam = Math.cos(angle - cloud.anchor.face.direction)
        tintMap.globalAlpha = fade * (.70 + .15 * beam)
        followFacet(tintMap, cloud.anchor, width, height)
        tintMap.rotate(cloud.angle)
        const w = cloud.span * scale * (width / bands), h = cloud.breadth * scale * height
        tintMap.drawImage(cloud.texture, -w / 2, -h / 2, w, h)
        tintMap.restore()
      }
    }
    facets.fillStyle = '#808080'
    facets.fillRect(0, 0, width, height)
    for (const face of mesh.faces) {
      const beam = Math.cos(angle - face.direction)
      const gray = Math.round(128 + 120 * beam)
      facets.fillStyle = `rgb(${gray} ${gray} ${gray})`
      facets.beginPath()
      face.indices.forEach((index, corner) => {
        const p = mesh.vertices[index]
        if (corner === 0) facets.moveTo(p.x, p.y)
        else facets.lineTo(p.x, p.y)
      })
      facets.closePath()
      facets.fill()
    }
    softLight.fillStyle = '#808080'
    softLight.fillRect(0, 0, width, height)
    softLight.filter = `blur(${Math.max(2, width / bands * .022)}px)`
    softLight.drawImage(facets.canvas, 0, 0)
    softLight.filter = 'none'
  }

  const output = makeBuffer()
  let image, base, hueOffset
  function fit(bandWidth, surfaceHeight) {
    // Sample once in world coordinates. The panel width only clips the finished scene.
    const fullWidth = bandWidth * bands
    const density = Math.min(1, 272 / bandWidth, Math.sqrt(155000 / (fullWidth * surfaceHeight)))
    const width = bands * Math.max(1, Math.round(bandWidth * density))
    const height = Math.max(1, Math.round(surfaceHeight * density))
    if (image?.width === width && image.height === height) return
    for (const ctx of [output, tintMap, facets, softLight]) {
      ctx.canvas.width = width
      ctx.canvas.height = height
    }
    image = output.createImageData(width, height)
    base = new Uint16Array(width * height)
    hueOffset = new Float32Array(base.length)
    for (let i = 0; i < base.length; i++) {
      const x = (i % width + .5) / (width / bands), y = (Math.floor(i / width) + .5) / height
      const relief = ocean(x,y)
      const slope = (ocean(x + .012, y - .012) - relief) / .012
      base[i] = 1023 * clamp(.11 + .87 * (relief + .03 * slope))
      hueOffset[i] = 1.6 * x + .68 * y + .55 * noise(3 * x + 4, 3.5 * y) + .24 * Math.sin(7 * y + 2 * x)
    }
  }
  // Vary both the distance and duration of each fade. Each batch visits both ends.
  const targets = []
  let fadeStart = startTime, fadeEnd = startTime + 1.9, fadeFrom = .12, fadeTo = .284
  function variableCoverage(time) {
    while (time > fadeEnd) {
      if (!targets.length) {
        targets.push(.061, mix(.09, .14, Math.random()), mix(.15, .20, Math.random()),
          mix(.21, .26, Math.random()), .297)
      }
      fadeFrom = fadeTo
      let candidates = targets.filter(value => Math.abs(value - fadeFrom) > .055)
      if (!candidates.length) candidates = targets
      fadeTo = candidates[Math.floor(Math.random() * candidates.length)]
      targets.splice(targets.indexOf(fadeTo), 1)
      fadeStart = fadeEnd
      fadeEnd += 1.1 + 3.6 * Math.random() ** 1.45
    }
    return mix(fadeFrom, fadeTo, smooth(clamp((time - fadeStart) / (fadeEnd - fadeStart))))
  }

  // Balance only tint strength. The large translucent skirts can fill the whole field.
  function tintCurve(tint, shade, time) {
    const bins = new Uint32Array(256)
    let samples = 0
    for (let j = 0; j < tint.length; j += 16) {
      bins[tintLevel(tint[j + 3], shade[j])]++
      samples++
    }
    const target = variableCoverage(time)
    let rank = 0, pivot = 0
    while (pivot < 255 && (rank += bins[pivot]) < (1 - target) * samples) pivot++
    const reference = Math.max(8, pivot) / 255
    let crest = pivot
    while (crest < 255 && rank < .985 * samples) rank += bins[++crest]
    const highlight = Math.max(reference + .15, crest / 255)
    return Float32Array.from({length: 256}, (_, value) => {
      const a = value / 255
      return clamp(.25 * (a / reference) ** 1.3 + .44 * ramp(reference, highlight, a))
    })
  }

  function tintLevel(opacity, light) {
    return Math.min(255, Math.round(opacity * (.92 + .29 * (light - 128) / 120)))
  }

  function blueIndex(depth, reflection, softReflection) {
    const light = mix(reflection, softReflection, .16)
    let level = depth + light * (light < 0 ? 62 : 118)
    const shadow = Math.max(0, 1 - level / 560)
    level += 254 * shadow * shadow
    return Math.max(0, Math.min(1023, Math.round(level)))
  }

  function balancedRanks(shade, illumination, tint, curve) {
    const bins = new Uint32Array(1024)
    let count = 0
    for (let i = 0; i < base.length; i += 4) {
      const j = i * 4
      if (curve[tintLevel(tint[j + 3], illumination[j])] > .25) continue
      const level = blueIndex(base[i], (shade[j] - 128) / 120, (illumination[j] - 128) / 120)
      bins[level]++
      count++
    }
    let below = 0
    return Uint16Array.from(bins, n => {
      const rank = 3 * Math.round(1023 * (below + .5 * n) / Math.max(1, count))
      below += n
      return rank
    })
  }
  function render(seconds) {
    if (!image) return
    const {width, height} = image
    paintMasks(seconds, width, height)
    const shade = facets.getImageData(0, 0, width, height).data
    const tint = tintMap.getImageData(0, 0, width, height).data
    const illumination = softLight.getImageData(0, 0, width, height).data
    const curve = tintCurve(tint, illumination, seconds)
    const ranks = balancedRanks(shade, illumination, tint, curve)
    for (let i = 0; i < base.length; i++) {
      const j = i * 4
      const reflection = (shade[j] - 128) / 120
      const diffuse = (illumination[j] - 128) / 120
      const blue = ranks[blueIndex(base[i], reflection, diffuse)]
      const weight = curve[tintLevel(tint[j + 3], illumination[j])]
      const hue = hueOffset[i] + seconds / 7.2
      const accent = accentAt(hue)
      for (let c = 0; c < 3; c++) {
        const localHue = mix(tint[j + c], accents[accent + c], .20)
        const surface = softHighlights[blue + c]
        image.data[j + c] = mix(surface, localHue, weight)
      }
      image.data[j+3] = 255
    }
    output.putImageData(image, 0, 0)
    return output.canvas
  }
  return { fit, render }
}

function attachFacets(railBody, drawer, news) {
  const rail = railBody.closest('.study-rail')
  const railScroll = railBody.closest('#rail-content')
  const workspace = rail.closest('.workspace')
  const desktop = matchMedia('(width > 700px)')
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let seafloor, railLayer, scene, mobileNewsLayer, cards
  let bandPixels, bands, height, worldHeight
  let frame = null
  let previousTime = null
  let seconds = 0
  let scale = 1

  function layerFor(surface, layout = 'desktop') {
    const clip = document.createElement('div')
    clip.className = `${layout}-ai-facet-clip`
    clip.setAttribute('aria-hidden', 'true')
    const canvas = document.createElement('canvas')
    canvas.className = `${layout}-ai-facets`
    clip.append(canvas)
    surface.prepend(clip)
    return { clip, canvas, context: canvas.getContext('2d', { alpha: false }) }
  }

  function draw() {
    const { canvas, context } = scene
    const field = seafloor.render(seconds)
    context.drawImage(field, 0, 0, canvas.width, worldHeight)
    if (scene !== railLayer) railLayer.context.drawImage(canvas, 0, 0, bandPixels, height, 0, 0, bandPixels, height)
    if (mobileNewsLayer?.context && news.hasAttribute('data-open')) mobileNewsLayer.context.drawImage(canvas, 0, 0)
  }

  function fit() {
    if (!railLayer?.context || !scene?.context) return
    const mobileSurface = mobileNewsLayer && news.hasAttribute('data-open') ? mobileNewsLayer : railLayer
    const width = desktop.matches ? rail.getBoundingClientRect().width : mobileSurface.clip.clientWidth
    if (width < 40) return
    const density = Math.min(devicePixelRatio || 1, 1.5)
    const nextBandPixels = Math.round(width * density)
    const nextHeight = Math.round(mobileSurface.canvas.getBoundingClientRect().height * density)
    if (!nextHeight) return
    const nextBands = scene === railLayer ? 1 : Math.max(2, Math.ceil(document.documentElement.clientWidth / width))
    // A shorter phone panel reveals a crop of the current field, including with the keyboard open.
    const nextWorldHeight = desktop.matches ? nextHeight : Math.max(nextHeight,
      Math.round(window.innerHeight * density), nextBandPixels === bandPixels ? worldHeight : 0)
    if (seafloor && nextWorldHeight === worldHeight && nextBands === bands && nextHeight === height && nextBandPixels === bandPixels &&
        scale === nextBandPixels / width && (!mobileNewsLayer ||
          (mobileNewsLayer.canvas.width === nextBandPixels && mobileNewsLayer.canvas.height === nextHeight))) return

    if (!seafloor || bands !== nextBands) seafloor = createSeafloor(nextBands, seconds)
    bands = nextBands
    bandPixels = nextBandPixels
    height = nextHeight
    worldHeight = nextWorldHeight
    scale = bandPixels / width
    seafloor.fit(width, worldHeight / scale)
    for (const layer of new Set([railLayer, scene])) {
      layer.canvas.width = layer === railLayer ? bandPixels : bandPixels * bands
      layer.canvas.height = height
      layer.canvas.style.width = `${layer.canvas.width / scale}px`
    }
    if (mobileNewsLayer) {
      mobileNewsLayer.canvas.width = bandPixels
      mobileNewsLayer.canvas.height = height
      mobileNewsLayer.canvas.style.width = `${bandPixels / scale}px`
    }
    draw()
  }

  function alignRail() {
    if (scene !== railLayer) railLayer.clip.style.setProperty('--facet-scroll', `${railScroll.scrollTop}px`)
  }

  function tick(now) {
    previousTime ??= now
    if (now - previousTime >= 28) {
      seconds += Math.min((now - previousTime) / 1000, .2)
      previousTime = now
      draw()
    }
    frame = requestAnimationFrame(tick)
  }

  function stopMotion() {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = previousTime = null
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
    const wide = desktop.matches
    const open = drawer.hasAttribute('data-open')
    const newsOpen = news?.hasAttribute('data-open')
    const aiVisible = rail.dataset.activeMenu === 'ai' && !workspace.matches('.rail-closed, .parked')
    const active = open || newsOpen || (aiVisible && (wide || workspace.dataset.mobilePage === 'ai'))
    const surface = wide ? railBody : open ? drawer : rail
    if (railLayer && wide !== (scene !== railLayer)) {
      railLayer.clip.remove()
      if (scene !== railLayer) scene.clip.remove()
      mobileNewsLayer?.clip.remove()
      mobileNewsLayer = null
      seafloor = railLayer = scene = null
    }
    if (active && !railLayer) {
      railLayer = layerFor(surface, wide ? 'desktop' : 'mobile')
      scene = wide ? layerFor(drawer) : railLayer
    }
    if (railLayer && railLayer.clip.parentElement !== surface) surface.prepend(railLayer.clip)
    if (scene && wide) {
      const target = newsOpen ? news : open ? drawer : scene.clip.parentElement
      if (scene.clip.parentElement !== target) target.prepend(scene.clip)
    } else if (newsOpen && !mobileNewsLayer) {
      mobileNewsLayer = layerFor(news, 'mobile')
    }
    if (active) {
      fit()
      alignRail()
      if (seafloor && motion.matches) draw()
    }
    if (active && seafloor && !motion.matches && !document.hidden) {
      if (frame === null) frame = requestAnimationFrame(tick)
    } else {
      stopMotion()
    }
    if (!open || motion.matches) cards?.remove()
  }

  const listeners = new AbortController()
  const { signal } = listeners
  const state = new MutationObserver(sync)
  state.observe(rail, { attributeFilter: ['data-active-menu'] })
  state.observe(workspace, { attributeFilter: ['class', 'data-mobile-page'] })
  state.observe(drawer, { attributeFilter: ['data-open'] })
  if (news) state.observe(news, { attributeFilter: ['data-open'] })
  const size = new ResizeObserver(fit)
  size.observe(rail)
  window.addEventListener('resize', fit, { signal })
  railScroll.addEventListener('scroll', alignRail, { passive: true, signal })
  railBody.addEventListener('click', captureCards, { capture: true, signal })
  desktop.addEventListener('change', sync, { signal })
  motion.addEventListener('change', sync, { signal })
  document.addEventListener('visibilitychange', sync, { signal })
  sync()
  return () => {
    stopMotion()
    state.disconnect()
    size.disconnect()
    listeners.abort()
  }
}

// A mobile refresh can replace the workspace while leaving the app mounted.
const app = document.getElementById('app')
if (app) {
  let connectedRail, disconnect
  function connect() {
    const rail = app.querySelector('.pane-ai .rail-ai')
    if (rail === connectedRail) return
    disconnect?.()
    connectedRail = rail
    const drawer = app.querySelector('#market-analysis-view')
    const news = app.querySelector('#watchlist-news-view')
    disconnect = rail && drawer ? attachFacets(rail, drawer, news) : null
  }
  new MutationObserver(connect).observe(app, { childList: true })
  connect()
}
