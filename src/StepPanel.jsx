import { useEffect, useState } from 'react'
import { CircleDot, Crosshair, Download, FileBox, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CommitInput } from './ModePanels'
import { gapLimit } from './flange-frame'
import { holeLimits } from './hole-check'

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
  const hint = steps.find(({ id }) => id === picking)?.hint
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
        {hint && <p className="mode-copy" role="status">{hint} Esc stops.</p>}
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

export const holeColors = { ok: '#6fd695', off: '#ff7b72', missing: '#ff7b72', extra: '#f3bd5b', picked: '#9db2ff' }
const signed = (value) => (value <= -0.005 ? '−' : '+') + Math.abs(value).toFixed(2)
const diameter = ({ radius }) => 'Ø' + number(radius * 2, 2)

// The bolt holes picked on the flange, checked against the fitted part's. result: from compareHoles, or
// null while there is nothing to compare. holes: { picked, centre, angle }. partName: the fitted part.
export function HolePanel({ holes, result, picking, onPick, onAlike, onChange, ready, locked, partName }) {
  const [message, setMessage] = useState('')
  useEffect(() => setMessage(''), [holes])
  const commit = (key, name) => (value) => {
    if (!Number.isFinite(value) || value === null || value < 0 || value > holeLimits[key]) return setMessage(name + ' must be a number from 0 to ' + holeLimits[key] + '.')
    setMessage('')
    onChange({ [key]: value })
  }
  const { picked } = holes
  const count = (state) => result.rows.filter((row) => row.state === state).length
  return (
    <section className="panel mode-panel">
      <div className="panel-heading mode-panel-title"><CircleDot size={16} /><h2>Hole check</h2>{picked.length > 0 && <span className="object-count">{picked.length}</span>}</div>
      <div className="mode-panel-body cad-form">
        <div className="flange-steps">
          <Button type="button" variant="outline" aria-pressed={picking} disabled={!ready || locked} onClick={() => onPick(!picking)}><span>Flange holes</span><small>{picked.length ? picked.length + ' picked' : 'Not picked'}</small></Button>
        </div>
        {picking && <p className="mode-copy" role="status">Click each hole to check. Click it again to leave it out. Esc stops.</p>}
        {!picked.length && !picking && <p className="mode-copy">Pick the flange holes the fitted part must line up with.</p>}
        {picked.length > 0 && <div className="hole-actions">
          <Button type="button" variant="ghost" size="sm" disabled={!ready || locked} onClick={onAlike}>Add same size</Button>
          <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => onChange({ picked: [] })}><Trash2 size={14} /> Clear holes</Button>
        </div>}
        <label className="flange-field">Centre within (mm)<CommitInput value={holes.centre} label="Hole centre tolerance in mm" disabled={locked} onCommit={commit('centre', 'Centre tolerance')} /></label>
        <label className="flange-field">Axis within (°)<CommitInput value={holes.angle} label="Hole axis tolerance in degrees" disabled={locked} onCommit={commit('angle', 'Axis tolerance')} /></label>
        {message && <p className="cad-error" role="alert">{message}</p>}
        {picked.length > 0 && !partName && <p className="mode-copy">Choose a fitted part above to compare its holes.</p>}
        {result && picked.length > 0 && <>
          <p className={result.ok ? 'hole-result ok' : 'hole-result off'} role="status">{result.ok
            ? (picked.length === 1 ? 'The picked hole lines up with ' : 'All ' + picked.length + ' picked holes line up with ') + partName + '.'
            : [count('off') && count('off') + ' out of tolerance', count('missing') && count('missing') + ' without a partner'].filter(Boolean).join(', ') + ', of ' + picked.length + ' picked.'}</p>
          <div className="hole-table"><table>
            <thead><tr><th>#</th><th>Flange</th><th>Part</th><th>Off (mm)</th><th>X, Y (mm)</th><th>Axis (°)</th></tr></thead>
            <tbody>
              {result.rows.map(({ hole, state, match, offset, shift, tilt }, index) => <tr key={index} style={{ color: holeColors[state] }}>
                <td>{index + 1}</td><td>{diameter(hole)}</td>{match
                  ? <><td>{diameter(match)}</td><td>{offset.toFixed(2)}</td><td>{shift.map(signed).join(', ')}</td><td>{tilt.toFixed(2)}</td></>
                  : <td colSpan={4}>No hole here</td>}
              </tr>)}
            </tbody>
          </table></div>
          {result.extra.length > 0 && <p className="mode-copy">{partName} also has {result.extra.length === 1 ? '1 hole' : result.extra.length + ' holes'} on this side with no picked flange hole: {result.extra.map(diameter).join(', ')}.</p>}
        </>}
      </div>
    </section>
  )
}
