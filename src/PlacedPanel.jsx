import { AlertTriangle, ArrowDownToLine, Focus, MapPin, Move, RotateCcw, Target, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { IconButton, NumberField } from './InspectPanels'

// The CAD parts standing in the robot scene, and the place of the selected one. placed: [{ id, name,
// placement, problem }]. others: parts that could be placed. handle is 'translate', 'rotate' or null.
// aim: { on, distance } in Teach mode, where a click on a hole moves the TCP in front of it, or null.
export function PlacedPanel({ placed, others, selected, onSelect, handle, onHandle, hits, locked, onPlace, onChange, onFloor, onFocus, onRemove, aim, onAim }) {
  const [wanted, setWanted] = useState('')
  const chosen = others.find(({ id }) => id === wanted) ?? others[0]
  const shown = placed.find(({ id }) => id === selected)
  const set = (field, at, value) => onChange({ ...shown.placement, [field]: shown.placement[field].map((old, index) => index === at ? value : old) })
  return (
    <section className="panel mode-panel" aria-label="Parts in the scene">
      <div className="panel-heading mode-panel-title"><MapPin size={16} /><h2>Parts in the scene</h2><span className="object-count">{placed.length}</span></div>
      <div className="mode-panel-body placed-body">
        {placed.map((part) => <button key={part.id} className="placed-row" aria-pressed={part.id === selected} onClick={() => onSelect(part.id === selected ? null : part.id)}>
          <span>{part.name}</span>{hits.some((hit) => hit.with === part.name) && <AlertTriangle size={14} aria-label="Collision" />}
        </button>)}
        {shown?.problem && <p className="cad-error" role="alert">{shown.problem}</p>}
        {shown && <>
          <div className="placed-actions">
            <IconButton label="Move with handles" aria-pressed={handle === 'translate'} disabled={locked} onClick={() => onHandle(handle === 'translate' ? null : 'translate')}><Move size={15} /></IconButton>
            <IconButton label="Turn with handles" aria-pressed={handle === 'rotate'} disabled={locked} onClick={() => onHandle(handle === 'rotate' ? null : 'rotate')}><RotateCcw size={15} /></IconButton>
            <IconButton label="Set on the floor" disabled={locked || Boolean(shown.problem)} onClick={onFloor}><ArrowDownToLine size={15} /></IconButton>
            <IconButton label={'Focus ' + shown.name} onClick={onFocus}><Focus size={15} /></IconButton>
            <IconButton label={'Take ' + shown.name + ' out of the scene'} disabled={locked} onClick={onRemove}><Trash2 size={15} /></IconButton>
          </div>
          {[['position', 'Position', 'mm'], ['rotation', 'Rotation', '°']].map(([field, label, unit]) => <div key={field}>
            <div className="field-label">{label}<span>{unit}</span></div>
            <fieldset className="number-grid placed-fields" disabled={locked}>
              {['x', 'y', 'z'].map((axis, at) => <NumberField key={axis} axis={axis} name={'Part ' + field} value={shown.placement[field][at]} onCommit={(value) => set(field, at, value)} />)}
            </fieldset>
          </div>)}
          <p className="mode-copy">Where the part's origin is in the robot base frame, the same as TCP poses.{aim && ' Click the part\'s name again to get the TCP handle back.'}</p>
        </>}
        {aim && placed.length > 0 && <div className="placed-aim">
          <Button type="button" size="sm" variant="outline" aria-pressed={aim.on} disabled={locked} onClick={() => onAim({ on: !aim.on })}><Target size={14} /> {aim.on ? 'Click a hole…' : 'Aim TCP at a hole'}</Button>
          <NumberField axis="z" name="Distance from the hole" value={aim.distance} onCommit={(value) => onAim({ distance: Math.min(1000, Math.max(0, value)) })} />
          <span>mm away</span>
        </div>}
        {others.length > 0 && <div className="placed-add">
          <select aria-label="Part to place" value={chosen.id} onChange={(event) => setWanted(event.target.value)}>
            {others.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => onPlace(chosen.id)}>Place</Button>
        </div>}
      </div>
    </section>
  )
}
