// 1. Responsive sidebar (761px) & TOC (1101px) disclosure panels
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

// 2. Make scrollable tables keyboard-focusable
for (const tableWrap of document.querySelectorAll('.table-scroll')) {
  tableWrap.setAttribute('tabindex', '0')
  if (!tableWrap.hasAttribute('aria-label')) {
    tableWrap.setAttribute('aria-label', '可横向滚动的数据表')
  }
}

const article = document.querySelector('article')
const header = document.querySelector('.site-header')

// 3. Reading progress bar (article pages only; placed as div inside header so .site-header > a remains 2)
let progressBar = null
if (article && header) {
  const progressTrack = document.createElement('div')
  progressTrack.className = 'reading-progress'
  progressTrack.setAttribute('aria-hidden', 'true')
  progressBar = document.createElement('div')
  progressBar.className = 'reading-progress-bar'
  progressTrack.append(progressBar)
  header.append(progressTrack)
}

// 4. Lightweight back-to-top button
const backToTop = document.createElement('button')
backToTop.type = 'button'
backToTop.className = 'back-to-top'
backToTop.setAttribute('aria-label', '回到顶部')
backToTop.textContent = '↑ 顶部'
backToTop.hidden = true
backToTop.addEventListener('click', () => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
})
document.body.append(backToTop)

// 5. Scroll-driven updates: TOC highlight + reading progress + back-to-top visibility
const sectionLinks = [...document.querySelectorAll('.page-toc a[href^="#"]')]
let scheduled = false
const updateOnScroll = () => {
  scheduled = false
  const scrollY = window.scrollY
  const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight)

  if (progressBar) {
    const ratio = Math.min(1, Math.max(0, scrollY / maxScroll))
    progressBar.style.transform = `scaleX(${ratio.toFixed(4)})`
  }

  backToTop.hidden = scrollY <= 480

  if (sectionLinks.length) {
    const boundary = (header?.getBoundingClientRect().height ?? 0) + 28
    let current = null
    if (scrollY > 0) {
      for (const link of sectionLinks) {
        const section = document.getElementById(link.hash.slice(1))
        if (section && section.getBoundingClientRect().top <= boundary) current = link
      }
      if (Math.ceil(scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1) {
        current = sectionLinks.at(-1)
      }
    }
    for (const link of sectionLinks) {
      if (link === current) link.setAttribute('aria-current', 'location')
      else link.removeAttribute('aria-current')
    }
  }
}

const scheduleScrollUpdate = () => {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(updateOnScroll)
}

window.addEventListener('scroll', scheduleScrollUpdate, { passive: true })
window.addEventListener('resize', scheduleScrollUpdate)
document.addEventListener('load', scheduleScrollUpdate, true)
scheduleScrollUpdate()

