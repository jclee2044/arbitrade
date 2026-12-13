import { nextTick, onBeforeUnmount } from 'vue'

export function usePageSlide(desk) {
  const root = document.documentElement
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let active

  function clear(slide) {
    if (active !== slide) return
    active = null
    delete slide.surface.dataset.pageSlide
    delete root.dataset.pageSlide
  }

  function cancel() {
    if (!active) return
    active.transition?.skipTransition()
    active.animation?.cancel()
    clear(active)
  }
  onBeforeUnmount(cancel)

  async function fallback(slide, direction, update) {
    const style = getComputedStyle(root)
    const timing = { duration: parseFloat(style.getPropertyValue('--page-slide-duration')) / 2,
      easing: style.getPropertyValue('--page-slide-ease').trim() }
    const still = { translate: '0px', opacity: 1 }
    const moving = offset => ({ translate: `${offset * 24}%`, opacity: .35 })
    try {
      slide.animation = slide.surface.animate([still, moving(direction)], { ...timing, fill: 'forwards' })
      await slide.animation.finished
      await update()
      await nextTick()
      if (active !== slide) return
      slide.animation.cancel()
      slide.animation = slide.surface.animate([moving(-direction), still], timing)
      await slide.animation.finished
    } catch (error) {
      if (error.name !== 'AbortError') throw error
    } finally {
      clear(slide)
    }
  }

  return (direction, update, surface = desk.value) => {
    cancel()
    if (!surface || reducedMotion.matches || document.hidden) return update()
    const slide = active = { surface }
    if (!document.startViewTransition) return fallback(slide, direction, update)

    surface.dataset.pageSlide = root.dataset.pageSlide = direction > 0 ? 'right' : 'left'
    slide.transition = document.startViewTransition(async () => {
      if (active !== slide) return
      await update()
      await nextTick()
    })
    const finish = () => clear(slide)
    slide.transition.finished.then(finish, finish)
    return slide.transition.updateCallbackDone
  }
}
