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
if (sectionLinks.length && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    const current = entries.find(entry => entry.isIntersecting)
    if (!current) return
    for (const link of sectionLinks) {
      if (link.hash === `#${current.target.id}`) link.setAttribute('aria-current', 'location')
      else link.removeAttribute('aria-current')
    }
  }, { rootMargin: '-130px 0px -55% 0px' })
  for (const link of sectionLinks) {
    const section = document.getElementById(link.hash.slice(1))
    if (section) observer.observe(section)
  }
}