// 6. Code block / Prompt toolbars + one-click Copy buttons (never mutates code[data-source].textContent)
const codeRoot = article ?? document.querySelector('main')
if (codeRoot) {
  const liveRegion = document.createElement('div')
  liveRegion.className = 'sr-only'
  liveRegion.setAttribute('aria-live', 'polite')
  liveRegion.setAttribute('aria-atomic', 'true')
  document.body.append(liveRegion)

  const LANG_MAP = {
    typescript: 'TypeScript',
    ts: 'TypeScript',
    javascript: 'JavaScript',
    js: 'JavaScript',
    mjs: 'JavaScript',
    json: 'JSON',
    powershell: 'PowerShell',
    pwsh: 'PowerShell',
    ps1: 'PowerShell',
    ini: 'INI',
    env: 'INI',
    html: 'HTML',
    css: 'CSS',
    bash: 'Shell',
    sh: 'Shell',
    shell: 'Shell',
    text: 'Text',
  }

  const detectLanguage = pre => {
    const code = pre.querySelector('code')
    const match = /\blanguage-([a-z0-9_-]+)\b/i.exec(code?.className ?? '')
    if (!match) return 'Text'
    const key = match[1].toLowerCase()
    return LANG_MAP[key] ?? match[1].toUpperCase()
  }

  const copyText = async text => {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        // Fall through to execCommand fallback
      }
    }
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    document.body.append(textarea)
    textarea.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    }
    textarea.remove()
    return copied
  }

  const createCopyButton = (pre, kindLabel) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'copy-button'
    button.textContent = '复制'
    button.setAttribute('aria-label', `复制${kindLabel}`)
    let resetTimer = null
    button.addEventListener('click', async () => {
      const code = pre.querySelector('code')
      const content = (code ? code.textContent : pre.textContent) ?? ''
      const ok = await copyText(content)
      if (!ok) return
      button.textContent = '已复制'
      button.dataset.copied = 'true'
      liveRegion.textContent = ''
      setTimeout(() => {
        liveRegion.textContent = `${kindLabel}已复制`
      }, 20)
      if (resetTimer) clearTimeout(resetTimer)
      resetTimer = setTimeout(() => {
        button.textContent = '复制'
        delete button.dataset.copied
      }, 1800)
    })
    return button
  }

  for (const pre of [...codeRoot.querySelectorAll('pre')]) {
    const promptBox = pre.closest('.prompt')
    if (promptBox) {
      let labelBar = promptBox.querySelector(':scope > .prompt-label')
      if (labelBar) {
        const titleSpan = document.createElement('span')
        titleSpan.className = 'prompt-title'
        while (labelBar.firstChild) titleSpan.append(labelBar.firstChild)
        labelBar.append(titleSpan, createCopyButton(pre, '提示词'))
      } else {
        labelBar = document.createElement('div')
        labelBar.className = 'prompt-label'
        const titleSpan = document.createElement('span')
        titleSpan.className = 'prompt-title'
        titleSpan.textContent = '提示词'
        labelBar.append(titleSpan, createCopyButton(pre, '提示词'))
        promptBox.insertBefore(labelBar, pre)
      }
      continue
    }

    const code = pre.querySelector('code')
    const wrapper = document.createElement('div')
    wrapper.className = 'code-block'
    const toolbar = document.createElement('div')
    toolbar.className = 'code-toolbar'
    const meta = document.createElement('span')
    meta.className = 'code-meta'
    const langSpan = document.createElement('span')
    langSpan.className = 'code-lang'
    langSpan.textContent = detectLanguage(pre)
    meta.append(langSpan)
    if (code?.dataset.source) {
      const sourceSpan = document.createElement('span')
      sourceSpan.className = 'code-source'
      sourceSpan.textContent = code.dataset.source
      meta.append(sourceSpan)
    }
      toolbar.append(meta, createCopyButton(pre, '代码'))
      pre.parentNode.insertBefore(wrapper, pre)
      wrapper.append(toolbar, pre)
    }
  }

// 7. Auto-generate end-of-article Previous / Next chapter pager cards from sidebar order
if (article) {
  const chapterLinks = [...document.querySelectorAll('.sidebar-content > a[href]')].filter(link =>
    Boolean(link.querySelector('.nav-number')),
  )
  const currentIndex = chapterLinks.findIndex(link => link.getAttribute('aria-current') === 'page')
  if (currentIndex >= 0) {
    const prevLink = currentIndex > 0 ? chapterLinks[currentIndex - 1] : null
    const nextLink = currentIndex < chapterLinks.length - 1 ? chapterLinks[currentIndex + 1] : null
    if (prevLink || nextLink) {
      const extractInfo = link => {
        const num = link.querySelector('.nav-number')?.textContent?.trim() ?? ''
        const concept = link.querySelector('.nav-concept')?.textContent?.trim() ?? ''
        const textEl = link.querySelector('.nav-text')
        let title = ''
        if (textEl) {
          const clone = textEl.cloneNode(true)
          for (const el of clone.querySelectorAll('.nav-concept')) el.remove()
          title = clone.textContent.trim()
        }
        return { href: link.getAttribute('href'), num, title, concept }
      }

      const buildCard = (info, direction) => {
        const card = document.createElement('a')
        card.className = `pager-card pager-${direction}`
        card.href = info.href
        const dir = document.createElement('span')
        dir.className = 'pager-dir'
        dir.textContent = direction === 'prev' ? '← 上一章' : '下一章 →'
        const title = document.createElement('strong')
        title.className = 'pager-title'
        title.textContent = info.num ? `${info.num} · ${info.title}` : info.title
        card.append(dir, title)
        if (info.concept) {
          const concept = document.createElement('span')
          concept.className = 'pager-concept'
          concept.textContent = info.concept
          card.append(concept)
        }
        return card
      }

      const pager = document.createElement('nav')
      pager.className = 'chapter-pager'
      pager.setAttribute('aria-label', '章节翻页')
      if (prevLink) pager.append(buildCard(extractInfo(prevLink), 'prev'))
      if (nextLink) pager.append(buildCard(extractInfo(nextLink), 'next'))

      const articleFooter = article.querySelector('footer')
      if (articleFooter) {
        article.insertBefore(pager, articleFooter)
      } else {
        article.append(pager)
      }
    }
  }
}