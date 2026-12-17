// vibe-tracker's page. No build step: serve.py hands this file out as it is, so
// an edit here shows on the next reload. See agents.dev.md.
import { h, render, createContext } from 'preact'
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useContext } from './vendor/preact-hooks.js'
import htm from './vendor/htm.js'
import hljs from './vendor/highlight.js'
import { diffWordsWithSpace } from './vendor/diff/index.js'

const html = htm.bind(h)

// ---------- plumbing ----------------------------------------------------------

const E = encodeURIComponent
const enc = s => encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F')
const link = (...parts) => '#' + parts.map(enc).join('/')
const rawUrl = (repo, path) => `/raw/${E(repo)}/${path.split('/').map(E).join('/')}`
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString()
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const size = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
// a phone's keyboard opens with focus and covers the lines picked, so on a
// touch screen a box is focused only by tapping it
const touch = matchMedia('(pointer: coarse)').matches

async function api(url) {
  const r = await fetch(url)
  let j
  try { j = await r.json() } catch { throw new Error(`${r.status} ${r.statusText}`) }
  if (!r.ok) throw new Error(j.error || r.status)
  return j
}

function useApi(url) {
  const [s, set] = useState({ url: null })
  useEffect(() => {
    let live = true
    set({ url, loading: true })
    api(url).then(data => live && set({ url, data }), e => live && set({ url, err: e.message }))
    return () => { live = false }
  }, [url])
  return s.url === url ? s : { loading: true }
}

// Back to a page puts it where it was; a new page starts at the top.
const scrolls = new Map()
function useRestore(ready) {
  const done = useRef(false)
  useLayoutEffect(() => {
    if (!ready || done.current) return
    done.current = true
    scrollTo(0, scrolls.get(location.hash) ?? 0)
  }, [ready])
}

function parseRoute() {
  let h = location.hash.slice(1)
  try { h = decodeURIComponent(h) } catch {}
  if (!h) return { v: 'repos' }
  if (h === 'notes') return { v: 'notes' }
  const cut = (s) => { const i = s.indexOf('/'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)] }
  const [repo, rest] = cut(h)
  const [kind, arg] = cut(rest)
  if (kind === 'log') return { v: 'log', repo, ref: arg }
  if (kind === 'history') return { v: 'log', repo, ref: '', file: arg }
  if (kind === 'c') return { v: 'commit', repo, sha: arg }
  if (kind === 'wip') return { v: 'wip', repo }
  if (kind === 'f') {
    const m = arg.match(/^(.*?)(?::L(\d+))?$/)
    if (!m[1] || m[1].endsWith('/')) return { v: 'dir', repo, dir: m[1] }
    return { v: 'file', repo, path: m[1], line: m[2] ? +m[2] : 0 }
  }
  return { v: 'repo', repo }
}

// ---------- notes file --------------------------------------------------------
// One note is its address, then its body between tags that carry its ID:
//   ~/repos/<repo>/<path>:<line>: [rev]      or <from>-<to> for a run of lines
//   <note-k3f9>
//   text, as the user wrote it
//
//   suggested change:
//   -the noted lines
//   +what replaces them
//   </note-k3f9>
// A note on a commit itself has no line, `~/repos/<repo>: [rev]`, and its body
// can end with "suggested change in commit message:" and the whole message. A
// note on the repo as a whole has neither, `~/repos/<repo>:`.
// The body is what the composer's box shows. The format is explained to agents
// in agents.notes.md; keep the two in step.

const ADDR_RE = /^(.+?)(?::(\d+)(?:-(\d+))?)?:(?: \[([0-9a-f]{4,40}\^?|HEAD)\])?$/
const OPEN_RE = /^<note-([0-9a-z]+)>$/
const CHANGE = 'suggested change:'
const MESSAGE = 'suggested change in commit message:'

// a note's address; `to` is the last line of a run, and line 0 is the commit itself
const where = at => `${at.path}${at.line ? ':' + at.line + (at.to > at.line ? '-' + at.to : '') : ''}:${at.rev ? ` [${at.rev}]` : ''}`

function blocks(text) {   // the same split serve.py makes, so a block matches byte for byte
  const lines = text.split('\n').map(l => l.trimEnd())
  const opens = i => i < lines.length && lines[i].match(OPEN_RE)
  const out = []
  for (let i = 0, j; i < lines.length; i = j) {
    if (!lines[i]) { j = i + 1; continue }
    const m = opens(i + 1)
    if (m) {
      for (j = i + 2; j < lines.length && lines[j] !== `</note-${m[1]}>`; j++);
      j++
    } else {
      for (j = i + 1; j < lines.length && lines[j] && !opens(j + 1); j++);
    }
    out.push(lines.slice(i, j).join('\n').replace(/^\n+|\n+$/g, ''))
  }
  return out
}

// A body's text, and what it suggests: a commit message, everything after
// "suggested change in commit message:", or a change, the lines after the last
// "suggested change:" when every one of them starts with - or +.
function splitChange(body) {
  const lines = body.split('\n'), m = lines.indexOf(MESSAGE)
  if (m >= 0) return { text: lines.slice(0, m).join('\n').trim(), change: null,
                       message: lines.slice(m + 1).join('\n').replace(/^\n+|\n+$/g, '') }
  const i = lines.lastIndexOf(CHANGE)
  const change = i < 0 ? [] : lines.slice(i + 1)
  if (!change.length || change.some(l => !/^[-+]/.test(l))) return { text: body.trim(), change: null, message: null }
  return { text: lines.slice(0, i).join('\n').trim(), change, message: null }
}

function parseNotes(text) {
  return blocks(text).map(raw => {
    const lines = raw.split('\n'), m = lines[0].match(ADDR_RE), o = lines.length > 1 && lines[1].match(OPEN_RE)
    if (!m || !o) return { raw, path: null, line: 0, to: 0, rev: null, id: null, body: raw, text: raw, change: null, message: null }
    const end = lines[lines.length - 1] === `</note-${o[1]}>` ? -1 : undefined
    const body = lines.slice(2, end).join('\n')
    const line = +(m[2] || 0), to = Math.max(line, +(m[3] || line))
    return { raw, path: m[1], line, to, rev: m[4] || null, id: o[1], body, ...splitChange(body) }
  })
}

function newId(taken) {   // serve.py changes it in the rare case the file took it meanwhile
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  for (;;) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(4)), b => chars[b % chars.length]).join('')
    if (!taken.includes('note-' + id)) return id
  }
}

function makeNote(at, id, body) {
  const b = body.split('\n').map(l => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '')
  return [where(at), `<note-${id}>`, b, `</note-${id}>`].join('\n')
}

// Where a line sits: `rev` is what a note on it records, `full` the whole sha
// (with ^ for the parent) so a note written with a short sha still finds it.
function revMatches(r, at) {
  if (!r || !at.rev) return !r && !at.rev
  if (r === at.rev) return true
  if (!at.full || r === 'HEAD' || at.rev === 'HEAD') return false
  return r.endsWith('^') === at.full.endsWith('^') && at.full.startsWith(r.replace(/\^$/, ''))
}

// What a note is on, in the repos served: lines of `path` in `repo`, or with no
// path the commit `rev` itself. Null when it is on neither.
function noteTarget(n, root) {
  if (!n.path || !n.path.startsWith(root + '/')) return null
  const rest = n.path.slice(root.length + 1), i = rest.indexOf('/')
  if (!n.line) return i < 0 && (!n.rev || n.rev !== 'HEAD' && !n.rev.endsWith('^')) ? { repo: rest, path: null } : null
  return i < 0 ? null : { repo: rest.slice(0, i), path: rest.slice(i + 1) }
}

