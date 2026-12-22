import { useEffect, useRef, useState } from 'react'
import { Box, Copy, FileBox, FolderKanban, MapPin, Pencil, Pin, Plus, ScanLine, Search, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { IconButton } from './InspectPanels'
import { editorKinds, kindLabels, nameLimit } from './part-library'

const kindIcons = { adapter: SlidersHorizontal, feature: Box, trace: ScanLine, step: FileBox }

// The project's parts on the left of the workbench: open one in CAD mode, add, copy, rename or delete
// parts, and choose the one mounted on the tool flange. locked: a preview is on screen or a part is
// rebuilding or being imported, so the list cannot change.
export function WorkspacePanel({ library, thumbs, cad, locked, onOpen, onCreate, onImport, onDuplicate, onRename, onDelete, onMount, onPlace }) {
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState(null)
  const [query, setQuery] = useState('')
  const menu = useRef(null)
  const stepInput = useRef(null)
  useEffect(() => {
    if (!adding) return
    const close = (event) => { if (!menu.current?.contains(event.target)) setAdding(false) }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [adding])
  const needle = query.trim().toLowerCase()
  const shown = needle ? library.parts.filter((part) => (part.name + ' ' + kindLabels[part.kind]).toLowerCase().includes(needle)) : library.parts

  return (
    <aside className="parts-panel panel" aria-label="Workspace">
      <div className="panel-heading">
        <FolderKanban size={16} /><h2>Workspace</h2><span className="object-count" title={library.parts.length + " parts"}>{library.parts.length}</span>
        <div className="parts-add" ref={menu}>
          <IconButton label="New part" aria-expanded={adding} disabled={locked} onClick={() => setAdding(!adding)}><Plus size={16} /></IconButton>
          {adding && <div className="parts-menu" role="menu">
            {editorKinds.map((kind) => {
              const Icon = kindIcons[kind]
              return <button key={kind} role="menuitem" onClick={() => { setAdding(false); onCreate(kind) }}><Icon size={14} /> {kindLabels[kind]}</button>
            })}
            <button role="menuitem" onClick={() => { setAdding(false); stepInput.current.click() }}><FileBox size={14} /> Import STEP…</button>
          </div>}
          <input ref={stepInput} type="file" accept=".step,.stp,.p21" hidden aria-label="STEP file" onChange={(event) => { const file = event.target.files?.[0]; if (file) onImport(file); event.target.value = '' }} />
        </div>
      </div>
      {library.parts.length > 5 && <label className="parts-search"><Search size={13} />
        <input type="search" placeholder="Find a part" aria-label="Find a part" value={query} onChange={(event) => setQuery(event.target.value)} />
        {query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={12} /></button>}
      </label>}
      <ul className="parts-list">
        {shown.map((part) => {
          const Icon = kindIcons[part.kind]
          const active = library.active === part.id
          const mounted = library.mounted === part.id
          return <li key={part.id} className={'parts-row' + (active ? ' active' : '')} aria-current={active && cad ? 'true' : undefined}>
            <button className="parts-open" disabled={locked} onClick={() => onOpen(part.id)} onDoubleClick={() => !locked && setRenaming(part.id)}
              title={'Open ' + part.name + ' in CAD mode'}>
              <span className="parts-thumb">{thumbs[part.id] ? <img src={thumbs[part.id]} alt="" /> : <Icon size={20} />}</span>
              <span className="parts-text">
                {renaming === part.id ? null : <strong>{part.name}</strong>}
                <small><Icon size={11} /> {kindLabels[part.kind]}{mounted && <span className="parts-badge"><Pin size={10} /> On flange</span>}{part.placed && <span className="parts-badge"><MapPin size={10} /> In scene</span>}</small>
              </span>
            </button>
            {renaming === part.id && <RenameField name={part.name} onDone={(name) => {
              setRenaming(null)
              if (name !== null && name !== part.name) onRename(part.id, name)
            }} />}
            {renaming !== part.id && <div className="parts-actions">
              <IconButton label={mounted ? part.name + ' is on the tool flange' : 'Mount ' + part.name + ' on the tool flange'} aria-pressed={mounted} disabled={locked || mounted} onClick={() => onMount(part.id)}><Pin size={13} /></IconButton>
              <IconButton label={part.placed ? 'Show ' + part.name + ' in the robot scene' : 'Place ' + part.name + ' in the robot scene'} aria-pressed={Boolean(part.placed)} disabled={locked} onClick={() => onPlace(part.id)}><MapPin size={13} /></IconButton>
              <IconButton label={'Rename ' + part.name} disabled={locked} onClick={() => setRenaming(part.id)}><Pencil size={13} /></IconButton>
              <IconButton label={'Duplicate ' + part.name} disabled={locked} onClick={() => onDuplicate(part.id)}><Copy size={13} /></IconButton>
              <IconButton label={'Delete ' + part.name} disabled={locked || library.parts.length === 1} onClick={() => onDelete(part.id)}><Trash2 size={13} /></IconButton>
            </div>}
          </li>
        })}
        {!shown.length && <li className="parts-empty">No part matches “{query}”.</li>}
      </ul>
    </aside>
  )
}

// Enter or leaving the field keeps the name; Escape gives it up (onDone(null)).
function RenameField({ name, onDone }) {
  const [value, setValue] = useState(name)
  const done = useRef(false)
  const finish = (result) => {
    if (done.current) return
    done.current = true
    onDone(result)
  }
  return <input className="parts-rename" aria-label="Part name" autoFocus maxLength={nameLimit} value={value}
    onFocus={(event) => event.target.select()} onChange={(event) => setValue(event.target.value)}
    onBlur={() => finish(value.trim() ? value : null)}
    onKeyDown={(event) => {
      if (event.key === 'Enter') finish(value.trim() ? value : null)
      if (event.key === 'Escape') finish(null)
    }} />
}
