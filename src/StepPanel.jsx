import { Download, FileBox } from 'lucide-react'
import { Button } from '@/components/ui/button'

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