function noteHref(n, root) {
  const t = noteTarget(n, root)
  if (!t) return null
  const { repo, path } = t
  if (!path) return n.rev ? link(repo, 'c', n.rev) : link(repo)
  if (!n.rev) return link(repo, 'f', path) + ':L' + n.line
  if (n.rev === 'HEAD') return link(repo, 'wip')
  return link(repo, 'c', n.rev.replace(/\^$/, ''))
}

const Ctx = createContext(null)

// ---------- highlighting ------------------------------------------------------

const ALIAS = { fish: 'bash', zsh: 'bash', gradle: 'kotlin', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript' }
function langOf(path) {
  const base = path.split('/').pop().toLowerCase()
  if (base === 'makefile' || base === 'gnumakefile') return 'makefile'
  if (!base.includes('.')) return null
  const ext = base.split('.').pop()
  const l = ALIAS[ext] || ext
  return hljs.getLanguage(l) ? l : null
}

// highlight.js output can carry a span over a newline (a block comment); close
// it at the end of each line and open it again on the next
function splitLines(h) {
  const out = [], open = []
  let cur = '', last = 0
  for (const m of h.matchAll(/<span[^>]*>|<\/span>|\n/g)) {
    cur += h.slice(last, m.index)
    last = m.index + m[0].length
    if (m[0] === '\n') { out.push(cur + '</span>'.repeat(open.length)); cur = open.join('') }
    else if (m[0][1] === '/') { open.pop(); cur += m[0] }
    else { open.push(m[0]); cur += m[0] }
  }
  out.push(cur + h.slice(last))
  return out
}

function highlight(lines, lang) {
  const text = lines.join('\n')
  if (lang && text.length < 500000) {
    try { return splitLines(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value) } catch {}
  }
  return lines.map(esc)
}

// ---------- word marks ----------------------------------------------------------
// The words that changed inside a changed line are drawn with the CSS Custom
// Highlight API, over highlight.js's spans, so neither has to know about the other.

function wordMarks(a, b) {
  if (a.length > 1000 || b.length > 1000) return null
  let pa = 0, pb = 0, same = 0
  const xa = [], xb = []
  const push = (xs, s, e) => { if (xs.length && xs[xs.length - 1] === s) xs[xs.length - 1] = e; else xs.push(s, e) }
  for (const p of diffWordsWithSpace(a, b)) {
    const n = p.value.length
    if (p.added) { push(xb, pb, pb + n); pb += n }
    else if (p.removed) { push(xa, pa, pa + n); pa += n }
    else { pa += n; pb += n; same += n }
  }
  // two lines that share little are a rewrite; marking all of it says nothing
  if (same < 0.4 * Math.max(a.length, b.length) || (!xa.length && !xb.length)) return null
  return [xa.join(','), xb.join(',')]
}

function ranges(el, xs, out) {
  const nodes = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let pos = 0, node
  while ((node = walk.nextNode())) { nodes.push([node, pos]); pos += node.data.length }
  const at = off => { for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i][1] <= off) return [nodes[i][0], off - nodes[i][1]] }
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const a = at(xs[i]), b = at(xs[i + 1])
    if (!a || !b) continue
    try { const r = new Range(); r.setStart(...a); r.setEnd(...b); out.push(r) } catch {}
  }
}

let painting = false
function paintSoon() {
  if (painting || !window.CSS?.highlights || !window.Highlight) return
  painting = true
  requestAnimationFrame(() => {
    painting = false
    const add = new Highlight(), del = new Highlight(), found = { '+': [], '-': [] }
    for (const el of document.querySelectorAll('code[data-x]')) {
      const xs = el.dataset.x.split(',').map(Number)
      ranges(el, xs, found[el.dataset.k] || [])
    }
    found['+'].forEach(r => add.add(r))
    found['-'].forEach(r => del.add(r))
    CSS.highlights.set('x-add', add)
    CSS.highlights.set('x-del', del)
  })
}

// ---------- unified diffs ---------------------------------------------------------

function unquote(p) {
  if (p[0] !== '"') return p
  try { return JSON.parse(p) } catch { return p.slice(1, -1) }
}

