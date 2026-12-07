import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { _electron as electron } from 'playwright'

const require = createRequire(import.meta.url)
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(source, '..')
const docs = resolve(source, '../docs')
const artifacts = join(source, 'test-results')
mkdirSync(artifacts, { recursive: true })
const environment = { ...process.env, ASSISTANT_MODEL: 'local-fixture', ASSISTANT_BASE_URL: 'http://127.0.0.1:9/v1', ASSISTANT_API_KEY: 'local-test-only' }
delete environment.ELECTRON_RUN_AS_NODE
const application = await electron.launch({ executablePath: require('electron'), args: [source], cwd: source, env: environment })
const normalize = text => text.replaceAll('\r\n', '\n').split('\n').map(line => line.trim()).join('\n').trim()
let pages = 0
try {
  await application.firstWindow()
  const created = application.waitForEvent('window')
  await application.evaluate(({ BrowserWindow }, url) => {
    globalThis.siteWindow = new BrowserWindow({ width: 1440, height: 900, autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
    void globalThis.siteWindow.loadURL(url)
  }, pathToFileURL(join(docs, 'index.html')).href)
  const page = await created
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const pageNames = [
    'index.html',
    '01-computer-status.html',
    '02-file-search.html',
    '03-file-excerpt.html',
    '04-trace-eval.html',
    '05-context-memory.html',
    '06-protocol-streaming.html',
    '07-mcp-and-ops.html',
    '08-retrieval-packaging.html',
  ]
  for (const name of pageNames) {
    assert.ok(existsSync(join(docs, name)), `Missing static page: ${name}`)
    const url = pathToFileURL(join(docs, name)).href
    await page.goto(url)
    assert.equal(await page.locator('.site-header > a').count(), 2)
    assert.equal(await page.locator('.site-brand').innerText(), '从零开发 AI 电脑助手')
    const audit = await page.evaluate(() => ({
      links: [...document.querySelectorAll('a[href]')].map(link => link.href),
      snippets: [...document.querySelectorAll('code[data-source]')].map(code => ({ file: code.dataset.source, text: code.textContent })),
      sections: [...document.querySelectorAll('main h2')].map(heading => heading.id || heading.closest('section[id]')?.id),
      toc: [...document.querySelectorAll('.page-toc a')].map(link => link.hash.slice(1)),
      hasArticle: Boolean(document.querySelector('article')),
      hasProgressBar: Boolean(document.querySelector('.reading-progress .reading-progress-bar')),
      preCount: document.querySelectorAll('article pre').length,
      copyButtonCount: document.querySelectorAll('article .copy-button').length,
      pagerPrev: document.querySelector('.chapter-pager .pager-prev')?.getAttribute('href') ?? null,
      pagerNext: document.querySelector('.chapter-pager .pager-next')?.getAttribute('href') ?? null,
      unfocusableTables: [...document.querySelectorAll('.table-scroll')].filter(el => el.getAttribute('tabindex') !== '0').length,
      hasBackToTop: Boolean(document.querySelector('.back-to-top')),
    }))
    assert.equal(audit.unfocusableTables, 0, `Unfocusable .table-scroll in ${name}`)
    assert.equal(audit.hasBackToTop, true, `Missing back-to-top button in ${name}`)
    if (audit.hasArticle) {
      assert.equal(audit.hasProgressBar, true, `Missing reading progress bar in ${name}`)
      assert.equal(audit.copyButtonCount, audit.preCount, `Copy button count mismatch in ${name}`)
      const chapterIdx = pageNames.indexOf(name)
      assert.equal(audit.pagerPrev, chapterIdx > 1 ? pageNames[chapterIdx - 1] : null, `Unexpected pager prev in ${name}`)
      assert.equal(audit.pagerNext, chapterIdx < pageNames.length - 1 ? pageNames[chapterIdx + 1] : null, `Unexpected pager next in ${name}`)
    } else {
      assert.equal(audit.hasProgressBar, false, `Unexpected reading progress bar on non-article page ${name}`)
    }
    for (const link of audit.links) {
      const target = new URL(link)
      if (target.protocol !== 'file:') continue
      const path = fileURLToPath(target)
      const rel = relative(repoRoot, path)
      assert.ok(rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel), 'Local link escaped repository')
      assert.ok(existsSync(path), `Broken local link in ${name}: ${target.pathname.split('/').at(-1)}`)
      if (target.hash && path === join(docs, name)) assert.equal(await page.locator(`[id=${JSON.stringify(decodeURIComponent(target.hash.slice(1)))}]`).count(), 1)
    }
    assert.ok(audit.sections.every(section => audit.toc.includes(section)), `Incomplete TOC: ${name}`)
    for (const snippet of audit.snippets) {
      const chapterDir = name.startsWith('08-')
        ? ['chapter-08']
        : name.startsWith('07-')
          ? ['chapter-07']
          : name.startsWith('06-')
            ? ['chapter-06']
            : name.startsWith('05-')
              ? ['chapter-05']
              : name.startsWith('04-')
                ? ['chapter-04']
                : name.startsWith('03-')
                  ? ['chapter-03']
                  : name.startsWith('02-')
                    ? ['chapter-02']
                    : []
      const snapshot = snippet.file.endsWith('.json')
        ? join(docs, 'code', ...chapterDir, snippet.file)
        : join(docs, 'code', ...chapterDir, `${snippet.file}.txt`)
      assert.ok(normalize(readFileSync(snapshot, 'utf8')).includes(normalize(snippet.text)), `Excerpt mismatch: ${name}, ${snippet.file}`)
    }
    for (const width of [320, 390, 1440]) {
      await application.evaluate((_electron, size) => globalThis.siteWindow.setContentSize(size, 900), width)
      await page.waitForFunction(size => Math.abs(innerWidth - size) < 3 && document.querySelector('[data-responsive-nav]').open === (size > 760) && document.querySelector('[data-responsive-toc]').open === (size > 1100), width)
      const layout = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth, navOpen: document.querySelector('[data-responsive-nav]').open, tocOpen: document.querySelector('[data-responsive-toc]').open }))
      assert.ok(layout.content <= layout.viewport, `${name}: horizontal overflow at ${width}`)
      assert.equal(layout.navOpen, width > 760)
      assert.equal(layout.tocOpen, width > 1100)
      if (width < 761) {
        await page.locator('[data-responsive-nav] > summary').click()
        assert.ok(await page.locator('.sidebar-content').isVisible())
        assert.ok(await page.locator('.sidebar-content a[href="01-computer-status.html"]').isVisible())
        await page.locator('[data-responsive-nav] > summary').click()
      }
      for (const image of await page.locator('main img').all()) {
        await image.scrollIntoViewIfNeeded()
        assert.ok(await image.evaluate(async element => { await element.decode(); return element.complete && element.naturalWidth > 0 }))
        assert.ok(await image.isVisible())
      }
      if (name === 'index.html' && (width === 390 || width === 1440)) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
        await page.screenshot({ path: join(artifacts, `index-${width}.png`) })
      }
      if (name.startsWith('02-') || name.startsWith('03-') || name.startsWith('04-') || name.startsWith('05-') || name.startsWith('06-') || name.startsWith('07-') || name.startsWith('08-')) {
        await page.locator('h1').scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(artifacts, `chapter-${name.slice(0, 2)}-${width}.png`) })
      }
    }
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await page.waitForFunction(() => document.querySelector('.page-toc a:last-child').getAttribute('aria-current') === 'location')
    await page.waitForFunction(() => document.documentElement.scrollHeight - window.innerHeight <= 480 || !document.querySelector('.back-to-top').hidden)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.waitForFunction(() => document.querySelectorAll('.page-toc [aria-current]').length === 0 && document.querySelector('.back-to-top').hidden)
    pages++
    console.log(`PASS ${name}: local links, TOC, excerpts, enhancements, visible images; 320 / 390 / 1440 widths.`)
  }
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log(`PASS ${pages} static pages; no external model requested.`)
} finally { await application.close() }