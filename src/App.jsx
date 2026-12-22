import { Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Box, Boxes, CircleHelp, Download, FilePlus2, Focus, Maximize2, Minimize2, PanelLeft, PanelRight, PanelBottom, FolderOpen, Magnet, Redo2, Ruler, Save, Scissors, Undo2, Grid2X2, Layers3, Expand, Maximize, MousePointer2, Move, Pause, Play, RotateCcw, RotateCw, ScanLine, SlidersHorizontal, Wrench, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { hierarchy, joints, keyframes, licenseUrl, meshCount, sourceUrl } from './robot'
import { fps, persistTaughtProgram, persistTeachLength, pickProgram, readTaughtProgram, readTeachLength, sampleProgram, teachEnd } from './program'
import { PickPanel, ServiceFooter, ServicePanels, TeachPanels, ToolFrame } from './ModePanels'
import { gripperLicense, gripperSource } from './pick-cell'
import { CadPanel, ViewPanel } from './CadPanel'
import { FeaturePanel } from './FeaturePanel'
import { featureDefaults } from './feature-spec'
import { boundingSize } from './part-commands'
import { IconButton, Inspector, SceneTree, Timeline, parts, visibleParts } from './InspectPanels'
import { useTraceWorkbench } from './useTraceWorkbench'
import { createAdapterCommands } from './adapter-commands'
import { useDesktopMcp } from './desktop-mcp'
import { createRobotCommands } from './robot-commands'
import { createPartCommands } from './part-commands'
import { createChangeCommands } from './change-commands'
import { createLibraryCommands } from './library-commands'
import { CommandError } from './robot-commands'
import { defaultMaterial, describeStep, materials } from './feature-spec'
import { runCad } from './adapter-client'
import { PROJECT_EXTENSION, decodeProject, desktop, encodeProject, openNativeProject, readBrowserProject, saveDocument, saveGlb, saveProject, saveScript, saveStep, writeExport } from './project-file'
import { createProjects, openStore } from './autosave'
import { taughtUrscript } from './urscript'
import { createViewport } from './viewport'
import { WorkspacePanel } from './WorkspacePanel'
import { partThumbnail } from './part-thumbnail'
import { DrawingPanel } from './DrawingPanel'
import { PlacedPanel } from './PlacedPanel'
import { firstPlacement, onFloor } from './placed-parts'
import { FlangePanel, HolePanel, StepPanel, holeColors } from './StepPanel'
import { datumPoint, holeCsv, nameHoles } from './hole-table'
import { rasterizeText } from './rasterize-text'
import { blankHoles, compareHoles, movePicked, pickAlike, toggleHole } from './hole-check'
import { blankFit, pickFrame, pickSteps } from './flange-frame'
import { packStep, stepLimit, stepPartName } from './step-file'
import { traceToSpec } from './trace'
import { addPart, blankPart, changedKinds, encodeLibrary, defaultLibrary, fillData, findPart, freeName, kindLabels, legacyIds, openPart, partData, placePart, removePart, renamePart, setFlange } from './part-library'
import { addProgram, countTaught, defaultPrograms, encodePrograms, fillOpen, findProgram, openProgram, removeProgram, renameProgram, selectProgram } from './robot-programs'
import { changeMove, moveTimings, retimeKeys, saveKeyframe, teachLimits } from './motion'

// The trace workbench (image tracing, straightening, mesh tools) loads the first time it is opened.
const TracePanel = lazy(() => import('./TracePanel').then((module) => ({ default: module.TracePanel })))

const tools = [
  { id: 'select', icon: MousePointer2, label: 'Select', key: 'V' },
  { id: 'translate', icon: Move, label: 'Move', key: 'G' },
  { id: 'rotate', icon: RotateCw, label: 'Rotate', key: 'R' },
  { id: 'scale', icon: Maximize, label: 'Scale', key: 'S' },
]
const sidebarMin = 280
const sidebarMax = 480
const clampSidebar = (width) => Math.max(sidebarMin, Math.min(sidebarMax, width))

const toolKeys = Object.fromEntries(tools.map((tool) => [tool.key.toLowerCase(), tool.id]))
const viewLabels = { perspective: 'Perspective', orbit: 'Perspective', top: 'Top', front: 'Front', right: 'Right' }
const modes = [
  { id: 'inspect', label: 'Inspect', icon: Layers3 },
  { id: 'teach', label: 'Teach Mode', compact: 'Teach', icon: ScanLine },
  { id: 'pick', label: 'Pick & Place', icon: Box },
  { id: 'service', label: 'Service Mode', compact: 'Service', icon: Wrench },
  { id: 'cad', label: 'CAD', icon: SlidersHorizontal },
]

// A STEP file name from a part name: letters, digits, spaces, - and _ only.
const fileName = (name, ending) => (name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu, '-').replace(/^[ -]+|[ -]+$/g, '') || 'part') + ending