function parsePatch(text) {
  const files = []
  let f = null, h = null, o = 0, n = 0
  for (const line of text.split('\n')) {
    if (h && (h.ro > 0 || h.rn > 0)) {        // inside a hunk, its counts say where it ends
      const t = line[0], s = line.slice(1).replace(/\r$/, '')
      if (t === '+') { h.lines.push({ t, s, n: n++ }); h.rn--; f.add++ }
      else if (t === '-') { h.lines.push({ t, s, o: o++ }); h.ro--; f.del++ }
      else if (t === '\\') {}
      else { h.lines.push({ t: ' ', s, o: o++, n: n++ }); h.ro--; h.rn-- }
      continue
    }
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/)
      f = { old: m && m[1], new: m && m[2], st: 'modified', bin: false, add: 0, del: 0, hunks: [] }
      files.push(f)
      h = null
      continue
    }
    if (!f) continue
    const hm = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
    if (hm) {
      o = +hm[1]; n = +hm[3]
      h = { head: line, ro: hm[2] == null ? 1 : +hm[2], rn: hm[4] == null ? 1 : +hm[4], lines: [] }
      // the lines the hunk covers, n0 up to n1 on the new side and o0 up to o1
      // on the old; a count of 0 numbers the line before
      h.n0 = h.rn ? n : n + 1
      h.n1 = h.n0 + h.rn
      h.o0 = h.ro ? o : o + 1
      h.o1 = h.o0 + h.ro
      f.hunks.push(h)
    }
    else if (line.startsWith('--- ')) { const p = unquote(line.slice(4)); if (p === '/dev/null') f.st = 'added'; else f.old = p.replace(/^a\//, '') }
    else if (line.startsWith('+++ ')) { const p = unquote(line.slice(4)); if (p === '/dev/null') f.st = 'deleted'; else f.new = p.replace(/^b\//, '') }
    else if (line.startsWith('new file mode')) f.st = 'added'
    else if (line.startsWith('deleted file mode')) f.st = 'deleted'
    else if (line.startsWith('rename from ')) { f.old = unquote(line.slice(12)); f.st = 'renamed' }
    else if (line.startsWith('rename to ')) f.new = unquote(line.slice(10))
    else if (line.startsWith('Binary files ')) f.bin = true
  }
  for (const f of files) {
    f.old = f.old ?? f.new
    f.new = f.new ?? f.old
    f.path = f.st === 'deleted' ? f.old : f.new
    f.size = f.hunks.reduce((s, h) => s + h.lines.length + 1, 0)
  }
  return files
}

function prepareHunks(f) {
  const lang = langOf(f.path || '')
  for (const h of f.hunks) {
    if (h.ready) continue
    h.ready = true
    const oh = highlight(h.lines.filter(l => l.t !== '+').map(l => l.s), lang)
    const nh = highlight(h.lines.filter(l => l.t !== '-').map(l => l.s), lang)
    let oi = 0, ni = 0
    for (const l of h.lines) {
      if (l.t === '+') l.h = nh[ni++]
      else if (l.t === '-') l.h = oh[oi++]
      else { l.h = nh[ni++]; oi++ }
    }
    // a run of removed lines straight before a run of added ones: pair them up
    for (let i = 0; i < h.lines.length;) {
      if (h.lines[i].t !== '-') { i++; continue }
      let j = i; while (j < h.lines.length && h.lines[j].t === '-') j++
      let k = j; while (k < h.lines.length && h.lines[k].t === '+') k++
      for (let p = 0; p < Math.min(j - i, k - j); p++) {
        const x = wordMarks(h.lines[i + p].s, h.lines[j + p].s)
        if (x) { h.lines[i + p].x = x[0] || undefined; h.lines[j + p].x = x[1] || undefined }
      }
      i = k
    }
  }
}

// ---------- lines, and the notes under them ---------------------------------------------

// Dragging over line numbers, with a mouse or a finger, selects every line
// between, but a note's address is on one side of one file (a path at a rev),
// so the note covers only the selected lines on that side; its notes and
// composer sit under its last line. A diff's context line is on both sides, so
// it has a second address, `alt`, on the old side. A tap notes it on the first.
const sideOf = at => at.path + '\n' + (at.rev || '')
const keyOn = (side, line) => { const i = side.lastIndexOf('\n'); return `${side.slice(0, i)}:${line}:${side.slice(i + 1)}` }
const keyOf = (at, line) => keyOn(sideOf(at), line)
// a selection's lines on each side it has lines on: {side: [from, to]}
const spans = o => o.spans || { [o.side]: [o.from, o.to] }

function Line({ kind = '', n, sign, htm, x, at, alt, text, hot, id }) {
  const c = useContext(Ctx)
  const ways = (alt ? [at, alt] : [at]).map(a => ({ at: a, side: sideOf(a), key: keyOf(a, a.line), here: c.lookup(a) }))
  for (const w of ways) c.rows.set(w.side + '\n' + w.at.line, text ?? '')
  const mine = c.open && ways.find(w => w.key === c.open.key)
  const open = mine ? c.open : null
  const sel = c.sel && ways.some(w => { const r = spans(c.sel)[w.side]; return r && w.at.line >= r[0] && w.at.line <= r[1] })
  const noted = ways.some(w => w.here.length)
  const run = (w, from) => ({ ...w.at, line: from, to: w.at.line })
  const texts = (w, from) => Array.from({ length: w.at.line - from + 1 }, (_, i) => c.rows.get(w.side + '\n' + (from + i)) ?? '')
  const down = ev => {
    if (ev.button !== 0 || !c.root) return
    ev.preventDefault()
    // a touch is held by the element it starts on, so its pointerup would
    // always land on the number pressed and read as a tap
    ev.currentTarget.releasePointerCapture?.(ev.pointerId)
    c.drag(ev.currentTarget)
  }
  const [w0, w1] = ways
  return [
    html`<div class=${`r ${kind}${noted ? ' noted' : ''}${hot ? ' hot' : ''}${sel ? ' sel' : ''}`} id=${id}
      data-s=${w0.side} data-n=${at.line} data-s2=${w1 && w1.side} data-n2=${w1 && w1.at.line}>
      <button class="ln" title="note on this line, or drag for several" onPointerDown=${down}
        onClick=${() => c.root && c.setOpen(open && !open.note ? null : { key: w0.key, side: w0.side, from: at.line, to: at.line })}>${n}</button>
      ${sign != null && html`<span class="sg">${sign}</span>`}
      <code data-x=${x} data-k=${sign} dangerouslySetInnerHTML=${{ __html: htm || '' }} />
    </div>`,
    ...ways.flatMap(w => w.here.filter(note => note.to === w.at.line).map(note => open && open.note === note
      ? html`<${Composer} key=${note.raw} at=${run(w, note.line)} lines=${texts(w, note.line)} note=${note} />`
      : html`<${NoteView} key=${note.raw} note=${note} onEdit=${() => c.setOpen({ key: w.key, side: w.side, from: note.line, to: note.to, note })} />`)),
    open && !open.note && html`<${Composer} key=${'new' + open.from} at=${run(mine, open.from)} lines=${texts(mine, open.from)} />`,
  ]
}

function EditDiff({ lines }) {
  return html`<div class="ediff">
    ${lines.map(l => html`<div class=${l[0] === '-' ? 'd' : 'a'}>${l[0]} ${l.slice(1)}</div>`)}
  </div>`
}

const Message = ({ text }) => html`<div class="sugg"><div class="lbl">suggested message</div><pre class="raw">${text}</pre></div>`

function NoteView({ note, onEdit }) {
  const c = useContext(Ctx)
  const [armed, setArmed] = useState(false)
  return html`<div class="nt pin">
    ${note.text && html`<div class="txt">${note.text}</div>`}
    ${note.change && html`<${EditDiff} lines=${note.change} />`}
    ${note.message != null && html`<${Message} text=${note.message} />`}
    <div class="btns">
      ${onEdit && html`<button class="btn" onClick=${onEdit}>edit</button>`}
      <button class="btn danger" onClick=${() => armed ? c.save(note.raw, null) : setArmed(true)}>${armed ? 'really remove' : 'remove'}</button>
    </div>
  </div>`
}

// `lines` are the noted lines' text, for a suggested change; `orig` is the
// commit's message, for a note on a commit
function Composer({ at, lines, orig, note, seed = '' }) {
  const c = useContext(Ctx)
  // the box holds the note's body exactly as it goes between its tags
  const [body, setBody] = useState(note ? note.body : seed)
  const [busy, setBusy] = useState(false)
  const box = useRef(), root = useRef()
  useEffect(() => { !touch && box.current && box.current.focus({ preventScroll: true }) }, [])
  const { text: words, change, message } = splitChange(body)
  const on = change || message != null
  // what goes in the file: a change that leaves the lines, or the message, as
  // they were says nothing; null when there is nothing to save
  const side = t => change.filter(l => l[0] === t).map(l => l.slice(1)).join('\n')
  const tidy = t => t.split('\n').map(l => l.trimEnd()).join('\n').trim()
  const same = change ? side('-') === side('+') : message != null && orig != null && tidy(message) === tidy(orig)
  const b = same ? words : body
  const block = b.trim() ? makeNote(at, note ? note.id : newId(c.text + '\n' + b), b) : null
  // Leaving the box any way but cancel saves what was written in it: a click
  // outside it and its lines, another line number, or another page. The note
  // reaches the file only then, so an agent never reads it half written. An
  // untouched box, or one emptied, saves nothing.
  const left = useRef(null), done = useRef(false)
  left.current = body !== (note ? note.body : seed) ? block : null
  useEffect(() => {
    // the press and the click must both land outside, so a drag from a line
    // number or a scroll doesn't count; a line number opens its own box
    const outside = t => !(root.current && root.current.contains(t)) && !t.closest?.('.r.sel, .r .ln')
    let down = false
    const press = ev => { down = outside(ev.target) }
    const click = ev => { if (down && outside(ev.target)) c.setOpen(null) }
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('click', click, true)
    return () => {
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('click', click, true)
      if (!done.current && left.current) c.save(note ? note.raw : null, left.current)
    }
  }, [])
  const go = async () => {
    if (!block) return
    done.current = true
    setBusy(true)
    if (await c.save(note ? note.raw : null, block)) return c.setOpen(null)
    done.current = false
    setBusy(false)
  }
  const cancel = () => { done.current = true; c.setOpen(null) }
  const toggle = () => {
    const mark = t => lines.map(l => t + l).join('\n')
    const add = lines ? `${CHANGE}\n${mark('-')}\n${mark('+')}` : `${MESSAGE}\n${orig}`
    setBody(on ? words : `${words}${words ? '\n\n' : ''}${add}`)
    if (!touch) requestAnimationFrame(() => { const t = box.current; if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length) } })
  }
  const keys = ev => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); go() }
    if (ev.key === 'Escape') cancel()
  }
  return html`<div class="composer pin" ref=${root}>
    <div class="loc">${where(at)}</div>
    <textarea ref=${box} class="body" spellcheck=${!change} autocapitalize=${change ? 'off' : 'sentences'}
      rows=${Math.max(3, Math.min(14, body.split('\n').length + 1))} placeholder="note for the agent" value=${body}
      onInput=${e => setBody(e.target.value)} onKeyDown=${keys} />
    <div class="btns">
      <button class="btn primary" disabled=${busy} onClick=${go}>${note ? 'save' : 'add note'}</button>
      ${(on || lines || orig != null) && html`<button class=${'btn' + (on ? ' on' : '')} onClick=${toggle}>
        ${on ? 'drop edit' : !lines ? 'edit message' : lines.length > 1 ? 'edit lines' : 'edit line'}</button>`}
      <button class="btn" onClick=${cancel}>cancel</button>
    </div>
  </div>`
}

