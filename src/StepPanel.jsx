import { useEffect, useState } from 'react'
import { Crosshair, Download, FileBox, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CommitInput } from './ModePanels'
import { gapLimit } from './flange-frame'

const unitNames = { mm: 'Millimetres', cm: 'Centimetres', m: 'Metres', inch: 'Inches', ft: 'Feet', mixed: 'Several units' }
const fileSize = (bytes) => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB'
const number = (value, places) => value.toLocaleString('en-US', { maximumFractionDigits: places })

// An imported STEP file: what it is, the unit it was written in and the size it was read as.
// info: the mesh result ({ unit, size, volume, area }), or null while it is being read.
export function StepPanel({ data, info, onExport, building, exporting, error }) {
  const converted = info?.unit && info.unit !== 'mm'
  return (
    <section className="panel mode-panel">
      <div className="panel-heading mode-panel-title"><FileBox size={16} /><h2>STEP file</h2><span className="object-count">mm</span></div>
      <div className="mode-panel-body cad-form">
        <dl className="step-facts">
          <div><dt>File</dt><dd title={data.file}>{data.file}</dd></div>
          <div><dt>File size</dt><dd>{fileSize(data.bytes)}</dd></div>
          {info && <>
            <div><dt>Unit in the file</dt><dd>{info.unit ? unitNames[info.unit] ?? info.unit : 'Not stated'}</dd></div>
            <div><dt>Size X × Y × Z</dt><dd>{info.size.map((value) => number(value, 3)).join(' × ')} mm</dd></div>
            <div><dt>Volume</dt><dd>{number(info.volume / 1000, 2)} cm³</dd></div>
            <div><dt>Surface area</dt><dd>{number(info.area / 100, 2)} cm²</dd></div>
          </>}
        </dl>
        {!info && !error && <p className="mode-copy">Reading the STEP file…</p>}
        {error && <p className="cad-error" role="alert">{error}</p>}
        {converted && info.unit !== 'mixed' && <p className="mode-copy">Converted to millimetres.</p>}
        {info && !info.unit && <p className="mode-copy">The file does not name its unit, so it was read as millimetres. Check the size against the drawing.</p>}
        <Button type="button" className="w-full" variant="outline" disabled={building || exporting || Boolean(error)} onClick={onExport}><Download size={15} /> {exporting ? 'Preparing STEP…' : 'Export STEP solid'}</Button>
        <p className="mode-copy">The file is kept inside the project, so the original is not needed to open it again.</p>
      </div>
    </section>
  )
}

const steps = [
  { id: 'face', label: 'Mounting face', hint: 'Click the flat face the part mounts on.' },
  { id: 'centre', label: 'Centre', hint: 'Click the centre bore, or a round edge around the centre.' },
  { id: 'direction', label: 'Direction', hint: 'Click a bolt hole or a flat side to point X at.' },
]
const sources = { face: 'Middle of the face', cylinder: 'Hole or round edge', default: 'Not picked', side: 'Flat side' }
const point = (values) => values.map((value) => number(Math.round(value * 1000) / 1000 + 0, 3)).join(', ')

// The flange's mounting frame, picked in the viewport one step at a time, and the part set against it.
// flange: { frame, fit } or null. picking: the step being picked, or null. parts: what can be fitted.
export function FlangePanel({ flange, picking, onPick, onFit, onClear, parts, ready, locked, missing }) {
  const [message, setMessage] = useState('')
  useEffect(() => setMessage(''), [flange])
  const { frame, fit } = flange ?? {}
  const values = frame && { face: 'Normal ' + point(frame.z), centre: sources[frame.centre], direction: sources[frame.direction] }
  const commit = (key, limit) => (value) => {
    const next = value ?? 0
    if (!Number.isFinite(next) || Math.abs(next) > limit) return setMessage((key === 'gap' ? 'Gap' : 'Turn') + ' must be a number from -' + limit + ' to ' + limit + '.')
    setMessage('')
    onFit({ [key]: next })
  }
  return (
    <section className="panel mode-panel">
      <div className="panel-heading mode-panel-title"><Crosshair size={16} /><h2>Mounting frame</h2></div>
      <div className="mode-panel-body cad-form">
        <div className="flange-steps">
          {steps.map(({ id, label }) => <Button key={id} type="button" variant="outline" aria-pressed={picking === id} disabled={!ready || locked || (id !== 'face' && !frame)}
            onClick={() => onPick(picking === id ? null : id)}><span>{label}</span><small>{values?.[id] ?? 'Not picked'}</small></Button>)}
        </div>
        {picking && <p className="mode-copy" role="status">{steps.find(({ id }) => id === picking).hint} Esc stops.</p>}
        {!frame && !picking && <p className="mode-copy">Pick the mounting face, its centre and a reference direction to set a part against this flange.</p>}
        {frame && <>
          <dl className="step-facts"><div><dt>Origin (mm)</dt><dd>{point(frame.origin)}</dd></div><div><dt>X direction</dt><dd>{point(frame.x)}</dd></div></dl>
          <label className="flange-field">Fitted part
            <select value={fit.part ?? ''} disabled={locked} onChange={(event) => onFit({ part: event.target.value || null })}>
              <option value="">None</option>
              {parts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {fit.part && <>
            <label className="flange-field">Turn about Z (°)<CommitInput value={fit.turn} label="Turn about Z in degrees" disabled={locked} onCommit={commit('turn', 360)} /></label>
            <label className="flange-field">Gap from the face (mm)<CommitInput value={fit.gap} label="Gap from the face in mm" disabled={locked} onCommit={commit('gap', gapLimit)} /></label>
            <label className="trace-check"><input type="checkbox" checked={fit.flip} disabled={locked} onChange={(event) => onFit({ flip: event.target.checked })} /> Upside down</label>
            {missing && <p className="cad-error" role="alert">{missing}</p>}
          </>}
          {message && <p className="cad-error" role="alert">{message}</p>}
          <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={onClear}><Trash2 size={14} /> Clear frame</Button>
        </>}
      </div>
    </section>
  )
}
