import { useRef, useState } from 'react'

// Enter or leaving the field keeps the name; Escape gives it up (onDone(null)).
export function RenameField({ name, label, limit, onDone }) {
  const [value, setValue] = useState(name)
  const done = useRef(false)
  const finish = (result) => {
    if (done.current) return
    done.current = true
    onDone(result)
  }
  return <input className="parts-rename" aria-label={label} autoFocus maxLength={limit} value={value}
    onFocus={(event) => event.target.select()} onChange={(event) => setValue(event.target.value)}
    onBlur={() => finish(value.trim() ? value : null)}
    onKeyDown={(event) => {
      if (event.key === 'Enter') finish(value.trim() ? value : null)
      if (event.key === 'Escape') finish(null)
    }} />
}
