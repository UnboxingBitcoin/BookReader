import { useEffect, useRef, useState } from 'preact/hooks'
import { I } from './icons.jsx'
import {
  useStore, init, importFiles, updateBook, removeBooks, addCollection, renameCollection, deleteCollection,
  setLib, setGoal, coverURL, sortBooks, BUILTIN, inCollection, toast,
} from './store.js'
import { ACCEPT, formatLabel } from './formats.js'
import { today } from './db.js'
import { isDark } from './themes.js'
import { Reader } from './reader.jsx'

/* ---------- shared bits ---------- */
const hue = s => { let h = 0; for (const c of s ?? '') h = (h * 31 + c.charCodeAt(0)) % 360; return h }
export const Cover = ({ b }) => {
  const url = coverURL(b)
  const h = hue(b.title)
  return (
    <div class={'cover' + (b.format === 'pdf' ? (url ? ' page' : ' pdf') : '')}>
      {url ? <img src={url} alt="" loading="lazy" /> : (
        <div class="gen" style={{ background: `linear-gradient(160deg, hsl(${h} 45% 42%), hsl(${(h + 40) % 360} 50% 22%))` }}>
          <b>{b.title}</b><span>{b.author}</span>
        </div>
      )}
    </div>
  )
}
export const Sheet = ({ title, onClose, children, right }) => (
  <>
    <div class="scrim" onClick={onClose} />
    <div class="sheet" role="dialog" aria-label={title}>
      <div class="grab" />
      <div class="sheet-h"><h3>{title}</h3>{right ?? <button class="x" aria-label="Close" onClick={onClose}><I n="close" /></button>}</div>
      {children}
    </div>
  </>
)
export const Toggle = ({ on, onChange }) => <button class={'toggle' + (on ? ' on' : '')} role="switch" aria-checked={on} onClick={() => onChange(!on)} />
const pct = b => b.finished ? 'Finished' : b.progress ? `${Math.max(1, Math.round(b.progress * 100))}%` : null

function PopMenu({ at, onClose, items }) {
  const ref = useRef()
  const [pos, setPos] = useState({ left: -999, top: -999 })
  useEffect(() => {
    const r = ref.current.getBoundingClientRect()
    let left = Math.min(at.x - r.width + 20, innerWidth - r.width - 10); left = Math.max(10, left)
    let top = at.y + 8; if (top + r.height > innerHeight - 20) top = Math.max(10, at.y - r.height - 8)
    setPos({ left, top })
  }, [])
  return (
    <>
      <div class="scrim" style={{ background: 'transparent' }} onClick={onClose} />
      <div class="popmenu" ref={ref} style={pos}>
        {items.map((it, k) => it === '-' ? <div class="gap" key={k} /> : (
          <button key={k} class={'row' + (it.danger ? ' danger' : '')} onClick={() => { onClose(); it.on() }}>
            <span class="grow">{it.label}</span><I n={it.icon} />
          </button>
        ))}
      </div>
    </>
  )
}

/* ---------- book actions ---------- */
function useBookActions() {
  const [menu, setMenu] = useState(null)       // {b, at}
  const [sheet, setSheet] = useState(null)     // {type, b}
  const open = (b, e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ b, at: { x: r.right, y: r.bottom } }) }
  const items = b => [
    { label: b.wantToRead ? 'Remove from Want to Read' : 'Add to Want to Read', icon: 'wantTo', on: () => updateBook(b.id, { wantToRead: !b.wantToRead }) },
    { label: 'Add to Collection…', icon: 'folderPlus', on: () => setSheet({ type: 'collect', ids: [b.id] }) },
    b.finished
      ? { label: 'Mark as Still Reading', icon: 'book', on: () => updateBook(b.id, { finished: false }) }
      : { label: 'Mark as Finished', icon: 'finished', on: () => updateBook(b.id, { finished: true, finishedAt: Date.now(), wantToRead: false }) },
    { label: 'Book Details', icon: 'info', on: () => setSheet({ type: 'details', b }) },
    '-',
    { label: 'Remove…', icon: 'trash', danger: true, on: () => setSheet({ type: 'remove', ids: [b.id] }) },
  ]
  const ui = (
    <>
      {menu && <PopMenu at={menu.at} onClose={() => setMenu(null)} items={items(menu.b)} />}
      {sheet?.type === 'collect' && <CollectSheet ids={sheet.ids} onClose={() => setSheet(null)} />}
      {sheet?.type === 'details' && <DetailsSheet b={sheet.b} onClose={() => setSheet(null)} />}
      {sheet?.type === 'remove' && <RemoveSheet ids={sheet.ids} onClose={() => setSheet(null)} />}
    </>
  )
  return { open, ui, setSheet, _set: setSheet }
}