export default function App() {
  const mount = useRef(null)
  const splitterDrag = useRef(null)
  const [sidebarWidth, setSidebarWidth] = useState(330)
  const [dock, setDock] = useState(true)
  const [timeline, setTimeline] = useState(true)
  const [focused, setFocused] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const viewport = useRef(null)
  const dialog = useRef(null)
  const fileInput = useRef(null)
  const history = useRef({ undo: [], redo: [] })
  const editRevision = useRef(0)
  const [, setHistoryVersion] = useState(0)
  const [projectBusy, setProjectBusy] = useState(false)
  // The project as kept in this browser (see autosave.js): 'loading' until the last one has been
  // looked for, then 'on', 'saved' or 'failed'. The desktop app has files only, so it stays 'off'.
  const [autosaveState, setAutosaveState] = useState(desktop ? 'off' : 'loading')
  const autosave = useRef(null)
  const keepProject = useRef(() => {})
  // The kept projects for the Workspace panel, whether it lists them, and the open one's picture.
  const [projects, setProjects] = useState([])
  const [projectsShown, setProjectsShown] = useState(false)
  const projectThumb = useRef({ of: null, url: null })
  const [sceneRestore, setSceneRestore] = useState(null)
  const [adapterCommands] = useState(() => createAdapterCommands({
    runCad,
    onEdit: (before, after) => recordChange({ type: 'adapter', label: 'adapter dimensions', before, after }),
  }))
  const { revision: adapterRevision, dimensions, mesh: adapterMesh, building: adapterBuilding } =
    useSyncExternalStore(adapterCommands.subscribe, adapterCommands.getSnapshot)
  const [cadMeshBuilding, setCadMeshBuilding] = useState(false)
  const [cadError, setCadError] = useState('')
  // The project's parts (see part-library.js). CAD mode shows the active one; its kind picks the editor.
  const [library, setLibraryState] = useState(defaultLibrary)
  const libraryRef = useRef(library)
  libraryRef.current = library
  const activePart = findPart(library, library.active)
  const cadSource = activePart.kind
  // Part pictures for the Workspace list: id -> { url, data }, data being what the picture shows.
  const [thumbs, setThumbs] = useState({})
  const [partsPanel, setPartsPanel] = useState(true)
  // Part data that could not be drawn (a trace with no outline yet), so it is not tried again.
  const thumbFailed = useRef(new WeakSet())
  // The feature part: an ordered list of steps, rebuilt from the first whenever a step changes.
  const [features, setFeatures] = useState(featureDefaults)
  const featuresRef = useRef(features)
  featuresRef.current = features
  // The mesh last built for a feature spec, so a part built by MCP is not built twice.
  const featureMesh = useRef({ spec: null, mesh: null })
  // The feature part mesh on screen (built or previewed), for its volume, area and size.
  const [featureShown, setFeatureShown] = useState(null)
  const featureStats = useMemo(() => featureShown && featureShown.volume !== undefined
    ? { volume: featureShown.volume, area: featureShown.area, size: boundingSize(featureShown.positions) } : null, [featureShown])
  // Imported STEP files never change, so each is read once: its data -> a promise of its mesh, which
  // also has the file's unit and the size in mm.
  const stepMeshes = useRef(new WeakMap())
  const stepData = cadSource === 'step' ? activePart.data : null
  const [stepShown, setStepShown] = useState({ data: null, mesh: null })
  const [stepImporting, setStepImporting] = useState(false)
  // The shown STEP part's mounting frame (see flange-frame.js), the step being picked in the viewport,
  // and the mesh of the part fitted to it: { key, built, error }.
  const flange = (cadSource === 'step' && activePart.flange) || null
  const [flangePick, setFlangePick] = useState(null)
  // Where the production drawing measures holes from, and which of its files is being made.
  const [datum, setDatum] = useState('origin')
  const [productionExporting, setProductionExporting] = useState('')
  const [fitted, setFitted] = useState({ key: null, built: null, error: '' })
  const cadBuilding = cadMeshBuilding || (cadSource === 'adapter' && adapterBuilding)
  const [stepExporting, setStepExporting] = useState(false)
  const [snap, setSnap] = useState(false)
  const [measure, setMeasure] = useState(false)
  const [measurement, setMeasurement] = useState({ count: 0, distance: 0 })
  const [section, setSection] = useState({ enabled: false, axis: 'x', offset: 0 })
  const [selected, setSelected] = useState('upperarm')
  const [expanded, setExpanded] = useState(['robot'])
  const [hidden, setHidden] = useState([])
  const [isolated, setIsolated] = useState(null)
  const [workspace, setWorkspace] = useState('inspect')
  const [taught, setTaught] = useState(readTaughtProgram)
  const taughtRef = useRef(taught)
  taughtRef.current = taught
  // The taught program's length in frames; Teach mode's timeline runs from 0 to it.
  const [teachLength, setTeachLengthState] = useState(() => readTeachLength(taught))
  const teachLengthRef = useRef(teachLength)
  teachLengthRef.current = teachLength
  // The project's taught programs (see robot-programs.js). taught and teachLength above are the open one's.
  const [programs, setPrograms] = useState(defaultPrograms)
  const programsRef = useRef(programs)
  programsRef.current = programs
  const livePrograms = () => fillOpen(programsRef.current, { keys: taughtRef.current, length: teachLengthRef.current })
  // Solved linear moves for each taught keyframe list (see motion.js), kept per list.
  const linearMoves = useRef(new WeakMap())
  // Collisions of each taught keyframe list over the whole timeline, kept per list.
  const teachHits = useRef(new WeakMap())
  const [teachClearance, setTeachClearance] = useState(null)
  const workspaceRef = useRef(workspace)
  workspaceRef.current = workspace
  const [toolValues, setToolValues] = useState(null)
  // Parts standing in the robot scene: the selected one with its handle, the meshes built so far as
  // id -> { key, built, error }, the viewport's stamp of what it shows, and what touches them right now.
  const [placedChoice, setPlacedChoice] = useState({ id: null, handle: 'translate' })
  const [aim, setAim] = useState({ on: false, distance: 50 })
  const [placedBuilt, setPlacedBuilt] = useState({})
  const [placedStamp, setPlacedStamp] = useState(0)
  const [placedHits, setPlacedHits] = useState([])
  const placedKeys = useRef([])
  const placedStatus = useRef({ stamp: 0, problem: '' })
  // Pick & Place can mount the current CAD part on the flange and check the program for collisions.
  // Teach mode TCP control: the drag handle's mode and the frame for handle and jog steps.
  const [tcpControl, setTcpControl] = useState({ handle: 'translate', frame: 'base' })
  const poseRef = useRef(null)
  const [toolMount, setToolMount] = useState(false)
  const [retarget, setRetarget] = useState(false)
  const [clearance, setClearance] = useState(null)
  // The pick program, with joints re-solved for a mounted part when retarget is on.
  const [pickKeys, setPickKeys] = useState(pickProgram)
  const [showAxes, setShowAxes] = useState(true)
  const [servicePose, setServicePose] = useState(keyframes[0].angles)
  const [serviceJoint, setServiceJoint] = useState(1)
  const [servicePart, setServicePart] = useState(null)
  const [serviceHidden, setServiceHidden] = useState([])
  const [separation, setSeparation] = useState(0.62)
  const [explosion, setExplosion] = useState(0)
  const [overrides, setOverrides] = useState({})
  const [ready, setReady] = useState(false)
  const visible = useMemo(() => visibleParts(hidden, isolated), [hidden, isolated])
  const [tool, setTool] = useState('select')
  const [view, setView] = useState('perspective')
  const [wireframe, setWireframe] = useState(false)
  const [grid, setGrid] = useState(true)
  const [, setTransformVersion] = useState(0)
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [notice, setNotice] = useState('')
  // A batch of MCP changes shown before it is applied: { id, revision, plan, mesh, overrides, saved }.
  const [preview, setPreview] = useState(null)
  const previewRef = useRef(null)
  previewRef.current = preview
  const previewMesh = preview?.mesh ?? null
  const previewFeatureMesh = preview?.featureMesh ?? null
  const traced = useTraceWorkbench({ viewport, recordChange, setNotice })
  const { traceSpec, mesh } = traced
  // Stays mounted once opened so the imported image and point edits survive switching modes.
  const [traceOpened, setTraceOpened] = useState(false)
  if (workspace === 'cad' && cadSource === 'trace' && !traceOpened) setTraceOpened(true)
  // MCP tools. Reads report the project revision; edits check it and record one Undo step each.
  const robotCommands = createRobotCommands({
    joints, teachEnd: teachLengthRef.current,
    read: () => ({
      revision: editRevision.current, workspace: workspaceRef.current, frame: frameRef.current, pose: poseRef.current,
      poseCount: taughtRef.current.length, taught: taughtRef.current, teachLength: teachLengthRef.current, canUndo: history.current.undo.length > 0, canRedo: history.current.redo.length > 0,
      busy: adapterCommands.getSnapshot().building,
    }),
    effects: {
      setPose: (angles) => {
        editPose(Object.fromEntries(angles.map((angle, index) => [index, angle])), 'joint angles via MCP', null, 'teach')
        setNotice('Joint angles set via MCP.')
      },
      savePose: (at, motion) => savePoseAt(at, 'MCP', motion),
      setMove: (at, change) => setMove(at, change, 'MCP'),
      setLength: (frames) => setTeachLength(frames),
      timings: () => moveTimings(taughtRef.current, measureMove, fps),
      script: () => taughtScript(),
      writeScript: async (script, revision) => {
        const saved = await writeExport('script', script, 'ur10e-taught-program', revision)
        setNotice('Exported ' + saved.path.split('/').pop() + ' via MCP.')
        return saved
      },
      undo: () => moveHistory('undo'),
      redo: () => moveHistory('redo'),
      tcpAt: (angles) => viewport.current.tcpAt(angles),
    },
  })
  // Refs, so a call right after build_trace_solid sees the solid it built before React re-renders.
  const builtTraceRef = useRef(null)
  builtTraceRef.current = traced.traceSpec
  const cadSourceRef = { get current() { return findPart(libraryRef.current, libraryRef.current.active).kind } }
  const partCommands = createPartCommands({
    read: () => {
      const built = builtTraceRef.current
      const result = traced.traceResult
      return {
        revision: editRevision.current, workspace: workspaceRef.current, cadSource: cadSourceRef.current,
        features: featuresRef.current, busy: adapterCommands.getSnapshot().building,
        featureStats: featureMesh.current.spec === featuresRef.current && featureMesh.current.mesh
          ? { volume: featureMesh.current.mesh.volume, area: featureMesh.current.mesh.area, size: boundingSize(featureMesh.current.mesh.positions) } : null,
        trace: { result, built, upToDate: Boolean(built && result.spec) && JSON.stringify(built) === JSON.stringify(result.spec) },
      }
    },
    effects: {
      buildTrace: (spec) => runCad('mesh', spec, 'trace'),
      showTrace: (spec) => {
        builtTraceRef.current = spec
        setCadSource('trace')
        switchWorkspace('cad')
        traced.build()
        setNotice('Traced part built via MCP.')
      },
      buildFeatures: (spec) => buildFeatures(spec),
      setFeatures: (spec) => {
        changeFeatures(spec, 'steps via MCP')
        setCadSource('feature')
        switchWorkspace('cad')
        setNotice('Part steps updated via MCP.')
      },
      step: (body) => body === 'traced-part' ? runCad('step', builtTraceRef.current, 'trace')
        : body === 'feature-part' ? runCad('step', featuresRef.current, 'feature') : runCad('step', adapterCommands.get_body().dimensions),
      sceneGlb,
      write: async (kind, data, stem, revision) => {
        const saved = await writeExport(kind, data, stem, revision)
        setNotice('Exported ' + saved.path.split('/').pop() + ' via MCP.')
        return saved
      },
    },
  })
  // Previews of MCP change batches. The commands live for the whole session (they hold the jobs),
  // so they reach this render's state through changeHost.
  const changeHost = useRef(null)
  changeHost.current = {
    read: () => {
      // While a preview is on screen, the project is still in the view saved before it.
      const view = previewRef.current?.saved ?? { workspace: workspaceRef.current, frame: frameRef.current, overrides: overridesRef.current }
      return {
        revision: editRevision.current, ...view, pose: projectPoseAt(view), taught: taughtRef.current,
        adapter: libraryRef.current.current.adapter ? adapterCommands.get_body().dimensions : null,
        features: libraryRef.current.current.feature ? featuresRef.current : null, teachEnd: teachLengthRef.current,
        busy: adapterCommands.getSnapshot().building,
      }
    },
    effects: {
      buildAdapter: (dimensions) => runCad('mesh', dimensions),
      buildFeatures: (spec) => runCad('mesh', spec, 'feature'),
      linearMoves: (keys) => linearMotion(keys)?.segments ?? [],
      retime: (keys) => keys.length > 1 ? retimeKeys(keys, measureMove, fps) : keys,
      timings: (keys) => moveTimings(keys, measureMove, fps),
      collisions: (keys) => teachCollisions(keys) ?? [],
      tcpAt: (angles) => viewport.current.tcpAt(angles),
      show: showPreview,
      clear: discardPreview,
      commit: commitPreview,
      play: (keys) => {
        if (workspaceRef.current !== 'teach') switchWorkspace('teach')
        if (previewRef.current) setPreview({ ...previewRef.current, overrides: {} })
        else {
          setOverrides({})
          overridesRef.current = {}
        }
        setFrame(0)
        frameRef.current = 0
        setPlaying(true)
        setNotice('Playing ' + (previewRef.current ? 'the previewed' : 'the taught') + ' motion (' + keys.length + ' poses) via MCP.')
      },
    },
  }
  const [changeCommands] = useState(() => createChangeCommands({
    joints, teachEnd: teachLimits.max, fps,
    read: () => changeHost.current.read(),
    effects: new Proxy({}, { get: (_, name) => (...args) => changeHost.current.effects[name](...args) }),
  }))
  const libraryCommands = createLibraryCommands({
    read: () => ({ revision: editRevision.current, library: libraryRef.current, busy: adapterCommands.getSnapshot().building, previewing: Boolean(previewRef.current) }),
    effects: {
      open: (id) => {
        openPartById(id, ' via MCP')
        setNotice('Opened ' + findPart(libraryRef.current, id).name + ' via MCP.')
      },
      create: ({ kind, name, copyOf }) => {
        const made = createPart(kind, { name, copyOf, via: ' via MCP' })
        setNotice('Added ' + made.name + ' via MCP.')
        return made
      },
      rename: (id, name) => renamePartById(id, name, ' via MCP'),
      remove: (id) => deletePartById(id, ' via MCP'),
      mount: (id) => mountPartById(id, ' via MCP'),
    },
  })
  const rotateMcpProjectId = useDesktopMcp(ready, {
    get_scene: () => ({ revision: editRevision.current, ...viewport.current.sceneReadout(cadSource) }),
    get_robot_pose: () => ({
      revision: editRevision.current,
      ...viewport.current.robotPoseReadout({ angles: poseRef.current, frame: frameRef.current, workspace: workspaceRef.current }),
      // The program open in Teach mode: its length, cycle time and poses.
      program: {
        id: programsRef.current.open, name: openProgram(programsRef.current).name,
        length_s: teachLengthRef.current / fps,
        cycle_s: taughtRef.current.length > 1 ? (taughtRef.current.at(-1).frame - taughtRef.current[0].frame) / fps : 0,
        poses: taughtRef.current.map((key, index) => ({ frame: key.frame, ...(index > 0 && { motion: key.motion ?? 'joint', ...(key.speed && { speed: key.speed }) }) })),
      },
      programs: livePrograms().list.map(({ id, name, keys, length }) => ({ id, name, open: id === programsRef.current.open, pose_count: keys.length, length_s: length / fps })),
    }),
    get_body: (args) => readBody(args?.id),
    list_parts: () => libraryCommands.list_parts(),
    open_part: (args) => libraryCommands.open_part(args),
    create_part: (args) => libraryCommands.create_part(args),
    rename_part: (args) => libraryCommands.rename_part(args),
    delete_part: (args) => libraryCommands.delete_part(args),
    mount_part: (args) => libraryCommands.mount_part(args),
    set_part_steps: async (args) => named(await partCommands.set_part_steps(args), openOf('feature')),
    build_trace_solid: async (args) => named(await partCommands.build_trace_solid(args), openOf('trace')),
    export_step: (args) => exportPartStep(args),
    export_glb: (args) => partCommands.export_glb(args),
    set_adapter_dimensions: async (args) => {
      const target = libraryCommands.part(args.id ?? legacyIds.adapter)
      if (target.kind !== 'adapter') throw new CommandError('BODY_NOT_FOUND', target.name + ' is not a flange adapter.', adapterCommands.getSnapshot().revision)
      if (libraryRef.current.current.adapter !== target.id) {
        throw new CommandError('PART_NOT_OPEN', target.name + ' is not open. Call open_part first.', adapterCommands.getSnapshot().revision)
      }
      const before = adapterCommands.getSnapshot().revision
      const body = await adapterCommands.set_adapter_dimensions({ ...args, id: legacyIds.adapter })
      if (body.revision !== before) setNotice(target.name + ' dimensions updated via MCP.')
      return named(body, target)
    },
    set_joint_angles: (args) => robotCommands.set_joint_angles(args),
    save_pose: (args) => robotCommands.save_pose(args),
    set_keyframe_motion: (args) => robotCommands.set_keyframe_motion(args),
    set_program_length: (args) => robotCommands.set_program_length(args),
    export_urscript: (args) => robotCommands.export_urscript(args),
    undo: (args) => robotCommands.undo(args),
    redo: (args) => robotCommands.redo(args),
    preview_changes: (args) => changeCommands.preview_changes(args),
    get_job: (args) => changeCommands.get_job(args),
    apply_changes: (args) => changeCommands.apply_changes(args),
    preview_motion: (args) => changeCommands.preview_motion(args),
  }, (name) => name === 'set_adapter_dimensions' ? adapterCommands.getSnapshot().revision : editRevision.current)
  const [error, setError] = useState(false)
  const frameRef = useRef(0)
  const dragTcpRef = useRef(() => {})
  const movePlacedRef = useRef(() => {})
  const aimRef = useRef(() => {})
  const sliding = useRef({ id: 0, index: -1, at: 0 })
  const overridesRef = useRef({})
  const cameraMoved = useRef(false)
  const shownTaught = preview?.plan.taught?.after ?? taught
  const program = workspace === 'teach' ? taught : workspace === 'pick' ? pickKeys : keyframes
  const lastFrame = workspace === 'teach' ? teachLength : program.at(-1).frame
  const canPlay = ready && workspace !== 'service' && workspace !== 'cad' && (workspace !== 'teach' || shownTaught.length > 1)
  // Kept in step during render, not in an effect: an effect can run after a newer edit has already
  // moved the playhead, and would put back the old frame.
  overridesRef.current = overrides
  frameRef.current = frame
  const pose = useMemo(() => {
    if (workspace === 'service') return servicePose
    return sampleKeys(program, frame).map((angle, index) => overrides[index] ?? angle)
  }, [workspace, servicePose, program, frame, overrides, ready])
  // What the viewport and Teach panels show: the preview's motion and pose while one is on screen.
  const shownPose = useMemo(() => {
    if (!preview?.plan.view || workspace !== 'teach') return pose
    return sampleKeys(shownTaught, frame).map((angle, index) => preview.overrides[index] ?? angle)
  }, [preview, workspace, shownTaught, frame, pose])
  // Any edit to the project makes the preview stale, so it leaves the screen.
  if (preview && preview.revision !== editRevision.current) {
    previewRef.current = null
    setPreview(null)
  }
  // The pose an edit has just set, before React renders it, so a fast next MCP call builds on it.
  function refreshPose() {
    const shown = workspaceRef.current
    if (shown === 'service') return
    const keys = shown === 'teach' ? taughtRef.current : shown === 'pick' ? pickKeys : keyframes
    poseRef.current = sampleKeys(keys, frameRef.current).map((angle, index) => overridesRef.current[index] ?? angle)
  }
  poseRef.current = pose
  dragTcpRef.current = dragTcp

  // The parts standing in the scene. Until every one is built, a clearance check would leave some out.
  const placedParts = library.parts.filter((part) => part.placed).map((part) => ({ id: part.id, name: part.name, placement: part.placed, key: thumbKey(part) }))
  // What to build, the same list until a part comes, goes or changes, but not when one only moves.
  const placedNow = placedParts.flatMap(({ id, key }) => [id, key])
  if (placedNow.length !== placedKeys.current.length || placedNow.some((item, at) => item !== placedKeys.current[at])) placedKeys.current = placedNow
  const chosenPlaced = ['inspect', 'teach', 'pick'].includes(workspace) ? placedParts.find(({ id }) => id === placedChoice.id) ?? null : null
  const placedWaiting = placedParts.some(({ id, key }) => placedBuilt[id]?.key !== key)
  const placedProblem = placedWaiting ? 'The parts in the scene are still being built.' : placedParts.map(({ id }) => placedBuilt[id].error).filter(Boolean).join(' ')
  placedStatus.current.problem = placedProblem

  // Builds the feature part, reusing the mesh when this exact spec was just built.
  async function buildFeatures(spec) {
    if (featureMesh.current.spec === spec) return featureMesh.current.mesh
    const mesh = await runCad('mesh', spec, 'feature')
    featureMesh.current = { spec, mesh }
    return mesh
  }

  function readStepPart(data) {
    let reading = stepMeshes.current.get(data)
    if (!reading) {
      reading = runCad('mesh', data, 'step')
      stepMeshes.current.set(data, reading)
      reading.catch(() => stepMeshes.current.delete(data))
    }
    return reading
  }

  // The linear moves of a taught keyframe list, solved once per list. Null when there are none.
  function linearMotion(keys) {
    if (!keys.some((key) => key.motion === 'linear') || !viewport.current) return null
    let solved = linearMoves.current.get(keys)
    if (!solved) {
      solved = viewport.current.solveLinearMoves(keys)
      linearMoves.current.set(keys, solved)
    }
    return solved
  }

  // Where taught motion runs the arm into itself or the floor: [{ from, to, what, with }], checked
  // once per keyframe list. Null without poses or before the viewport is ready.
  function teachCollisions(keys) {
    if (!keys.length || !viewport.current) return null
    const length = teachLengthRef.current
    const { stamp, problem } = placedStatus.current
    if (problem) throw new Error(problem)
    let checked = teachHits.current.get(keys)
    if (checked?.length !== length || checked.stamp !== stamp) {
      checked = { length, stamp, hits: viewport.current.checkTeachClearance((at) => sampleKeys(keys, at), length) }
      teachHits.current.set(keys, checked)
    }
    return checked.hits
  }

  // A program's pose at a frame: on the straight line inside linear moves, interpolated otherwise.
  function sampleKeys(keys, frame) {
    return linearMotion(keys)?.frames.get(frame) ?? sampleProgram(keys, frame)
  }

  // The project pose in a given view, computed without waiting for a render.
  function projectPoseAt({ workspace: shown, frame: at, overrides: extra }) {
    if (shown === 'service') return servicePose
    const keys = shown === 'teach' ? taughtRef.current : shown === 'pick' ? pickKeys : keyframes
    return sampleKeys(keys, at).map((angle, index) => extra[index] ?? angle)
  }

  // Shows a ready preview: Teach mode for robot changes, CAD mode for adapter-only changes.
  // The view from before the first preview is kept, so Discard can put it back.
  function showPreview(job) {
    const saved = previewRef.current?.saved ?? {
      workspace: workspaceRef.current, frame: frameRef.current, overrides: overridesRef.current, cadSource: cadSourceRef.current,
    }
    const next = { id: job.id, revision: job.revision, plan: job.plan, mesh: job.mesh, featureMesh: job.featureMesh, overrides: job.plan.view?.overrides ?? {}, saved }
    previewRef.current = next
    setPreview(next)
    setPlaying(false)
    if (job.plan.view) {
      switchWorkspace('teach')
      setFrame(job.plan.view.frame)
      frameRef.current = job.plan.view.frame
    } else {
      // A part change shows the feature part; an adapter-only change shows the adapter.
      setCadSource(job.plan.features ? 'feature' : 'adapter')
      switchWorkspace('cad')
    }
    setNotice('Previewing ' + job.plan.summary.length + (job.plan.summary.length === 1 ? ' change' : ' changes') + ' from MCP.')
  }

  // Takes the preview off screen and puts back the view from before it.
  function discardPreview() {
    const shown = previewRef.current
    if (!shown) return
    previewRef.current = null
    setPreview(null)
    setPlaying(false)
    const { saved } = shown
    setCadSource(saved.cadSource)
    switchWorkspace(saved.workspace)
    setFrame(saved.frame)
    setOverrides(saved.overrides)
    frameRef.current = saved.frame
    overridesRef.current = saved.overrides
    keepPlayhead()
    refreshPose()
  }

  // Applies the preview as it was shown, as one Undo step for the whole batch.
  function commitPreview(job) {
    const { plan } = job
    const saved = previewRef.current?.saved
    const changes = []
    if (plan.adapter) {
      adapterCommands.commit(plan.adapter.after, job.mesh)
      changes.push({ type: 'adapter', before: plan.adapter.before, after: plan.adapter.after })
    }
    if (plan.features) {
      changes.push({ type: 'features', before: plan.features.before, after: plan.features.after })
      featureMesh.current = { spec: plan.features.after, mesh: job.featureMesh }
      featuresRef.current = plan.features.after
      setFeatures(plan.features.after)
    }
    if (plan.taught) {
      changes.push({ type: 'taught', before: plan.taught.before, after: plan.taught.after })
      taughtRef.current = plan.taught.after
      setTaught(plan.taught.after)
      persistTaughtProgram(plan.taught.after)
      // Poses saved past the end, or moved there by speeds, lengthen the program to whole seconds.
      const length = Math.max(teachLengthRef.current, Math.ceil((plan.taught.after.at(-1)?.frame ?? 0) / fps) * fps)
      if (length !== teachLengthRef.current) {
        changes.push({ type: 'teachLength', before: teachLengthRef.current, after: length })
        teachLengthRef.current = length
        setTeachLengthState(length)
        persistTeachLength(length)
      }
    }
    if (plan.view) {
      const { cadSource: _source, ...before } = saved
      changes.push({ type: 'pose', before, after: plan.view })
      setPlaying(false)
      if (workspaceRef.current !== 'teach') switchWorkspace('teach')
      setFrame(plan.view.frame)
      setOverrides(plan.view.overrides)
      frameRef.current = plan.view.frame
      overridesRef.current = plan.view.overrides
    }
    const label = 'previewed changes (' + plan.summary.length + ')'
    recordChange({ type: 'batch', label, changes })
    previewRef.current = null
    setPreview(null)
    refreshPose()
    setNotice('Applied ' + label + '.')
    return label
  }

  async function applyShownPreview() {
    try {
      await changeCommands.apply_changes({ expected_revision: editRevision.current, preview_id: previewRef.current?.id })
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    }
  }

  function recordChange(change) {
    // Part lists hold whole parts, images and all, so they are not compared.
    if (change.type !== 'batch' && change.type !== 'parts' && JSON.stringify(change.before) === JSON.stringify(change.after)) return
    const stack = history.current.undo
    stack.push(change)
    if (stack.length > 100) stack.shift()
    history.current.redo.length = 0
    editRevision.current += 1
    setHistoryVersion((version) => version + 1)
  }

  // Jogs the arm. Edits with the same gesture (one drag, one held button) make a single undo step.
  // In another workspace, the edit opens that workspace (at its first frame) before moving the arm.
  function editPose(next, label, gesture, target = workspaceRef.current) {
    setPlaying(false)
    const before = { workspace: workspaceRef.current, frame: frameRef.current, overrides: overridesRef.current }
    const after = target === before.workspace ? { ...before, overrides: next } : { workspace: target, frame: 0, overrides: next }
    if (target !== before.workspace) switchWorkspace(target)
    const last = history.current.undo.at(-1)
    if (gesture && last?.type === 'pose' && last.gesture === gesture && !history.current.redo.length) {
      last.after = after
      editRevision.current += 1
    } else recordChange({ type: 'pose', label, gesture, before, after })
    // Set at once so the next event of a fast gesture builds on this one.
    overridesRef.current = next
    frameRef.current = after.frame
    poseRef.current = poseRef.current.map((angle, index) => next[index] ?? angle)
    setFrame(after.frame)
    setOverrides(next)
  }

  // Puts back one recorded change; a batch puts back its changes in reverse order on undo.
  function restoreChange(change, undo) {
    if (change.type === 'batch') {
      for (const part of undo ? [...change.changes].reverse() : change.changes) restoreChange(part, undo)
      return
    }
    const value = undo ? change.before : change.after
    if (change.type === 'adapter') adapterCommands.restore(value)
    if (change.type === 'parts') applyLibrary(value)
    if (change.type === 'programs') applyPrograms(value)
    if (change.type === 'trace') traced.setTrace(value)
    if (change.type === 'teachLength') {
      teachLengthRef.current = value
      setTeachLengthState(value)
      persistTeachLength(value)
    }
    if (change.type === 'features') {
      featuresRef.current = value
      setFeatures(value)
    }
    if (change.type === 'transform') viewport.current?.restoreTransform(change.id, value)
    if (change.type === 'visibility') setHidden(value)
    if (change.type === 'pose') {
      setPlaying(false)
      if (value.workspace !== workspaceRef.current) switchWorkspace(value.workspace)
      setFrame(value.frame)
      setOverrides(value.overrides)
      frameRef.current = value.frame
      overridesRef.current = value.overrides
      refreshPose()
    }
    if (change.type === 'taught') {
      setPlaying(false)
      setTaught(value)
      taughtRef.current = value
      persistTaughtProgram(value)
      const view = change.shown?.[undo ? 'before' : 'after']
      if (view) {
        if (view.workspace !== workspaceRef.current) switchWorkspace(view.workspace)
        setFrame(view.frame)
        setOverrides(view.overrides)
        frameRef.current = view.frame
        overridesRef.current = view.overrides
      }
      refreshPose()
    }
  }

  // Undo and Redo can shorten the taught program; the playhead must not stay past its end, where a
  // saved project could not be opened again.
  function keepPlayhead() {
    if (workspaceRef.current !== 'teach' || frameRef.current <= teachLengthRef.current) return
    setPlaying(false)
    frameRef.current = teachLengthRef.current
    setFrame(teachLengthRef.current)
    refreshPose()
  }

  // Returns the label of the change it reverted or reapplied, or null.
  function moveHistory(direction) {
    if (adapterCommands.getSnapshot().building) return null
    const from = history.current[direction]
    const change = from.pop()
    if (!change) return null
    const undo = direction === 'undo'
    restoreChange(change, undo)
    keepPlayhead()
    history.current[undo ? 'redo' : 'undo'].push(change)
    editRevision.current += 1
    setHistoryVersion((version) => version + 1)
    setNotice((undo ? 'Undid ' : 'Redid ') + change.label + '.')
    return change.label
  }

  // Teach mode's timing panel: the program length and each move's time and speed.
  const teachTiming = workspace === 'teach' && ready ? {
    length: teachLength,
    timings: moveTimings(shownTaught, measureMove, fps),
    onLength: (seconds) => setTeachLength(Math.round(seconds * fps)),
    onSpeed: (at, speed) => setMove(at, { speed }).error ?? null,
    onExport: exportScript,
  } : null

  // The taught program as URScript (see urscript.js).
  function taughtScript() {
    const keys = taughtRef.current
    return taughtUrscript({
      keys, segments: linearMotion(keys)?.segments ?? [], fps,
      tcpAt: (angles) => viewport.current.tcpAt(angles), sample: (at) => sampleKeys(keys, at), clearance: exportClearance(keys),
    })
  }

  // The collision check that goes with an export, from the button and MCP alike. A check that fails is
  // reported in the export rather than stopping it.
  function exportClearance(keys) {
    try {
      const hits = teachCollisions(keys)
      return hits ? { hits } : { error: 'The viewport is not ready.' }
    } catch (failure) {
      return { error: failure?.message ?? String(failure) }
    }
  }

  async function exportScript() {
    try {
      const program = taughtScript()
      if (await saveScript(program.script, fileName(openProgram(programsRef.current).name, '.script'))) {
        setNotice('Exported a URScript program with ' + program.moves + (program.moves === 1 ? ' move' : ' moves') + '.' +
          (program.collision_check.status === 'clear' ? ' No collisions found.' : '') +
          (program.warnings.length ? ' ' + program.warnings[0] : '') +
          (program.warnings.length > 1 ? ' ' + (program.warnings.length - 1) + ' more in the file.' : ''))
      }
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    }
  }

  // Drawing an extrude outline in the viewport: 1 mm steps, or 5 mm with Snap on.
  const featureSketch = useMemo(() => ready ? {
    start: (options) => {
      const facing = viewport.current?.startSketch({ ...options, snap: snap ? 5 : 1 })
      if (facing) setView(facing)
    },
    finish: () => viewport.current?.finishSketch(),
    undo: () => viewport.current?.undoSketchPoint(),
    cancel: () => viewport.current?.cancelSketch(),
  } : null, [ready, snap])

  // One Undo step per committed change to the part's steps.
  function changeFeatures(next, label) {
    recordChange({ type: 'features', label: 'part ' + label, before: featuresRef.current, after: next })
    featuresRef.current = next
    setFeatures(next)
  }

  // The data of the current part of a kind, which lives in that kind's editor.
  function livePart(kind) {
    if (kind === 'adapter') return adapterCommands.get_body().dimensions
    if (kind === 'feature') return featuresRef.current
    if (kind === 'step') return findPart(libraryRef.current, libraryRef.current.current.step).data
    return traced.snapshot()
  }

  function loadEditor(kind, data) {
    if (kind === 'adapter') adapterCommands.restore(data)
    if (kind === 'feature') {
      featuresRef.current = data
      setFeatures(data)
    }
    if (kind === 'trace') traced.restore(data)
  }

  function commitLibrary(next) {
    libraryRef.current = next
    setLibraryState(next)
  }

  // Makes a library the project's, loading the editors of the kinds whose current part changes.
  function applyLibrary(target) {
    for (const kind of changedKinds(libraryRef.current, target)) loadEditor(kind, findPart(target, target.current[kind]).data)
    commitLibrary(target)
  }

  // Shows another current part in CAD mode. Not an edit: no editor changes.
  function setCadSource(kind) {
    const present = libraryRef.current
    const id = present.current[kind]
    if (id && present.active !== id) commitLibrary({ ...present, active: id })
  }

  // One Undo step for a change to the part list. change(library) gets the list with every part's
  // data filled in, so a part leaving its editor keeps its latest edits. Returns the new list.
  function editLibrary(change, label) {
    const before = fillData(libraryRef.current, livePart)
    const after = change(before)
    recordChange({ type: 'parts', label, before, after })
    applyLibrary(after)
    return after
  }

  // Opens a part in CAD mode. Opening a part that is not in its editor loads it there, as an Undo step.
  function openPartById(id, via = '') {
    const present = libraryRef.current
    const part = findPart(present, id)
    if (present.current[part.kind] === id) commitLibrary({ ...present, active: id })
    else editLibrary((filled) => openPart(filled, id), 'open ' + part.name + via)
    switchWorkspace('cad')
  }

  function createPart(kind, { name, copyOf, via = '' } = {}) {
    const source = copyOf ? findPart(libraryRef.current, copyOf) : null
    const after = editLibrary((filled) => addPart(filled, source
      ? { kind: source.kind, name: name ?? freeCopyName(filled, source.name), data: partData(filled, source.id, livePart), flange: source.flange }
      : { kind, name, data: blankPart(kind) }), (source ? 'duplicate ' + source.name : 'new ' + kindLabels[kind].toLowerCase()) + via)
    switchWorkspace('cad')
    return findPart(after, after.active)
  }

  // Adds a STEP file as a part. The solid is read first, so a file that cannot be used changes nothing.
  async function importStep(file) {
    if (stepImporting || projectBusy) return
    setStepImporting(true)
    setProjectBusy(true)
    setNotice('Reading ' + file.name + '…')
    try {
      if (file.size > stepLimit) throw new Error('The STEP file is larger than ' + stepLimit / 1024 / 1024 + ' MB.')
      const data = await packStep(file.name, new Uint8Array(await file.arrayBuffer()))
      const { size, unit } = await readStepPart(data)
      if (previewRef.current) throw new Error('A preview is on screen. Apply or discard it, then import again.')
      const wanted = stepPartName(data.file)
      const after = editLibrary((filled) => addPart(filled, { kind: 'step', name: freeName(filled.parts, wanted.slice(0, 56)), data }), 'import ' + wanted)
      switchWorkspace('cad')
      await autosave.current?.nameAfter(wanted, file.name)
      setNotice('Imported ' + findPart(after, after.active).name + ': ' + size.join(' × ') + ' mm' + (unit && unit !== 'mm' ? ', converted from ' + unit : '') + '.')
    } catch (failure) {
      setNotice('Could not import ' + file.name + '. ' + (failure?.message ?? String(failure)))
    } finally {
      setStepImporting(false)
      setProjectBusy(false)
    }
  }

  // A clicked face sets one step of the shown flange's frame, and the next step follows.
  function pickFlangeFace(face, hole) {
    const part = findPart(libraryRef.current, libraryRef.current.active)
    if (hole) {
      changeHoles({ picked: toggleHole(part.flange.holes.picked, hole) })
      setNotice('')
      return
    }
    const step = part.flange ? flangePick : 'face'
    const frame = pickFrame(step, face, part.flange?.frame)
    const fit = part.flange?.fit ?? { ...blankFit, part: libraryRef.current.current.adapter }
    let holes = part.flange?.holes ?? blankHoles
    if (step === 'face') holes = { ...holes, picked: movePicked(holes.picked, flangeFaces, frame) }
    editLibrary((filled) => setFlange(filled, part.id, { frame, fit, holes }), 'flange ' + step)
    setFlangePick(pickSteps[pickSteps.indexOf(step) + 1] ?? null)
    setNotice('')
  }

  function changeFit(change) {
    const part = findPart(libraryRef.current, libraryRef.current.active)
    if (part.flange) editLibrary((filled) => setFlange(filled, part.id, { ...part.flange, fit: { ...part.flange.fit, ...change } }), 'fitted part')
  }

  function changeHoles(change) {
    const part = findPart(libraryRef.current, libraryRef.current.active)
    if (part.flange) editLibrary((filled) => setFlange(filled, part.id, { ...part.flange, holes: { ...part.flange.holes, ...change } }), 'checked holes')
  }

  // The hole check of a STEP part for get_body: null until holes are picked. Rows without a partner have
  // no measurements; result is null when no part is fitted or it cannot be built.
  async function readHoleCheck({ frame, fit, holes }) {
    if (!holes.picked.length) return null
    const round = (value, places = 4) => Number(value.toFixed(places)) + 0
    const describe = ({ point, radius }) => ({ diameter_mm: round(radius * 2), centre_mm: point.map((value) => round(value)) })
    const check = { centre_tolerance_mm: holes.centre, axis_tolerance_deg: holes.angle, picked: holes.picked.map(describe), result: null, problem: null }
    if (!fit.part) return check
    try {
      const built = await partMesh(fit.part)
      if (!built) return { ...check, problem: 'The fitted part has nothing to build yet.' }
      const { rows, extra, ok } = compareHoles({ frame, fit, holes }, built)
      check.result = {
        ok, unmatched_part_holes: extra.map(describe),
        holes: rows.map(({ state, match, offset, shift, tilt }, index) => ({
          hole: index + 1, state, part_hole: match && describe(match), offset_mm: match && round(offset), shift_xy_mm: match && shift.map((value) => round(value)), axis_deg: match && round(tilt),
        })),
      }
    } catch (cause) {
      check.problem = 'The fitted part could not be built. ' + (cause?.message ?? String(cause))
    }
    return check
  }

  function clearFlange() {
    setFlangePick(null)
    editLibrary((filled) => setFlange(filled, filled.active, null), 'clear flange frame')
  }

  function freeCopyName(library, name) {
    const names = new Set(library.parts.map((part) => part.name))
    const base = (name + ' copy').slice(0, 60)
    let candidate = base
    for (let number = 2; names.has(candidate); number++) candidate = (name.slice(0, 50) + ' copy ' + number)
    return candidate
  }

  function renamePartById(id, name, via = '') {
    const part = findPart(libraryRef.current, id)
    return editLibrary((filled) => renamePart(filled, id, name), 'rename ' + part.name + via)
  }

  function deletePartById(id, via = '') {
    const part = findPart(libraryRef.current, id)
    const after = editLibrary((filled) => removePart(filled, id), 'delete ' + part.name + via)
    setNotice('Deleted ' + part.name + '. Undo brings it back.')
    return after
  }

  function mountPartById(id, via = '') {
    const part = findPart(libraryRef.current, id)
    return editLibrary((filled) => ({ ...filled, mounted: id }), 'mount ' + part.name + ' on the flange' + via)
  }

  // A part's points in mm as it stands before it is placed.
  function placedPoints({ mesh, turn }) {
    const points = mesh.positions.map((value) => value * 1000)
    if (turn) for (let at = 0; at < points.length; at += 3) [points[at + 1], points[at + 2]] = [-points[at + 2], points[at + 1]]
    return points
  }

  // Stands a part in the robot scene, on the floor beside the robot.
  async function placePartById(id) {
    const { name, placed } = findPart(libraryRef.current, id)
    try {
      if (!placed) {
        const revision = editRevision.current
        const built = await partMesh(id)
        if (!built) throw new Error(name + ' has nothing to place yet. Build it in CAD mode first.')
        if (editRevision.current !== revision || previewRef.current) throw new Error('The project changed while ' + name + ' was being built. Place it again.')
        const count = libraryRef.current.parts.filter((part) => part.placed).length
        editLibrary((filled) => placePart(filled, id, firstPlacement(placedPoints(built), count)), 'place ' + name)
      }
      if (!['inspect', 'teach', 'pick'].includes(workspaceRef.current)) switchWorkspace('inspect')
      setPlacedChoice({ id, handle: 'translate' })
      setNotice(placed ? '' : name + ' stands in the robot scene. Drag the arrows to move it.')
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    }
  }

  function movePlaced(id, placement) {
    const part = findPart(libraryRef.current, id)
    try {
      editLibrary((filled) => placePart(filled, id, placement), (placement ? 'move ' : 'take out ') + part.name)
    } catch (failure) {
      // Puts back what a handle has already moved.
      setLibraryState({ ...libraryRef.current, parts: libraryRef.current.parts.map((item) => item.id === id ? { ...item, placed: { ...item.placed } } : item) })
      setNotice(failure?.message ?? String(failure))
    }
  }
  movePlacedRef.current = movePlaced

  // Runs a part list action from the Workspace panel, showing why it failed when it did.
  function partAction(run) {
    try {
      run()
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    }
  }

  // The open part of a kind, or an error for MCP when the project has none.
  function openOf(kind) {
    const id = libraryRef.current.current[kind]
    if (!id) throw new CommandError('PART_NOT_FOUND', 'The project has no ' + kindLabels[kind].toLowerCase() + ' part. Add one with create_part.', editRevision.current)
    return findPart(libraryRef.current, id)
  }

  // A body from the part commands, under the part's own id and name.
  const named = (body, part) => ({ ...body, id: part.id, name: part.name, kind: part.kind })

  // get_body for any part. Open parts report everything their editor knows; the others report their
  // data, and need open_part before they can be edited or built.
  async function readBody(id = legacyIds.adapter) {
    const part = libraryCommands.part(id)
    if (part.kind === 'step') {
      const revision = editRevision.current
      let read
      try {
        read = await readStepPart(part.data)
      } catch (cause) {
        throw new CommandError('BUILD_FAILED', 'Open CASCADE could not read the STEP file. ' + (cause?.message ?? String(cause)), revision)
      }
      return {
        ...named({ revision, units: 'mm' }, part), open: libraryRef.current.current.step === part.id, file: part.data.file, file_unit: read.unit,
        size_mm: read.size, volume_mm3: Math.round(read.volume * 10) / 10, area_mm2: Math.round(read.area * 10) / 10,
        // Where parts mount on it and what is fitted there, both set in the workbench. mm and unit vectors
        // in the file's own coordinates.
        flange: part.flange ? {
          origin_mm: part.flange.frame.origin, normal: part.flange.frame.z, x_direction: part.flange.frame.x,
          centre_from: part.flange.frame.centre, direction_from: part.flange.frame.direction,
          fitted: part.flange.fit.part && { id: part.flange.fit.part, turn_deg: part.flange.fit.turn, upside_down: part.flange.fit.flip, gap_mm: part.flange.fit.gap },
          hole_check: await readHoleCheck(part.flange),
        } : null,
        note: 'An imported STEP file cannot be edited.',
      }
    }
    if (libraryRef.current.current[part.kind] === part.id) {
      const body = part.kind === 'adapter' ? adapterCommands.get_body() : part.kind === 'feature' ? await partCommands.readFeaturePart() : partCommands.tracedBody()
      return { ...named(body, part), open: true }
    }
    const base = { ...named({ revision: editRevision.current, units: 'mm' }, part), open: false, note: 'Call open_part to edit or build this part.' }
    if (part.kind === 'adapter') return { ...base, dimensions: part.data }
    if (part.kind === 'feature') {
      return { ...base, steps: part.data.steps.map((step, index) => ({ index: index + 1, summary: describeStep(step), ...step })), material: part.data.material ?? 'aluminium' }
    }
    const result = traceToSpec(part.data.trace)
    return { ...base, mode: result.spec?.mode ?? null, view_sizes: result.sizes ?? {}, problem: result.error ?? null }
  }

  // export_step for any part: open parts through the part commands, the others built from their data.
  async function exportPartStep(args) {
    const library = libraryRef.current
    const part = libraryCommands.part(args.body ?? library.active)
    if (part.kind !== 'step' && library.current[part.kind] === part.id) return { ...await partCommands.export_step({ ...args, body: legacyIds[part.kind] }), body: part.id, name: part.name }
    const revision = editRevision.current
    const conflict = () => new CommandError('REVISION_CONFLICT', 'The project has changed. Read it again and retry with its revision.', editRevision.current)
    if (args.expected_revision !== revision) throw conflict()
    const spec = part.kind === 'trace' ? traceToSpec(part.data.trace).spec : part.data
    if (!spec) throw new CommandError('TRACE_INVALID', part.name + ' has no outline to build yet.', revision)
    let document
    try {
      document = await runCad('step', spec, part.kind === 'adapter' ? undefined : part.kind)
    } catch (cause) {
      throw new CommandError('BUILD_FAILED', 'Open CASCADE could not make the STEP file. ' + (cause?.message ?? String(cause)), revision)
    }
    if (editRevision.current !== revision) throw conflict()
    const saved = await writeExport('step', document, legacyIds[part.kind], revision)
    setNotice('Exported ' + saved.path.split('/').pop() + ' via MCP.')
    return { body: part.id, name: part.name, revision, path: saved.path, bytes: saved.bytes, solids: (document.match(/MANIFOLD_SOLID_BREP/g) ?? []).length }
  }

  // A part's mesh, built from its data: { mesh, turn } or null when it cannot be built yet.
  async function partMesh(id) {
    const present = libraryRef.current
    const part = findPart(present, id)
    if (!part) return null
    const current = present.current[part.kind] === id
    if (part.kind === 'adapter') return { mesh: current ? adapterCommands.getSnapshot().mesh ?? await runCad('mesh', adapterCommands.get_body().dimensions) : await runCad('mesh', part.data) }
    if (part.kind === 'feature') return { mesh: current ? await buildFeatures(featuresRef.current) : await runCad('mesh', part.data, 'feature') }
    if (part.kind === 'step') return { mesh: await readStepPart(part.data) }
    const spec = current ? builtTraceRef.current : traceToSpec(part.data.trace).spec
    return spec ? { mesh: await runCad('mesh', spec, 'trace'), turn: spec.mode === 'revolve' } : null
  }

  // What a part's picture shows: its data, so the picture is redrawn when the part changes.
  function thumbKey(part) {
    if (part.kind === 'step' || libraryRef.current.current[part.kind] !== part.id) return part.data
    return part.kind === 'adapter' ? adapterCommands.getSnapshot().dimensions : part.kind === 'feature' ? featuresRef.current : builtTraceRef.current
  }

  function rememberThumb(id, key, mesh) {
    const url = partThumbnail(mesh)
    if (url) setThumbs((all) => ({ ...all, [id]: { url, key } }))
  }

  async function applyDimensions(next) {
    try {
      await adapterCommands.set_adapter_dimensions({ dimensions: next, expected_revision: adapterRevision })
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    }
  }

  // Runs a kernel action on the part open in CAD mode, so every export comes from the same data.
  function buildShown(action) {
    if (stepData) return runCad(action, stepData, 'step')
    if (cadSource === 'trace') return runCad(action, traceSpec, 'trace')
    if (cadSource === 'feature') return runCad(action, features, 'feature')
    return runCad(action, adapterCommands.get_body().dimensions)
  }

  // The production drawing ('pdf') or hole table ('csv') of the part open in CAD mode.
  async function exportProduction(kind) {
    setProductionExporting(kind)
    try {
      const name = activePart.name
      const material = cadSource === 'feature' ? materials[features.material ?? defaultMaterial].label : null
      const [drawing, { drawSheets }] = await Promise.all([buildShown('drawing'), import('./drawing-sheet')])
      const { other, holes, bounds } = drawing
      if (kind === 'csv' && !holes.length) throw new Error(name + ' has no round holes along Z to list.')
      const now = new Date()
      const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((value) => String(value).padStart(2, '0')).join('-')
      const document = kind === 'pdf' ? drawSheets(drawing, { name, date, datum, material, rasterize: rasterizeText }) : holeCsv(nameHoles(holes, datumPoint(datum, bounds)), datum)
      if (await saveDocument(document, fileName(name, kind === 'pdf' ? ' drawing.pdf' : ' holes.csv'))) {
        setNotice(name + (kind === 'pdf' ? ' drawing exported as PDF.' : ' hole table exported as CSV.') + (other ? ' ' + other + (other === 1 ? ' hole' : ' holes') + ' not along Z left out of the table.' : ''))
      }
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    } finally {
      setProductionExporting('')
    }
  }

  async function exportAdapter() {
    setStepExporting(true)
    try {
      const document = await buildShown('step')
      if (await saveStep(document, fileName(activePart.name, '.step'))) setNotice(activePart.name + ' exported as STEP.')
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    } finally {
      setStepExporting(false)
    }
  }

  async function applyProject(source, message = 'Project opened.') {
    const snapshot = decodeProject(source, { modes: modes.map(({ id }) => id), parts: Object.keys(parts), joints })
    await traced.restore(snapshot.traced)
    commitLibrary(snapshot.library)
    setThumbs({})
    featuresRef.current = snapshot.features
    setFeatures(snapshot.features)
    setToolMount(snapshot.pickTool.mounted)
    setRetarget(snapshot.pickTool.retarget)
    setPlaying(false)
    setWorkspace(snapshot.workspace)
    setView('orbit')
    setTool('select')
    setMeasure(false)
    setFrame(snapshot.frame)
    loadPrograms(snapshot.programs)
    setOverrides(Object.fromEntries(snapshot.pose.map((angle, index) => [index, angle])))
    setServicePose(snapshot.pose)
    adapterCommands.restore(snapshot.adapter)
    rotateMcpProjectId()
    changeCommands.reset()
    previewRef.current = null
    setPreview(null)
    setExpanded(snapshot.expanded)
    setSelected(snapshot.selected)
    setHidden(snapshot.hidden)
    setIsolated(snapshot.isolated)
    setGrid(snapshot.grid)
    setWireframe(snapshot.wireframe)
    setSnap(snapshot.snap)
    setSection(snapshot.section)
    setShowAxes(snapshot.showAxes)
    setExplosion(snapshot.explosion)
    setServiceJoint(snapshot.service.joint)
    setServicePart(snapshot.service.part)
    setServiceHidden(snapshot.service.hidden)
    setSeparation(snapshot.service.separation)
    cameraMoved.current = true
    history.current = { undo: [], redo: [] }
    editRevision.current = 0
    setSceneRestore({ transforms: snapshot.transforms, camera: snapshot.camera })
    setNotice(message)
  }

  async function openProject(file) {
    if (projectBusy || !ready) return
    if (!desktop && !file) {
      fileInput.current.click()
      return
    }
    setProjectBusy(true)
    try {
      const source = file ? await readBrowserProject(file) : await openNativeProject()
      if (source !== null) {
        if (autosave.current) await keepNow()
        await applyProject(source)
        // The project that was open stays in the list.
        if (autosave.current) await autosave.current.add(source, { name: file.name.replace(/\.[^.]*$/, ''), file: file.name })
        await listProjects()
      }
    } catch (failure) {
      setNotice('Could not open project. ' + (failure?.message ?? String(failure)))
    } finally {
      setProjectBusy(false)
    }
  }

  // The open project as the text of its file.
  function projectText() {
    return encodeProject({
      workspace, frame, pose, taught, teachLength, programs: encodePrograms(programs), adapter: adapterCommands.get_body().dimensions, selected, hidden, isolated, expanded,
      grid, wireframe, snap, section, showAxes, explosion,
      service: { joint: serviceJoint, part: servicePart, hidden: serviceHidden, separation },
      cadSource, trace: traced.serialize(), features, pickTool: { mounted: toolMount, retarget },
      library: encodeLibrary(libraryRef.current, (kind, data) => kind === 'trace' ? { ...data.trace, images: data.images } : data),
      ...viewport.current.captureScene(),
    })
  }

  // The project's picture is what was last on screen: the part in CAD mode, the robot scene elsewhere.
  // The scene is drawn again only when it may have changed.
  function takePicture(text) {
    if (workspace === 'cad') return thumbs[library.active]?.url
    const of = text + placedStatus.current.stamp
    if (projectThumb.current.of !== of) projectThumb.current = { of, url: viewport.current.snapshot(96) }
    return projectThumb.current.url
  }

  function keepNow() {
    const text = projectText()
    return autosave.current.save(text, {
      parts: libraryRef.current.parts.length, programs: countTaught(livePrograms()),
      thumb: takePicture(text) ?? autosave.current.current.thumb,
    })
  }

  async function listProjects() {
    if (autosave.current) setProjects(await autosave.current.list())
  }

  // Keeps the project in this browser. A preview is not part of the project, so it waits for that to end.
  keepProject.current = async () => {
    if (!autosave.current || !viewport.current || autosaveState === 'loading' || projectBusy || playing || preview || adapterBuilding) return
    try {
      if (await keepNow()) {
        setAutosaveState('saved')
        await listProjects()
      }
    } catch (failure) {
      console.error(failure)
      if (autosaveState !== 'failed') setNotice('This browser could not keep a copy of the project. Use Save project to keep your work.')
      setAutosaveState('failed')
    }
  }

  // Opens the project this browser kept, once the viewport can show it.
  useEffect(() => {
    if (!ready || desktop || autosave.current) return
    async function restore() {
      setProjectBusy(true)
      try {
        const opened = createProjects(await openStore(), sessionStorage, navigator.locks)
        const { source, fresh } = await opened.restore()
        autosave.current = opened
        if (source !== null) await applyProject(source, 'Your last work is open again.')
        else {
          if (fresh) {
            // The taught motion left in the browser belongs to another project.
            taughtRef.current = []
            setTaught([])
          }
          opened.begin(projectText())
        }
        setAutosaveState('on')
      } catch (failure) {
        console.error(failure)
        // A project that cannot be opened is left alone in the list; this tab goes on with a new one.
        try { await autosave.current?.create() } catch { autosave.current = null }
        setAutosaveState(autosave.current ? 'on' : 'failed')
        setNotice('Could not open your last work from this browser. ' + (failure?.message ?? String(failure)))
      } finally {
        await listProjects().catch(console.error)
        setProjectBusy(false)
      }
    }
    restore()
  }, [ready])

  // Any render may have changed the project, so each one starts the wait again; what has not changed is
  // not written. Moving the camera renders nothing here, so the end of a gesture counts too.
  const keepTimer = useRef(0)
  function keepSoon() {
    clearTimeout(keepTimer.current)
    keepTimer.current = setTimeout(() => keepProject.current(), 800)
  }
  useEffect(() => { if (!desktop) keepSoon() })
  useEffect(() => {
    if (desktop) return
    const leave = () => { if (document.visibilityState === 'hidden') keepProject.current() }
    window.addEventListener('pointerup', keepSoon)
    window.addEventListener('wheel', keepSoon, { passive: true })
    document.addEventListener('visibilitychange', leave)
    return () => {
      clearTimeout(keepTimer.current)
      window.removeEventListener('pointerup', keepSoon)
      window.removeEventListener('wheel', keepSoon)
      document.removeEventListener('visibilitychange', leave)
    }
  }, [])

  // Leaves the open project, which is kept, for a new or another one. An empty project is what the app
  // starts with, so the page is loaded again for it.
  async function leaveProject(go) {
    if (projectBusy) return
    setPlaying(false)
    setProjectBusy(true)
    let loading = false
    const startOver = () => {
      loading = true
      persistTaughtProgram([])
      persistTeachLength(teachEnd)
    }
    try {
      await keepNow()
      await go(startOver)
      if (loading) window.location.reload()
      else await listProjects()
    } catch (failure) {
      loading = false
      setNotice(failure?.message ?? String(failure))
    } finally {
      if (!loading) setProjectBusy(false)
    }
  }

  const newProject = () => leaveProject(async (startOver) => {
    await autosave.current.create()
    startOver()
  })

  const switchProject = (id) => leaveProject((startOver) => autosave.current.open(id, async (source) => {
    if (source === null) startOver()
    else await applyProject(source, projects.find((project) => project.id === id).name + ' is open.')
  }))

  async function changeProjects(change) {
    try {
      await change(autosave.current)
      await listProjects()
    } catch (failure) {
      setNotice(failure?.message ?? String(failure))
    }
  }

  // Other tabs change the list too.
  useEffect(() => {
    if (!projectsShown) return
    const refresh = () => { listProjects().catch(console.error) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [projectsShown])

  async function writeProject() {
    if (projectBusy || !ready || adapterCommands.getSnapshot().building) return
    setProjectBusy(true)
    try {
      const outcome = await saveProject(projectText(), autosave.current && fileName(autosave.current.current.name, '.' + PROJECT_EXTENSION))
      if (outcome) setNotice('Project saved.')
    } catch (failure) {
      setNotice('Could not save project. ' + (failure?.message ?? String(failure)))
    } finally {
      setProjectBusy(false)
    }
  }

  function showInspector() {
    setFocused(false)
    setDock(true)
  }

  function resizeDock(event) {
    const start = splitterDrag.current
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    setSidebarWidth(clampSidebar(start.width + start.x - event.clientX))
  }

  useEffect(() => {
    if (desktop) {
      let active = true
      async function syncNative() {
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window')
          const value = await getCurrentWindow().isFullscreen()
          if (active) setFullscreen(value)
        } catch {
          // The viewport focus control remains available in older desktop builds.
        }
      }
      syncNative()
      window.addEventListener('resize', syncNative)
      return () => { active = false; window.removeEventListener('resize', syncNative) }
    }
    function syncBrowser() {
      setFullscreen(Boolean(document.fullscreenElement))
    }
    document.addEventListener('fullscreenchange', syncBrowser)
    return () => document.removeEventListener('fullscreenchange', syncBrowser)
  }, [])

  async function toggleFullscreen() {
    try {
      if (desktop) {
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        const window = getCurrentWindow()
        const next = !(await window.isFullscreen())
        await window.setFullscreen(next)
        setFullscreen(next)
      } else if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen()
      } else {
        setFocused((current) => !current)
      }
    } catch {
      setFocused((current) => !current)
    }
  }

  function switchWorkspace(next) {
    if (next === workspaceRef.current) return
    workspaceRef.current = next
    if (next !== 'inspect') showInspector()
    if (next === 'service') setServicePose(pose)
    setMeasure(false)
    setPlaying(false)
    setFrame(0)
    setOverrides({})
    setTool('select')
    setView('perspective')
    setWorkspace(next)
    cameraMoved.current = false
  }

  // Saves the shown pose as the keyframe at frame and moves the playhead there, so the arm stays put.
  // The distances that time a move: the TCP's straight line in mm and the largest joint turn in degrees.
  function measureMove(previous, key) {
    const a = viewport.current?.tcpAt(previous.angles).position
    const b = viewport.current?.tcpAt(key.angles).position
    return {
      mm: a && b ? Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : 0,
      deg: Math.max(...key.angles.map((angle, index) => Math.abs(angle - previous.angles[index]))),
    }
  }

  // Times keyframes that have a speed. Returns { keys, length } with the program lengthened (to whole
  // seconds) when the keys no longer fit, or null when they would run past the longest program.
  function timeTaught(keys) {
    const timed = keys.length > 1 ? retimeKeys(keys, measureMove, fps) : keys
    const last = timed.at(-1)?.frame ?? 0
    if (last > teachLimits.max) return null
    return { keys: timed, length: Math.max(teachLengthRef.current, Math.ceil(last / fps) * fps) }
  }

  // Commits a change to the taught keyframes, timed, as one Undo step with any longer program it needs.
  // shown is { before, after } views for Undo. Returns the timed keys, or null when they do not fit.
  function commitTaught(before, next, label, shown) {
    const timed = timeTaught(next)
    if (!timed) {
      setNotice('That would make the program longer than ' + teachLimits.max / fps + ' s. Raise the speeds or remove poses.')
      return null
    }
    const change = { type: 'taught', label, before, after: timed.keys, ...(shown && { shown }) }
    const lengthBefore = teachLengthRef.current
    recordChange(timed.length === lengthBefore ? change
      : { type: 'batch', label, changes: [change, { type: 'teachLength', label: 'program length', before: lengthBefore, after: timed.length }] })
    if (timed.length !== lengthBefore) {
      teachLengthRef.current = timed.length
      setTeachLengthState(timed.length)
      persistTeachLength(timed.length)
    }
    taughtRef.current = timed.keys
    setTaught(timed.keys)
    persistTaughtProgram(timed.keys)
    return timed.keys
  }

  // Sets the program length in frames. It cannot cut off a taught pose. Returns an error message or null.
  function setTeachLength(frames) {
    const last = taughtRef.current.at(-1)?.frame ?? 0
    if (!Number.isInteger(frames) || frames < teachLimits.min || frames > teachLimits.max) return 'The program must be ' + teachLimits.min / fps + ' to ' + teachLimits.max / fps + ' s long.'
    if (frames < last) return 'The last pose is at ' + (last / fps).toFixed(2) + ' s; delete it or move it before shortening the program.'
    if (frames === teachLengthRef.current) return null
    setPlaying(false)
    recordChange({ type: 'teachLength', label: 'program length', before: teachLengthRef.current, after: frames })
    teachLengthRef.current = frames
    setTeachLengthState(frames)
    persistTeachLength(frames)
    if (frameRef.current > frames) {
      frameRef.current = frames
      setFrame(frames)
    }
    return null
  }

  // Makes programs the project's, with the open one in Teach mode.
  function loadPrograms(next) {
    const { keys, length } = openProgram(next)
    programsRef.current = next
    setPrograms(next)
    taughtRef.current = keys
    setTaught(keys)
    persistTaughtProgram(keys)
    teachLengthRef.current = length
    setTeachLengthState(length)
    persistTeachLength(length)
  }

  // The same for an edit or its Undo: another program starts from its first frame.
  function applyPrograms(next) {
    const moved = next.open !== programsRef.current.open
    loadPrograms(next)
    if (!moved || workspaceRef.current !== 'teach') return
    setPlaying(false)
    setFrame(0)
    setOverrides({})
    frameRef.current = 0
    overridesRef.current = {}
    refreshPose()
  }

  // One Undo step for a change to the programs. change gets them with the open one's latest poses.
  function editPrograms(change, label) {
    const before = livePrograms()
    const after = change(before)
    recordChange({ type: 'programs', label, before, after })
    applyPrograms(after)
  }

  function showProgram(id) {
    if (id !== programsRef.current.open) editPrograms((all) => selectProgram(all, id), 'open ' + findProgram(programsRef.current, id).name)
    switchWorkspace('teach')
  }

  function createProgram(copyOf) {
    editPrograms((all) => addProgram(all, copyOf), copyOf ? 'duplicate ' + findProgram(programsRef.current, copyOf).name : 'new program')
    switchWorkspace('teach')
  }

  function deleteProgram(id) {
    const { name } = findProgram(programsRef.current, id)
    editPrograms((all) => removeProgram(all, id), 'delete ' + name)
    setNotice('Deleted ' + name + '. Undo brings it back.')
  }

  function savePoseAt(at, via = '', motion) {
    setPlaying(false)
    const before = taughtRef.current
    const next = saveKeyframe(before, { frame: at, angles: [...poseRef.current], motion })
    // A speed may move the saved pose and those after it; the playhead follows the saved pose.
    const index = next.findIndex((key) => key.frame === at)
    const shown = { workspace: workspaceRef.current, frame: frameRef.current, overrides: overridesRef.current }
    const timed = timeTaught(next)
    const landed = timed ? timed.keys[index].frame : at
    // Undo also puts back the pose that was shown before saving, not only the keyframes.
    if (!commitTaught(before, next, 'taught pose', { before: shown, after: { ...shown, frame: landed, overrides: {} } })) return null
    frameRef.current = landed
    overridesRef.current = {}
    setFrame(landed)
    setOverrides({})
    setNotice(`Pose saved at frame ${landed}${via ? ' via ' + via : ''}.`)
    return landed
  }

  function savePose() {
    savePoseAt(frame)
  }

  // Sets how the arm reaches the keyframe at a frame (a joint move or a straight TCP line), the move's
  // average speed (mm/s for linear, °/s for joint, null to clear it), or both, as one Undo step.
  // Returns { error } with nothing changed, or { segment }: the solved linear move, or null.
  function setMove(at, { motion, speed }, via = '') {
    const before = taughtRef.current
    const { keys, error } = changeMove(before, at, { motion, speed })
    if (error) return { error }
    const index = before.findIndex((key) => key.frame === at)
    const next = commitTaught(before, keys, motion === undefined ? 'move speed' : motion + ' move')
    if (!next) return { error: 'That would make the program too long.' }
    const landed = next[index].frame
    const segment = linearMotion(next)?.segments.find((item) => item.to === landed) ?? null
    if (motion !== undefined) {
      setNotice(segment && segment.status !== 'linear'
        ? 'The straight line to frame ' + landed + ' is not reachable, so it plays as a joint move.'
        : 'Frame ' + landed + ' is reached by a ' + motion + ' move' + (via ? ' via ' + via : '') + '.')
    }
    return { segment }
  }

  function deletePose(at) {
    if (taught.length <= 2) setPlaying(false)
    commitTaught(taughtRef.current, taughtRef.current.filter((key) => key.frame !== at), 'pose deletion')
  }

  function seek(next) {
    setOverrides({})
    if (previewRef.current) setPreview({ ...previewRef.current, overrides: {} })
    setFrame(next)
  }

  function setJoint(index, angle) {
    // Slider events closer together than this belong to one drag.
    const now = performance.now()
    const slide = sliding.current
    if (slide.index !== index || now - slide.at > 800) slide.id += 1
    Object.assign(slide, { index, at: now })
    editPose({ ...overridesRef.current, [index]: angle }, joints[index].joint + ' angle', 'slider' + slide.id)
  }

  // Moves the TCP by inverse kinematics; the joints change only when the pose is reachable.
  function applyTcpSolution(result, what, gesture) {
    if (!result) return false
    if (!result.converged) {
      setNotice(what + ' is out of reach' + (result.position > 1e-4 ? ' (' + (result.position * 1000).toFixed(1) + ' mm short)' : '') + '. The arm did not move.')
      return false
    }
    editPose(Object.fromEntries(result.angles.map((angle, index) => [index, angle])), 'TCP move', gesture)
    return true
  }

  function moveTcp(target) {
    return applyTcpSolution(viewport.current?.solveTcpTarget(poseRef.current, target), 'That TCP pose')
  }

  // Points the TCP straight into the hole that was clicked on a part in the scene.
  aimRef.current = (hole) => {
    if (!hole) {
      setNotice('Click a round hole of a part in the scene.')
      return
    }
    const moved = applyTcpSolution(viewport.current?.aimTcp(poseRef.current, hole, aim.distance), 'That hole')
    if (moved === false) return
    setAim((now) => ({ ...now, on: false }))
    setPlacedChoice((choice) => ({ ...choice, id: null }))
    setNotice('The TCP looks into the ' + (hole.radius * 2).toFixed(1) + ' mm hole from ' + aim.distance + ' mm away. Save the pose to keep it.')
  }

  // Reads the latest pose, so repeated steps while a button is held keep adding up.
  function jogTcp({ gesture, ...jog }) {
    return applyTcpSolution(viewport.current?.jogTcp(poseRef.current, { ...jog, frame: tcpControl.frame }), 'The next step', gesture)
  }

  function dragTcp(angles, drag) {
    if (!angles) {
      setNotice('That point is out of reach. The arm stopped at the last reachable pose.')
      return
    }
    editPose(Object.fromEntries(angles.map((angle, index) => [index, angle])), 'TCP drag', 'drag' + drag)
  }

  function togglePlayback() {
    if (!canPlay) return
    if (!playing) {
      setOverrides({})
      if (previewRef.current) setPreview({ ...previewRef.current, overrides: {} })
    }
    setPlaying(!playing)
  }

  function changeExplosion(amount, reframe = false) {
    setExplosion(amount)
    viewport.current?.setExplosion(amount, reframe)
    if (reframe) setView('perspective')
  }

  function choose(id) {
    setSelected(id)
    if (id) setExpanded((open) => [...new Set([...open, ...parts[id].parents])])
  }

  useEffect(() => {
    const controller = new AbortController()
    createViewport(mount.current, {
      signal: controller.signal,
      onSelect: choose,
      onSelectDrive: setServicePart,
      onMeasure: setMeasurement,
      onTransform: (change) => recordChange({ ...change, type: 'transform', label: 'object transform' }),
      onChange: () => setTransformVersion((version) => version + 1),
      onOrbit: () => { cameraMoved.current = true; setView('orbit') },
      onTcpMove: (angles, drag) => dragTcpRef.current(angles, drag),
      onSelectPlaced: (id) => setPlacedChoice((choice) => choice.id === id ? choice : { ...choice, id }),
      onHole: (hole) => aimRef.current(hole),
      onPlace: (id, placement) => movePlacedRef.current(id, placement),
    }).then((api) => {
      if (controller.signal.aborted) {
        api.dispose()
        return
      }
      viewport.current = api
      setReady(true)
    }).catch((failure) => {
      if (controller.signal.aborted) return
      console.error(failure)
      setError(true)
    })
    return () => {
      controller.abort()
      viewport.current?.dispose()
      viewport.current = null
    }
  }, [])

  useEffect(() => {
    const api = viewport.current
    if (!api) return
    api.setExplosion(0)
    api.setWorkspace(workspace)
  }, [ready, workspace])

  // Only one thing has handles at a time.
  useEffect(() => { viewport.current?.select(chosenPlaced ? null : selected, tool) }, [ready, selected, tool, Boolean(chosenPlaced)])
  const aiming = aim.on && workspace === 'teach' && !preview && !measure && placedParts.length > 0
  useEffect(() => { viewport.current?.aimAtHoles(aiming) }, [ready, aiming])
  useEffect(() => { setAim((now) => now.on ? { ...now, on: false } : now) }, [workspace, measure])
  // Builds the parts in the scene, each again when its data changes, and then shows them.
  useEffect(() => {
    if (!ready) return
    let current = true
    for (const { id, name, key } of placedParts) {
      if (placedBuilt[id]?.key === key) continue
      const keep = (built, error = '') => { if (current) setPlacedBuilt((all) => ({ ...all, [id]: { key, built, error } })) }
      partMesh(id).then((built) => keep(built, built ? '' : name + ' has nothing to show yet.'))
        .catch((failure) => keep(null, name + ' could not be built. ' + (failure?.message ?? String(failure))))
    }
    return () => { current = false }
  }, [ready, placedKeys.current])
  useEffect(() => {
    if (!ready || !viewport.current) return
    const shown = placedParts.filter(({ id, key }) => placedBuilt[id]?.key === key && placedBuilt[id].built)
    const stamp = viewport.current.setPlaced(shown.map(({ id, name, placement }) => ({ id, name, placement, ...placedBuilt[id].built })))
    placedStatus.current.stamp = stamp
    setPlacedStamp(stamp)
  }, [ready, library, placedBuilt])
  useEffect(() => { viewport.current?.selectPlaced(chosenPlaced?.id ?? null, preview || playing || aiming ? null : placedChoice.handle) }, [ready, workspace, chosenPlaced?.id, placedChoice.handle, placedStamp, Boolean(preview), playing, aiming])
  useEffect(() => {
    viewport.current?.setVisibility(workspace === 'pick' || workspace === 'service' || workspace === 'cad' ? visibleParts([], null) : visible)
  }, [ready, visible, workspace])
  useEffect(() => { viewport.current?.setWireframe(wireframe && workspace === 'inspect') }, [ready, wireframe, workspace])
  useEffect(() => { viewport.current?.setGrid(grid) }, [ready, grid])
  useEffect(() => { viewport.current?.setToolAxes(showAxes) }, [ready, showAxes])
  useEffect(() => {
    viewport.current?.setTcpHandle(workspace === 'teach' && !preview && !chosenPlaced && !aiming ? tcpControl.handle : null, tcpControl.frame)
  }, [ready, workspace, tcpControl, preview, Boolean(chosenPlaced), aiming])
  useEffect(() => {
    if (workspace === 'inspect') viewport.current?.setExplosion(explosion, false)
  }, [ready, workspace, explosion])
  useEffect(() => {
    const api = viewport.current
    if (api) {
      api.setPose(shownPose, frame)
      if (workspace === 'teach' || workspace === 'pick') setToolValues(api.toolReadout())
      const hits = api.placedCollisions()
      setPlacedHits((shown) => JSON.stringify(shown) === JSON.stringify(hits) ? shown : hits)
    }
  }, [ready, frame, shownPose, workspace, placedStamp, toolMount, clearance])
  // Checks the taught motion shown in Teach mode after the panel has drawn, so editing stays smooth.
  useEffect(() => {
    if (!ready || workspace !== 'teach' || !shownTaught.length) {
      setTeachClearance(null)
      return
    }
    const cached = teachHits.current.get(shownTaught)
    if (cached?.length === teachLength && cached.stamp === placedStamp) {
      setTeachClearance({ keys: shownTaught, collisions: cached.hits })
      return
    }
    setTeachClearance({ keys: shownTaught, checking: true })
    if (placedWaiting) return
    const timer = setTimeout(() => {
      try {
        setTeachClearance({ keys: shownTaught, collisions: teachCollisions(shownTaught) })
      } catch (failure) {
        setTeachClearance({ keys: shownTaught, error: failure?.message ?? String(failure) })
      }
    }, 60)
    return () => clearTimeout(timer)
  }, [ready, workspace, shownTaught, teachLength, placedStamp, placedProblem])
  useEffect(() => {
    const api = viewport.current
    if (!api || workspace !== 'pick') return
    let current = true
    setClearance((previous) => ({ ...previous, checking: true }))
    const mountedPart = findPart(library, library.mounted)
    async function mountAndCheck() {
      const built = toolMount ? await partMesh(mountedPart.id) : null
      const mesh = built?.mesh ?? null
      if (!current) return
      const height = api.setToolPart(mesh, { turn: Boolean(built?.turn) })
      const solved = retarget && height > 0 ? api.retargetProgram(pickProgram) : { keys: pickProgram, largestChange: 0, unreached: 0 }
      const collisions = api.checkClearance((at) => sampleProgram(solved.keys, at), solved.keys.at(-1).frame)
      setPickKeys(solved.keys)
      api.setPose(sampleProgram(solved.keys, frameRef.current).map((angle, index) => overridesRef.current[index] ?? angle), frameRef.current)
      setToolValues(api.toolReadout())
      setClearance({
        checking: false, height, collisions, missing: toolMount && !mesh, part: mountedPart.name,
        retargeted: solved.keys !== pickProgram, largestChange: solved.largestChange, unreached: solved.unreached,
      })
    }
    mountAndCheck().catch((failure) => {
      if (!current) return
      api.setToolPart(null)
      setPickKeys(pickProgram)
      setClearance({ checking: false, error: failure?.message ?? String(failure) })
    })
    return () => { current = false }
  }, [ready, workspace, toolMount, retarget, library, traceSpec, adapterMesh, dimensions, features, placedStamp])
  useEffect(() => {
    viewport.current?.configureService(serviceJoint, separation, serviceHidden, servicePart)
  }, [ready, workspace, serviceJoint, separation, serviceHidden, servicePart])

  useEffect(() => { viewport.current?.setSnap(snap) }, [ready, snap])
  useEffect(() => { viewport.current?.setMeasure(measure) }, [ready, measure])
  useEffect(() => { viewport.current?.setSection(section) }, [ready, section])
  useEffect(() => { viewport.current?.setReference(undefined, Boolean(mesh?.visible) && cadSource === 'trace') }, [ready, mesh, cadSource])
  useEffect(() => {
    if (ready && sceneRestore) viewport.current?.restoreScene(sceneRestore)
  }, [ready, sceneRestore])
  useEffect(() => {
    if (!ready || workspace !== 'cad') return
    let current = true
    setCadError('')
    const tracing = cadSource === 'trace'
    if (tracing && !traceSpec) {
      viewport.current?.setAdapter({ positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array() }, cadSource)
      setCadMeshBuilding(false)
      return
    }
    viewport.current?.refitAdapter()
    const shownId = library.active
    if (cadSource === 'adapter' && (previewMesh || adapterMesh)) {
      viewport.current?.setAdapter(previewMesh ?? adapterMesh, cadSource)
      if (!previewMesh && thumbs[shownId]?.key !== dimensions) rememberThumb(shownId, dimensions, adapterMesh)
      setCadMeshBuilding(false)
      return
    }
    setCadMeshBuilding(true)
    if (cadSource === 'feature' && previewFeatureMesh) {
      viewport.current?.setAdapter(previewFeatureMesh, cadSource)
      setFeatureShown(previewFeatureMesh)
      setCadMeshBuilding(false)
      return
    }
    const built = stepData ?? (tracing ? traceSpec : cadSource === 'feature' ? features : dimensions)
    const build = stepData ? readStepPart(stepData) : tracing ? runCad('mesh', traceSpec, 'trace') : cadSource === 'feature' ? buildFeatures(features) : runCad('mesh', dimensions)
    if (cadSource === 'feature') setFeatureShown(null)
    build.then((mesh) => {
      if (!current) return
      viewport.current?.setAdapter(mesh, cadSource)
      if (thumbs[shownId]?.key !== built) rememberThumb(shownId, built, mesh)
      if (cadSource === 'feature') setFeatureShown(mesh)
      if (stepData) setStepShown({ data: stepData, mesh })
    }).catch((failure) => {
      if (!current) return
      const message = failure?.message ?? String(failure)
      setCadError(cadSource === 'feature' || stepData ? message : 'Open CASCADE could not rebuild the solid. ' + message)
    }).finally(() => {
      if (current) setCadMeshBuilding(false)
    })
    return () => { current = false }
  }, [ready, workspace, dimensions, adapterMesh, previewMesh, previewFeatureMesh, library.active, cadSource, stepData, traceSpec, features])
  // The part fitted to the shown flange: built when it or its data changes, then placed by its frame.
  const fittedPart = flange?.fit.part ? findPart(library, flange.fit.part) : null
  const fittedKey = workspace === 'cad' && fittedPart ? thumbKey(fittedPart) : null
  useEffect(() => {
    if (!ready || !fittedPart || workspace !== 'cad') return
    let current = true
    const show = (built, error = '') => { if (current) setFitted({ key: fittedKey, built, error }) }
    partMesh(fittedPart.id).then((built) => show(built, built ? '' : fittedPart.name + ' has nothing to show yet.'))
      .catch((failure) => show(null, fittedPart.name + ' could not be built. ' + (failure?.message ?? String(failure))))
    return () => { current = false }
  }, [ready, workspace, fittedPart?.id, fittedKey])
  useEffect(() => {
    if (!ready || workspace !== 'cad' || stepShown.data !== stepData) return
    viewport.current?.setFlange(flange, fittedKey && fitted.key === fittedKey ? fitted.built : null)
  }, [ready, workspace, stepData, stepShown, flange, fitted, fittedKey])
  const flangeFaces = stepData && stepShown.data === stepData ? stepShown.mesh.faces : null
  const holeCheck = useMemo(() => flange?.holes.picked.length && fittedKey && fitted.key === fittedKey && fitted.built ? compareHoles(flange, fitted.built) : null, [flange, fitted, fittedKey])
  useEffect(() => {
    if (!ready || workspace !== 'cad' || stepShown.data !== stepData) return
    const mark = (hole, index, state, text, match = null) => ({ hole, match, color: holeColors[state], text: (index === null ? '' : index + 1 + '  ') + text })
    const size = ({ radius }) => 'Ø' + Number((radius * 2).toFixed(2))
    viewport.current?.setHoleMarks(!flange ? [] : !holeCheck || flangePick === 'holes' ? flange.holes.picked.map((hole, index) => mark(hole, index, 'picked', size(hole))) : [
      ...holeCheck.extra.map((hole) => ({ ...mark(hole, null, 'extra', size(hole) + ' extra'), below: true })),
      ...holeCheck.rows.map(({ hole, state, match, offset, tilt }, index) => state === 'missing' ? mark(hole, index, state, 'no hole')
        : mark(hole, index, state, offset.toFixed(2) + ' mm' + (tilt > flange.holes.angle ? ' / ' + tilt.toFixed(2) + '°' : ''), state === 'off' ? match : null)),
    ], Boolean(holeCheck))
  }, [ready, workspace, stepData, stepShown, flange, holeCheck, flangePick])
  const pickingFlange = Boolean(flangePick && flangeFaces && workspace === 'cad' && !measure && !preview)
  useEffect(() => { setFlangePick(null) }, [library.active, workspace, measure])
  useEffect(() => {
    if (!pickingFlange) return
    viewport.current?.setFacePick({
      step: flange ? flangePick : 'face', faces: flangeFaces, frame: flange?.frame ?? null, onPick: pickFlangeFace, onMiss: setNotice,
    })
    const stop = (event) => {
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      setFlangePick(null)
    }
    window.addEventListener('keydown', stop, { capture: true })
    return () => {
      window.removeEventListener('keydown', stop, { capture: true })
      viewport.current?.setFacePick(null)
    }
  }, [pickingFlange, flangePick, flange, flangeFaces])
  // Pictures for the parts not drawn yet, one at a time while the Workspace list is open.
  const partsShown = partsPanel && !focused
  useEffect(() => {
    if (!ready || !partsShown || cadMeshBuilding || adapterBuilding) return
    const missing = library.parts.find((part) => {
      const key = thumbKey(part)
      return key && thumbs[part.id]?.key !== key && !thumbFailed.current.has(key)
    })
    if (!missing) return
    let current = true
    const key = thumbKey(missing)
    const timer = setTimeout(() => {
      partMesh(missing.id).then((built) => {
        if (!current) return
        if (built?.mesh) rememberThumb(missing.id, key, built.mesh)
        else thumbFailed.current.add(key)
      }).catch(() => { if (current) thumbFailed.current.add(key) })
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [ready, partsShown, cadMeshBuilding, adapterBuilding, library, thumbs, traceSpec, dimensions, features])

  useEffect(() => {
    if (!playing) return
    const start = performance.now() - (frameRef.current % (lastFrame + 1)) / fps * 1000
    let request
    function tick(now) {
      setFrame(Math.max(0, Math.floor((now - start) / 1000 * fps)) % (lastFrame + 1))
      request = requestAnimationFrame(tick)
    }
    request = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(request)
  }, [playing, lastFrame])

  useEffect(() => {
    function shortcut(event) {
      if (dialog.current?.open || event.altKey || event.target.closest('input, select, textarea, [role="slider"]')) return
      const key = event.key.toLowerCase()
      if (event.metaKey || event.ctrlKey) {
        if (key === 'z' || key === 'y') {
          event.preventDefault()
          moveHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo')
        }
        if (key === 'o') { event.preventDefault(); openProject() }
        if (key === 's') { event.preventDefault(); writeProject() }
        return
      }
      if (workspace === 'inspect' && key in toolKeys) setTool(toolKeys[key])
      if (key === 'f') { cameraMoved.current = true; viewport.current?.focus(); setView('orbit') }
      if (key === 'escape') {
        if (focused) setFocused(false)
        else choose(null)
      }
      if (key === ' ' && event.shiftKey) {
        event.preventDefault()
        setFocused((active) => !active)
        return
      }
      if (key === ' ' && !event.target.closest('button')) {
        event.preventDefault()
        togglePlayback()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => setNotice(''), 3200)
    return () => clearTimeout(timeout)
  }, [notice])

  function changeView(name) {
    cameraMoved.current = name !== 'perspective'
    viewport.current?.view(name)
    setView(name)
  }

  // The open workspace's scene and motion as a GLB: { buffer, stem, seconds }.
  async function sceneGlb() {
    const duration = workspace === 'teach' && taught.length < 2 ? 0 : lastFrame
    const scene = await viewport.current.export({
      service: workspace === 'service',
      pick: workspace === 'pick',
      clipName: workspace === 'teach' ? 'Taught UR10e motion' : workspace === 'pick' ? 'UR10e pick and place' : 'UR10e motion preview',
      duration,
      sample: (at) => sampleKeys(program, at),
    })
    return { ...scene, seconds: workspace === 'service' ? 0 : duration / fps }
  }

  async function exportScene() {
    if (!viewport.current || exporting) return
    setExporting(true)
    setNotice('')
    try {
      const scene = await sceneGlb()
      if (await saveGlb(scene.buffer, scene.stem)) setNotice(workspace === 'service' ? 'Concept joint drive exported as GLB.' : 'UR10e exported as GLB.')
    } catch (failure) {
      console.error(failure)
      setNotice('The GLB export failed. Please try again.')
    } finally {
      setExporting(false)
    }
  }

  function toggle(set, id) {
    set((list) => list.includes(id) ? list.filter((item) => item !== id) : [...list, id])
  }

  const transform = ready ? viewport.current?.read(selected) : null
  const showViewportPanel = measure || section.enabled
  const inspectorVisible = dock && !focused
  const hasTimeline = workspace !== 'cad' && workspace !== 'service'
  const lowerDockVisible = !focused && (hasTimeline ? timeline : workspace === 'service')
  const isCad = workspace === 'cad'
  const openProjectName = projects.find(({ current }) => current)?.name
  const currentPart = selected ? parts[selected]?.name : null
  const stateLabel = error ? 'Viewport unavailable' : !ready ? 'Loading model' : cadBuilding && isCad ? 'Building solid' : playing ? 'Playing' : 'Ready'

  return (
    <div className={`app ${focused ? 'viewport-focused' : ''}`}>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="identity"><span className="brand-icon"><Boxes size={22} strokeWidth={1.8} /></span><span>Assembly<span className="brand-accent">.</span>Lab</span></div>
          <div className="header-divider" />
          <div className="document-title">
            <span className="document-type">{openProjectName && <span className="document-project">{openProjectName} / </span>}{isCad ? 'PART DESIGN' : 'ROBOT WORKCELL'}</span>
            <h1>{isCad ? activePart.name : 'UR10e Collaborative Robot'}</h1>
          </div>
          <div className="header-actions">
            <input ref={fileInput} type="file" hidden accept=".assemblylab,application/json" onChange={(event) => {
              const file = event.target.files[0]
              event.target.value = ''
              if (file) openProject(file)
            }} />
            {!desktop && <IconButton label="New project" disabled={!ready || projectBusy || autosaveState === 'loading' || !autosave.current} onClick={newProject}><FilePlus2 size={17} /></IconButton>}
            <IconButton label="Open project" disabled={!ready || projectBusy} onClick={() => openProject()}><FolderOpen size={17} /></IconButton>
            <IconButton label="Save project" disabled={!ready || projectBusy || adapterBuilding} onClick={writeProject}><Save size={17} /></IconButton>
            <span className="header-divider action-divider" />
            <IconButton label="Controls" onClick={() => dialog.current.showModal()}><CircleHelp size={17} /></IconButton>
            <IconButton label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} aria-pressed={fullscreen} onClick={toggleFullscreen}>
              {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </IconButton>
            <Button variant="outline" aria-label={workspace === 'cad' ? 'Export STEP' : 'Export GLB'} onClick={workspace === 'cad' ? exportAdapter : exportScene} disabled={!ready || exporting || (workspace === 'cad' && (cadBuilding || Boolean(preview) || stepExporting || Boolean(cadError) || (cadSource === 'trace' && !traceSpec)))} className="export-button"><Download size={16} /><span>{exporting || stepExporting ? 'Exporting…' : workspace === 'cad' ? 'Export STEP' : 'Export GLB'}</span></Button>
          </div>
        </div>
      </header>

      <main className="workspace">
        <div className="workspace-bar">
          <nav className="mode-nav" aria-label="Workbench modes">
            {modes.map(({ id, label, compact, icon: Icon }) =>
              <Button key={id} variant="ghost" aria-label={label} aria-pressed={workspace === id} onClick={() => switchWorkspace(id)}>
                <Icon size={15} /><span className={compact && compact !== label ? 'mode-label-wide' : undefined}>{label}</span>
                {compact && compact !== label && <span className="mode-label-compact" aria-hidden="true">{compact}</span>}
              </Button>
            )}
          </nav>
          <div className="workspace-actions">
            {hasTimeline && <Button className="primary-play" onClick={togglePlayback} disabled={!canPlay}
              aria-label={playing ? 'Pause motion' : 'Play motion'}>
              {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
              <span>{playing ? 'Pause' : 'Play motion'}</span>
            </Button>}
            {hasTimeline && <IconButton label={timeline && !focused ? 'Hide timeline' : 'Show timeline'} aria-pressed={timeline && !focused}
              onClick={() => { setTimeline(focused ? true : !timeline); setFocused(false) }}><PanelBottom size={17} /></IconButton>}
            <IconButton label={partsShown ? 'Hide workspace' : 'Show workspace'} aria-pressed={partsShown}
              onClick={() => { setPartsPanel(!partsShown); setFocused(false) }}><PanelLeft size={17} /></IconButton>
            <IconButton label={inspectorVisible ? 'Hide inspector' : 'Show inspector'} aria-pressed={inspectorVisible}
              onClick={() => { setDock(!inspectorVisible); setFocused(false) }}><PanelRight size={17} /></IconButton>
          </div>
        </div>
        <div className={`workbench ${inspectorVisible ? 'has-sidebar' : ''} ${partsShown ? 'has-parts' : ''}`} style={{ '--sidebar-width': `${sidebarWidth}px` }}>
          {partsShown && <WorkspacePanel workspace={workspace} onMode={switchWorkspace} listing={projectsShown} onListing={setProjectsShown} projects={desktop || !projects.length ? null : {
            projects, locked: !ready || projectBusy || Boolean(preview) || adapterBuilding || stepImporting,
            onOpen: switchProject, onNew: newProject, onOpenFile: () => openProject(),
            onRename: (id, name) => changeProjects((kept) => kept.rename(id, name)),
            onDuplicate: (id) => changeProjects(async (kept) => {
              if (id === kept.current.id) await keepNow()
              await kept.duplicate(id)
            }),
            onDelete: ({ id, name }) => {
              if (window.confirm('Delete ' + name + ' from this browser? This cannot be undone.')) changeProjects((kept) => kept.remove(id))
            },
          }} library={library} programs={fillOpen(programs, { keys: taught, length: teachLength })}
            onProgram={{
              open: (id) => partAction(() => showProgram(id)),
              create: (copyOf) => partAction(() => createProgram(copyOf)),
              rename: (id, name) => partAction(() => editPrograms((all) => renameProgram(all, id, name), 'rename ' + findProgram(programs, id).name)),
              remove: (id) => partAction(() => deleteProgram(id)),
            }}
            locked={!ready || Boolean(preview) || adapterBuilding || stepImporting}
            thumbs={Object.fromEntries(Object.entries(thumbs).map(([id, thumb]) => [id, thumb.url]))}
            onOpen={(id) => partAction(() => openPartById(id))}
            onCreate={(kind) => partAction(() => createPart(kind))}
            onImport={importStep}
            onDuplicate={(id) => partAction(() => createPart(null, { copyOf: id }))}
            onRename={(id, name) => partAction(() => renamePartById(id, name))}
            onDelete={(id) => partAction(() => deletePartById(id))}
            onPlace={placePartById}
            onMount={(id) => partAction(() => mountPartById(id))} />}
          <div className="workbench-main">
            <section className={`viewport panel ${workspace === 'cad' ? 'cad-viewport' : ''}`} aria-label="3D viewport">
              <div className="viewport-header">
                <div className="viewport-title"><Box size={15} /><h2>3D Viewport</h2></div>
                <div className="viewport-actions">
                  <IconButton label="Undo" onClick={() => moveHistory('undo')} disabled={adapterBuilding || !history.current.undo.length}><Undo2 size={16} /></IconButton>
                  <IconButton label="Redo" onClick={() => moveHistory('redo')} disabled={adapterBuilding || !history.current.redo.length}><Redo2 size={16} /></IconButton>
                  <span className="vertical-rule" />
                  <IconButton label="Snap transforms" aria-pressed={snap} onClick={() => setSnap(!snap)} title="Snap move 5 mm, rotate 5°, scale 0.1"><Magnet size={16} /></IconButton>
                  <IconButton label="Measure distance" aria-pressed={measure} onClick={() => { if (!measure) showInspector(); setMeasure(!measure) }}><Ruler size={16} /></IconButton>
                  <IconButton label="Section view" aria-pressed={section.enabled} onClick={() => { if (!section.enabled) showInspector(); setSection({ ...section, enabled: !section.enabled }) }}><Scissors size={16} /></IconButton>
                  {workspace === 'inspect' && <Button className="explode-button" aria-label="Explode" size="sm" variant="ghost" aria-pressed={explosion > 0} disabled={!ready} onClick={() => changeExplosion(explosion > 0 ? 0 : 1, !cameraMoved.current)}><Expand size={15} /><span>Explode</span></Button>}
                  <span className="vertical-rule" />
                  <IconButton label={grid ? 'Hide grid' : 'Show grid'} aria-pressed={grid} onClick={() => setGrid(!grid)}><Grid2X2 size={16} /></IconButton>
                  {workspace === 'inspect' && <IconButton label={wireframe ? 'Switch to solid view' : 'Switch to wireframe'} aria-pressed={wireframe} onClick={() => setWireframe(!wireframe)}><Layers3 size={17} /></IconButton>}
                  <span className="vertical-rule" />
                  <IconButton label="Reset view" onClick={() => changeView('perspective')}><RotateCcw size={16} /></IconButton>
                  <IconButton label={focused ? 'Restore layout (Shift+Space)' : 'Maximize viewport (Shift+Space)'} aria-pressed={focused}
                    onClick={() => setFocused(!focused)}>{focused ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</IconButton>
                </div>
              </div>
              <div className="render-area">
                <div className="canvas-mount" ref={mount} />
                {workspace === 'cad' && cadBuilding && <span role="status" className="cad-loading">Building solid…</span>}
                {preview && <div className="preview-banner" role="status" aria-label="Change preview">
                  <div><strong>Preview from MCP</strong><span>{preview.plan.summary.join(' · ')}</span></div>
                  <Button size="sm" onClick={applyShownPreview}>Apply</Button>
                  <Button size="sm" variant="outline" onClick={() => changeCommands.discard()}>Discard</Button>
                </div>}
                {!ready && <div className="render-error" role="status">{error ? 'The UR10e model could not load. Reload the page in a browser with WebGL 2 enabled.' : 'Loading UR10e CAD…'}</div>}
                {workspace === 'inspect' && explosion > 0 && <label className="explosion-slider">Separation <input type="range" aria-label="Part separation" min="0.05" max="1" step="0.01" value={explosion} onChange={(event) => changeExplosion(Number(event.target.value))} /></label>}
                {(workspace === 'inspect' || workspace === 'teach' || workspace === 'pick') && (() => {
                  const taughtHits = workspace === 'teach' ? teachClearance?.collisions?.filter((hit) => frame >= hit.from && frame <= hit.to && !placedParts.some(({ name }) => name === hit.with)) ?? [] : []
                  const now = [...new Set([...taughtHits, ...placedHits].map((hit) => hit.what + ' hits ' + hit.with))]
                  return now.length > 0 && <span className="collision-chip" role="status">{now.join(' · ')}</span>
                })()}
                {(workspace === 'inspect' || workspace === 'teach') && isolated && <button className="isolation-chip" onClick={() => setIsolated(null)}><Focus size={13} /> {parts[isolated].name} isolated <X size={13} /></button>}
                <div className="viewport-overlay">
                  <span className="view-label">{viewLabels[view]} <i /> {section.enabled ? 'Section' : workspace === 'service' ? 'Cutaway' : workspace === 'inspect' && wireframe ? 'Wireframe' : 'Solid'}</span>
                  {workspace === 'inspect' && <div className="tool-dock" aria-label="Transform tools">
                    {tools.map(({ id, icon: Icon, label, key }) =>
                      <IconButton key={id} label={`${label} (${key})`} aria-pressed={tool === id} onClick={() => setTool(id)}><Icon size={17} /></IconButton>
                    )}
                    <span className="dock-rule" />
                    <IconButton label="Focus selected (F)" disabled={!ready || (!selected && !chosenPlaced)} onClick={() => { cameraMoved.current = true; viewport.current?.focus(); setView('orbit') }}><Focus size={17} /></IconButton>
                  </div>}
                </div>
                <div className="orientation" aria-label="Camera views">
                  <svg viewBox="0 0 84 76" aria-hidden="true"><path d="M40 40V15 M40 40L69 49 M40 40L17 61" /><circle cx="40" cy="40" r="3" /></svg>
                  <button className="orient-y" title="Top view" aria-label="Top view" onClick={() => changeView('top')}>Y</button>
                  <button className="orient-x" title="Right view" aria-label="Right view" onClick={() => changeView('right')}>X</button>
                  <button className="orient-z" title="Front view" aria-label="Front view" onClick={() => changeView('front')}>Z</button>
                </div>
                <div className="viewport-hints mouse-hints"><span>Drag <b>Orbit</b></span><i /><span>Scroll <b>Zoom</b></span><i /><span>Right drag <b>Pan</b></span></div>
                <div className="viewport-hints touch-hints"><span>Drag <b>Orbit</b></span><i /><span>Pinch <b>Zoom</b></span><i /><span>2 fingers <b>Pan</b></span></div>
              </div>
            </section>

            {!lowerDockVisible ? null : workspace === 'service' ? <ServiceFooter joint={serviceJoint} /> : <Timeline frame={frame} playing={playing} setFrame={seek}
              setPlaying={(value) => value ? togglePlayback() : setPlaying(false)} lastFrame={lastFrame} canPlay={canPlay}
              trackName={workspace === 'teach' ? openProgram(programs).name : workspace === 'pick' ? 'Pick & place' : 'Joint motion'}
              hits={workspace === 'teach' ? teachClearance?.collisions ?? [] : workspace === 'pick' ? clearance?.collisions ?? [] : []}
              markers={workspace === 'teach' ? shownTaught.map((key) => ({ ...key, name: key.motion === 'linear' ? 'Linear move' : 'Saved pose' })) : program}
            />}
          </div>

          {inspectorVisible && <div className="dock-splitter" role="separator" aria-orientation="vertical" aria-label="Resize inspector"
            aria-valuemin={sidebarMin} aria-valuemax={sidebarMax} aria-valuenow={sidebarWidth} tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              splitterDrag.current = { x: event.clientX, width: sidebarWidth }
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={resizeDock}
            onLostPointerCapture={() => { splitterDrag.current = null }}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              setSidebarWidth((width) => clampSidebar(event.key === 'Home' ? sidebarMin : event.key === 'End' ? sidebarMax : width + (event.key === 'ArrowLeft' ? 16 : -16)))
            }}
          />}
          <aside className="sidebar" aria-label="Workbench inspector" hidden={!inspectorVisible}>
            {showViewportPanel && <ViewPanel measure={measure} result={measurement} clearMeasurement={() => viewport.current?.clearMeasurement()} section={section} setSection={setSection} />}
            {workspace === 'cad' && cadSource === 'adapter' && <CadPanel dimensions={preview?.plan.adapter?.after ?? dimensions} onApply={applyDimensions} onExport={exportAdapter}
              building={cadBuilding || !ready} locked={Boolean(preview)} exporting={stepExporting} error={cadError} />}
            {workspace === 'cad' && cadSource === 'feature' && <FeaturePanel spec={preview?.plan.features?.after ?? features} onChange={changeFeatures} stats={featureStats} sketch={featureSketch} onExport={exportAdapter}
              building={cadBuilding || !ready} exporting={stepExporting} error={cadError} locked={Boolean(preview)} />}
            {workspace === 'cad' && stepData && <StepPanel data={stepData} info={stepShown.data === stepData ? stepShown.mesh : null} onExport={exportAdapter}
              building={cadBuilding || !ready} exporting={stepExporting} error={cadError} />}
            {workspace === 'cad' && stepData && <FlangePanel flange={flange} picking={flangePick && !flange ? 'face' : flangePick} ready={Boolean(flangeFaces)} locked={Boolean(preview) || stepImporting}
              onPick={(step) => { setMeasure(false); setFlangePick(step) }} onFit={(change) => partAction(() => changeFit(change))} onClear={() => partAction(clearFlange)}
              parts={library.parts.filter((part) => part.id !== library.active)} missing={fitted.key === fittedKey ? fitted.error : ''} />}
            {workspace === 'cad' && stepData && flange && <HolePanel holes={flange.holes} result={holeCheck} picking={flangePick === 'holes'} ready={Boolean(flangeFaces)} locked={Boolean(preview) || stepImporting}
              onPick={(on) => { setMeasure(false); setFlangePick(on ? 'holes' : null) }} onAlike={() => partAction(() => changeHoles({ picked: pickAlike(flange.holes.picked, flangeFaces, flange.frame) }))}
              onChange={(change) => partAction(() => changeHoles(change))} partName={fittedPart?.name} />}
            {workspace === 'cad' && <DrawingPanel datum={datum} onDatum={setDatum} onExport={exportProduction} busy={productionExporting}
              disabled={!ready || cadBuilding || Boolean(preview) || Boolean(cadError) || (cadSource === 'trace' && !traceSpec)} />}
            {(workspace === 'inspect' || workspace === 'teach' || workspace === 'pick') && <PlacedPanel placed={placedParts.map((part) => ({ ...part, problem: placedBuilt[part.id]?.key === part.key ? placedBuilt[part.id].error : '' }))}
              others={library.parts.filter((part) => !part.placed)} selected={chosenPlaced?.id ?? null} hits={placedHits}
              aim={workspace === 'teach' ? { ...aim, on: aiming } : null} onAim={(change) => { if (change.on) setMeasure(false); setAim((now) => ({ ...now, ...change })) }}
              onSelect={(id) => setPlacedChoice((choice) => ({ ...choice, id }))} handle={placedChoice.handle} onHandle={(handle) => setPlacedChoice((choice) => ({ ...choice, handle }))}
              locked={!ready || Boolean(preview) || adapterBuilding || stepImporting || playing} onPlace={placePartById} onChange={(placement) => movePlaced(chosenPlaced.id, placement)}
              onFloor={() => { const built = placedBuilt[chosenPlaced.id]?.built; if (built) movePlaced(chosenPlaced.id, onFloor(chosenPlaced.placement, placedPoints(built))) }}
              onFocus={() => { cameraMoved.current = true; viewport.current?.focus(); setView('orbit') }} onRemove={() => movePlaced(chosenPlaced.id, null)} />}
            {traceOpened && <div hidden={workspace !== 'cad' || cadSource !== 'trace'}>
              <Suspense fallback={<p className="mode-copy">Loading trace tools…</p>}>
                <TracePanel {...traced.panelProps} onBuild={traced.build} onExport={exportAdapter} building={cadBuilding || !ready} exporting={stepExporting}
                  error={cadSource === 'trace' ? cadError : ''} upToDate={traced.traceUpToDate && !cadBuilding && !cadError} />
              </Suspense>
            </div>}
            {(workspace === 'teach' || workspace === 'pick') && <ToolFrame values={toolValues} axes={showAxes} setAxes={setShowAxes} pick={workspace === 'pick'}
              onTarget={workspace === 'teach' && ready && !preview ? moveTcp : null} />}
            {workspace === 'teach' && <TeachPanels pose={shownPose} setJoint={setJoint} frame={frame} ready={ready && !preview} onJog={jogTcp} tcpControl={tcpControl} setTcpControl={setTcpControl} keys={shownTaught} onSeek={(at) => { setPlaying(false); seek(at) }} onSave={savePose} onDelete={deletePose} clearance={teachClearance?.keys === shownTaught ? teachClearance : null} timing={teachTiming} onMotion={(at, motion) => setMove(at, { motion })} segments={workspace === 'teach' ? linearMotion(shownTaught)?.segments ?? [] : []} />}
            {workspace === 'pick' && <PickPanel frame={frame} seek={(at) => { setPlaying(false); seek(at) }}
              mount={toolMount} onMount={setToolMount} retarget={retarget} onRetarget={setRetarget} clearance={clearance} partName={findPart(library, library.mounted).name} />}
            {workspace === 'service' && <ServicePanels joint={serviceJoint} setJoint={setServiceJoint} separation={separation} setSeparation={setSeparation}
              selected={servicePart} changeSelected={setServicePart} hidden={serviceHidden} toggleHidden={(id) => toggle(setServiceHidden, id)} />}
            {workspace === 'inspect' && <>
            <section className="panel hierarchy">
              <div className="panel-heading"><Layers3 size={17} /><h2>Scene Hierarchy</h2><span className="object-count">{meshCount} parts</span></div>
              <div className="tree-scroll">
                <SceneTree nodes={hierarchy} {...{ selected, expanded, hidden, visible }} onSelect={choose}
                  onExpand={(id) => toggle(setExpanded, id)} onVisibility={(id) => {
                    const next = hidden.includes(id) ? hidden.filter((key) => key !== id) : [...hidden, id]
                    recordChange({ type: 'visibility', label: 'part visibility', before: hidden, after: next })
                    setIsolated(null)
                    setHidden(next)
                  }} />
              </div>
            </section>
            <Inspector {...{ selected, transform, viewport, pose, setJoint, isolated, setIsolated }} onSelect={choose} />
            </>}
          </aside>
        </div>

        <footer className="workspace-footer">
          <div className="status-group">
            <span><i className={`footer-dot ${error ? 'error' : !ready || (cadBuilding && isCad) ? 'pending' : ''}`} />{stateLabel}</span>
            <span className="status-context">{isCad ? (stepData ? 'Imported STEP' : 'Parametric solid') : workspace === 'service' ? 'Concept drive' : currentPart && workspace === 'inspect' ? currentPart + ' selected' : 'UR10e · 6 axes'}</span>
          </div>
          <div className="status-group">
            {(autosaveState === 'saved' || autosaveState === 'failed') && <span className="status-platform">{autosaveState === 'saved' ? 'Kept in this browser' : 'Not kept in this browser'}</span>}
            <span className="status-platform">{desktop ? 'Desktop' : 'Web'}</span>
            <span>mm</span>
            <a href={sourceUrl} target="_blank" rel="noreferrer">CAD source</a>
          </div>
        </footer>
      </main>

      <dialog ref={dialog} className="help-dialog" onClick={(event) => { if (event.target === dialog.current) dialog.current.close() }}>
        <div className="dialog-content">
          <div className="dialog-heading"><h2>Workbench controls</h2><IconButton label="Close controls" onClick={() => dialog.current.close()}><X size={18} /></IconButton></div>
          <dl>
            <div><dt>Orbit / Pan / Zoom</dt><dd>Drag / Right drag / Scroll</dd></div>
            <div><dt>Select</dt><dd>Click a part or press <kbd>V</kbd></dd></div>
            <div><dt>Move / Rotate / Scale</dt><dd><kbd>G</kbd> <kbd>R</kbd> <kbd>S</kbd></dd></div>
            <div><dt>Frame selected object</dt><dd><kbd>F</kbd></dd></div>
            <div><dt>Play or pause motion</dt><dd><kbd>Space</kbd></dd></div>
            <div><dt>Maximize the viewport</dt><dd><kbd>Shift</kbd> <kbd>Space</kbd></dd></div>
            <div><dt>Undo / Redo</dt><dd><kbd>Ctrl/⌘ Z</kbd> <kbd>Ctrl/⌘ ⇧ Z</kbd></dd></div>
            <div><dt>Open / Save project</dt><dd><kbd>Ctrl/⌘ O</kbd> <kbd>Ctrl/⌘ S</kbd></dd></div>
          </dl>
          <p className="model-credit">CAD kernel <a href="https://github.com/sgenoud/replicad/tree/5e4ad9bb5a35bb9ae0571e91c25fa1897ba0570c" target="_blank" rel="noreferrer">Replicad and Open CASCADE build source</a>. <a href={import.meta.env.BASE_URL + 'licenses/replicad-MIT.txt'} target="_blank" rel="noreferrer">MIT notice</a> · <a href={import.meta.env.BASE_URL + 'licenses/opencascade-LGPL-2.1.txt'} target="_blank" rel="noreferrer">LGPL notice</a>.</p>
          <p className="model-credit">UR10e external meshes and nominal joint frames from <a href={sourceUrl} target="_blank" rel="noreferrer">Universal Robots’ ROS 2 description</a>. <a href={licenseUrl} target="_blank" rel="noreferrer">BSD 3-Clause notice</a>.</p>
          <p className="model-credit">Hand-E visual meshes from <a href={gripperSource} target="_blank" rel="noreferrer">Robotiq’s ROS 2 description</a>. <a href={gripperLicense} target="_blank" rel="noreferrer">BSD 3-Clause notice</a>.</p>
        </div>
      </dialog>
      {notice && <div className="toast" role="status">{notice}</div>}
    </div>
  )
}
