import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Box, Copy, Cylinder, Download, FlipHorizontal2, Layers, PenLine, Plus, RotateCcw, Square, Squircle, Trash2, CircleDot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { bodyTypes, defaultMaterial, describeStep, holeFaces, edgeSelections, featureLabels, holeCentres, holeHeads, materials, modifierTypes, newFeatureStep, newHead, nextFeatureId, partProperties, sketchPlanes, validateFeatures } from './feature-spec'

const addable = [
  { type: 'box', icon: Box },
  { type: 'cylinder', icon: Cylinder },
  { type: 'extrude', icon: Square },
  { type: 'hole', icon: CircleDot },
  { type: 'edge', icon: Squircle },
  { type: 'pattern', icon: Copy },
  { type: 'mirror', icon: FlipHorizontal2 },
]
const isModifier = (step) => modifierTypes.includes(step?.type)
const opLabels = { new: 'New body', fuse: 'Add (fuse)', cut: 'Subtract (cut)', intersect: 'Keep overlap (intersect)' }

const clone = (value) => JSON.parse(JSON.stringify(value))
const get = (object, path) => path.reduce((value, key) => value?.[key], object)
function set(object, path, value) {
  const next = clone(object)
  let target = next
  for (const key of path.slice(0, -1)) target = target[key]
  target[path.at(-1)] = value
  return next
}

// The step number an error message points at ("Step 3: ..." or "Step 3 (Hole) ..."), from 0.
export function failingStep(message) {
  const match = /^Step (\d+)\b/.exec(message ?? '')
  return match ? Number(match[1]) - 1 : null
}

const pointsText = (points) => points.map(([x, y]) => x + ', ' + y).join('\n')
function parsePoints(text) {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => line.split(/[\s,]+/).map(Number))
}