function CollectSheet({ ids, onClose }) {
  const s = useStore()
  const [name, setName] = useState('')
  const books = s.books.filter(b => ids.includes(b.id))
  const has = cid => books.every(b => b.collections?.includes(cid))
  const toggle = async cid => {
    const on = has(cid)
    for (const b of books) await updateBook(b.id, { collections: on ? b.collections.filter(x => x !== cid) : [...new Set([...(b.collections ?? []), cid])] })
  }
  const wantOn = books.every(b => b.wantToRead)
  return (
    <Sheet title="Add to Collection" onClose={onClose}>
      <div class="group">
        <button class="row" onClick={() => books.forEach(b => updateBook(b.id, { wantToRead: !wantOn }))}>
          <I n="wantTo" /><span class="grow">Want to Read</span>{wantOn && <I n="check" class="i accent" />}
        </button>
        {s.collections.map(c => (
          <button class="row" key={c.id} onClick={() => toggle(c.id)}>
            <I n="folder" /><span class="grow">{c.name}</span>{has(c.id) && <I n="check" />}
          </button>
        ))}
      </div>
      <form class="group" style={{ display: 'flex', gap: 8, padding: 8, background: 'transparent' }}
        onSubmit={async e => { e.preventDefault(); if (!name.trim()) return; const c = await addCollection(name); setName(''); toggle(c.id) }}>
        <input class="field" placeholder="New Collection" value={name} onInput={e => setName(e.target.value)} />
        <button class="btn" style={{ height: 44 }} type="submit">Add</button>
      </form>
    </Sheet>
  )
}

const fmtSize = n => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round(n / 1e3) + ' KB'
function DetailsSheet({ b, onClose }) {
  const s = useStore()
  const cur = s.books.find(x => x.id === b.id) ?? b
  const [title, setTitle] = useState(cur.title)
  const [author, setAuthor] = useState(cur.author)
  const save = () => { updateBook(b.id, { title: title.trim() || cur.title, author: author.trim() }); onClose() }
  return (
    <Sheet title="Book Details" onClose={onClose} right={<button class="accent" style={{ fontWeight: 600 }} onClick={save}>Done</button>}>
      <div class="details">
        <div style={{ display: 'flex', gap: 16, marginBottom: 18 }}>
          <div style={{ width: 96, flex: 'none' }}><Cover b={cur} /></div>
          <div style={{ display: 'grid', gap: 8, alignContent: 'start', flex: 1 }}>
            <input class="field" value={title} onInput={e => setTitle(e.target.value)} aria-label="Title" />
            <input class="field" value={author} placeholder="Author" onInput={e => setAuthor(e.target.value)} aria-label="Author" />
          </div>
        </div>
        {cur.description && <p class="descr">{cur.description}</p>}
        <div class="group" style={{ padding: 16 }}>
          <dl>
            <dt>Format</dt><dd>{formatLabel(cur.format)}</dd>
            <dt>File</dt><dd>{cur.fileName}</dd>
            <dt>Size</dt><dd>{fmtSize(cur.size)}</dd>
            {cur.publisher && <><dt>Publisher</dt><dd>{cur.publisher}</dd></>}
            {cur.language && <><dt>Language</dt><dd>{cur.language}</dd></>}
            <dt>Progress</dt><dd>{pct(cur) ?? 'New'}</dd>
            <dt>Added</dt><dd>{new Date(cur.addedAt).toLocaleDateString()}</dd>
          </dl>
        </div>
      </div>
    </Sheet>
  )
}
function RemoveSheet({ ids, onClose }) {
  const s = useStore()
  const n = ids.length
  const t = n === 1 ? `“${s.books.find(b => b.id === ids[0])?.title}”` : `${n} books`
  return (
    <Sheet title="Remove" onClose={onClose}>
      <p class="muted" style={{ marginTop: 0 }}>Remove {t} from this device? Highlights, notes and bookmarks for {n === 1 ? 'it' : 'them'} are removed too. This can’t be undone.</p>
      <div class="group">
        <button class="row danger" onClick={async () => { await removeBooks(ids); onClose(); toast('Removed') }}><span class="grow">Remove {n === 1 ? 'Book' : `${n} Books`}</span><I n="trash" /></button>
      </div>
    </Sheet>
  )
}

