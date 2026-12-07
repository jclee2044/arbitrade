import assert from 'node:assert/strict'

// Sample the painted chart itself. A replacement image or a jump to the final
// position can satisfy a final bounding-box assertion without a visible slide.
export async function checkRowSlide(row, activate, opening) {
  await row.evaluate(el => {
    el.addEventListener('click', () => {
      const chart = el.querySelector('.analysis-chart')
      const picture = chart.firstElementChild
      const measure = () => {
        const box = el.getBoundingClientRect(), plot = chart.getBoundingClientRect()
        return { y: plot.y - box.y, width: plot.width, height: box.height,
          same: el.querySelector('.analysis-chart') === chart && chart.firstElementChild === picture }
      }
      el.chartSlide = new Promise(resolve => {
        const frames = [measure()]
        const sample = () => {
          frames.push(measure())
          if (el.querySelector('[data-animating]')) requestAnimationFrame(sample)
          else resolve(frames)
        }
        requestAnimationFrame(sample)
      })
    }, { capture: true, once: true })
  })
  await activate()
  const frames = await row.evaluate(el => el.chartSlide)
  const first = frames[0], last = frames.at(-1)
  assert(frames.every(frame => frame.same), 'The same chart and picture travel in both directions')
  for (const key of ['y', 'width', 'height']) {
    const direction = opening ? 1 : -1
    assert(direction * (last[key] - first[key]) > 2, 'Expected ' + key + ' to change with the disclosure')
    assert(frames.some(frame => direction * (frame[key] - first[key]) > 1 && direction * (last[key] - frame[key]) > 1),
      'Expected intermediate ' + key + ' values')
  }
  return { first, last, frames: frames.length }
}
