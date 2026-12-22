import { CommandError } from './robot-commands.js'
import { checkName, findPart, editorKinds, kindLabels, partLimit, resolvePartId } from './part-library.js'

// MCP commands for the project's part list: list the parts, open one in CAD mode, add, copy, rename
// or delete a part, and choose the part mounted on the tool flange.
// read() returns { revision, library, busy, previewing }. effects change the list as one Undo step
// each and show the result: { open(id), create({ kind, name, copyOf }) -> part, rename(id, name),
// remove(id), mount(id) }.
export function createLibraryCommands({ read, effects }) {
  function fail(code, message) {
    return new CommandError(code, message, read().revision)
  }

  function checkRevision(expected) {
    const { revision } = read()
    if (expected !== revision) {
      throw new CommandError('REVISION_CONFLICT', 'The project has changed. Read it again and retry with its revision.', revision)
    }
  }

  // Edits wait while a part rebuilds or a preview is on screen, as the list would change under them.
  function checkEditable(expected) {
    checkRevision(expected)
    const { busy, previewing } = read()
    if (previewing) throw fail('PREVIEW_OPEN', 'A preview is on screen. Apply or discard it first.')
    if (busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
  }

  function part(id) {
    const { library } = read()
    const found = findPart(library, resolvePartId(library, id))
    if (!found) throw fail('PART_NOT_FOUND', 'No part has the id ' + JSON.stringify(id) + '. Call list_parts for the ids.')
    return found
  }

  function name(value) {
    try {
      return checkName(value)
    } catch (error) {
      throw fail('INVALID_NAME', error.message)
    }
  }

  function describe(item) {
    const { library } = read()
    return {
      id: item.id, name: item.name, kind: item.kind, kind_label: kindLabels[item.kind],
      // In its editor: get_body reports it in full, and kind-wide edits (set_part_steps and so on) change it.
      open: library.current[item.kind] === item.id,
      active: library.active === item.id,
      mounted: library.mounted === item.id,
    }
  }

  function list_parts() {
    const { revision, library } = read()
    return { revision, active: library.active, mounted: library.mounted, parts: library.parts.map(describe) }
  }

  function withList(item) {
    return { part: describe(findPart(read().library, item.id)), ...list_parts() }
  }

  function open_part({ expected_revision, id } = {}) {
    checkEditable(expected_revision)
    const target = part(id)
    effects.open(target.id)
    return withList(target)
  }

  function create_part({ expected_revision, kind, name: wanted, copy_of } = {}) {
    checkEditable(expected_revision)
    const source = copy_of === undefined ? null : part(copy_of)
    if (!source && !editorKinds.includes(kind)) throw fail('INVALID_KIND', 'kind must be adapter, feature or trace, or give copy_of. STEP files are imported in the workbench.')
    if (source && kind !== undefined && kind !== source.kind) throw fail('INVALID_KIND', 'A copy has the kind of its source, ' + source.kind + '.')
    if (read().library.parts.length >= partLimit) throw fail('TOO_MANY_PARTS', 'A project holds at most ' + partLimit + ' parts. Delete one to add another.')
    const created = effects.create({ kind: source?.kind ?? kind, name: wanted === undefined ? undefined : name(wanted), copyOf: source?.id })
    return withList(created)
  }

  function rename_part({ expected_revision, id, name: wanted } = {}) {
    checkEditable(expected_revision)
    const target = part(id)
    effects.rename(target.id, name(wanted))
    return withList(target)
  }

  function delete_part({ expected_revision, id } = {}) {
    checkEditable(expected_revision)
    const target = part(id)
    if (read().library.parts.length === 1) throw fail('LAST_PART', 'A project keeps at least one part.')
    effects.remove(target.id)
    return { deleted: target.id, ...list_parts() }
  }

  function mount_part({ expected_revision, id } = {}) {
    checkEditable(expected_revision)
    const target = part(id)
    effects.mount(target.id)
    return withList(target)
  }

  return { list_parts, open_part, create_part, rename_part, delete_part, mount_part, part, describe }
}
