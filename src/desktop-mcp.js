import { useEffect, useLayoutEffect, useRef } from 'react'
import { desktop } from './project-file.js'
import { createRequestLog } from './mcp-requests.js'

function newProjectId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Tools that change the project: they must name the open project and may carry a request_id.
// Exports count too: they write files, and should be of the revision the client read. So do
// previews: they take over the viewport, and are tied to the project they were made from.
const edits = new Set(['set_adapter_dimensions', 'set_joint_angles', 'save_pose', 'set_keyframe_motion', 'set_program_length', 'undo', 'redo', 'build_trace_solid', 'set_part_steps', 'export_step', 'export_glb',
  'preview_changes', 'apply_changes', 'open_part', 'create_part', 'rename_part', 'delete_part', 'mount_part', 'export_urscript'])

// tools maps each MCP tool name to a function of its arguments. It is read at call time, so it
// always sees the workbench's latest state. revision() is the project revision for conflicts.
export function useDesktopMcp(ready, tools, revision) {
  const projectId = useRef(null)
  const latest = useRef({ tools, revision })
  const requests = useRef(null)

  useLayoutEffect(() => { latest.current = { tools, revision } }, [tools, revision])

  useEffect(() => {
    if (!desktop || !ready) return
    let active = true
    projectId.current ??= newProjectId()
    requests.current ??= createRequestLog()

    async function connect() {
      const { Channel, invoke } = await import('@tauri-apps/api/core')
      if (!active) return
      const channel = new Channel(async ({ id, call }) => {
        let reply
        try {
          if (!active) throw new Error('The workbench is reloading.')
          const currentProject = projectId.current
          const { name, arguments: args = {} } = call
          const run = latest.current.tools[name]
          if (!run) throw Object.assign(new Error('Unknown Assembly Lab tool.'), { code: 'UNKNOWN_TOOL' })
          let body
          if (edits.has(name)) {
            if (args.project_id !== currentProject) {
              throw Object.assign(new Error('The active project has changed. Read it again before editing.'), {
                code: 'PROJECT_CONFLICT', revision: latest.current.revision(name),
              })
            }
            const { project_id: _project, request_id: _request, ...rest } = args
            body = await requests.current(name, args, () => latest.current.tools[name](rest))
          } else {
            body = await run(args)
          }
          reply = { status: 'ok', data: { project_id: currentProject, ...body } }
        } catch (error) {
          reply = { status: 'error', data: {
            code: error.code ?? 'TOOL_FAILED',
            message: error.message,
            revision: error.revision,
          } }
        }
        await invoke('mcp_reply', { id, reply }).catch(console.error)
      })
      await invoke('mcp_connect', { channel })
    }
    connect().catch(console.error)
    return () => { active = false }
  }, [ready])

  // Opening another project gives it a new ID, so edits aimed at the old one are refused.
  return () => {
    if (!desktop) return
    projectId.current = newProjectId()
    requests.current = createRequestLog()
  }
}