// ---------- views -----------------------------------------------------------------------

const Loading = () => html`<div class="empty">loading…</div>`
const Fail = ({ err }) => html`<div class="page"><div class="err">${err}</div></div>`

function ReposView() {
  const c = useContext(Ctx)
  const { data, err } = useApi('/api/repos')
  // serving one repo: home is that repo, and replace keeps back from bouncing here
  useEffect(() => { if (data && data.only) location.replace(link(data.only)) }, [data])
  useRestore(!!data)
  if (err) return html`<${Fail} err=${err} />`
  if (!data || data.only) return html`<${Loading} />`
  return html`<div class="page">
    <div class="lead"><h1>Repos</h1><p>${plural(data.repos.length, 'repo')} in ${data.root}</p></div>
    <div class="list">${data.repos.map(r => {
      const notes = c.list.filter(n => n.path && (n.path + '/').startsWith(`${c.root}/${r.n}/`)).length
      return html`<a class="card" href=${link(r.n)}>
        <div class="name">${r.n} <span class="chip ok">${r.b}</span>
          ${r.dirty > 0 && html`<span class="chip warn">${r.dirty} uncommitted</span>`}
          ${notes > 0 && html`<span class="chip notes">${plural(notes, 'note')}</span>`}</div>
        ${r.tip && html`<div class="tip">${r.tip}</div>`}
        <div class="meta">${r.last || 'no commits'}</div>
      </a>`
    })}</div>
  </div>`
}

// Notes on the repo as a whole, with no line or commit: a request about the
// project at large.
function RepoNotes({ repo }) {
  const c = useContext(Ctx)
  const at = { path: `${c.root}/${repo}`, line: 0, to: 0, rev: null }
  const key = 'repo:' + repo
  const open = c.open && c.open.key === key ? c.open : null
  const here = c.list.filter(n => n.path === at.path && !n.line && !n.rev)
  return html`<div class="cnotes">
    ${here.map(note => open && open.note === note
      ? html`<${Composer} key=${note.raw} at=${at} note=${note} />`
      : html`<${NoteView} key=${note.raw} note=${note} onEdit=${() => c.setOpen({ key, note })} />`)}
    ${open && !open.note && html`<${Composer} key="new" at=${at} />`}
  </div>`
}

function RepoView({ repo }) {
  const c = useContext(Ctx)
  const { data, err } = useApi(`/api/repo/${E(repo)}`)
  useRestore(!!data)
  if (err) return html`<${Fail} err=${err} />`
  if (!data) return html`<${Loading} />`
  return html`<div class="page">
    <div class="lead"><h1>${data.n}</h1><p>on ${data.b}${data.who && ` · you are ${data.who}`}</p></div>
    <div class="acts">
      <a class="act" href=${link(repo, 'f', '')}>files · ${data.files}</a>
      ${data.dirty > 0 && html`<a class="act warn" href=${link(repo, 'wip')}>uncommitted · ${data.dirty}</a>`}
      ${data.u && html`<a class="act" href=${data.u} target="_blank" rel="noopener">web ↗</a>`}
      ${c.root && html`<button class="act" onClick=${() => c.setOpen(c.open && c.open.key === 'repo:' + repo && !c.open.note ? null : { key: 'repo:' + repo })}>note</button>`}
    </div>
    <${RepoNotes} repo=${repo} />
    <div class="hd">Branches</div>
    <div class="list">${data.br.map(b => html`<a class="card" href=${link(repo, 'log', b.n)}>
      <div class="name">${b.n} ${b.head && html`<span class="chip ok">checked out</span>`}</div>
      <div class="tip">${b.tip}</div>
      <div class="meta"><span>${b.last}</span><span>${plural(b.count, 'commit')}</span>
        ${b.own > 0 && html`<span class="nn">${b.own} yours</span>`}</div>
    </a>`)}</div>
  </div>`
}

function CommitCard({ repo, c: k }) {
  const c = useContext(Ctx)
  const add = k.f.reduce((s, f) => s + f[1], 0), del = k.f.reduce((s, f) => s + f[2], 0)
  const notes = c.list.filter(n => n.rev && n.rev !== 'HEAD' && k.H.startsWith(n.rev.replace(/\^$/, ''))).length
  return html`<a class="card" href=${link(repo, 'c', k.H)}>
    <div class="title">${k.s}</div>
    <div class="meta">
      <span class="hash">${k.h}</span><span>${k.a}</span><span>${k.t}</span>
      <span class="add">+${add}</span><span class="del">−${del}</span>
      ${k.mg && html`<span class="chip">merge</span>`}
      ${notes > 0 && html`<span class="chip notes">${plural(notes, 'note')}</span>`}
    </div>
    ${k.f.length > 0 && html`<div class="stat">
      ${k.f.slice(0, 6).map(f => html`<span class="p">${f[0]}</span>
        <span class="c add">${f[3] ? 'bin' : '+' + f[1]}</span><span class="c del">${f[3] ? '' : '−' + f[2]}</span>`)}
      ${k.f.length > 6 && html`<span class="more">and ${plural(k.f.length - 6, 'more file')}</span>`}
    </div>`}
  </a>`
}

function LogView({ repo, gitRef, file }) {
  const c = useContext(Ctx)
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [st, setSt] = useState({ loading: true, c: [] })
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t) }, [q])
  const url = skip => `/api/repo/${E(repo)}/commits?` + qs({ ref: gitRef, q: dq, path: file, skip })
  useEffect(() => {
    let live = true
    setSt(s => ({ ...s, loading: true }))
    api(url(0)).then(d => live && setSt({ total: d.total, c: d.c }), e => live && setSt({ err: e.message, c: [] }))
    return () => { live = false }
  }, [repo, gitRef, file, dq])
  useRestore(!st.loading)
  const more = () => {
    setSt(s => ({ ...s, busy: true }))
    api(url(st.c.length)).then(d => setSt(s => ({ total: d.total, c: s.c.concat(d.c) })),
                               e => { c.flash(e.message); setSt(s => ({ ...s, busy: false })) })
  }
  const out = []
  let day = null
  for (const k of st.c) {
    if (k.d !== day) {
      day = k.d
      const n = st.c.filter(x => x.d === day).length
      out.push(html`<div class="day"><b>${day}</b><span class="n">${n}</span></div>`)
    }
    out.push(html`<${CommitCard} repo=${repo} c=${k} />`)
  }
  return html`<div class="page">
    <div class="lead">
      <h1>${file ? file.split('/').pop() : gitRef}</h1>
      <p>${file ? html`history of <a href=${link(repo, 'f', file)}>${file}</a> · ` : ''}${st.loading && !st.c.length ? '…' : plural(st.total ?? 0, 'commit')}${dq ? ` matching “${dq}”` : ''}</p>
    </div>
    <div class="search"><input type="search" placeholder="filter: message, author, hash" value=${q} onInput=${e => setQ(e.target.value)} /></div>
    ${st.err && html`<div class="err">${st.err}</div>`}
    ${!st.loading && !st.err && !st.c.length && html`<div class="empty">no commits</div>`}
    <div class="list">${out}</div>
    ${st.c.length < (st.total ?? 0) && html`<button class="more-btn" disabled=${st.busy} onClick=${more}>
      ${st.busy ? 'loading…' : `next ${Math.min(100, st.total - st.c.length)} of ${st.total - st.c.length} more`}</button>`}
  </div>`
}

