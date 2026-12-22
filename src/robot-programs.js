import { freeName } from './part-library.js'
import { teachLimits } from './motion.js'

// The project's taught robot programs. One is open: Teach mode edits it, and its poses and length live
// there, so its own keys and length here are out of date until fillOpen puts them in.
//
// programs: { list: [{ id, name, keys, length }], open }. keys are taught keyframes (see motion.js),
// length is in frames and open is a program id.

export const programNameLimit = 60
export const programLimit = 100

const blank = () => ({ keys: [], length: teachLimits.start })

export const defaultPrograms = () => ({ list: [{ id: 'program-1', name: 'Program 1', ...blank() }], open: 'program-1' })

export const findProgram = (programs, id) => programs.list.find((program) => program.id === id) ?? null
export const openProgram = (programs) => findProgram(programs, programs.open)

function known(programs, id) {
  const program = findProgram(programs, id)
  if (!program) throw new Error('No program has the id ' + id + '.')
  return program
}

function checkName(name) {
  const trimmed = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
  if (!trimmed || trimmed.length > programNameLimit) throw new Error('A program name needs 1 to ' + programNameLimit + ' characters.')
  return trimmed
}

// The programs with the open one's poses and length, { keys, length }, as Teach mode has them now.
export const fillOpen = (programs, live) => ({
  ...programs, list: programs.list.map((program) => program.id === programs.open ? { ...program, ...live } : program),
})

// How many programs have poses: an untouched one is not work done yet.
export const countTaught = (programs) => programs.list.filter(({ keys }) => keys.length).length

export function selectProgram(programs, id) {
  known(programs, id)
  return { ...programs, open: id }
}

// Adds a program and opens it: an empty one, or a copy of the program copyOf, right after it.
export function addProgram(programs, copyOf) {
  if (programs.list.length >= programLimit) throw new Error('A project holds at most ' + programLimit + ' programs. Delete one to add another.')
  const numbers = programs.list.map(({ id }) => Number(/^program-(\d+)$/.exec(id)?.[1] ?? 0))
  const id = 'program-' + (Math.max(0, ...numbers) + 1)
  if (copyOf === undefined) {
    let number = programs.list.length + 1
    while (programs.list.some(({ name }) => name === 'Program ' + number)) number++
    return { list: [...programs.list, { id, name: 'Program ' + number, ...blank() }], open: id }
  }
  const source = known(programs, copyOf)
  const list = [...programs.list]
  list.splice(list.indexOf(source) + 1, 0, { ...source, id, name: freeName(list, source.name.slice(0, programNameLimit - 9) + ' copy') })
  return { list, open: id }
}

export function renameProgram(programs, id, name) {
  known(programs, id)
  const next = checkName(name)
  return { ...programs, list: programs.list.map((program) => program.id === id ? { ...program, name: next } : program) }
}

// Removes a program. The last one stays. When the open one goes, the one next to it opens.
export function removeProgram(programs, id) {
  const index = programs.list.indexOf(known(programs, id))
  if (programs.list.length === 1) throw new Error('A project keeps at least one program.')
  const list = programs.list.filter((program) => program.id !== id)
  return { list, open: programs.open === id ? list[Math.min(index, list.length - 1)].id : programs.open }
}

// For a project file. The open program's poses stay in the file's taught and teachLength fields, where
// files from before there could be more than one have them.
export const encodePrograms = (programs) => ({
  list: programs.list.map(({ id, name, keys, length }) => id === programs.open ? { id, name } : { id, name, keys, length }),
  open: programs.open,
})

// Reads programs from a project file. live is the open one's { keys, length }, already checked;
// valid(keys, length) checks another's.
export function decodePrograms(value, live, valid) {
  if (value === undefined) return fillOpen(defaultPrograms(), live)
  const fail = () => { throw new Error('Invalid robot programs.') }
  if (!Array.isArray(value?.list) || !value.list.length || value.list.length > programLimit) fail()
  const ids = new Set()
  const list = value.list.map((program) => {
    if (typeof program?.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(program.id) || ids.has(program.id)) fail()
    ids.add(program.id)
    const { keys, length } = program.id === value.open ? live : program
    if (program.id !== value.open && !valid(keys, length)) fail()
    return { id: program.id, name: checkName(program.name), keys, length }
  })
  if (!ids.has(value.open)) fail()
  return { list, open: value.open }
}
