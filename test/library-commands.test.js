import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLibraryCommands } from '../src/library-commands.js'
import { addPart, decodeLibrary, defaultLibrary, encodeLibrary, openPart, partLimit, removePart, renamePart } from '../src/part-library.js'

function workbench() {
  const state = { revision: 3, library: defaultLibrary(), busy: false, previewing: false }
  const edit = (next) => { state.library = next; state.revision += 1 }
  const commands = createLibraryCommands({
    read: () => state,
    effects: {
      open: (id) => edit(openPart(state.library, id)),
      create: ({ kind, name, copyOf }) => {
        edit(addPart(state.library, { kind, name, data: copyOf ? { copy: copyOf } : {} }))
        return state.library.parts.at(-1)
      },
      rename: (id, name) => edit(renamePart(state.library, id, name)),
      remove: (id) => edit(removePart(state.library, id)),
      mount: (id) => edit({ ...state.library, mounted: id }),
    },
  })
  return { state, commands }
}

const code = (expected) => (error) => error.code === expected

test('list_parts reports each part with its roles', () => {
  const { commands } = workbench()
  const listed = commands.list_parts()
  assert.equal(listed.revision, 3)
  assert.equal(listed.active, 'flange-adapter')
  assert.deepEqual(listed.parts[1], { id: 'feature-part', name: 'Feature part', kind: 'feature', kind_label: 'Part steps', open: true, active: false, mounted: false })
})

test('create_part adds a blank part or a copy and opens it', () => {
  const { state, commands } = workbench()
  const made = commands.create_part({ expected_revision: 3, kind: 'feature', name: ' Bracket ' })
  assert.deepEqual([made.part.id, made.part.name, made.part.active, made.part.open], ['part-1', 'Bracket', true, true])
  assert.equal(made.revision, 4)
  const copy = commands.create_part({ expected_revision: 4, copy_of: 'flange-adapter' })
  assert.equal(copy.part.kind, 'adapter')
  assert.deepEqual(state.library.parts.at(-1).data, { copy: 'flange-adapter' })
  assert.throws(() => commands.create_part({ expected_revision: 5, kind: 'mesh' }), code('INVALID_KIND'))
  assert.throws(() => commands.create_part({ expected_revision: 5, copy_of: 'flange-adapter', kind: 'trace' }), code('INVALID_KIND'))
  assert.throws(() => commands.create_part({ expected_revision: 5, kind: 'trace', name: '  ' }), code('INVALID_NAME'))
  assert.throws(() => commands.create_part({ expected_revision: 4, kind: 'trace' }), code('REVISION_CONFLICT'))
})

test('open, rename, mount and delete find parts by id, old fixed ids included', () => {
  const { state, commands } = workbench()
  assert.equal(commands.open_part({ expected_revision: 3, id: 'traced-part' }).active, 'traced-part')
  assert.equal(commands.rename_part({ expected_revision: 4, id: 'traced-part', name: 'Finger' }).part.name, 'Finger')
  assert.equal(commands.mount_part({ expected_revision: 5, id: 'traced-part' }).mounted, 'traced-part')
  assert.throws(() => commands.open_part({ expected_revision: 6, id: 'part-7' }), code('PART_NOT_FOUND'))
  const deleted = commands.delete_part({ expected_revision: 6, id: 'traced-part' })
  assert.equal(deleted.deleted, 'traced-part')
  assert.equal(deleted.mounted, deleted.active)
  commands.delete_part({ expected_revision: 7, id: 'feature-part' })
  assert.throws(() => commands.delete_part({ expected_revision: 8, id: 'flange-adapter' }), code('LAST_PART'))
  assert.equal(state.library.parts.length, 1)
})

test('edits wait for previews and rebuilds', () => {
  const { state, commands } = workbench()
  state.previewing = true
  assert.throws(() => commands.open_part({ expected_revision: 3, id: 'feature-part' }), code('PREVIEW_OPEN'))
  state.previewing = false
  state.busy = true
  assert.throws(() => commands.rename_part({ expected_revision: 3, id: 'feature-part', name: 'X' }), code('WORKBENCH_BUSY'))
})

test('parts can be added up to the limit a project file can hold, and no further', () => {
  const { state, commands } = workbench()
  while (state.library.parts.length < partLimit) commands.create_part({ expected_revision: state.revision, kind: 'adapter' })
  const { library, revision } = state
  assert.equal(decodeLibrary(encodeLibrary({ ...library, parts: library.parts.map((part) => ({ ...part, data: part.data ?? {} })) }), (kind, data) => data).parts.length, partLimit)
  assert.throws(() => commands.create_part({ expected_revision: revision, kind: 'adapter' }), code('TOO_MANY_PARTS'))
  assert.throws(() => commands.create_part({ expected_revision: revision, copy_of: 'flange-adapter' }), code('TOO_MANY_PARTS'))
  assert.throws(() => addPart(library, { kind: 'adapter', data: {} }), /at most 200 parts/)
  assert.deepEqual([state.library, state.revision], [library, revision])
  commands.delete_part({ expected_revision: revision, id: 'part-1' })
  assert.equal(commands.create_part({ expected_revision: state.revision, kind: 'adapter' }).parts.length, partLimit)
})