// Only where notes can be left. Green + marks rise off its top and red - marks
// sink off its bottom, each at its place, size and moment: [up, left %, delay s, px].
const SPARKS = [
  [1, 2, 0, 11], [1, 18, .9, 9], [1, 35, .4, 12], [1, 52, 1.3, 10], [1, 70, .2, 9], [1, 88, 1, 11],
  [0, 8, .6, 10], [0, 26, 1.5, 12], [0, 44, .1, 9], [0, 62, 1.1, 11], [0, 80, .5, 10], [0, 96, 1.4, 9],
]
function DragHint() {
  const c = useContext(Ctx)
  return c.root && html`<div class="hint">Press a line number and drag to select multiple lines.${SPARKS.map(([up, x, d, px]) =>
    html`<i class=${up ? 'spark up' : 'spark down'} aria-hidden="true"
      style=${`left:${x}%;animation-delay:${d}s;font-size:${px}px`}>${up ? '+' : '-'}</i>`)}</div>`
}

function WrapToggle() {
  const c = useContext(Ctx)
  return html`<button class=${'act' + (c.wrap ? ' on' : '')} onClick=${() => c.setWrap(!c.wrap)}>wrap</button>`
}

// The lines a diff leaves out between its hunks are unchanged, so they are
// the same on both sides; they are read from the new side (the commit, or the
// working tree) and noted like any context line. Gap k sits before hunk k, and
// gap hunks.length runs from the last hunk to the end of the file.
function gapOf(f, k, total) {
  const from = k ? f.hunks[k - 1].n1 : 1
  const to = k < f.hunks.length ? f.hunks[k].n0 - 1 : total ?? Infinity
  return { from, to }
}