// The ordered steps of a feature part, and an editor for the selected step.
// onChange(spec, label) commits a change (one Undo step); the part rebuilds from the first step.
// stats: { volume, area, size } of the built part, or null while it builds. sketch draws an outline in the
// viewport: { start(options), finish(), undo(), cancel() } with sketch-overlay's options.
export function FeaturePanel({ spec, onChange, onExport, building, exporting, error, stats, sketch, locked = false }) {
  const { steps } = spec
  const [selected, setSelected] = useState(0)
  const index = Math.min(selected, steps.length - 1)
  const step = steps[index]
  const [draft, setDraft] = useState(step)
  const [texts, setTexts] = useState({})
  // The outline being drawn in the viewport, or null when not drawing.
  const [drawing, setDrawing] = useState(null)
  useEffect(() => { setDraft(step); setTexts({}) }, [step])
  // Leaving the step, or the panel, ends any drawing.
  useEffect(() => () => sketch?.cancel(), [step, sketch])

  const draftSpec = { ...spec, steps: steps.map((item, at) => (at === index ? draft : item)) }
  const changed = JSON.stringify(draft) !== JSON.stringify(step)
  const draftProblem = changed ? validateFeatures(draftSpec) : null
  const failing = failingStep(draftProblem?.message ?? error)
  const disabled = building || locked || Boolean(drawing)

  function commit(next, label, select = index) {
    setSelected(select)
    onChange({ ...spec, steps: next }, label)
  }

  function add(type) {
    const id = nextFeatureId(steps)
    const at = index + 1
    const step = newFeatureStep(type, id)
    // A pattern repeats the nearest body above it; a mirror starts with the whole part.
    if (type === 'pattern') step.source = steps.slice(0, at).findLast((item) => bodyTypes.includes(item.type) && item.op !== 'intersect')?.id ?? step.source
    commit([...steps.slice(0, at), step, ...steps.slice(at)], 'added ' + featureLabels[type].toLowerCase() + ' step', at)
  }

  // The first body is a new body and every later body combines with the part.
  const normalise = (list) => list.map((item, at) => isModifier(item) ? item : at === 0 ? { ...item, op: 'new' } : item.op === 'new' ? { ...item, op: 'fuse' } : item)

  function move(offset) {
    const to = index + offset
    const next = [...steps]
    ;[next[index], next[to]] = [next[to], next[index]]
    commit(normalise(next), 'step order', to)
  }

  function remove() {
    commit(normalise(steps.filter((_, at) => at !== index)), 'step deletion', Math.max(0, index - 1))
  }

  // A hole or edge finish can never be first: it needs a body to work on.
  const canMoveUp = index > 0 && !(index === 1 && isModifier(step))
  const canMoveDown = index < steps.length - 1 && !(index === 0 && isModifier(steps[1]))
  const canRemove = steps.length > 1 && !(index === 0 && isModifier(steps[1]))

  // A number field bound to a path in the draft. Blank or partial input stays as typed.
  function number(label, path, { min, step: increment = 'any', hint } = {}) {
    const key = path.join('.')
    const value = texts[key] ?? String(get(draft, path) ?? '')
    return <label key={key}>
      <span>{label}</span>
      <input type="number" inputMode="decimal" value={value} min={min} step={increment} disabled={disabled} title={hint}
        onChange={(event) => {
          setTexts({ ...texts, [key]: event.target.value })
          setDraft(set(draft, path, event.target.value === '' ? NaN : Number(event.target.value)))
        }} />
    </label>
  }

  function choice(label, path, options) {
    return <label key={path.join('.')}>
      <span>{label}</span>
      <select value={get(draft, path) ?? Object.keys(options)[0]} disabled={disabled} onChange={(event) => setDraft(set(draft, path, event.target.value))}>
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  }

  // Draws a new outline on this step's sketch plane through its position; Apply step keeps it.
  function startDrawing() {
    setDrawing([])
    sketch.start({
      plane: draft.plane ?? 'XY', at: draft.at, points: [],
      size: Math.max(60, ...(stats?.size ?? [0])) * 1.6,
      onChange: (points) => setDrawing(points),
      onFinish: (points) => {
        setDrawing(null)
        if (points.length < 3) return
        setTexts(({ points: _old, ...rest }) => rest)
        setDraft((current) => ({ ...current, profile: { shape: 'polygon', points } }))
      },
      onCancel: () => setDrawing(null),
    })
  }

  function fields() {
    if (!draft) return null
    // Body steps above this one that a pattern or mirror can repeat.
    const sources = Object.fromEntries(steps.slice(0, index).filter((item) => bodyTypes.includes(item.type) && item.op !== 'intersect')
      .map((item) => [item.id, steps.indexOf(item) + 1 + '. ' + featureLabels[item.type] + ' (' + item.id + ')']))
    if (draft.type === 'mirror') {
      return <>
        {choice('Mirror', ['source'], { part: 'Whole part so far', ...sources })}
        {choice('Across plane', ['plane'], { YZ: 'YZ (flips X)', XZ: 'XZ (flips Y)', XY: 'XY (flips Z)' })}
        {number('Plane offset', ['offset'], { hint: 'Where the mirror plane sits along its normal, in mm.' })}
      </>
    }
    if (draft.type === 'pattern') {
      return <>
        {choice('Repeat', ['source'], sources)}
        <label><span>Pattern</span>
          <select value={draft.kind} disabled={disabled} onChange={(event) => {
            const { id, type, source, count } = draft
            setDraft(event.target.value === 'linear' ? { id, type, source, kind: 'linear', count, spacing: [20, 0, 0] } : { id, type, source, kind: 'circular', count, axis: 'z', centre: [0, 0, 0], angle: 360 })
          }}>
            <option value="linear">In a line</option>
            <option value="circular">Around an axis</option>
          </select>
        </label>
        {number('Count (with original)', ['count'], { min: 2, step: 1 })}
        <span />
        {draft.kind === 'linear' ? <>
          {number('Spacing X', ['spacing', 0])}{number('Spacing Y', ['spacing', 1])}{number('Spacing Z', ['spacing', 2])}
        </> : <>
          {choice('Axis', ['axis'], { z: 'Z', x: 'X', y: 'Y' })}{number('Angle', ['angle'], { min: 1, hint: '360 spaces the copies evenly around the axis.' })}
          {number('Centre X', ['centre', 0])}{number('Centre Y', ['centre', 1])}{number('Centre Z', ['centre', 2])}
        </>}
      </>
    }
    if (draft.type === 'edge') {
      return <>
        {choice('Finish', ['kind'], { fillet: 'Round (fillet)', chamfer: 'Bevel (chamfer)' })}
        {number(draft.kind === 'fillet' ? 'Radius' : 'Chamfer size', ['distance'], { min: 0.1 })}
        {choice('Edges', ['edges'], edgeSelections)}
      </>
    }
    if (draft.type === 'hole') {
      const pattern = draft.pattern
      return <>
        {number('Diameter', ['diameter'], { min: 0.1 })}
        <label><span>Depth</span>
          <span className="feature-depth">
            <input type="number" inputMode="decimal" min="0.1" step="any" disabled={disabled || draft.depth === null}
              value={draft.depth === null ? '' : texts.depth ?? String(draft.depth)}
              onChange={(event) => { setTexts({ ...texts, depth: event.target.value }); setDraft({ ...draft, depth: event.target.value === '' ? NaN : Number(event.target.value) }) }} />
            <label className="feature-check"><input type="checkbox" checked={draft.depth === null} disabled={disabled}
              onChange={(event) => setDraft({ ...draft, depth: event.target.checked ? null : 5 })} /> Through</label>
          </span>
        </label>
        {choice('From face', ['face'], Object.fromEntries(Object.entries(holeFaces).map(([id, { label }]) => [id, label])))}
        <label><span>Hole type</span>
          <select value={draft.head?.type ?? 'plain'} disabled={disabled} onChange={(event) => {
            const { head: _old, ...rest } = draft
            const head = newHead(event.target.value, draft.diameter)
            setTexts(Object.fromEntries(Object.entries(texts).filter(([key]) => !key.startsWith('head.'))))
            setDraft(head ? { ...rest, head } : rest)
          }}>
            {Object.entries(holeHeads).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
        {draft.head && <>
          {number(holeHeads[draft.head.type] + ' diameter', ['head', 'diameter'], { min: 0.1, hint: 'Across the opening at the surface, in mm.' })}
          {draft.head.type === 'counterbore' ? number('Counterbore depth', ['head', 'depth'], { min: 0.1 }) : number('Countersink angle', ['head', 'angle'], { min: 30, hint: 'The full angle of the cone: 90° for metric flat head screws, 82° for inch.' })}
        </>}
        {number('Centre ' + 'XYZ'[holeFaces[draft.face ?? 'top'].plane[0]], ['at', 0])}
        {number('Centre ' + 'XYZ'[holeFaces[draft.face ?? 'top'].plane[1]], ['at', 1])}
        <label><span>Pattern</span>
          <select value={pattern.kind} disabled={disabled} onChange={(event) => {
            const kind = event.target.value
            setDraft({ ...draft, pattern: kind === 'circle' ? { kind, count: 6, diameter: 40 } : kind === 'grid' ? { kind, count: [2, 2], spacing: [20, 20] } : { kind } })
          }}>
            <option value="single">Single hole</option>
            <option value="circle">Bolt circle</option>
            <option value="grid">Grid</option>
          </select>
        </label>
        {pattern.kind === 'circle' && <>{number('Holes', ['pattern', 'count'], { min: 1, step: 1 })}{number('Circle diameter', ['pattern', 'diameter'], { min: 0.1 })}</>}
        {pattern.kind === 'grid' && <>
          {number('Columns', ['pattern', 'count', 0], { min: 1, step: 1 })}{number('Rows', ['pattern', 'count', 1], { min: 1, step: 1 })}
          {number('Spacing X', ['pattern', 'spacing', 0], { min: 0 })}{number('Spacing Y', ['pattern', 'spacing', 1], { min: 0 })}
        </>}
      </>
    }
    const body = <>
      {index === 0 ? <label><span>Boolean</span><input value={opLabels.new} disabled readOnly /></label>
        : choice('Boolean', ['op'], { fuse: opLabels.fuse, cut: opLabels.cut, intersect: opLabels.intersect })}
      <span />
      {number('Position X', ['at', 0])}{number('Position Y', ['at', 1])}{number(draft.type === 'extrude' ? 'Position Z' : 'Base Z', ['at', 2])}
      <span />
    </>
    if (draft.type === 'box') return <>{body}{number('Size X', ['size', 0], { min: 0.1 })}{number('Size Y', ['size', 1], { min: 0.1 })}{number('Size Z', ['size', 2], { min: 0.1 })}</>
    if (draft.type === 'cylinder') return <>{body}{number('Diameter', ['diameter'], { min: 0.1 })}{number('Height', ['height'], { min: 0.1 })}{choice('Axis', ['axis'], { z: 'Z (up)', x: 'X', y: 'Y' })}</>
    const { profile } = draft
    return <>
      {body}
      <label><span>Sketch plane</span>
        <select value={draft.plane ?? 'XY'} disabled={disabled} onChange={(event) => setDraft({ ...draft, plane: event.target.value })}>
          {Object.entries(sketchPlanes).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      </label>
      <span />
      <label><span>Sketch</span>
        <select value={profile.shape} disabled={disabled} onChange={(event) => {
          const shape = event.target.value
          setDraft({ ...draft, profile: shape === 'rect' ? { shape, width: 30, height: 10 } : shape === 'circle' ? { shape, diameter: 20 } : { shape, points: [[-10, -5], [10, -5], [0, 10]] } })
        }}>
          <option value="rect">Rectangle</option>
          <option value="circle">Circle</option>
          <option value="polygon">Outline points</option>
        </select>
      </label>
      {number('Distance', ['distance'], { hint: 'Negative distances go down from the sketch plane.' })}
      {profile.shape === 'rect' && <>{number('Width (' + (draft.plane === 'YZ' ? 'Y' : 'X') + ')', ['profile', 'width'], { min: 0.1 })}{number('Height (' + (draft.plane && draft.plane !== 'XY' ? 'Z' : 'Y') + ')', ['profile', 'height'], { min: 0.1 })}</>}
      {profile.shape === 'circle' && number('Diameter', ['profile', 'diameter'], { min: 0.1 })}
      <div className="feature-draw">
        {drawing ? <>
          <p className="mode-copy">Click on the grid to add corners ({drawing.length} so far). Click the first corner, double-click or press Enter to finish; Backspace removes the last corner; Esc cancels.</p>
          <div className="feature-draw-buttons">
            <Button type="button" size="sm" disabled={drawing.length < 3} onClick={() => sketch.finish()}>Finish outline</Button>
            <Button type="button" size="sm" variant="outline" disabled={!drawing.length} onClick={() => sketch.undo()}>Undo corner</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => sketch.cancel()}>Cancel</Button>
          </div>
        </> : <Button type="button" size="sm" variant="outline" className="w-full" disabled={building || locked || !sketch} onClick={startDrawing}>
          <PenLine size={14} /> Draw outline in the viewport
        </Button>}
      </div>
      {profile.shape === 'polygon' && <label className="feature-points"><span>Points ({(draft.plane === 'YZ' ? 'y, z' : draft.plane === 'XZ' ? 'x, z' : 'x, y')} per line, around Position)</span>
        <textarea rows={5} disabled={disabled} value={texts.points ?? pointsText(profile.points)}
          onChange={(event) => { setTexts({ ...texts, points: event.target.value }); setDraft(set(draft, ['profile', 'points'], parsePoints(event.target.value))) }} />
      </label>}
    </>
  }

  return (
    <section className="panel mode-panel">
      <div className="panel-heading mode-panel-title"><Layers size={16} /><h2>Part steps</h2><span className="object-count">{steps.length} {steps.length === 1 ? 'step' : 'steps'}</span></div>
      <div className="mode-panel-body cad-form">
        <ol className="pose-list feature-list" aria-label="Part steps">
          {steps.map((item, at) => (
            <li key={item.id} className={(at === index ? 'current ' : '') + (at === failing ? 'failing' : '')}>
              <button className="pose-seek" onClick={() => setSelected(at)} aria-current={at === index}>
                <strong>{at + 1}. {featureLabels[item.type]}{!isModifier(item) && at > 0 && item.op !== 'fuse' ? ' · ' + item.op : ''}</strong>
                <span>{describeStep(item)}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="feature-actions">
          <Button size="icon" variant="ghost" aria-label="Move step up" disabled={disabled || !canMoveUp} onClick={() => move(-1)}><ArrowUp size={14} /></Button>
          <Button size="icon" variant="ghost" aria-label="Move step down" disabled={disabled || !canMoveDown} onClick={() => move(1)}><ArrowDown size={14} /></Button>
          <Button size="icon" variant="ghost" aria-label="Delete step" disabled={disabled || !canRemove} onClick={remove}><Trash2 size={14} /></Button>
          <span className="feature-add-label"><Plus size={13} /> Add</span>
          {addable.map(({ type, icon: Icon }) => (
            <Button key={type} size="sm" variant="outline" disabled={disabled} onClick={() => add(type)} aria-label={'Add ' + featureLabels[type].toLowerCase() + ' step'}>
              <Icon size={13} />{featureLabels[type]}
            </Button>
          ))}
        </div>
        {step && <form className="cad-form" noValidate onSubmit={(event) => {
          event.preventDefault()
          if (changed && !draftProblem && !disabled) commit(draftSpec.steps, featureLabels[draft.type].toLowerCase() + ' step')
        }}>
          <h3 className="feature-editor-title">Step {index + 1}: {featureLabels[step.type]} <small>{step.id}</small></h3>
          <div className="cad-dimensions">{fields()}</div>
          {step.type === 'pattern' && <p className="mode-copy">Copies the chosen body and adds or cuts each copy the way that body does.</p>}
          {step.type === 'edge' && <p className="mode-copy">Top and bottom edges lie in the highest and lowest flat faces of the part so far.</p>}
          {step.type === 'hole' && <p className="mode-copy">Cuts {holeCentres(step).length === 1 ? 'one hole' : holeCentres(step).length + ' holes'} into the part so far from its {(step.face ?? 'top')} face; depth counts from that face.{step.head ? ' The ' + step.head.type + ' starts where each hole enters the part.' : ''}</p>}
          {(draftProblem || error) && <p className="cad-error" role="alert">{draftProblem?.message ?? error}</p>}
          <div className="cad-buttons">
            <Button type="submit" disabled={!changed || Boolean(draftProblem) || disabled}>{building ? 'Building…' : 'Apply step'}</Button>
            <Button type="button" variant="outline" aria-label="Revert step changes" title="Revert step changes" disabled={!changed || disabled} onClick={() => { setDraft(step); setTexts({}) }}><RotateCcw size={15} /></Button>
          </div>
        </form>}
        <PartProperties stats={error ? null : stats} material={spec.material ?? defaultMaterial} disabled={disabled}
          onMaterial={(material) => onChange({ ...spec, material }, 'material')} />
        <Button type="button" className="w-full" variant="outline" disabled={changed || disabled || exporting || Boolean(error)} onClick={onExport}><Download size={15} /> {exporting ? 'Preparing STEP…' : 'Export STEP solid'}</Button>
        <p className="mode-copy">Steps run in order from the first. Editing an early step rebuilds every step after it.</p>
      </div>
    </section>
  )
}

const formatNumber = (value, places = 1) => value.toLocaleString(undefined, { maximumFractionDigits: places })

// Size, volume, surface area and mass of the built part in the chosen material.
function PartProperties({ stats, material, onMaterial, disabled }) {
  const properties = stats ? partProperties(stats, material) : null
  return (
    <div className="part-properties" aria-label="Part properties">
      <dl>
        <div><dt>Size</dt><dd>{properties ? properties.size_mm.map((value) => formatNumber(value)).join(' × ') + ' mm' : '—'}</dd></div>
        <div><dt>Volume</dt><dd>{properties ? formatNumber(properties.volume_mm3 / 1000, 2) + ' cm³' : '—'}</dd></div>
        <div><dt>Surface</dt><dd>{properties ? formatNumber(properties.area_mm2 / 100, 1) + ' cm²' : '—'}</dd></div>
        <div><dt>Mass</dt><dd>{properties ? formatNumber(properties.mass_g, 1) + ' g' : '—'}</dd></div>
      </dl>
      <label><span>Material</span>
        <select value={material} disabled={disabled} onChange={(event) => onMaterial(event.target.value)}>
          {Object.entries(materials).map(([id, { label, density }]) => <option key={id} value={id}>{label} · {density} g/cm³</option>)}
        </select>
      </label>
    </div>
  )
}
