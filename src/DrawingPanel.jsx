import { FileText, Ruler, Table } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { datums } from './hole-table'

// The production files of the open part: a drawing and its hole table, made from the same solid as its
// STEP export. onExport('pdf' | 'csv') makes one; busy says which is being made.
export function DrawingPanel({ datum, onDatum, onExport, busy, disabled }) {
  return (
    <section className="panel mode-panel">
      <div className="panel-heading mode-panel-title"><Ruler size={16} /><h2>Production drawing</h2></div>
      <div className="mode-panel-body cad-form">
        <label className="flange-field">Measure holes from
          <select value={datum} onChange={(event) => onDatum(event.target.value)}>
            {Object.entries(datums).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <Button type="button" className="w-full" variant="outline" disabled={disabled || Boolean(busy)} onClick={() => onExport('pdf')}><FileText size={15} /> {busy === 'pdf' ? 'Preparing drawing…' : 'Export drawing (PDF)'}</Button>
        <Button type="button" className="w-full" variant="outline" disabled={disabled || Boolean(busy)} onClick={() => onExport('csv')}><Table size={15} /> {busy === 'csv' ? 'Preparing table…' : 'Export hole table (CSV)'}</Button>
        <p className="mode-copy">Front and side views with overall sizes and every round hole along Z. Tolerances, threads and finish are not included.</p>
      </div>
    </section>
  )
}
