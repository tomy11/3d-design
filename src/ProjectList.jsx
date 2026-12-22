import { useState } from 'react'
import { Copy, FileInput, FilePlus2, FolderKanban, FolderOpen, Pencil, Search, Trash2, X } from 'lucide-react'
import { IconButton } from './InspectPanels'
import { RenameField } from './RenameField'
import { projectNameLimit } from './autosave'

const filters = [['all', 'All'], ['new', 'Created'], ['import', 'Imported']]
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' })

function ago(time) {
  const seconds = (time - Date.now()) / 1000
  for (const [unit, size] of [['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (seconds <= -size) return relative.format(Math.ceil(seconds / size), unit)
  }
  return 'just now'
}

const count = (number, what) => number + ' ' + what + (number === 1 ? '' : 's')

// The projects this browser keeps (see autosave.js): click one to switch to it. locked: the open project
// cannot be left right now.
export function ProjectList({ projects, locked, onOpen, onNew, onOpenFile, onRename, onDuplicate, onDelete }) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState(null)
  const needle = query.trim().toLowerCase()
  const shown = projects.filter(({ name, origin, file }) => (filter === 'all' || origin === filter) && (name + ' ' + (file ?? '')).toLowerCase().includes(needle))
  return <>
    <div className="project-tools">
      <button disabled={locked} onClick={onNew}><FilePlus2 size={14} /> New</button>
      <button disabled={locked} onClick={onOpenFile}><FolderOpen size={14} /> Open file…</button>
    </div>
    <div className="project-filters" role="group" aria-label="Show projects">
      {filters.map(([id, label]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
    </div>
    {projects.length > 5 && <label className="parts-search"><Search size={13} />
      <input type="search" placeholder="Find a project" aria-label="Find a project" value={query} onChange={(event) => setQuery(event.target.value)} />
      {query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={12} /></button>}
    </label>}
    <ul className="parts-list">
      {shown.map((project) => {
        const { id, name, origin, file, parts, programs, thumb, savedAt, empty, current, elsewhere } = project
        const Icon = origin === 'import' ? FileInput : FolderKanban
        return <li key={id} className={'parts-row' + (current ? ' active' : '')} aria-current={current ? 'true' : undefined}>
          <button className="parts-open" disabled={locked || elsewhere} onClick={() => !current && onOpen(id)}
            title={current ? name + ' is open' : elsewhere ? name + ' is open in another tab' : 'Open ' + name + (file ? ' (from ' + file + ')' : '')}>
            <span className="parts-thumb">{thumb ? <img src={thumb} alt="" /> : <Icon size={20} />}</span>
            <span className="parts-text">
              {renaming === id ? null : <strong>{name}</strong>}
              {Boolean(programs || parts) && <small>{[programs && count(programs, 'program'), parts && count(parts, 'part')].filter(Boolean).join(' · ')}</small>}
              <small><Icon size={11} /> {empty ? 'New' : ago(savedAt)}
                {current && <span className="parts-badge">Open</span>}{elsewhere && <span className="parts-badge">Other tab</span>}</small>
            </span>
          </button>
          {renaming === id && <RenameField label="Project name" limit={projectNameLimit} name={name} onDone={(next) => {
            setRenaming(null)
            if (next !== null && next !== name) onRename(id, next)
          }} />}
          {renaming !== id && <div className="parts-actions">
            <IconButton label={'Rename ' + name} disabled={elsewhere} onClick={() => setRenaming(id)}><Pencil size={13} /></IconButton>
            <IconButton label={'Duplicate ' + name} disabled={locked || empty} onClick={() => onDuplicate(id)}><Copy size={13} /></IconButton>
            <IconButton label={current ? 'Open another project to delete ' + name : 'Delete ' + name} disabled={locked || current || elsewhere} onClick={() => onDelete(project)}><Trash2 size={13} /></IconButton>
          </div>}
        </li>
      })}
      {!shown.length && <li className="parts-empty">{needle ? 'No project matches “' + query + '”.' : filter === 'import' ? 'Projects opened from a file or started from a STEP file show here.' : 'No projects here yet.'}</li>}
    </ul>
  </>
}