// a gap's hidden lines show this many at a time, from the changes' side
const STEP = 20
const chevrons = d => html`<svg class="gl" viewBox="0 0 16 16" aria-hidden="true"><path d=${d} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const GLYPH = { both: chevrons('M4.5 6 8 2.5 11.5 6M4.5 10 8 13.5 11.5 10'), up: chevrons('M4.5 10 8 6.5 11.5 10'), down: chevrons('M4.5 6.5 8 10 11.5 6.5') }

function DiffFile({ repo, f, side, start }) {
  const c = useContext(Ctx)
  const [open, setOpen] = useState(start)
  const [src, setSrc] = useState(null)        // the new side's lines, read on the first expand
  const [shown, setShown] = useState(() => ({}))   // gap → [lines shown at its top, at its bottom]
  if (open) prepareHunks(f)
  useLayoutEffect(paintSoon)
  const oldAt = l => ({ path: `${c.root}/${repo}/${f.old}`, line: l.o, rev: side.del, full: side.full && side.full + '^' })
  const newAt = l => ({ path: `${c.root}/${repo}/${f.new}`, line: l.n, rev: side.add, full: side.full })
  const label = { added: 'new', deleted: 'deleted', renamed: 'renamed' }[f.st]
  const grows = !f.bin && f.hunks.length > 0 && f.st !== 'added' && f.st !== 'deleted'
  const gaps = f.hunks.length + 1
  const gapSize = (k, total) => { const g = gapOf(f, k, total); return g.to - g.from + 1 }
  const whole = grows && src && [...Array(gaps).keys()].every(k => { const [t, b] = shown[k] || [0, 0]; return t + b >= gapSize(k, src.lines.length) })
  // shows `top` more lines of each gap in `ks` under the lines above it, and
  // `bot` more over the lines below it
  const reveal = async (ks, top, bot = 0) => {
    try {
      if (!src) {
        const d = await api(`/api/repo/${E(repo)}/file?` + qs({ path: f.new, rev: side.full }))
        if (d.kind !== 'text') throw new Error(`${f.new} is ${d.kind === 'big' ? 'too big to show' : 'not text'}`)
        const lines = d.text.split('\n').map(l => l.replace(/\r$/, ''))
        if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
        setSrc({ lines, htm: highlight(lines, langOf(f.new)) })
      }
      setShown(s => {
        const o = { ...s }
        for (const k of ks) { const [t, b] = o[k] || [0, 0]; o[k] = [t + top, b + bot] }
        return o
      })
    } catch (e) { c.flash(e.message) }
  }
  const gapRows = k => {
    const h = f.hunks[k], g = gapOf(f, k, src && src.lines.length)
    const shift = k ? f.hunks[k - 1].o1 - f.hunks[k - 1].n1 : 0     // old line minus new line here
    const n = g.to - g.from + 1
    if (h && (!grows || n <= 0)) return html`<div class="r h"><span class="ln">⋯</span><code>${h.head}</code></div>`
    if (!grows || n <= 0) return null
    const line = i => html`<${Line} key=${i} n=${i} sign=" " htm=${src.htm[i - 1]} text=${src.lines[i - 1]} at=${newAt({ n: i })} alt=${oldAt({ o: i + shift })} />`
    const [t, b] = shown[k] || [0, 0]
    const left = n - t - b
    const run = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => line(from + i))
    if (src && !(left > 0)) return run(g.from, g.to)
    // a gap past the last hunk or before the first one grows only from the
    // changes' side; one between them grows from either
    const down = k > 0, up = k < f.hunks.length
    const what = html`<code>${h ? h.head : 'the rest of the file'}${isFinite(left) ? ` · ${plural(left, 'line')}` : ''}</code>`
    const row = left <= STEP
      ? html`<div key="more" class="r h grow" role="button" title="show the hidden lines" onClick=${() => reveal([k], STEP)}>
          <span class="ln">${GLYPH.both}</span>${what}</div>`
      : html`<div key="more" class="r h more">
          <span class="ln"><button class="gb all" title="show all the hidden lines" onClick=${() => reveal([k], Infinity)}>all</button></span>
          <span class="gbs">
            ${down && html`<button class="gb" title=${`show ${STEP} more lines under the ones above`} onClick=${() => reveal([k], STEP)}>${GLYPH.down}${STEP}</button>`}
            ${up && html`<button class="gb" title=${`show ${STEP} more lines over the ones below`} onClick=${() => reveal([k], 0, STEP)}>${GLYPH.up}${STEP}</button>`}
          </span>${what}</div>`
    return src ? [...run(g.from, g.from + t - 1), row, ...run(g.to - b + 1, g.to)] : [row]
  }
  // shut from its head stuck under the top bar, the file's top is above the
  // screen, so the page goes back to it rather than to whatever followed it
  const toggle = head => {
    const file = head.closest('.file')
    if (open && file.getBoundingClientRect().top < head.getBoundingClientRect().top - 1)
      requestAnimationFrame(() => file.scrollIntoView({ block: 'start' }))
    setOpen(!open)
  }
  return html`<div class=${'file' + (open ? '' : ' shut')}>
    <div class="fhead" onClick=${e => e.target.closest('.links a, .links button') || toggle(e.currentTarget)}>
      <button aria-expanded=${open}><svg class="tw" viewBox="0 0 16 16" aria-hidden="true"><path d=${open ? 'M2.5 5h11L8 12z' : 'M5 2.5v11l7-5.5z'} fill="currentColor"/></svg><b>${f.st === 'renamed' ? `${f.old} → ${f.new}` : f.path}</b></button>
      ${label && html`<span class="chip">${label}</span>`}
      <span class="add">+${f.add}</span><span class="del">−${f.del}</span>
      <span class="links">
        ${open && grows && html`<button onClick=${() => whole ? setShown({}) : reveal([...Array(gaps).keys()], Infinity)}>
          ${whole ? 'changes only' : 'whole file'}</button>`}
        ${f.st !== 'deleted' && html`<a href=${link(repo, 'f', f.new)}>file</a>`}
        <a href=${link(repo, 'history', f.path)}>history</a>
      </span>
    </div>
    ${open && html`<div class="scroller"><div class=${'rows' + (c.wrap ? '' : ' nowrap') + (c.root ? ' pick' : '')}>
      ${f.bin && html`<div class="r h"><span class="ln"></span><code>binary file, not shown</code></div>`}
      ${!f.bin && !f.hunks.length && html`<div class="r h"><span class="ln"></span><code>no changes to the text (mode or name only)</code></div>`}
      ${f.hunks.map((h, k) => [
        gapRows(k),
        h.lines.map(l => l.t === '-'
          ? html`<${Line} kind="d" n=${l.o} sign="-" htm=${l.h} x=${l.x} text=${l.s} at=${oldAt(l)} />`
          : html`<${Line} kind=${l.t === '+' ? 'a' : ''} n=${l.n} sign=${l.t === '+' ? '+' : ' '} htm=${l.h} x=${l.x} text=${l.s} at=${newAt(l)}
              alt=${l.t === ' ' ? oldAt(l) : null} />`),
      ])}
      ${gapRows(f.hunks.length)}
    </div></div>`}
  </div>`
}

function Diff({ repo, patch, side }) {
  const files = useMemo(() => parsePatch(patch), [patch])
  useEffect(() => () => window.CSS?.highlights?.clear(), [])
  if (!files.length) return html`<div class="empty">no changes</div>`
  // open files until about 4000 lines are on the page; the rest open on a tap
  let budget = 4000
  return files.map(f => {
    const start = f.size <= budget
    if (start) budget -= f.size
    return html`<${DiffFile} key=${f.old + '\0' + f.new} repo=${repo} f=${f} side=${side} start=${start} />`
  })
}

// Notes on a commit itself, under its message; a new one starts out holding
// the whole message, ready to be rewritten.
function CommitNotes({ repo, k }) {
  const c = useContext(Ctx)
  const at = { path: `${c.root}/${repo}`, line: 0, to: 0, rev: k.h }
  const msg = k.s + (k.b ? '\n\n' + k.b : '')
  const key = 'msg:' + k.H
  const open = c.open && c.open.key === key ? c.open : null
  const here = c.list.filter(n => n.path === at.path && !n.line && n.rev && n.rev !== 'HEAD' && !n.rev.endsWith('^') && k.H.startsWith(n.rev))
  return html`<div class="cnotes">
    ${here.map(note => open && open.note === note
      ? html`<${Composer} key=${note.raw} at=${at} orig=${msg} note=${note} />`
      : html`<${NoteView} key=${note.raw} note=${note} onEdit=${() => c.setOpen({ key, note })} />`)}
    ${open && !open.note && html`<${Composer} key="new" at=${at} orig=${msg} seed=${`${MESSAGE}\n${msg}`} />`}
  </div>`
}

function CommitView({ repo, sha }) {
  const c = useContext(Ctx)
  const { data: k, err } = useApi(`/api/repo/${E(repo)}/commit?` + qs({ sha }))
  useRestore(!!k)
  if (err) return html`<${Fail} err=${err} />`
  if (!k) return html`<${Loading} />`
  return html`<div class="page">
    <div class="lead"><h1>${k.s}</h1></div>
    ${k.b && html`<div class="msg">${k.b}</div>`}
    <div class="meta"><span class="hash">${k.h}</span><span>${k.a}</span><span>${k.d} ${k.t}</span>
      ${k.mg && html`<span class="chip">merge · against first parent</span>`}
      <span class=${'chip' + (k.pushed ? ' ok' : ' warn')}>${k.pushed ? 'pushed' : 'local only'}</span></div>
    <div class="acts">
      <${WrapToggle} />
      ${c.root && html`<button class="act" onClick=${() => c.setOpen(c.open && c.open.key === 'msg:' + k.H && !c.open.note ? null : { key: 'msg:' + k.H })}>edit message</button>`}
      ${k.pushed && k.u && html`<a class="act" href=${`${k.u}/commit/${k.H}`} target="_blank" rel="noopener">web ↗</a>`}
    </div>
    <${DragHint} />
    <${CommitNotes} repo=${repo} k=${k} />
    ${k.cut && html`<div class="cut">this patch is over 8 MB; only its start is shown</div>`}
    <${Diff} repo=${repo} patch=${k.p} side=${{ add: k.h, del: k.h + '^', full: k.H }} />
  </div>`
}

function WipView({ repo }) {
  const { data: w, err } = useApi(`/api/repo/${E(repo)}/wip`)
  useRestore(!!w)
  if (err) return html`<${Fail} err=${err} />`
  if (!w) return html`<${Loading} />`
  return html`<div class="page">
    <div class="lead"><h1>Uncommitted</h1>
      <p>the working tree against HEAD${w.untracked ? `, with ${plural(w.untracked, 'new file')}` : ''}</p></div>
    <div class="acts"><${WrapToggle} /></div>
    <${DragHint} />
    ${w.shown < w.untracked && html`<div class="cut">only the first ${w.shown} of ${w.untracked} new files are shown</div>`}
    ${w.cut && html`<div class="cut">this patch is over 8 MB; only its start is shown</div>`}
    <${Diff} repo=${repo} patch=${w.p} side=${{ add: null, del: 'HEAD', full: null }} />
  </div>`
}

function stClass(s) { return 'st' + (s === '??' || s === 'A' ? ' new' : s === 'D' ? ' gone' : '') }

function DirView({ repo, dir }) {
  const { data, err } = useApi(`/api/repo/${E(repo)}/tree`)
  const [q, setQ] = useState('')
  useRestore(!!data)
  if (err) return html`<${Fail} err=${err} />`
  if (!data) return html`<${Loading} />`
  const needle = q.trim().toLowerCase()
  let rows
  if (needle) {
    const hits = data.f.filter(f => f[0].toLowerCase().includes(needle))
    rows = hits.slice(0, 300).map(f => html`<a class="ent" href=${link(repo, 'f', f[0])}>
      <span class="nm">${f[0]}</span>${f[2] && html`<span class=${stClass(f[2])}>${f[2]}</span>`}<span class="sz">${f[1] < 0 ? 'gone' : size(f[1])}</span></a>`)
    if (hits.length > 300) rows.push(html`<div class="ent"><span class="nm">and ${hits.length - 300} more</span></div>`)
  } else {
    const dirs = new Map(), files = []
    for (const f of data.f) {
      if (!f[0].startsWith(dir)) continue
      const rest = f[0].slice(dir.length), i = rest.indexOf('/')
      if (i < 0) { files.push(f); continue }
      const d = dirs.get(rest.slice(0, i)) || { n: 0, ch: 0 }
      d.n++; if (f[2]) d.ch++
      dirs.set(rest.slice(0, i), d)
    }
    rows = [...[...dirs].sort((a, b) => a[0].localeCompare(b[0])).map(([name, d]) => html`<a class="ent dir" href=${link(repo, 'f', dir + name + '/')}>
        <span class="nm">${name}</span>${d.ch > 0 && html`<span class="st">${d.ch}</span>`}<span class="sz">${d.n}</span></a>`),
      ...files.map(f => html`<a class="ent" href=${link(repo, 'f', f[0])}>
        <span class="nm">${f[0].slice(dir.length)}</span>${f[2] && html`<span class=${stClass(f[2])}>${f[2]}</span>`}
        <span class="sz">${f[1] < 0 ? 'gone' : size(f[1])}</span></a>`)]
  }
  return html`<div class="page">
    <div class="lead"><h1>${dir || repo}</h1><p>${plural(data.f.length, 'file')} in the working tree</p></div>
    <div class="search"><input type="search" placeholder="find a file anywhere" value=${q} onInput=${e => setQ(e.target.value)} /></div>
    ${rows.length ? html`<div class="rows-list">${rows}</div>` : html`<div class="empty">${needle ? 'no match' : 'empty'}</div>`}
  </div>`
}

function FileRows({ repo, path, text, hot }) {
  const c = useContext(Ctx)
  const [lines, htm] = useMemo(() => {
    const lines = text.replace(/\r\n/g, '\n').split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    return [lines, highlight(lines, langOf(path))]
  }, [text, path])
  const full = `${c.root}/${repo}/${path}`
  return html`<div class="file"><div class="scroller"><div class=${'rows' + (c.wrap ? '' : ' nowrap') + (c.root ? ' pick' : '')}>
    ${lines.map((s, i) => html`<${Line} n=${i + 1} htm=${htm[i]} text=${s} id=${'L' + (i + 1)} hot=${hot === i + 1}
      at=${{ path: full, line: i + 1, rev: null }} />`)}
  </div></div></div>`
}

function FileView({ repo, path, line }) {
  const { data, err } = useApi(`/api/repo/${E(repo)}/file?` + qs({ path }))
  const ready = !!data
  useRestore(ready && !line)
  useLayoutEffect(() => {
    if (ready && line) document.getElementById('L' + line)?.scrollIntoView({ block: 'center' })
  }, [ready, line])
  const parts = path.split('/'), name = parts.pop()
  let body
  if (err) body = html`<div class="err">${err}</div>`
  else if (!data) body = html`<${Loading} />`
  else if (data.kind === 'text') body = html`<${FileRows} repo=${repo} path=${path} text=${data.text} hot=${line} />`
  else body = html`<div class="blob">
    ${data.kind === 'img' && html`<img src=${rawUrl(repo, path)} alt=${name} />`}
    <p>${data.kind === 'img' ? 'image' : data.kind === 'big' ? 'too big to show as text' : 'binary file'}, ${size(data.size)}</p>
    <a class="act" href=${rawUrl(repo, path)} target="_blank">open raw ↗</a>
  </div>`
  return html`<div class="page">
    <div class="lead"><h1>${name}</h1>
      <p>${parts.map((p, i) => html`<a href=${link(repo, 'f', parts.slice(0, i + 1).join('/') + '/')}>${p}</a>/`)}${name}
        ${data && ` · ${size(data.size)}`}${data && langOf(path) ? ` · ${langOf(path)}` : ''}</p></div>
    <div class="acts">
      <${WrapToggle} />
      <a class="act" href=${link(repo, 'history', path)}>history</a>
      <a class="act" href=${rawUrl(repo, path)} target="_blank">raw ↗</a>
    </div>
    <${DragHint} />
    ${body}
  </div>`
}

// A note edited from the notes page has no lines on screen, so it reads what
// the composer offers to edit: the noted lines at the note's rev, or the
// commit's message. Until then, or if they are gone, the body can still change.
function NoteEditor({ note }) {
  const c = useContext(Ctx)
  const [got, setGot] = useState({})
  useEffect(() => {
    const t = noteTarget(note, c.root)
    if (!t || !t.path && !note.rev) return      // a note on a repo has nothing to read
    let live = true
    const base = `/api/repo/${E(t.repo)}/`
    const ask = t.path
      ? api(base + 'file?' + qs({ path: t.path, rev: note.rev })).then(d => {
          const all = d.kind === 'text' ? d.text.split('\n').map(l => l.replace(/\r$/, '')) : []
          return note.to <= all.length ? { lines: all.slice(note.line - 1, note.to) } : {}
        })
      : api(base + 'commit?' + qs({ sha: note.rev, patch: 0 })).then(k => ({ orig: k.s + (k.b ? '\n\n' + k.b : '') }))
    ask.then(g => live && setGot(g), () => {})
    return () => { live = false }
  }, [])
  return html`<${Composer} at=${note} note=${note} lines=${got.lines} orig=${got.orig} />`
}

function NotesView() {
  const c = useContext(Ctx)
  const [raw, setRaw] = useState(false)
  return html`<div class="page">
    <div class="lead"><h1>Notes</h1><p>${plural(c.list.length, 'note')} in ${c.path}</p></div>
    <div class="acts">
      <button class=${'act' + (raw ? ' on' : '')} onClick=${() => setRaw(!raw)}>as text</button>
    </div>
    ${raw ? html`<pre class="raw">${c.text || '(empty)'}</pre>`
      : !c.list.length ? html`<div class="empty">no notes — tap a line number in a file or a diff to leave one</div>`
      : html`<div class="list">${c.list.map(n => {
          const href = noteHref(n, c.root)
          const loc = n.path ? where(n) : ''
          return html`<div class="ncard" key=${n.raw}>
            ${loc && (href ? html`<a class="loc" href=${href}>${loc}</a>` : html`<span class="loc">${loc}</span>`)}
            ${c.open && c.open.note === n ? html`<${NoteEditor} note=${n} />`
              : html`<${NoteView} note=${n} onEdit=${n.path ? () => c.setOpen({ key: 'card', note: n }) : null} />`}
          </div>`
        })}</div>`}
  </div>`
}

// ---------- the shell ----------------------------------------------------------------------

// where a problem with vibe-tracker itself is reported
const ISSUES = 'https://github.com/LucasTavaresA/vibe-tracker/issues/new'

// The path sits on its own background and scrolls sideways when it doesn't
// fit; a thin bar under it shows how much of it is in view, and where.
function Crumbs({ crumbs }) {
  const nav = useRef()
  const [bar, setBar] = useState(null)
  const measure = () => {
    const el = nav.current
    if (!el) return
    const { scrollLeft: l, scrollWidth: w, clientWidth: c } = el
    const next = w > c + 1 ? { left: l / w * 100, width: c / w * 100 } : null
    setBar(b => b && next && b.left === next.left && b.width === next.width ? b : next)
  }
  useEffect(() => {
    const el = nav.current
    el.addEventListener('scroll', measure, { passive: true })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    document.fonts?.ready.then(toEnd)
    return () => { el.removeEventListener('scroll', measure); ro.disconnect() }
  }, [])
  // a new page starts at the path's end, where the page itself is named; new
  // crumbs change what scrolls without changing the strip's own size
  const toEnd = () => { const el = nav.current; if (el) el.scrollLeft = el.scrollWidth; measure() }
  useLayoutEffect(toEnd, [crumbs.map(c => c[0]).join('\n')])
  return html`<div class=${'path' + (crumbs.length ? '' : ' none')}>
    <nav class="crumbs" ref=${nav}>${crumbs.map(([label, href], i) => [
      i > 0 && html`<span class="sep">/</span>`,
      href ? html`<a href=${href}>${label}</a>` : html`<span class=${i === crumbs.length - 1 ? 'here' : ''}>${label}</span>`,
    ])}</nav>
    ${bar && html`<div class="track" aria-hidden="true"><i style=${{ left: bar.left + '%', width: bar.width + '%' }}></i></div>`}
  </div>`
}

function crumbsFor(r) {
  if (r.v === 'repos') return []
  if (r.v === 'notes') return [['notes']]
  const out = [[r.repo, link(r.repo)]]
  if (r.v === 'log' && r.file) out.push(['history'], [r.file])
  else if (r.v === 'log') out.push([r.ref])
  else if (r.v === 'commit') out.push([r.sha.slice(0, 8)])
  else if (r.v === 'wip') out.push(['uncommitted'])
  else if (r.v === 'dir' || r.v === 'file') {
    out.push(['files', link(r.repo, 'f', '')])
    const parts = (r.v === 'dir' ? r.dir.replace(/\/$/, '') : r.path).split('/').filter(Boolean)
    parts.forEach((p, i) => out.push([p, i < parts.length - 1 || r.v === 'file' ? link(r.repo, 'f', parts.slice(0, i + 1).join('/') + '/') : null]))
    if (r.v === 'file') out[out.length - 1][1] = null
  }
  return out
}

function App() {
  const [route, setRoute] = useState(parseRoute)
  const [notes, setNotes] = useState({ text: '', root: '', path: '' })
  const [open, setOpen] = useState(null)
  const [dragged, setDragged] = useState(null)     // the run the pointer is picking
  const rows = useRef(new Map()).current           // side + line → the text each Line shows
  const [toast, setToast] = useState(null)
  const [wrap, setWrapState] = useState(() => { try { return localStorage.getItem('vt.wrap') !== '0' } catch { return true } })

  // A note saved as its box goes away is posted while the next page reads the
  // notes; whichever answers last, the page shows the one asked for last.
  const asked = useRef({ sent: 0, shown: 0 }).current
  const take = (n, j) => { if (n > asked.shown) { asked.shown = n; setNotes(j) } }
  const loadNotes = () => { const n = ++asked.sent; api('/api/notes').then(j => take(n, j), e => setToast('notes: ' + e.message)) }
  useEffect(() => {
    loadNotes()
    const onHash = e => {
      try { scrolls.set(new URL(e.oldURL).hash, scrollY) } catch {}
      setRoute(parseRoute()); setOpen(null); rows.clear(); loadNotes()
    }
    const onShow = () => document.visibilityState === 'visible' && loadNotes()
    addEventListener('hashchange', onHash)
    document.addEventListener('visibilitychange', onShow)
    return () => { removeEventListener('hashchange', onHash); document.removeEventListener('visibilitychange', onShow) }
  }, [])
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 5000); return () => clearTimeout(t) } }, [toast])

  const list = useMemo(() => parseNotes(notes.text), [notes.text])
  const index = useMemo(() => {
    const m = new Map()
    for (const n of list) {
      if (!n.path || !n.line) continue
      for (let l = n.line; l <= Math.min(n.to, n.line + 5000); l++) { const k = n.path + ':' + l; m.set(k, [...(m.get(k) || []), n]) }
    }
    return m
  }, [list])

  // Press on a line number and drag: every row of the file from that one to
  // the one under the pointer is selected, as long as no line between is
  // hidden. The note goes on the new side if they hold an added line (and
  // leaves the removed ones out), else on the old side if they hold a removed
  // one, else on the line pressed's own side.
  const drag = btn => {
    const row = btn.closest('.r'), all = [...row.closest('.rows').querySelectorAll('.r[data-n]')], i = all.indexOf(row)
    const pick = el => {
      const j = all.indexOf(el)
      if (j < 0) return null
      const run = all.slice(Math.min(i, j), Math.max(i, j) + 1), span = {}, count = {}
      for (const r of run) for (const [s, n] of [[r.dataset.s, +r.dataset.n], [r.dataset.s2, +r.dataset.n2]]) {
        if (!s) continue
        span[s] = span[s] ? [Math.min(span[s][0], n), Math.max(span[s][1], n)] : [n, n]
        count[s] = (count[s] || 0) + 1
      }
      for (const s in span) if (span[s][1] - span[s][0] + 1 !== count[s]) return null
      const add = run.find(r => r.classList.contains('a')), del = run.find(r => r.classList.contains('d'))
      const side = (add || del || row).dataset.s
      return { side, from: span[side][0], to: span[side][1], spans: span }
    }
    let cur = pick(row)
    setDragged(cur)
    // where the pointer is, and the band under the top bar (or the file's
    // head stuck under it) and above the screen's bottom where the page
    // scrolls on by itself
    let x = 0, y = 0, raf = 0
    const ZONE = 60
    const head = row.closest('.file')?.querySelector('.fhead')
    const edges = () => [Math.max(document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0, head?.getBoundingClientRect().bottom ?? 0), innerHeight]
    const follow = () => {
      const [top, bottom] = edges()
      const el = document.elementFromPoint(x, Math.min(Math.max(y, top + 1), bottom - 1))?.closest('.r[data-n]')
      const next = el && pick(el)
      if (!next || JSON.stringify(next) === JSON.stringify(cur)) return
      cur = next
      setDragged(cur)
    }
    // held near the top or the bottom, the page scrolls that way, faster the
    // nearer the edge, and the run follows the rows that pass under the pointer
    const roll = () => {
      raf = 0
      const [top, bottom] = edges()
      const d = y < top + ZONE ? y - top - ZONE : y > bottom - ZONE ? y - bottom + ZONE : 0
      if (!d) return
      scrollBy(0, Math.max(-ZONE, Math.min(ZONE, d)) / 4)
      follow()
      raf = requestAnimationFrame(roll)
    }
    const move = ev => {
      x = ev.clientX
      y = ev.clientY
      follow()
      if (!raf) roll()
    }
    const stop = () => {
      cancelAnimationFrame(raf)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', stop)
      setDragged(null)
    }
    const up = ev => {
      stop()
      // let go on the number pressed, it is a plain tap, which the button's
      // click handles; anywhere else, the run as it stands is kept, even one line
      if (ev.target.closest?.('.ln') !== btn) setOpen({ key: keyOn(cur.side, cur.to), ...cur })
    }
    // the browser can still take the touch to scroll the page, despite the
    // number's touch-action (Firefox on Android does now and then), and then
    // ends it with pointercancel, never pointerup: that was a scroll, not a pick
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', stop)
  }

  const ctx = {
    ...notes, list, open, setOpen, wrap, rows, drag,
    sel: dragged || (open && open.side ? open : null),
    flash: setToast,
    setWrap: w => { setWrapState(w); try { localStorage.setItem('vt.wrap', w ? '1' : '0') } catch {} },
    lookup: at => (index.get(at.path + ':' + at.line) || []).filter(n => revMatches(n.rev, at)),
    save: async (remove, add) => {
      const body = {}
      if (remove != null) body.remove = remove
      if (add) body.add = add
      const n = ++asked.sent
      try {
        const r = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        const j = await r.json().catch(() => ({ error: `${r.status} ${r.statusText}` }))
        if (j.text != null) take(n, j)
        if (!r.ok) { setToast(j.error); return false }
        return true
      } catch (e) { setToast(e.message); return false }
    },
  }

  const crumbs = crumbsFor(route)
  useEffect(() => { document.title = [...crumbs.map(c => c[0]).slice(-2).reverse(), 'vibe-tracker'].join(' · ') }, [location.hash])

  const r = route
  const view = r.v === 'repos' ? html`<${ReposView} />`
    : r.v === 'notes' ? html`<${NotesView} />`
    : r.v === 'repo' ? html`<${RepoView} repo=${r.repo} />`
    : r.v === 'log' ? html`<${LogView} repo=${r.repo} gitRef=${r.ref} file=${r.file || ''} />`
    : r.v === 'commit' ? html`<${CommitView} repo=${r.repo} sha=${r.sha} />`
    : r.v === 'wip' ? html`<${WipView} repo=${r.repo} />`
    : r.v === 'dir' ? html`<${DirView} repo=${r.repo} dir=${r.dir} />`
    : html`<${FileView} repo=${r.repo} path=${r.path} line=${r.line} />`

  return html`<${Ctx.Provider} value=${ctx}>
    <header class="top">
      <a class="home" href="#" aria-label="repos" title="repos">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 7.6 8 2.8l5.8 4.8M3.8 6.4v7h3.1V10h2.2v3.4h3.1v-7" /></svg></a>
      <${Crumbs} crumbs=${crumbs} />
      <a class="issue" href=${ISSUES} target="_blank" rel="noopener" aria-label="report a problem with vibe-tracker" title="report a problem with vibe-tracker">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2 14.4 13.4H1.6zM8 6.4v3.4" /><circle cx="8" cy="11.5" r=".75" /></svg></a>
      <a class=${'notes-btn' + (list.length ? '' : ' none')} href="#notes">${list.length} ${list.length === 1 ? 'note' : 'notes'}</a>
    </header>
    <main key=${location.hash.replace(/:L\d+$/, '')}>${view}</main>
    ${toast && html`<div class="toast" role="status" onClick=${() => setToast(null)}>${toast}</div>`}
  <//>`
}

render(html`<${App} />`, document.getElementById('app'))
