import { useEffect, useRef, useState } from 'react'
import { Bot, Box, ChevronDown, Copy, FileBox, FolderKanban, Grip, MapPin, Pencil, Pin, Plus, Route, ScanLine, Search, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { IconButton } from './InspectPanels'
import { ProjectList } from './ProjectList'
import { RenameField } from './RenameField'
import { editorKinds, kindLabels, nameLimit } from './part-library'
import { pickProgram, fps } from './program'
import { programNameLimit } from './robot-programs'

const kindIcons = { adapter: SlidersHorizontal, feature: Box, trace: ScanLine, step: FileBox }

function describeProgram({ keys }) {
  if (!keys.length) return 'No poses yet'
  const seconds = (keys.at(-1).frame - keys[0].frame) / fps
  return keys.length + (keys.length === 1 ? ' pose' : ' poses') + (keys.length > 1 ? ' · ' + Number(seconds.toFixed(1)) + ' s' : '')
}

// Calls close on a click outside the element of ref, or on Escape, while open.
function useDismiss(ref, open, close) {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!open) return
    const click = (event) => { if (!ref.current?.contains(event.target)) latest.current() }
    const key = (event) => { if (event.key === 'Escape' && !event.target.closest?.('.parts-rename')) latest.current() }
    window.addEventListener('pointerdown', click)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', click)
      window.removeEventListener('keydown', key)
    }
  }, [open, ref])
}

// What is in the open project, on the left of the workbench: the robot, its programs and the CAD parts.
// Clicking one opens it in the mode it is worked on in. Above them is the project's name, which opens the
// list of kept projects. workspace: the mode now shown, whose row is marked. programs: see
// robot-programs.js, filled in. locked: a preview is on screen or a part is rebuilding or being imported,
// so nothing here can change. projects: the props of the project list, or null in the desktop app, which
// has files only. listing: whether that list is open.
export function WorkspacePanel({ workspace, onMode, library, programs, onProgram, thumbs, locked, onOpen, onCreate, onImport, onDuplicate, onRename, onDelete, onMount, onPlace, projects, listing, onListing }) {
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState(null)
  const [query, setQuery] = useState('')
  const menu = useRef(null)
  const switcher = useRef(null)
  const stepInput = useRef(null)
  useDismiss(menu, adding, () => setAdding(false))
  useDismiss(switcher, listing, () => onListing(false))
  const needle = query.trim().toLowerCase()
  const shown = needle ? library.parts.filter((part) => (part.name + ' ' + kindLabels[part.kind]).toLowerCase().includes(needle)) : library.parts
  const leaving = (go) => (...args) => { onListing(false); go(...args) }

  return (
    <aside className="parts-panel panel" aria-label="Workspace">
      <div className="panel-heading"><FolderKanban size={16} /><h2>Workspace</h2></div>
      <div className="workspace-body">
      {projects && <div className="project-switcher" ref={switcher}>
        <button className="project-current" aria-expanded={listing} aria-label="Projects" title="Switch project" onClick={() => onListing(!listing)}>
          <strong>{projects.projects.find(({ current }) => current)?.name}</strong><ChevronDown size={15} />
        </button>
        {listing && <div className="project-popover">
          <ProjectList {...projects} onOpen={leaving(projects.onOpen)} onNew={leaving(projects.onNew)} onOpenFile={leaving(projects.onOpenFile)} />
        </div>}
      </div>}
      <div className="workspace-sections">
      <section aria-label="Robot">
        <div className="section-heading"><h3>Robot</h3></div>
        <ul className="parts-list">
          <li className={'parts-row' + (workspace === 'inspect' ? ' active' : '')} aria-current={workspace === 'inspect' ? 'true' : undefined}>
            <button className="parts-open item-open" title="Look over the robot in Inspect" onClick={() => onMode('inspect')}>
              <Bot size={17} /><span className="parts-text"><strong>UR10e</strong><small>Joints and pose</small></span>
            </button>
          </li>
        </ul>
      </section>
      <section aria-label="Programs">
        <div className="section-heading"><h3>Programs</h3>
          <IconButton label="New program" disabled={locked} onClick={() => onProgram.create()}><Plus size={16} /></IconButton></div>
        <ul className="parts-list">
          {programs.list.map((program) => {
            const { id, name } = program
            const open = programs.open === id
            const active = open && workspace === 'teach'
            return <li key={id} className={'parts-row' + (active ? ' active' : '')} aria-current={active ? 'true' : undefined}>
              <button className="parts-open item-open" disabled={locked} title={'Open ' + name + ' in Teach Mode'} onClick={() => onProgram.open(id)} onDoubleClick={() => !locked && setRenaming(id)}>
                <Route size={17} /><span className="parts-text">{renaming === id ? null : <strong>{name}</strong>}<small>{describeProgram(program)}</small></span>
              </button>
              {renaming === id ? <RenameField label="Program name" limit={programNameLimit} name={name} onDone={(next) => {
                setRenaming(null)
                if (next !== null && next !== name) onProgram.rename(id, next)
              }} /> : <div className="parts-actions">
                <IconButton label={'Rename ' + name} disabled={locked} onClick={() => setRenaming(id)}><Pencil size={13} /></IconButton>
                <IconButton label={'Duplicate ' + name} disabled={locked} onClick={() => onProgram.create(id)}><Copy size={13} /></IconButton>
                <IconButton label={'Delete ' + name} disabled={locked || programs.list.length === 1} onClick={() => onProgram.remove(id)}><Trash2 size={13} /></IconButton>
              </div>}
            </li>
          })}
          <li className={'parts-row' + (workspace === 'pick' ? ' active' : '')} aria-current={workspace === 'pick' ? 'true' : undefined}>
            <button className="parts-open item-open" title="Open the built-in Pick & Place example" onClick={() => onMode('pick')}>
              <Grip size={17} /><span className="parts-text"><strong>Pick & Place</strong><small>Built-in example · {pickProgram.at(-1).frame / fps} s</small></span>
            </button>
          </li>
        </ul>
      </section>
      <section aria-label="CAD parts">
        <div className="section-heading"><h3>CAD parts</h3>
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
          const active = library.active === part.id && workspace === 'cad'
          const mounted = library.mounted === part.id
          return <li key={part.id} className={'parts-row' + (active ? ' active' : '')} aria-current={active ? 'true' : undefined}>
            <button className="parts-open" disabled={locked} onClick={() => onOpen(part.id)} onDoubleClick={() => !locked && setRenaming(part.id)}
              title={'Open ' + part.name + ' in CAD mode'}>
              <span className="parts-thumb">{thumbs[part.id] ? <img src={thumbs[part.id]} alt="" /> : <Icon size={20} />}</span>
              <span className="parts-text">
                {renaming === part.id ? null : <strong>{part.name}</strong>}
                <small><Icon size={11} /> {kindLabels[part.kind]}{mounted && <span className="parts-badge"><Pin size={10} /> On flange</span>}{part.placed && <span className="parts-badge"><MapPin size={10} /> In scene</span>}</small>
              </span>
            </button>
            {renaming === part.id && <RenameField label="Part name" limit={nameLimit} name={part.name} onDone={(name) => {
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
      </section>
      </div>
      </div>
    </aside>
  )
}
