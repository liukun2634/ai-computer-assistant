for (const [selector, query] of [
  ['[data-responsive-nav]', '(min-width: 761px)'],
  ['[data-responsive-toc]', '(min-width: 1101px)'],
]) {
  const media = window.matchMedia(query)
  const panels = document.querySelectorAll(selector)
  const updatePanels = () => {
    for (const panel of panels) panel.open = media.matches
  }
  updatePanels()
  media.addEventListener('change', updatePanels)
}

const sectionLinks = [...document.querySelectorAll('.page-toc a[href^="#"]')]
if (sectionLinks.length) {
  let scheduled = false
  const updateSection = () => {
    scheduled = false
    const boundary = (document.querySelector('.site-header')?.getBoundingClientRect().height ?? 0) + 24
    let current = null
    for (const link of sectionLinks) {
      const section = document.getElementById(link.hash.slice(1))
      if (section && section.getBoundingClientRect().top <= boundary) current = link
    }
    if (window.scrollY > 0 && Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1) {
      current = sectionLinks.at(-1)
    }
    for (const link of sectionLinks) {
      if (link === current) link.setAttribute('aria-current', 'location')
      else link.removeAttribute('aria-current')
    }
  }
  const scheduleSection = () => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(updateSection)
  }
  window.addEventListener('scroll', scheduleSection, { passive: true })
  window.addEventListener('resize', scheduleSection)
  document.addEventListener('load', scheduleSection, true)
  scheduleSection()
}