/* ---------- Home ---------- */
const dayKey = off => { const d = new Date(); d.setDate(d.getDate() - off); return today(d) }
function streak(stats, goal) {
  let n = 0
  const hit = k => (stats[k] ?? 0) >= goal * 60
  let off = hit(dayKey(0)) ? 0 : 1
  while (hit(dayKey(off))) { n++; off++ }
  return n
}
function GoalCard({ s, onEdit }) {
  const secs = s.stats[today()] ?? 0
  const mins = Math.floor(secs / 60)
  const frac = Math.min(1, secs / (s.goal * 60))
  const C = 2 * Math.PI * 42
  const days = [6, 5, 4, 3, 2, 1, 0].map(off => { const d = new Date(); d.setDate(d.getDate() - off); return { l: 'SMTWTFS'[d.getDay()], hit: (s.stats[today(d)] ?? 0) >= s.goal * 60, today: off === 0 } })
  const year = new Date().getFullYear()
  const finished = s.books.filter(b => b.finished && new Date(b.finishedAt || 0).getFullYear() === year).length
  return (
    <button class="card" style={{ width: '100%', textAlign: 'left', display: 'block' }} onClick={onEdit}>
      <div class="goal">
        <div class="ring">
          <svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="42" fill="none" stroke="var(--fill)" stroke-width="9" />
            <circle cx="50" cy="50" r="42" fill="none" stroke="var(--accent)" stroke-width="9" stroke-linecap="round" stroke-dasharray={C} stroke-dashoffset={C * (1 - frac)} style={{ transition: 'stroke-dashoffset .6s' }} /></svg>
          <div class="lbl"><div><b>{mins}:{String(secs % 60).padStart(2, '0')}</b>of {s.goal} min</div></div>
        </div>
        <div style={{ display: 'grid', gap: 4 }}>
          <b style={{ fontSize: 17 }}>Today’s Reading</b>
          <span class="muted small">{frac >= 1 ? 'Goal met. Nice work.' : `${Math.max(0, s.goal - mins)} min to go`}</span>
          <span class="small"><b>{streak(s.stats, s.goal)}</b> <span class="muted">day streak · </span><b>{finished}</b> <span class="muted">finished in {year}</span></span>
        </div>
      </div>
      <div class="week">{days.map((d, k) => <span key={k}><i class={d.hit ? 'hit' : ''} style={d.today ? { boxShadow: '0 0 0 2px var(--accent)' } : null}>{d.hit ? '✓' : ''}</i>{d.l}</span>)}</div>
    </button>
  )
}
function GoalSheet({ onClose }) {
  const s = useStore()
  return (
    <Sheet title="Reading Goals" onClose={onClose}>
      <p class="muted" style={{ marginTop: 0 }}>Time counts while a book is open and you're reading or listening.</p>
      <div class="group" style={{ padding: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <button class="circle" onClick={() => setGoal(Math.max(1, s.goal - (s.goal > 10 ? 5 : 1)))} aria-label="Less">−</button>
        <div style={{ textAlign: 'center' }}><b style={{ fontSize: 34 }}>{s.goal}</b><div class="muted small">minutes a day</div></div>
        <button class="circle" onClick={() => setGoal(Math.min(240, s.goal + (s.goal >= 10 ? 5 : 1)))} aria-label="More">+</button>
      </div>
    </Sheet>
  )
}
function Home({ s, openBook, actions, pick }) {
  const [goal, setGoalOpen] = useState(false)
  const reading = s.books.filter(b => b.openedAt && !b.finished).sort((a, b) => b.openedAt - a.openedAt)
  const want = s.books.filter(b => b.wantToRead && !b.finished)
  const recent = [...s.books].sort((a, b) => b.addedAt - a.addedAt).slice(0, 12)
  const finished = s.books.filter(b => b.finished).sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
  return (
    <div class="screen"><div class="wrap">
      <div class="navrow"><button class="circle" aria-label="Import books" onClick={pick}><I n="plus" /></button></div>
      <h1 class="largetitle">Home</h1>
      {!s.books.length ? <Empty pick={pick} /> : <>
        {reading.length > 0 && <>
          <div class="section-h"><h2>Continue</h2></div>
          <div class="carousel">
            {reading.map(b => (
              <button class="hero" key={b.id} onClick={e => openBook(b, e)}>
                <Cover b={b} />
                <b>{b.title}</b>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span class="muted small">{pct(b)}</span>
                  <span class="dots" role="button" aria-label="More" onClick={e => actions.open(b, e)}><I n="more" /></span>
                </div>
                <div class="bar"><i style={{ width: `${(b.progress || 0) * 100}%` }} /></div>
              </button>
            ))}
          </div>
        </>}
        <div class="section-h"><h2>Reading Goals</h2></div>
        <GoalCard s={s} onEdit={() => setGoalOpen(true)} />
        {want.length > 0 && <Row title="Want to Read" books={want} openBook={openBook} />}
        <Row title="Recently Added" books={recent} openBook={openBook} />
        {finished.length > 0 && <Row title="Finished" books={finished} openBook={openBook} />}
      </>}
    </div>{goal && <GoalSheet onClose={() => setGoalOpen(false)} />}</div>
  )
}
const Row = ({ title, books, openBook }) => (
  <>
    <div class="section-h"><h2>{title} <I n="chevR" size={18} /></h2></div>
    <div class="carousel">
      {books.map(b => <button class="mini" key={b.id} onClick={e => openBook(b, e)}><Cover b={b} /><b>{b.title}</b><span class="muted small">{pct(b) ?? b.author}</span></button>)}
    </div>
  </>
)
const Empty = ({ pick }) => (
  <div class="empty">
    <I n="library" size={56} />
    <h3>Your library is empty</h3>
    <p style={{ margin: 0, maxWidth: 340 }}>Import EPUB, PDF, Kindle (MOBI/AZW3), FB2, comics (CBZ), Word, Markdown, web pages or text files. Books stay on this device.</p>
    <button class="btn" onClick={pick}><I n="import" /> Import Books</button>
  </div>
)

/* ---------- Library ---------- */
function Library({ s, openBook, actions, pick, coll, setColl }) {
  const [edit, setEdit] = useState(false)
  const [sel, setSel] = useState([])
  const [menu, setMenu] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const books = sortBooks(s.books.filter(b => inCollection(b, coll)), s.lib.sort)
  const custom = s.collections.find(c => c.id === coll)
  const title = coll === 'all' ? 'Library' : (BUILTIN.find(c => c.id === coll)?.name ?? custom?.name ?? 'Library')
  const tap = (b, e) => edit ? setSel(x => x.includes(b.id) ? x.filter(y => y !== b.id) : [...x, b.id]) : openBook(b, e)
  const sortLabel = { recent: 'Recent', title: 'Title', author: 'Author', added: 'Date Added' }
  const moreItems = [
    { label: 'Select', icon: 'checkC', on: () => { setEdit(true); setSel([]) } },
    { label: s.lib.view === 'grid' ? 'View as List' : 'View as Grid', icon: s.lib.view === 'grid' ? 'list' : 'grid', on: () => setLib({ view: s.lib.view === 'grid' ? 'list' : 'grid' }) },
    '-',
    ...Object.entries(sortLabel).map(([k, l]) => ({ label: (s.lib.sort === k ? '✓ ' : '') + 'Sort by ' + l, icon: 'sort', on: () => setLib({ sort: k }) })),
    ...(custom ? ['-', { label: 'Rename Collection', icon: 'edit', on: () => setRenaming(custom) }, { label: 'Delete Collection', icon: 'trash', danger: true, on: () => { deleteCollection(custom.id); setColl('all') } }] : []),
  ]
  return (
    <div class="screen"><div class="wrap">
      <div class="navrow">
        {edit ? <>
          <button class="pillbtn" onClick={() => setSel(sel.length === books.length ? [] : books.map(b => b.id))}>{sel.length === books.length ? 'Deselect All' : 'Select All'}</button>
          <span class="spacer" /><button class="pillbtn accent" onClick={() => setEdit(false)}>Done</button>
        </> : <>
          <button class="circle" aria-label="Import books" onClick={pick}><I n="plus" /></button>
          <button class="circle" aria-label="More" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right, y: r.bottom }) }}><I n="more" /></button>
        </>}
      </div>
      <h1 class="largetitle">{edit ? `${sel.length} Selected` : title}</h1>
      <div class="chips">
        {[...BUILTIN, ...s.collections].map(c => (
          <button key={c.id} class={'chip' + (coll === c.id ? ' on' : '')} onClick={() => setColl(c.id)}>{c.name}</button>
        ))}
        <button class="chip" onClick={() => actions.setSheet({ type: 'newcoll' })}><I n="plus" size={16} /> New</button>
      </div>
      {!s.books.length ? <Empty pick={pick} /> : !books.length ? <div class="empty"><h3>No books here yet</h3><p style={{ margin: 0 }}>Use a book’s ••• menu to add it.</p></div> :
        s.lib.view === 'grid' ? (
          <div class="grid">
            {books.map(b => (
              <div key={b.id} class={'tile' + (sel.includes(b.id) ? ' sel' : '')}>
                <button style={{ position: 'relative' }} onClick={e => tap(b, e)} aria-label={b.title}>
                  <Cover b={b} />{edit && <span class="check">{sel.includes(b.id) && <I n="check" size={14} style={{ color: '#fff', strokeWidth: 3 }} />}</span>}
                </button>
                <div class="meta">
                  {b.finished ? <span class="badge done">Finished</span> : b.progress ? <span class="pct">{pct(b)}</span> : <span class="badge">NEW</span>}
                  {!edit && <button class="dots" aria-label="More" onClick={e => actions.open(b, e)}><I n="more" /></button>}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div class="list">
            {books.map(b => (
              <div key={b.id} class={'lrow' + (sel.includes(b.id) ? ' sel' : '')}>
                <button style={{ display: 'flex', gap: 14, alignItems: 'center', flex: 1, textAlign: 'left' }} onClick={e => tap(b, e)}>
                  <Cover b={b} />
                  <span class="tt"><b>{b.title}</b><span class="muted small">{b.author || formatLabel(b.format)}</span><span class="muted small">{pct(b) ?? 'New'} · {formatLabel(b.format)}</span></span>
                </button>
                {edit ? <span class="check" style={{ position: 'static', borderColor: 'var(--ink3)' }}>{sel.includes(b.id) && <I n="check" size={14} style={{ color: '#fff', strokeWidth: 3 }} />}</span>
                  : <button class="dots" aria-label="More" onClick={e => actions.open(b, e)}><I n="more" /></button>}
              </div>
            ))}
          </div>
        )}
      {edit && sel.length > 0 && (
        <div class="tabbar" style={{ padding: 6 }}>
          <button style={{ width: 'auto', padding: '0 18px', fontSize: 15 }} onClick={() => actions.setSheet({ type: 'collect', ids: sel })}><I n="folderPlus" /></button>
          <button style={{ width: 'auto', padding: '0 18px', fontSize: 15 }} onClick={() => { sel.forEach(id => updateBook(id, { finished: true, finishedAt: Date.now() })); setEdit(false) }}><I n="finished" /></button>
          <button style={{ width: 'auto', padding: '0 18px', fontSize: 15, color: 'var(--red)' }} onClick={() => { actions.setSheet({ type: 'remove', ids: sel }); setEdit(false) }}><I n="trash" /></button>
        </div>
      )}
    </div>
      {menu && <PopMenu at={menu} onClose={() => setMenu(null)} items={moreItems} />}
      {renaming && <RenameSheet c={renaming} onClose={() => setRenaming(null)} />}
    </div>
  )
}
function RenameSheet({ c, onClose }) {
  const [v, setV] = useState(c.name)
  return (
    <Sheet title="Rename Collection" onClose={onClose}>
      <form onSubmit={e => { e.preventDefault(); if (v.trim()) renameCollection(c.id, v.trim()); onClose() }} style={{ display: 'flex', gap: 8 }}>
        <input class="field" value={v} onInput={e => setV(e.target.value)} autoFocus />
        <button class="btn" style={{ height: 44 }}>Save</button>
      </form>
    </Sheet>
  )
}
function NewCollSheet({ onClose, setColl }) {
  const [v, setV] = useState('')
  return (
    <Sheet title="New Collection" onClose={onClose}>
      <form onSubmit={async e => { e.preventDefault(); if (!v.trim()) return; const c = await addCollection(v); setColl(c.id); onClose() }} style={{ display: 'flex', gap: 8 }}>
        <input class="field" placeholder="Name" value={v} onInput={e => setV(e.target.value)} autoFocus />
        <button class="btn" style={{ height: 44 }}>Create</button>
      </form>
    </Sheet>
  )
}

/* ---------- Search ---------- */
function Search({ s, openBook, actions, goColl }) {
  const [q, setQ] = useState('')
  const t = q.trim().toLowerCase()
  const res = t ? s.books.filter(b => `${b.title} ${b.author} ${b.fileName}`.toLowerCase().includes(t)) : []
  const colls = [...BUILTIN.slice(1), ...s.collections]
  return (
    <div class="screen"><div class="wrap">
      <div class="navrow" />
      <h1 class="largetitle">Search</h1>
      <label class="searchbox"><I n="search" size={18} /><input type="search" placeholder="Titles and authors in your library" value={q} onInput={e => setQ(e.target.value)} /></label>
      {t ? (
        <div class="list" style={{ marginTop: 12 }}>
          {res.length ? res.map(b => (
            <div class="lrow" key={b.id}>
              <button style={{ display: 'flex', gap: 14, alignItems: 'center', flex: 1, textAlign: 'left' }} onClick={e => openBook(b, e)}>
                <Cover b={b} /><span class="tt"><b>{b.title}</b><span class="muted small">{b.author}</span><span class="muted small">{pct(b) ?? 'New'} · {formatLabel(b.format)}</span></span>
              </button>
              <button class="dots" onClick={e => actions.open(b, e)} aria-label="More"><I n="more" /></button>
            </div>
          )) : <p class="muted">No books match “{q}”.</p>}
        </div>
      ) : (
        <>
          <div class="section-h"><h2>Browse Collections</h2></div>
          <div class="group" style={{ background: 'var(--card)' }}>
            {colls.map(c => (
              <button class="row" key={c.id} onClick={() => goColl(c.id)}>
                <I n={c.id === 'pdfs' ? 'pdf' : c.id === 'want' ? 'wantTo' : c.id === 'finished' ? 'finished' : c.id === 'books' ? 'book' : 'folder'} />
                <span class="grow">{c.name}</span><span class="muted">{s.books.filter(b => inCollection(b, c.id)).length}</span><I n="chevR" size={16} />
              </button>
            ))}
          </div>
        </>
      )}
    </div></div>
  )
}

/* ---------- App ---------- */
export function App() {
  const s = useStore()
  const [tab, setTab] = useState(() => (location.hash.slice(1) || 'home'))
  const [coll, setColl] = useState('all')
  const [reading, setReading] = useState(null)
  const [drag, setDrag] = useState(false)
  const fileRef = useRef()
  const actions = useBookActions()
  const [extra, setExtra] = useState(null)
  actions.setSheet = sh => sh.type === 'newcoll' ? setExtra('newcoll') : actions._set(sh)
  useEffect(() => { init() }, [])
  useEffect(() => {
    const apply = () => {
      const a = s.settings.appearance
      document.documentElement.dataset.theme = a === 'auto' ? '' : a
    }
    apply()
  }, [s.settings.appearance])
  useEffect(() => { history.replaceState(null, '', '#' + tab) }, [tab])
  useEffect(() => {
    const onPop = () => { if (reading) setReading(null) }
    addEventListener('popstate', onPop); return () => removeEventListener('popstate', onPop)
  }, [reading])
  useEffect(() => {
    const over = e => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) { e.preventDefault(); setDrag(true) } }
    const leave = e => { if (!e.relatedTarget) setDrag(false) }
    const drop = e => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) importFiles([...e.dataTransfer.files], customColl()) }
    addEventListener('dragover', over); addEventListener('dragleave', leave); addEventListener('drop', drop)
    return () => { removeEventListener('dragover', over); removeEventListener('dragleave', leave); removeEventListener('drop', drop) }
  })
  const customColl = () => s.collections.some(c => c.id === coll) && tab === 'library' ? coll : null
  const pick = () => fileRef.current.click()
  const openBook = (b) => { history.pushState(null, '', '#read'); setReading(b.id) }
  const closeBook = () => { if (location.hash === '#read') history.back(); else setReading(null) }
  if (!s.ready) return null
  const book = reading && s.books.find(b => b.id === reading)
  return (
    <>
      {tab === 'home' && <Home s={s} openBook={openBook} actions={actions} pick={pick} />}
      {tab === 'library' && <Library s={s} openBook={openBook} actions={actions} pick={pick} coll={coll} setColl={setColl} />}
      {tab === 'search' && <Search s={s} openBook={openBook} actions={actions} goColl={c => { setColl(c); setTab('library') }} />}
      <nav class="tabbar">
        {[['home', 'Home', 'home'], ['library', 'Library', 'library'], ['search', 'Search', 'search']].map(([k, l, ic]) => (
          <button key={k} class={tab === k ? 'on' : ''} onClick={() => { setTab(k); if (k === 'library' && tab === 'library') setColl('all') }}><I n={ic} />{l}</button>
        ))}
      </nav>
      <input ref={fileRef} type="file" multiple accept={ACCEPT} hidden onChange={e => { importFiles([...e.target.files], customColl()); e.target.value = '' }} />
      {actions.ui}
      {extra === 'newcoll' && <NewCollSheet onClose={() => setExtra(null)} setColl={c => { setColl(c); setTab('library') }} />}
      {book && <Reader key={book.id} book={book} onClose={closeBook} />}
      {drag && <div class="dropzone">Drop books to import</div>}
      {s.toast && <div class="toast" role="status">{s.toast}</div>}
    </>
  )
}
