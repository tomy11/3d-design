import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { hierarchy, joints, keyframes, loadRobot, makeMotionClip } from './robot'
import { driveIndex, makeDrive } from './drive'
import { loadGripper, makePickCell, pinchOffset } from './pick-cell'
import { boxObstacle, checkClearance, nodeObstacle } from './clearance'
import { meshesCross } from './mesh-collision'
import { solvePose } from './ik'
import { solveLinearMoves } from './motion'
import { faceOf, fitMatrix, frameMatrix, pickTarget } from './flange-frame'
import { builtExtent, holeEndUnder } from './hole-check'
import { createSketchOverlay } from './sketch-overlay'
import modelNotice from '../public/models/ur10e-license.txt?raw'
import gripperNotice from '../public/models/robotiq-license.txt?raw'

const axes = ['x', 'y', 'z']
const poses = { perspective: [2.05, 2.1, 6.1], top: [0, 1, 0.001], right: [1, 0, 0], front: [0, 0, 1] }

export async function createViewport(element, { onSelect, onSelectDrive, onChange, onTransform, onMeasure, onOrbit, onTcpMove = () => {}, onSelectPlaced = () => {}, onPlace = () => {}, onHole = () => {}, signal }) {
  const [robot, gripper] = await Promise.all([loadRobot(), loadGripper()])
  signal.throwIfAborted()
  const { plant, objects, pivots, visuals } = robot
  const linkVisuals = Object.fromEntries(visuals.map(({ id, node }) => [id, node]))
  let explosion = 0
  let workspace = 'inspect'
  let servicePart = null
  let lastServiceJoint = -1
  let robotFrame = 0
  let showToolAxes = true
  robot.setAngles(keyframes[0].angles)
  const drive = makeDrive()
  drive.attach(pivots[0], 0, 0)
  drive.root.visible = false
  const externalMeshes = new Map()
  for (const { node } of visuals) node.traverse((child) => {
    if (child.isMesh) externalMeshes.set(child, child.material)
  })
  const ghost = new T.MeshStandardMaterial({ color: '#90a6b7', transparent: true, opacity: 0.12, depthWrite: false })
  const pickCell = makePickCell(robot, gripper)
  const toolAxes = new T.AxesHelper(0.096)
  toolAxes.name = 'Tool frame indicator'
  // Lines catch clicks from a metre away.
  toolAxes.raycast = () => {}
  robot.tool.add(toolAxes)
  toolAxes.visible = false
  const scene = new T.Scene()
  scene.background = new T.Color('#151b25')
  const fog = new T.Fog('#151b25', 3.1, 10)
  scene.fog = fog
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.11
  renderer.domElement.setAttribute('aria-label', 'Interactive 3D view of the Universal Robots UR10e')
  element.appendChild(renderer.domElement)

  const pmrem = new T.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const environment = pmrem.fromScene(room, 0.04)
  scene.environment = environment.texture
  scene.environmentIntensity = 0.53
  room.dispose()
  pmrem.dispose()

  const camera = new T.PerspectiveCamera(38, 1, 0.014, 42)
  const orbit = new OrbitControls(camera, renderer.domElement)
  orbit.enableDamping = true
  orbit.dampingFactor = 0.14
  orbit.minDistance = 0.055
  orbit.maxDistance = 13
  orbit.maxPolarAngle = Math.PI * 0.515
  orbit.mouseButtons.MIDDLE = T.MOUSE.PAN
  let dirty = true
  let interacting = false
  orbit.addEventListener('start', () => { interacting = true })
  orbit.addEventListener('end', () => { interacting = false })
  orbit.addEventListener('change', () => {
    dirty = true
    if (interacting) onOrbit()
  })

  const lights = [
    new T.HemisphereLight('#dceeff', '#707b91', 1.4),
    new T.DirectionalLight('#fff3e5', 2.2),
    new T.DirectionalLight('#b2d5ff', 1.8),
  ]
  lights[1].position.set(-2.3, 4, 3.1)
  lights[1].castShadow = true
  lights[1].shadow.mapSize.set(2048, 2048)
  Object.assign(lights[1].shadow.camera, { left: -2.4, right: 2.4, top: 2.4, bottom: -2.4, near: 0.1, far: 11 })
  lights[1].shadow.normalBias = 0.004
  lights[1].shadow.bias = -0.00013
  lights[2].position.set(2, 3, -2.5)
  scene.add(...lights)

  const floor = new T.Mesh(new T.PlaneGeometry(60, 60), new T.MeshStandardMaterial({ color: '#17212e', roughness: 1 }))
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.006
  floor.receiveShadow = true
  scene.add(floor)

  const grid = new T.GridHelper(16, 160, '#788eaf', '#7288a6')
  grid.position.y = -0.004
  grid.material.transparent = true
  grid.material.opacity = 0.19
  grid.material.toneMapped = false
  scene.add(grid)
  const cadGrid = new T.GridHelper(1, 100, '#8a9cc0', '#788bb0')
  cadGrid.rotation.x = Math.PI / 2
  cadGrid.position.z = -0.001
  cadGrid.material.transparent = true
  cadGrid.material.opacity = 0.21
  cadGrid.visible = false
  scene.add(cadGrid)

  const adapter = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshStandardMaterial({ color: '#87aebd', metalness: 0.40, roughness: 0.32, side: T.DoubleSide }),
  )
  adapter.name = 'Parametric flange adapter'
  adapter.visible = false
  let displayedCadSource
  scene.add(adapter)
  // On an imported flange: its mounting frame, the part fitted to it, and the face under the pointer
  // while one is being picked (see flange-frame.js). They move with the flange, in metres like its mesh.
  const flangeAxes = new T.AxesHelper(1)
  flangeAxes.material.depthTest = false
  flangeAxes.renderOrder = 15
  flangeAxes.visible = false
  flangeAxes.matrixAutoUpdate = false
  flangeAxes.raycast = () => {}
  const fitted = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ color: '#d39a52', metalness: 0.35, roughness: 0.4, side: T.DoubleSide }))
  fitted.name = 'Part fitted to the flange'
  fitted.visible = false
  fitted.matrixAutoUpdate = false
  let fittedSource = null
  let fittedWanted = false
  const faceMark = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({ color: '#ffc85e', transparent: true, opacity: 0.6, side: T.DoubleSide,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }))
  faceMark.visible = false
  faceMark.raycast = () => {}
  // The hole check drawn over the flange: a ring round each hole, a line to where its partner sits, and
  // what was measured. It shows through the fitted part, which would cover it.
  const holeMarks = new T.Group()
  adapter.add(flangeAxes, fitted, faceMark, holeMarks)
  const ringGeometry = new T.RingGeometry(1, 1.22, 64)
  function clearHoleMarks() {
    for (const mark of holeMarks.children) {
      if (mark.geometry !== ringGeometry && !mark.isSprite) mark.geometry.dispose()
      mark.material.map?.dispose()
      mark.material.dispose()
    }
    holeMarks.clear()
  }
  function addHoleMark(mark, order) {
    mark.renderOrder = order
    mark.raycast = () => {}
    holeMarks.add(mark)
  }
  const overlay = (color) => ({ color, depthTest: false, transparent: true })
  function holeRing({ point, direction, radius }, color) {
    const ring = new T.Mesh(ringGeometry, new T.MeshBasicMaterial({ ...overlay(color), side: T.DoubleSide, toneMapped: false }))
    ring.position.set(...point).divideScalar(1000)
    ring.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), new T.Vector3(...direction))
    ring.scale.setScalar(radius / 1000)
    addHoleMark(ring, 16)
  }
  // The same size on screen at any zoom, just above the hole, or below it.
  function holeLabel({ point }, text, color, below) {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    const font = '600 30px system-ui, sans-serif'
    context.font = font
    canvas.width = Math.ceil(context.measureText(text).width) + 24
    canvas.height = 44
    context.font = font
    context.fillStyle = 'rgba(16, 21, 31, 0.88)'
    context.beginPath()
    context.roundRect(0, 0, canvas.width, canvas.height, 10)
    context.fill()
    context.fillStyle = color
    context.textBaseline = 'middle'
    context.fillText(text, 12, 23)
    const map = new T.CanvasTexture(canvas)
    map.colorSpace = T.SRGBColorSpace
    const label = new T.Sprite(new T.SpriteMaterial({ map, depthTest: false, sizeAttenuation: false, toneMapped: false }))
    label.position.set(...point).divideScalar(1000)
    label.center.set(0.5, below ? 1.35 : -0.35)
    label.scale.set(canvas.width / canvas.height * 0.024, 0.024, 1)
    addHoleMark(label, 17)
  }
  // { step, faces, frame, onPick(face), onMiss(message) } while a face is being picked.
  let facePick = null
  // In Pick & Place the CAD part can sit on the tool flange, between the flange and the gripper.
  const toolPart = new T.Mesh(new T.BufferGeometry(), adapter.material.clone())
  toolPart.name = 'Mounted CAD part'
  toolPart.castShadow = toolPart.receiveShadow = true
  toolPart.visible = false
  robot.tool.add(toolPart)
  let standoff = 0
  let collisionFrames = new Set()
  function showWarning(on) {
    pickCell.setWarning(on)
    toolPart.material.emissive.set(on ? '#b3261e' : '#000000')
    dirty = true
  }
  // CAD parts standing in the robot scene (see placed-parts.js), in the robot's base frame: id -> mesh.
  const placedGroup = new T.Group()
  placedGroup.name = 'Parts in the scene'
  placedGroup.matrixAutoUpdate = false
  scene.add(placedGroup)
  const placed = new Map()
  let placedStamp = 0
  let selectedPlaced = null
  let placedHits = []
  // While a hole of a part in the scene is being picked, for the TCP to aim at.
  let aiming = false
  function syncPlaced() {
    robot.base.updateWorldMatrix(true, false)
    placedGroup.matrix.copy(robot.base.matrixWorld)
    placedGroup.updateMatrixWorld(true)
  }
  function lookPlaced() {
    for (const [id, mesh] of placed) mesh.material.emissive.set(placedHits.some((hit) => hit.with === mesh.name) ? '#8e2a1f' : id === selectedPlaced ? '#1d3a66' : '#000000')
    dirty = true
  }
  const placedShown = () => workspace === 'inspect' || workspace === 'teach' || workspace === 'pick'
  const solids = () => placedShown() ? [...placed.values()].map((mesh) => ({ name: mesh.name, mesh })) : []
  // What a part in the scene can be run into by, the robot's own base included.
  function placedMovers() {
    const names = { base: 'Robot base', shoulder: 'Shoulder', upperarm: 'Upper arm', forearm: 'Forearm', wrist1: 'Wrist 1', wrist2: 'Wrist 2', wrist3: 'Tool flange' }
    const meshes = (node) => {
      const found = []
      node.traverse((child) => { if (child.isMesh && !child.userData.hitArea) found.push(child) })
      return found
    }
    return Object.entries(names).map(([id, label]) => ({ label, meshes: meshes(linkVisuals[id]) }))
  }
  function toolMovers() {
    const gripperMeshes = []
    pickCell.gripper.traverse((node) => { if (node.isMesh) gripperMeshes.push(node) })
    return [{ label: 'Gripper', meshes: gripperMeshes }, ...(standoff > 0 ? [{ label: 'Mounted part', meshes: [toolPart] }] : [])]
  }
  // An imported mesh shown see-through over the traced solid, for comparison.
  const reference = new T.Mesh(
    new T.BufferGeometry(),
    // Drawn slightly towards the camera so faces lying on the solid's faces do not flicker.
    new T.MeshStandardMaterial({ color: '#f0a34a', transparent: true, opacity: 0.34, depthWrite: false, roughness: 0.6, side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
  )
  reference.name = 'Reference mesh'
  reference.renderOrder = 2
  reference.visible = false
  let referenceWanted = false
  scene.add(reference)
  // Solid on its own; see-through once there is a traced solid to compare it with.
  function referenceLook() {
    const ghost = Boolean(adapter.geometry.attributes.position?.count)
    const material = reference.material
    if (material.transparent === ghost) return
    material.transparent = ghost
    material.opacity = ghost ? 0.34 : 1
    material.depthWrite = !ghost
    material.needsUpdate = true
  }
  let gridEnabled = true
  let fittingAdapter = true
  let measuring = false
  const sectionPlane = new T.Plane()
  const points = []
  const measureGroup = new T.Group()
  const markMaterial = new T.MeshBasicMaterial({ color: '#ffc85e', depthTest: false })
  const markGeometry = new T.SphereGeometry(1, 14, 10)
  const marks = [new T.Mesh(markGeometry, markMaterial), new T.Mesh(markGeometry, markMaterial)]
  const segment = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({ color: '#ffc85e', depthTest: false }))
  segment.geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(6), 3))
  segment.frustumCulled = false
  for (const mark of marks) mark.renderOrder = 20
  segment.renderOrder = 20
  measureGroup.add(...marks, segment)
  measureGroup.visible = false
  scene.add(measureGroup)

  function clearMeasurement() {
    points.length = 0
    measureGroup.visible = false
    onMeasure({ count: 0, distance: 0 })
    dirty = true
  }

  function markPoint(point) {
    if (points.length === 2) points.length = 0
    points.push(point.clone())
    measureGroup.visible = true
    marks.forEach((mark, index) => {
      mark.visible = index < points.length
      if (mark.visible) mark.position.copy(points[index])
      mark.scale.setScalar(workspace === 'cad' ? 0.0016 : 0.006)
    })
    segment.visible = points.length === 2
    if (segment.visible) {
      const position = segment.geometry.attributes.position
      points.forEach(({ x, y, z }, index) => position.setXYZ(index, x, y, z))
      position.needsUpdate = true
    }
    onMeasure({ count: points.length, distance: points.length === 2 ? points[0].distanceTo(points[1]) * 1000 : 0 })
    dirty = true
  }

  function sceneGrid() {
    grid.visible = gridEnabled && workspace !== 'cad'
    cadGrid.visible = gridEnabled && workspace === 'cad'
    floor.visible = workspace !== 'cad'
  }

  scene.add(plant)
  const wireframes = new Map()
  plant.traverse((node) => {
    if (!node.isMesh) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    for (const material of materials) wireframes.set(material, material.wireframe)
  })
  const defaults = Object.fromEntries(Object.entries(objects).map(([id, object]) => [
    id, { position: object.position.clone(), rotation: object.rotation.clone(), scale: object.scale.clone() },
  ]))

  const gizmo = new TransformControls(camera, renderer.domElement)
  gizmo.setSize(0.75)
  let drag
  gizmo.addEventListener('dragging-changed', (event) => {
    orbit.enabled = !event.value
    if (event.value && objects[selected]) drag = { id: selected, before: readTransform(selected) }
    else if (drag) {
      onTransform({ ...drag, after: readTransform(drag.id) })
      drag = null
    }
  })
  gizmo.addEventListener('change', () => { dirty = true })
  gizmo.addEventListener('objectChange', () => {
    if (explosion) robot.separate(explosion)
    onChange()
  })
  scene.add(gizmo.getHelper())

  // Teach mode: a handle on the TCP. Dragging it solves the joints by inverse kinematics.
  const tcpTarget = new T.Object3D()
  tcpTarget.name = 'TCP drag target'
  scene.add(tcpTarget)
  const tcpHandle = new TransformControls(camera, renderer.domElement)
  tcpHandle.setSize(0.6)
  tcpHandle.attach(tcpTarget)
  const tcpHelper = tcpHandle.getHelper()
  tcpHelper.visible = false
  tcpHandle.enabled = false
  tcpHandle.setSpace('local')
  scene.add(tcpHelper)
  // A handle on a part in the scene. It sits at the part's middle, with the base frame's axes, and the
  // part follows it.
  const placedTarget = new T.Object3D()
  scene.add(placedTarget)
  const placedHandle = new TransformControls(camera, renderer.domElement)
  placedHandle.setSize(0.75)
  placedHandle.setSpace('local')
  placedHandle.attach(placedTarget)
  const placedHelper = placedHandle.getHelper()
  scene.add(placedHelper)
  let placedMode = null
  const placedOffset = new T.Matrix4()
  function syncPlacedHandle() {
    const mesh = placed.get(selectedPlaced)
    const shown = Boolean(mesh && placedMode && placedShown())
    placedHandle.enabled = placedHelper.visible = shown
    if (!shown) {
      placedHandle.axis = null
      return
    }
    placedHandle.setMode(placedMode)
    syncPlaced()
    placedGroup.matrixWorld.decompose(placedTarget.position, placedTarget.quaternion, placedTarget.scale)
    placedTarget.position.copy(mesh.geometry.boundingSphere.center).applyMatrix4(mesh.matrixWorld)
    placedTarget.updateMatrixWorld()
    placedOffset.copy(placedTarget.matrixWorld).invert().multiply(mesh.matrixWorld)
  }
  placedHandle.addEventListener('change', () => { dirty = true })
  placedHandle.addEventListener('objectChange', () => {
    const mesh = placed.get(selectedPlaced)
    if (!mesh) return
    placedTarget.updateMatrixWorld()
    new T.Matrix4().copy(placedGroup.matrixWorld).invert().multiply(placedTarget.matrixWorld).multiply(placedOffset).decompose(mesh.position, mesh.quaternion, mesh.scale)
    mesh.scale.setScalar(1)
    dirty = true
  })
  placedHandle.addEventListener('dragging-changed', (event) => {
    orbit.enabled = !event.value
    const mesh = placed.get(selectedPlaced)
    if (event.value || !mesh) return
    const euler = new T.Euler().setFromQuaternion(mesh.quaternion, 'ZYX')
    onPlace(selectedPlaced, { position: mesh.position.toArray().map((value) => value * 1000), rotation: [euler.x, euler.y, euler.z].map(T.MathUtils.radToDeg) })
  })
  let tcpReachable = true
  let tcpDrag = 0
  // The drag target sits at the TCP, turned like the frame whose axes the handle shows. The handle
  // always works in the target's own axes; tcpTurn is the tool's rotation as seen from the target.
  let tcpFrame = 'base'
  const tcpTurn = new T.Quaternion()
  function syncTcpTarget() {
    robot.tool.updateWorldMatrix(true, false)
    robot.tool.matrixWorld.decompose(tcpTarget.position, tcpTarget.quaternion, tcpTarget.scale)
    tcpTarget.scale.set(1, 1, 1)
    tcpTurn.identity()
    if (tcpFrame === 'base') {
      const tool = tcpTarget.quaternion.clone()
      robot.base.getWorldQuaternion(tcpTarget.quaternion)
      tcpTurn.copy(tcpTarget.quaternion).invert().multiply(tool)
    }
  }
  tcpHandle.addEventListener('dragging-changed', (event) => {
    orbit.enabled = !event.value
    if (event.value) tcpDrag += 1
    else {
      // Snap back onto the real TCP, which stopped at the last reachable pose.
      syncTcpTarget()
      if (!tcpReachable) onTcpMove(null)
      tcpReachable = true
      dirty = true
    }
  })
  tcpHandle.addEventListener('change', () => { dirty = true })
  tcpHandle.addEventListener('objectChange', () => {
    if (!tcpHandle.dragging) return
    const start = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
    robot.base.updateWorldMatrix(true, false)
    tcpTarget.updateMatrixWorld()
    const baseTarget = new T.Matrix4().copy(robot.base.matrixWorld).invert().multiply(tcpTarget.matrixWorld)
      .multiply(new T.Matrix4().makeRotationFromQuaternion(tcpTurn))
    const result = solveTcp(start, baseTarget)
    tcpReachable = result.converged
    if (!result.converged) return
    robot.setAngles(result.angles)
    dirty = true
    onTcpMove(result.angles, tcpDrag)
  })

  let selected = 'upperarm'
  let mode = 'select'
  const outline = new T.Group()
  scene.add(outline)
  const outlineMaterial = new T.LineBasicMaterial({ color: '#b1c7ff', transparent: true, opacity: 0.8 })
  const edges = new Map()
  let outlinedMeshes = []

  function effectivelyVisible(node) {
    for (let current = node; current; current = current.parent) {
      if (!current.visible) return false
    }
    return true
  }

  function updateOutline() {
    for (const { source, line } of outlinedMeshes) {
      line.visible = effectivelyVisible(source)
      line.matrix.copy(source.matrixWorld)
      line.matrixWorldNeedsUpdate = true
    }
  }

  function updateSelection(id, tool = mode) {
    dirty = true
    selected = id
    mode = tool
    gizmo.detach()
    outline.clear()
    outlinedMeshes = []
    if (workspace === 'service' && !measuring) {
      const piece = drive.nodes[servicePart]
      drive.highlight(piece && effectivelyVisible(piece) ? servicePart : null)
      if (piece && effectivelyVisible(piece)) outlineMeshes(piece)
      return
    }
    drive.highlight(null)
    if (measuring || workspace === 'pick' || workspace === 'cad') return
    const object = objects[id]
    if (!object || !effectivelyVisible(linkVisuals[id] ?? object)) return
    if (tool !== 'select' && workspace === 'inspect') {
      gizmo.setMode(tool)
      gizmo.attach(object)
    }
    if (id === 'robot') return
    outlineMeshes(linkVisuals[id] ?? object)
  }

  function outlineMeshes(visual) {
    visual.traverse((node) => {
      if (!node.isMesh || node.userData.hitArea) return
      if (!edges.has(node.geometry)) edges.set(node.geometry, new T.EdgesGeometry(node.geometry, 55))
      const line = new T.LineSegments(edges.get(node.geometry), outlineMaterial)
      line.matrixAutoUpdate = false
      outlinedMeshes.push({ source: node, line })
      outline.add(line)
    })
  }

  function view(name) {
    const direction = new T.Vector3(...poses[name]).normalize()
    if (workspace === 'cad') {
      if (adapter.geometry.attributes.position?.count) frameObject(adapter, direction, 3.4)
      else if (reference.visible) frameObject(reference, direction, 3.4)
      return
    }
    if (workspace === 'service') {
      if (name === 'perspective') {
        direction.set(0.8, -0.7, -0.7).applyQuaternion(drive.root.getWorldQuaternion(new T.Quaternion()))
        direction.y = Math.abs(direction.y) + 0.25
        direction.normalize()
      }
      frameObject(drive.root, direction, 4.05)
      return
    }
    const isPick = workspace === 'pick'
    if (isPick && name === 'perspective') direction.set(5.4, 3.6, 5.2).normalize()
    orbit.target.set(isPick ? 0.46 : 0.44 + 0.27 * explosion, isPick ? 0.29 : 0.48 + 0.19 * explosion, isPick ? -0.13 : -0.04)
    const distance = (isPick ? 2.15 : 1.91 + 0.60 * explosion) * Math.max(1, 1.14 / camera.aspect)
    camera.position.copy(orbit.target).addScaledVector(direction, distance)
    orbit.update()
  }

  function frameObject(object, direction, factor = 3.4) {
    if (!object || !effectivelyVisible(object)) return
    scene.updateMatrixWorld()
    const bounds = new T.Box3()
    object.traverse((node) => {
      if (!node.isMesh || node.userData.hitArea || !effectivelyVisible(node)) return
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox()
      bounds.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld))
    })
    if (bounds.isEmpty()) return
    const sphere = bounds.getBoundingSphere(new T.Sphere())
    orbit.target.copy(sphere.center)
    camera.position.copy(sphere.center).addScaledVector(direction, Math.max(workspace === 'cad' ? 0.03 : 0.13, sphere.radius * factor / Math.min(camera.aspect, 1)))
    orbit.update()
  }

  function focus() {
    const target = placedShown() && placed.has(selectedPlaced) ? placed.get(selectedPlaced) : workspace === 'cad' ? adapter : workspace === 'service'
      ? (drive.nodes[servicePart] ?? drive.root)
      : (linkVisuals[selected] ?? objects[selected])
    const direction = camera.position.clone().sub(orbit.target).normalize()
    frameObject(target, direction)
  }

  const toolMatrix = new T.Matrix4()
  const baseInverse = new T.Matrix4()
  const toolOffset = new T.Matrix4().makeTranslation(0, 0, pinchOffset)
  const readPosition = new T.Vector3()
  const readRotation = new T.Quaternion()
  const readScale = new T.Vector3()
  const readEuler = new T.Euler(0, 0, 0, 'ZYX')

  function toolReadout() {
    robot.tool.updateWorldMatrix(true, false)
    baseInverse.copy(robot.base.matrixWorld).invert()
    toolMatrix.multiplyMatrices(baseInverse, robot.tool.matrixWorld)
    if (workspace === 'pick') toolMatrix.multiply(toolOffset.makeTranslation(0, 0, pinchOffset + standoff))
    toolMatrix.decompose(readPosition, readRotation, readScale)
    readEuler.setFromQuaternion(readRotation)
    return {
      position: readPosition.toArray().map((value) => value * 1000),
      rotation: [readEuler.x, readEuler.y, readEuler.z].map(T.MathUtils.radToDeg),
    }
  }

  // Solves joints from start so the TCP (tool0, or the gripper TCP in Pick & Place) reaches a pose
  // given in the controller's base frame as a Matrix4 in metres. The robot is left as it was.
  function solveTcp(start, baseTarget) {
    const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
    robot.base.updateWorldMatrix(true, false)
    const target = new T.Matrix4().multiplyMatrices(robot.base.matrixWorld, baseTarget)
    const offset = new T.Matrix4().makeTranslation(0, 0, workspace === 'pick' ? pinchOffset + standoff : 0)
    const result = solvePose({
      pose: (angles) => {
        robot.setAngles(angles)
        robot.tool.updateWorldMatrix(true, false)
        return robot.tool.matrixWorld.clone().multiply(offset)
      },
      start, target, limits: joints.map(({ limit }) => limit),
    })
    robot.setAngles(saved)
    return result
  }

  // The TCP pose in base coordinates for a readout-style { position mm, rotation ° }.
  function tcpMatrix({ position, rotation }) {
    const quaternion = new T.Quaternion().setFromEuler(new T.Euler(...rotation.map(T.MathUtils.degToRad), readEuler.order))
    return new T.Matrix4().compose(new T.Vector3(...position.map((value) => value / 1000)), quaternion, new T.Vector3(1, 1, 1))
  }

  // The robot pose for MCP. state ({ angles, frame, workspace }) is the workbench's own pose, which an
  // edit sets at once; without it this reads the arm as last drawn, which lags an edit by a frame.
  function robotPoseReadout(state) {
    const shown = state?.workspace ?? workspace
    const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
    const angles = state?.angles ?? saved
    robot.setAngles(angles)
    robot.tool.updateWorldMatrix(true, false)
    baseInverse.copy(robot.base.matrixWorld).invert()
    toolMatrix.multiplyMatrices(baseInverse, robot.tool.matrixWorld)
    if (shown === 'pick') toolMatrix.multiply(toolOffset.makeTranslation(0, 0, pinchOffset + standoff))
    toolMatrix.decompose(readPosition, readRotation, readScale)
    readEuler.setFromQuaternion(readRotation)
    robot.setAngles(saved)
    const position = readPosition.toArray().map((value) => value * 1000)
    const rotation = [readEuler.x, readEuler.y, readEuler.z].map(T.MathUtils.radToDeg)
    return {
      robot_id: 'robot',
      workspace: shown,
      frame: state?.frame ?? robotFrame,
      joints: joints.map(({ id, joint, limit }, index) => ({
        id: joint, link_id: id, angle_deg: angles[index], limits_deg: [-limit, limit],
      })),
      tcp: {
        frame: shown === 'pick' ? 'gripper_tcp' : 'tool0',
        reference_frame: 'robot_base',
        position_mm: position,
        rotation_deg: rotation,
        euler_order: readEuler.order,
      },
    }
  }

  function sceneReadout(cadSource) {
    function robotParts(nodes, parentId = null) {
      return nodes.flatMap(({ id, name, joint, children }) => [{
        id, name, parent_id: parentId,
        kind: id === 'robot' ? 'robot' : children ? 'link' : 'cad_component',
        ...(joint && { joint_id: joint }),
        visible: effectivelyVisible(linkVisuals[id] ?? objects[id]),
      }, ...robotParts(children ?? [], id)])
    }

    const nodes = robotParts(hierarchy)
    const hasSolid = adapter.visible && Boolean(adapter.geometry.attributes.position?.count)
    nodes.push({ id: 'flange-adapter', name: 'Flange adapter', parent_id: null, kind: 'parametric_body', visible: hasSolid && displayedCadSource === 'adapter' })
    if (cadSource === 'trace' || displayedCadSource === 'trace' || reference.geometry.attributes.position?.count) {
      nodes.push({
        id: 'traced-part', name: 'Traced part', parent_id: null, kind: 'traced_body', visible: hasSolid && displayedCadSource === 'trace',
      })
    }
    if (cadSource === 'feature' || displayedCadSource === 'feature') {
      nodes.push({ id: 'feature-part', name: 'Feature part', parent_id: null, kind: 'feature_body', visible: hasSolid && displayedCadSource === 'feature' })
    }
    if (cadSource === 'step' || displayedCadSource === 'step') {
      nodes.push({ id: 'step-part', name: 'STEP part', parent_id: null, kind: 'imported_body', visible: hasSolid && displayedCadSource === 'step' })
    }
    if (reference.geometry.attributes.position?.count) {
      nodes.push({
        id: 'reference-mesh', name: 'Reference mesh', parent_id: null, kind: 'reference_mesh', visible: reference.visible,
      })
    }
    if (workspace === 'pick') {
      nodes.push(
        { id: 'gripper', name: 'Robotiq Hand-E', parent_id: 'wrist3', kind: 'gripper', visible: effectivelyVisible(pickCell.gripper) },
        { id: 'pick-station', name: 'Pick & Place station', parent_id: 'robot', kind: 'station', visible: effectivelyVisible(pickCell.stations) },
      )
      if (standoff > 0) nodes.push({ id: 'mounted-part', name: 'Mounted CAD part', parent_id: 'wrist3', kind: 'tool_part', visible: effectivelyVisible(toolPart), height_mm: standoff * 1000 })
    }
    if (placedShown()) for (const [id, { name, userData: { placement } }] of placed) {
      nodes.push({ id: 'placed-' + id, name, parent_id: null, kind: 'placed_part', part_id: id, visible: true,
        reference_frame: 'robot_base', position_mm: placement.position, rotation_deg: placement.rotation, euler_order: 'ZYX' })
    }
    if (workspace === 'service') {
      nodes.push({ id: 'concept-drive', name: 'Concept joint drive', parent_id: joints[lastServiceJoint]?.id ?? 'robot', kind: 'concept_assembly', visible: effectivelyVisible(drive.root) })
      for (const { id, name, parents, children } of Object.values(driveIndex)) {
        nodes.push({
          id, name, parent_id: parents.at(-1) ?? 'concept-drive',
          kind: children ? 'concept_group' : 'concept_component',
          visible: effectivelyVisible(drive.nodes[id]),
        })
      }
    }
    const selectedId = workspace === 'service' ? servicePart : workspace === 'cad' ? null : selected
    return { workspace, selected_id: selectedId, cad_source: workspace === 'cad' ? cadSource : null, objects: nodes }
  }

  function resize() {
    const { clientWidth, clientHeight } = element
    if (!clientWidth || !clientHeight) return
    camera.aspect = clientWidth / clientHeight
    camera.updateProjectionMatrix()
    renderer.setSize(clientWidth, clientHeight)
    dirty = true
  }

  const observer = new ResizeObserver(resize)
  observer.observe(element)
  resize()
  view('perspective')
  updateSelection(selected)

  const raycaster = new T.Raycaster()
  // Click-to-draw extrude outlines in CAD mode (see sketch-overlay.js).
  const sketch = createSketchOverlay({ scene, camera, render: () => { dirty = true } })
  function ndcOf(event) {
    const rect = renderer.domElement.getBoundingClientRect()
    return new T.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2)
  }
  // What the pointer means for the face being picked: { face } or { error }.
  function faceUnder(event) {
    raycaster.setFromCamera(ndcOf(event), camera)
    const hit = raycaster.intersectObject(adapter, false).find(({ point }) => !renderer.clippingPlanes.length || sectionPlane.distanceToPoint(point) >= -0.000001)
    const { origin, direction } = raycaster.ray
    return pickTarget(facePick.step, {
      faces: facePick.faces, hit: hit ? faceOf(facePick.faces, hit.faceIndex) : null,
      ray: { origin: origin.toArray().map((value) => value * 1000), direction: direction.toArray() },
    }, facePick.frame)
  }
  function markFace(face) {
    const shown = faceMark.visible ? faceMark.userData.face : null
    if (shown === face) return
    faceMark.visible = Boolean(face)
    faceMark.userData.face = face
    if (face) {
      const { attributes, index } = adapter.geometry
      faceMark.geometry.dispose()
      faceMark.geometry = new T.BufferGeometry()
      faceMark.geometry.setAttribute('position', attributes.position)
      faceMark.geometry.setIndex(new T.BufferAttribute(index.array.slice(face.start, face.start + face.count), 1))
    }
    dirty = true
  }
  function sketchMove(event) {
    if (sketch.active()) sketch.pointer(ndcOf(event))
    else if (facePick && !event.buttons) markFace(faceUnder(event).face ?? null)
  }
  function sketchKey(event) {
    if (!sketch.active() || event.target.closest?.('input, select, textarea')) return
    const action = { Enter: sketch.finish, Escape: sketch.cancel, Backspace: sketch.undoPoint }[event.key]
    if (!action) return
    event.preventDefault()
    event.stopImmediatePropagation()
    action()
  }
  renderer.domElement.addEventListener('pointermove', sketchMove)
  renderer.domElement.addEventListener('dblclick', () => sketch.finish())
  window.addEventListener('keydown', sketchKey, { capture: true })
  let pointerDown
  function begin(event) {
    if (event.button !== 0) return
    pointerDown = { x: event.clientX, y: event.clientY, gizmo: gizmo.dragging || (tcpHandle.enabled && (tcpHandle.dragging || tcpHandle.axis !== null)) || (placedHandle.enabled && (placedHandle.dragging || placedHandle.axis !== null)) }
  }
  function pick(event) {
    const start = pointerDown
    pointerDown = null
    if (!start || start.gizmo || event.button !== 0 || Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5) return
    const rect = renderer.domElement.getBoundingClientRect()
    const pointer = new T.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2)
    if (sketch.active()) {
      sketch.click(pointer)
      return
    }
    if (facePick) {
      const { face, hole, error } = faceUnder(event)
      if (face) facePick.onPick(face, hole)
      else facePick.onMiss(error)
      return
    }
    raycaster.setFromCamera(pointer, camera)
    if (aiming && workspace === 'teach') {
      const hit = raycaster.intersectObjects([plant, placedGroup]).find(({ object, point }) =>
        effectivelyVisible(object) && !object.userData.hitArea && (!renderer.clippingPlanes.length || sectionPlane.distanceToPoint(point) >= -0.000001))
      let best = null
      for (const mesh of placed.values()) {
        const { source, turn } = mesh.userData
        if (!source.faces || (hit && hit.object !== mesh && !hit.object.userData.placed)) continue
        // From the part's own millimetres, as its faces are given, into the base frame's metres.
        const local = new T.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale)
        if (turn) local.multiply(new T.Matrix4().makeRotationX(Math.PI / 2))
        const world = new T.Matrix4().multiplyMatrices(placedGroup.matrixWorld, local)
        const ray = raycaster.ray.clone().applyMatrix4(world.invert())
        const end = holeEndUnder({
          faces: source.faces, hit: hit?.object === mesh ? faceOf(source.faces, hit.faceIndex) : null, far: hit ? hit.distance * 1000 : Infinity,
          ray: { origin: ray.origin.toArray().map((value) => value * 1000), direction: ray.direction.toArray() },
        })
        if (end && (!best || hit?.object === mesh)) best = {
          radius: end.radius, point: new T.Vector3(...end.point).divideScalar(1000).applyMatrix4(local).multiplyScalar(1000).toArray(),
          outward: new T.Vector3(...end.outward).transformDirection(local).toArray(),
        }
      }
      onHole(best)
      return
    }
    const intersections = (...objects) => raycaster.intersectObjects(objects).find(({ object: hit, point }) =>
      effectivelyVisible(hit) && (!measuring || !hit.userData.hitArea) && (!renderer.clippingPlanes.length || sectionPlane.distanceToPoint(point) >= -0.000001))
    if (measuring) {
      const hit = intersections(workspace === 'cad' ? adapter : workspace === 'service' ? drive.root : plant, ...(placedShown() ? [placedGroup] : []))
      if (hit) markPoint(hit.point)
      return
    }
    if (workspace === 'cad') return
    if (workspace === 'service') {
      let object = intersections(drive.root)?.object
      while (object && !object.userData.drive) object = object.parent
      if (object) onSelectDrive(object.userData.drive)
      return
    }
    const hit = intersections(plant, placedGroup)
    onSelectPlaced(hit?.object.userData.placed ?? null)
    if (workspace === 'pick' || hit?.object.userData.placed) return
    let object = hit?.object
    while (object && !object.userData.part) object = object.parent
    onSelect(object?.userData.part ?? null)
  }
  renderer.domElement.addEventListener('pointerdown', begin)
  renderer.domElement.addEventListener('pointerup', pick)

  renderer.setAnimationLoop(() => {
    orbit.update()
    if (!dirty) return
    dirty = false
    if (placed.size) syncPlaced()
    scene.updateMatrixWorld()
    updateOutline()
    renderer.render(scene, camera)
  })

  function readTransform(id) {
    const object = objects[id]
    if (!object) return null
    return Object.fromEntries(['position', 'rotation', 'scale'].map((type) => [
      type, axes.map((axis) => type === 'rotation' ? T.MathUtils.radToDeg(object[type][axis]) : object[type][axis]),
    ]))
  }

  function setTransform(id, state) {
    const object = objects[id]
    object.position.set(...state.position)
    object.rotation.set(...state.rotation.map(T.MathUtils.degToRad), object.rotation.order)
    object.scale.set(...state.scale)
    dirty = true
    if (explosion) robot.separate(explosion)
    onChange()
  }

  // The arm against the parts in the scene over a program. The robot's own links are tested elsewhere.
  function runPlaced(frames, setFrame) {
    const targets = solids()
    if (!targets.length) return []
    syncPlaced()
    return checkClearance({ root: plant, movers: placedMovers(), obstacles: [], floorY: -Infinity, frames, setFrame, solids: targets })
  }

  return {
    select: updateSelection,
    view,
    focus,
    toolReadout,
    robotPoseReadout,
    // tool0 in base coordinates ({ position mm, rotation ° }) for some joint angles. The arm is left as it was.
    tcpAt(angles) {
      const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
      robot.setAngles(angles)
      robot.tool.updateWorldMatrix(true, false)
      baseInverse.copy(robot.base.matrixWorld).invert()
      toolMatrix.multiplyMatrices(baseInverse, robot.tool.matrixWorld).decompose(readPosition, readRotation, readScale)
      readEuler.setFromQuaternion(readRotation)
      robot.setAngles(saved)
      const round = (value) => Math.round(value * 1000) / 1000
      return {
        position: readPosition.toArray().map((value) => round(value * 1000)),
        rotation: [readEuler.x, readEuler.y, readEuler.z].map((value) => round(T.MathUtils.radToDeg(value))),
      }
    },
    // Solves the linear segments of taught motion for tool0 (see motion.js). The arm is left as it was.
    solveLinearMoves(keys) {
      if (!keys.some((key) => key.motion === 'linear')) return { frames: new Map(), segments: [] }
      const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
      const result = solveLinearMoves({
        keys, limits: joints.map(({ limit }) => limit),
        pose: (angles) => {
          robot.setAngles(angles)
          robot.tool.updateWorldMatrix(true, false)
          return robot.tool.matrixWorld.clone()
        },
      })
      robot.setAngles(saved)
      return result
    },
    // Joints that put the TCP at { position mm, rotation ° } in base coordinates, from start angles.
    solveTcpTarget(start, target) {
      return solveTcp(start, tcpMatrix(target))
    },
    // Joints that move the TCP by amount (mm or °) along or about one axis of the base or tool frame.
    jogTcp(start, { axis, amount, frame = 'base' }) {
      const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
      robot.setAngles(start)
      const current = tcpMatrix(toolReadout())
      robot.setAngles(saved)
      const direction = new T.Vector3(axis.endsWith('x') ? 1 : 0, axis.endsWith('y') ? 1 : 0, axis.endsWith('z') ? 1 : 0)
      const turning = axis.startsWith('r')
      const delta = turning
        ? new T.Matrix4().makeRotationAxis(direction, T.MathUtils.degToRad(amount))
        : new T.Matrix4().makeTranslation(direction.multiplyScalar(amount / 1000))
      let target
      if (frame === 'tool') target = current.clone().multiply(delta)
      else if (!turning) target = delta.clone().multiply(current)
      else {
        // Turn about the base axis while keeping the TCP where it is.
        const at = new T.Vector3().setFromMatrixPosition(current)
        target = new T.Matrix4().makeTranslation(at).multiply(delta).multiply(new T.Matrix4().makeTranslation(at.clone().negate())).multiply(current)
      }
      return solveTcp(start, target)
    },
    sceneReadout,
    // Whether clicks in Teach mode pick a hole of a part in the scene; onHole gets it, or null for a miss.
    aimAtHoles(on) {
      aiming = on
      renderer.domElement.style.cursor = on || measuring ? 'crosshair' : ''
    },
    // Joints that put the TCP distance mm out from a hole ({ point mm, outward }, base frame) on its axis,
    // looking into it. Of the ways to turn about that axis, the one with the least joint motion is used.
    aimTcp(start, { point, outward }, distance) {
      const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
      robot.setAngles(start)
      const now = new T.Quaternion().setFromRotationMatrix(tcpMatrix(toolReadout()))
      robot.setAngles(saved)
      const inward = new T.Vector3(...outward).negate()
      const facing = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1).applyQuaternion(now), inward).multiply(now)
      const at = new T.Vector3(...point).addScaledVector(inward, -distance).divideScalar(1000)
      const change = ({ angles }) => Math.max(...angles.map((angle, index) => Math.abs(angle - start[index])))
      const results = [0, 90, -90, 180].map((roll) => solveTcp(start, new T.Matrix4().compose(at,
        new T.Quaternion().setFromAxisAngle(inward, T.MathUtils.degToRad(roll)).multiply(facing), new T.Vector3(1, 1, 1))))
      return results.sort((a, b) => b.converged - a.converged || change(a) - change(b))[0]
    },
    // Shows the parts standing in the scene. items: [{ id, name, mesh, turn, placement }], mesh as the kernel
    // makes it. Returns a number that is new whenever something about them changed, for clearance checks.
    setPlaced(items) {
      const before = placedStamp
      for (const [id, mesh] of placed) {
        if (items.some((item) => item.id === id)) continue
        mesh.geometry.dispose()
        mesh.material.dispose()
        mesh.removeFromParent()
        placed.delete(id)
        placedStamp += 1
      }
      for (const { id, name, mesh: source, turn, placement } of items) {
        let mesh = placed.get(id)
        if (!mesh) {
          mesh = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ color: '#87aebd', metalness: 0.4, roughness: 0.32, side: T.DoubleSide }))
          mesh.castShadow = mesh.receiveShadow = true
          mesh.rotation.order = 'ZYX'
          mesh.userData.placed = id
          placedGroup.add(mesh)
          placed.set(id, mesh)
        }
        const { userData } = mesh
        if (userData.source !== source) {
          mesh.geometry.dispose()
          mesh.geometry = new T.BufferGeometry()
          mesh.geometry.setAttribute('position', new T.BufferAttribute(source.positions.slice(), 3))
          mesh.geometry.setAttribute('normal', new T.BufferAttribute(source.normals.slice(), 3))
          mesh.geometry.setIndex(new T.BufferAttribute(source.indices.slice(), 1))
          if (turn) mesh.geometry.rotateX(Math.PI / 2)
          mesh.geometry.computeBoundingSphere()
        }
        if (userData.source === source && userData.placement === placement && mesh.name === name) continue
        mesh.name = name
        mesh.position.set(...placement.position).divideScalar(1000)
        mesh.rotation.set(...placement.rotation.map(T.MathUtils.degToRad), 'ZYX')
        Object.assign(userData, { source, placement, turn })
        placedStamp += 1
      }
      if (placedStamp !== before) {
        syncPlaced()
        syncPlacedHandle()
        dirty = true
      }
      return placedStamp
    },
    // The part in the scene that is selected, and its handle: 'translate', 'rotate' or null.
    selectPlaced(id, mode) {
      selectedPlaced = id
      placedMode = mode
      syncPlacedHandle()
      lookPlaced()
    },
    // What runs into the parts in the scene as the robot stands now: [{ what, with }].
    placedCollisions() {
      const targets = solids()
      placedHits = []
      if (targets.length) {
        syncPlaced()
        plant.updateMatrixWorld(true)
        for (const { label, meshes } of [...placedMovers(), ...(workspace === 'pick' ? toolMovers() : [])]) {
          for (const { name, mesh } of targets) if (meshes.some((item) => meshesCross(mesh, item))) placedHits.push({ what: label, with: name })
        }
      }
      lookPlaced()
      return placedHits
    },
    // geometry is in millimetres, or null to remove the reference mesh.
    setReference(geometry, visible) {
      if (geometry !== undefined && geometry !== reference.geometry) {
        reference.geometry.dispose()
        reference.geometry = geometry ? geometry.clone().scale(0.001, 0.001, 0.001) : new T.BufferGeometry()
        reference.geometry.computeBoundingSphere()
        fittingAdapter = true
      }
      referenceWanted = Boolean(geometry ?? reference.geometry.attributes.position) && visible
      referenceLook()
      reference.visible = referenceWanted && workspace === 'cad'
      if (reference.visible && fittingAdapter && !adapter.geometry.attributes.position?.count) {
        view('perspective')
        fittingAdapter = false
      }
      dirty = true
    },
    refitAdapter() {
      fittingAdapter = true
    },
    setAdapter({ positions, normals, indices }, source) {
      const geometry = new T.BufferGeometry()
      geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
      geometry.setAttribute('normal', new T.BufferAttribute(normals, 3))
      geometry.setIndex(new T.BufferAttribute(indices, 1))
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      markFace(null)
      adapter.geometry.dispose()
      adapter.geometry = geometry
      // The frame belonged to the part that was shown; setFlange follows for one that has its own.
      flangeAxes.visible = fitted.visible = fittedWanted = false
      clearHoleMarks()
      displayedCadSource = positions.length ? source : undefined
      referenceLook()
      if (workspace === 'cad' && fittingAdapter) view('perspective')
      fittingAdapter = false
      dirty = true
    },
    // Shows a flange's frame and the part fitted to it, or neither with null. built is the fitted part's
    // { mesh, turn } (turn stands a revolved part up, as on the tool flange), or null for none.
    setFlange(flange, built) {
      flangeAxes.visible = Boolean(flange)
      fittedWanted = Boolean(flange && built?.mesh.positions.length)
      if (flange) {
        const metres = new T.Matrix4().makeScale(0.001, 0.001, 0.001)
        const millimetres = new T.Matrix4().makeScale(1000, 1000, 1000)
        const size = (adapter.geometry.boundingSphere?.radius ?? 0.05) * 600
        flangeAxes.matrix.copy(metres).multiply(frameMatrix(flange.frame)).scale(new T.Vector3(size, size, size))
        if (fittedWanted) {
          if (fittedSource !== built.mesh) {
            fittedSource = built.mesh
            fitted.geometry.dispose()
            fitted.geometry = new T.BufferGeometry()
            fitted.geometry.setAttribute('position', new T.BufferAttribute(built.mesh.positions.slice(), 3))
            fitted.geometry.setAttribute('normal', new T.BufferAttribute(built.mesh.normals.slice(), 3))
            fitted.geometry.setIndex(new T.BufferAttribute(built.mesh.indices.slice(), 1))
            if (built.turn) fitted.geometry.rotateX(Math.PI / 2)
          }
          fitted.matrix.copy(metres).multiply(fitMatrix(flange, builtExtent(built))).multiply(millimetres)
        }
      }
      fitted.visible = fittedWanted && !facePick
      dirty = true
    },
    // Draws the hole check: [{ hole, match, text, color, below }], hole and match as compareHoles gives them. match,
    // where the fitted part's hole is instead, may be null, and below puts the text under the hole.
    // The marks lie in the mounting face, so with seeThrough the fitted part shows the flange holes under them.
    setHoleMarks(marks, seeThrough) {
      clearHoleMarks()
      fitted.material.opacity = seeThrough ? 0.4 : 1
      if (fitted.material.transparent !== seeThrough) {
        fitted.material.transparent = seeThrough
        // Its underside lies on the mounting face and would flicker with it.
        fitted.material.side = seeThrough ? T.FrontSide : T.DoubleSide
        fitted.material.needsUpdate = true
      }
      for (const { hole, match, text, color, below } of marks) {
        holeRing(hole, color)
        if (match) {
          holeRing(match, '#ffffff')
          const line = new T.BufferGeometry().setFromPoints([hole, match].map(({ point }) => new T.Vector3(...point).divideScalar(1000)))
          addHoleMark(new T.Line(line, new T.LineBasicMaterial(overlay(color))), 16)
        }
        holeLabel(hole, text, color, below)
      }
      dirty = true
    },
    // Lets the user click a face of the shown part. The fitted part is hidden meanwhile, as it covers the
    // mounting face. options: { step, faces, frame, onPick(face, hole), onMiss(message) }, or null to stop.
    setFacePick(options) {
      facePick = options
      if (!options) markFace(null)
      fitted.visible = fittedWanted && !options
      renderer.domElement.style.cursor = options || measuring ? 'crosshair' : ''
      dirty = true
    },
    // Starts drawing an outline on a sketch plane and turns the camera to face it. options are
    // sketch-overlay's: { plane, at, points, snap, size, onChange, onFinish, onCancel }.
    startSketch(options) {
      if (measuring) {
        measuring = false
        clearMeasurement()
      }
      const done = () => { renderer.domElement.style.cursor = '' }
      const facing = sketch.start({
        ...options,
        onFinish: (points) => { done(); options.onFinish?.(points) },
        onCancel: () => { done(); options.onCancel?.() },
      })
      view(facing)
      renderer.domElement.style.cursor = 'crosshair'
      return facing
    },
    finishSketch: () => sketch.finish(),
    cancelSketch: () => sketch.cancel(),
    undoSketchPoint: () => sketch.undoPoint(),
    sketching: () => sketch.active(),
    setMeasure(enabled) {
      measuring = enabled
      renderer.domElement.style.cursor = enabled ? 'crosshair' : ''
      if (!enabled) clearMeasurement()
      updateSelection(selected)
    },
    setSection({ enabled, axis, offset }) {
      sectionPlane.normal.set(0, 0, 0)
      sectionPlane.normal[axis] = 1
      sectionPlane.constant = -offset / 1000
      renderer.clippingPlanes = enabled ? [sectionPlane] : []
      dirty = true
    },
    setSnap(enabled) {
      gizmo.setTranslationSnap(enabled ? 0.005 : null)
      gizmo.setRotationSnap(enabled ? T.MathUtils.degToRad(5) : null)
      gizmo.setScaleSnap(enabled ? 0.1 : null)
      placedHandle.setTranslationSnap(enabled ? 0.005 : null)
      placedHandle.setRotationSnap(enabled ? T.MathUtils.degToRad(5) : null)
    },
    // A square picture of the middle of what is on screen, as a data URL, or null when nothing is.
    snapshot(size) {
      const { width, height } = renderer.domElement
      const side = Math.min(width, height) * 0.75
      if (!side) return null
      if (placed.size) syncPlaced()
      scene.updateMatrixWorld()
      // Drawn again just before it is copied: the browser clears the canvas once it has been shown.
      renderer.render(scene, camera)
      const picture = document.createElement('canvas')
      picture.width = picture.height = size
      picture.getContext('2d').drawImage(renderer.domElement, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size)
      return picture.toDataURL('image/jpeg', 0.85)
    },
    captureScene() {
      return {
        transforms: Object.fromEntries(Object.keys(objects).map((id) => [id, readTransform(id)])),
        camera: { position: camera.position.toArray(), target: orbit.target.toArray() },
      }
    },
    restoreScene(snapshot) {
      for (const [id, state] of Object.entries(snapshot.transforms)) setTransform(id, state)
      camera.position.fromArray(snapshot.camera.position)
      orbit.target.fromArray(snapshot.camera.target)
      orbit.update()
      fittingAdapter = false
      dirty = true
    },
    restoreTransform: setTransform,
    setWorkspace(next) {
      if (next !== 'cad') sketch.cancel()
      workspace = next
      dirty = true
      const servicing = next === 'service'
      plant.visible = next !== 'cad'
      // A large imported part is looked at from far enough away to fade into the fog.
      scene.fog = next === 'cad' ? null : fog
      adapter.visible = next === 'cad'
      reference.visible = referenceWanted && next === 'cad'
      fittingAdapter = true
      sceneGrid()
      if (measuring) clearMeasurement()
      drive.root.visible = servicing
      pickCell.setVisible(next === 'pick')
      placedGroup.visible = placedShown()
      syncPlacedHandle()
      toolPart.visible = standoff > 0 && next === 'pick'
      toolAxes.visible = showToolAxes && (next === 'teach' || next === 'pick')
      toolAxes.position.z = next === 'pick' ? pinchOffset + standoff : 0
      for (const [mesh, original] of externalMeshes) {
        mesh.material = servicing ? ghost : original
        mesh.castShadow = !servicing
      }
      updateSelection(selected)
      if (!servicing) view('perspective')
      else lastServiceJoint = -1
    },
    configureService(joint, separation, hidden, active) {
      if (workspace !== 'service') return
      dirty = true
      servicePart = active
      drive.attach(pivots[joint], joint, separation)
      for (const [id, node] of Object.entries(drive.nodes)) node.visible = !hidden.includes(id)
      updateSelection(selected)
      if (joint !== lastServiceJoint) {
        view('perspective')
        lastServiceJoint = joint
      }
    },
    setToolAxes(visible) {
      showToolAxes = visible
      toolAxes.visible = visible && (workspace === 'teach' || workspace === 'pick')
      dirty = true
    },
    // mode is 'translate', 'rotate' or null to hide; frame is whose axes it shows: 'base' or 'tool'.
    setTcpHandle(mode, frame = 'base') {
      const shown = Boolean(mode) && workspace === 'teach'
      tcpHandle.enabled = tcpHelper.visible = shown
      // A hidden handle must not keep the axis it was last hovered on.
      if (!shown) tcpHandle.axis = null
      if (mode) tcpHandle.setMode(mode)
      tcpFrame = frame
      if (shown) syncTcpTarget()
      dirty = true
    },
    setPose(angles, frame) {
      dirty = true
      robot.setAngles(angles)
      if (!tcpHandle.dragging) syncTcpTarget()
      robotFrame = frame
      if (workspace === 'pick') {
        pickCell.update(frame)
        showWarning(collisionFrames.has(frame))
      }
      if (explosion) robot.separate(explosion)
    },
    // Mounts a CAD mesh (millimetres, as the kernel makes it) on the tool flange, or removes it with null.
    // The part's lowest face sits on the flange; turn stands a revolved part's Y axis along the tool axis.
    // Returns the part's height in millimetres, by which the gripper and TCP move out.
    setToolPart(mesh, { turn = false } = {}) {
      toolPart.geometry.dispose()
      toolPart.geometry = new T.BufferGeometry()
      standoff = 0
      if (mesh?.positions.length) {
        const geometry = toolPart.geometry
        geometry.setAttribute('position', new T.BufferAttribute(mesh.positions.slice(), 3))
        geometry.setAttribute('normal', new T.BufferAttribute(mesh.normals.slice(), 3))
        geometry.setIndex(new T.BufferAttribute(mesh.indices.slice(), 1))
        if (turn) geometry.rotateX(Math.PI / 2)
        geometry.computeBoundingBox()
        const { min, max } = geometry.boundingBox
        geometry.translate(-(min.x + max.x) / 2, -(min.y + max.y) / 2, -min.z)
        geometry.computeBoundingSphere()
        standoff = max.z - min.z
      }
      toolPart.visible = standoff > 0 && workspace === 'pick'
      pickCell.setStandoff(standoff)
      if (workspace === 'pick') toolAxes.position.z = pinchOffset + standoff
      collisionFrames = new Set()
      dirty = true
      return standoff * 1000
    },
    // Re-solves each keyframe's joints so the gripper's pinch point, now further out by the mounted
    // part, lands exactly where it did without the part. Returns { keys, largestChange, unreached }.
    retargetProgram(keys) {
      const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
      const limits = joints.map(({ limit }) => limit)
      const flange = (angles) => {
        robot.setAngles(angles)
        robot.tool.updateWorldMatrix(true, false)
        return robot.tool.matrixWorld.clone()
      }
      const original = new T.Matrix4().makeTranslation(0, 0, pinchOffset)
      const extended = new T.Matrix4().makeTranslation(0, 0, pinchOffset + standoff)
      const solved = new Map()
      let largestChange = 0
      let unreached = 0
      const result = keys.map((key) => {
        const id = key.angles.join(',')
        if (!solved.has(id)) {
          const target = flange(key.angles).multiply(original)
          // Starting from the taught angles keeps the arm in the same configuration.
          const answer = solvePose({ pose: (angles) => flange(angles).multiply(extended), start: key.angles, target, limits })
          solved.set(id, answer)
          if (!answer.converged) unreached++
          largestChange = Math.max(largestChange, ...answer.angles.map((value, index) => Math.abs(value - key.angles[index])))
        }
        return { ...key, angles: solved.get(id).angles }
      })
      robot.setAngles(saved)
      return { keys: result, largestChange, unreached }
    },
    // Runs a program and reports when the gripper or mounted part enters a tray, the floor or the arm.
    checkClearance(sample, frames) {
      const saved = { angles: pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z)), frame: robotFrame }
      const movers = toolMovers()
      const setFrame = (frame) => { robot.setAngles(sample(frame)); pickCell.update(frame) }
      syncPlaced()
      const obstacles = [
        ...pickCell.obstacles.map(({ name, mesh }) => boxObstacle(name, mesh)),
        // The links the tool can reach; the wrist links it is fixed to always touch it.
        ...Object.entries({ base: 'Robot base', shoulder: 'Shoulder', upperarm: 'Upper arm', forearm: 'Forearm' })
          .map(([id, name]) => nodeObstacle(name, linkVisuals[id])),
      ]
      const intervals = [
        ...checkClearance({ root: plant, movers, obstacles, floorY: floor.position.y, frames, setFrame, solids: solids() }),
        ...runPlaced(frames, setFrame),
      ].sort((a, b) => a.from - b.from || a.what.localeCompare(b.what))
      robot.setAngles(saved.angles)
      pickCell.update(saved.frame)
      collisionFrames = new Set(intervals.flatMap(({ from, to }) => Array.from({ length: to - from + 1 }, (_, index) => from + index)))
      dirty = true
      return intervals
    },
    // Runs taught motion and reports when the arm runs into itself or the floor. The forearm is tested
    // against the base; the wrist links against the base, shoulder and upper arm; every link against the
    // parts in the scene. Links next to each
    // other always touch, so they are not tested together. Returns [{ from, to, what, with }].
    checkTeachClearance(sample, frames) {
      const saved = pivots.map((joint) => T.MathUtils.radToDeg(joint.rotation.z))
      const meshesOf = (id) => {
        const meshes = []
        linkVisuals[id].traverse((node) => { if (node.isMesh && !node.userData.hitArea) meshes.push(node) })
        return meshes
      }
      const obstacle = (id, name) => nodeObstacle(name, linkVisuals[id])
      const run = (movers, obstacles) => checkClearance({
        root: plant, movers, obstacles, floorY: floor.position.y, frames, setFrame: (frame) => robot.setAngles(sample(frame)),
      })
      const intervals = [
        ...run([{ label: 'Forearm', meshes: meshesOf('forearm') }], [obstacle('base', 'Robot base')]),
        ...run(
          [{ label: 'Wrist 1', meshes: meshesOf('wrist1') }, { label: 'Wrist 2', meshes: meshesOf('wrist2') }, { label: 'Tool flange', meshes: meshesOf('wrist3') }],
          [obstacle('base', 'Robot base'), obstacle('shoulder', 'Shoulder'), obstacle('upperarm', 'Upper arm')],
        ),
        ...runPlaced(frames, (frame) => robot.setAngles(sample(frame))),
      ].sort((a, b) => a.from - b.from || a.what.localeCompare(b.what))
      robot.setAngles(saved)
      dirty = true
      return intervals
    },
    setExplosion(amount, reframe = false) {
      dirty = true
      explosion = amount
      robot.separate(explosion)
      if (reframe) view('perspective')
    },
    setVisibility(visible) {
      for (const [id, object] of Object.entries(objects)) {
        (linkVisuals[id] ?? object).visible = visible.has(id) && (id !== 'robot' || workspace !== 'cad')
      }
      updateSelection(selected)
    },
    setWireframe(enabled) {
      dirty = true
      for (const [material, initial] of wireframes) material.wireframe = enabled || initial
    },
    setGrid(visible) {
      dirty = true
      gridEnabled = visible
      sceneGrid()
    },
    read: readTransform,
    write(id, type, axis, value) {
      const before = readTransform(id)
      const after = { ...before, [type]: [...before[type]] }
      after[type][axes.indexOf(axis)] = value
      setTransform(id, after)
      onTransform({ id, before, after })
    },
    reset(id) {
      const before = readTransform(id)
      const state = defaults[id]
      const after = {
        position: state.position.toArray(),
        rotation: axes.map((axis) => T.MathUtils.radToDeg(state.rotation[axis])),
        scale: state.scale.toArray(),
      }
      setTransform(id, after)
      onTransform({ id, before, after })
    },
    async export({ service, pick, clipName, duration, sample }) {
      const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js')
      // The collision tint is feedback on screen, not part of the model.
      showWarning(false)
      const snapshot = service ? drive.assembledClone() : plant.clone()
      const exporter = new GLTFExporter()
      if (service) {
        snapshot.scale.setScalar(1)
        const file = await exporter.parseAsync(snapshot, { binary: true, onlyVisible: false })
        return { buffer: file, stem: 'concept-joint-drive' }
      }
      const excluded = [drive.root.name, toolAxes.name]
      if (!pick) excluded.push(pickCell.stations.name, pickCell.gripper.name)
      if (!pick || !standoff) excluded.push(toolPart.name)
      for (const name of excluded) {
        snapshot.getObjectByName(name)?.removeFromParent()
      }
      snapshot.userData.notice = pick ? modelNotice + '\n' + gripperNotice : modelNotice
      for (const { node, components } of visuals) {
        snapshot.getObjectByName(node.name).position.set(0, 0, 0)
        for (const { node: part } of components) snapshot.getObjectByName(part.name).position.set(0, 0, 0)
      }
      if (placed.size) {
        // Beside the robot in the file too. The highlight and collision tint are only for the screen.
        syncPlaced()
        const copy = placedGroup.clone()
        copy.matrix.premultiply(new T.Matrix4().copy(plant.matrixWorld).invert())
        copy.matrix.decompose(copy.position, copy.quaternion, copy.scale)
        copy.matrixAutoUpdate = true
        copy.visible = true
        copy.traverse((node) => {
          node.userData = {}
          if (!node.isMesh) return
          node.material = node.material.clone()
          node.material.emissive.set('#000000')
        })
        snapshot.add(copy)
      }
      const animations = duration > 0 ? [makeMotionClip(pivots, clipName, duration, sample)] : []
      if (pick) {
        animations[0].tracks.push(...pickCell.motionTracks(duration, sample))
        animations[0].resetDuration()
      }
      let buffer
      try {
        buffer = await exporter.parseAsync(snapshot, { binary: true, onlyVisible: false, animations })
      } finally {
        showWarning(workspace === 'pick' && collisionFrames.has(robotFrame))
      }
      return { buffer, stem: pick ? 'ur10e-pick-and-place' : 'universal-robots-ur10e' }
    },
    dispose() {
      renderer.setAnimationLoop(null)
      window.removeEventListener('keydown', sketchKey, { capture: true })
      observer.disconnect()
      orbit.dispose()
      gizmo.dispose()
      tcpHandle.dispose()
      placedHandle.dispose()
      drive.dispose()
      const materials = new Set([ghost])
      for (const value of externalMeshes.values()) for (const material of [value].flat()) materials.add(material)
      const geometries = new Set(edges.values())
      scene.traverse((object) => {
        if (object.geometry) geometries.add(object.geometry)
        if (Array.isArray(object.material)) for (const material of object.material) materials.add(material)
        else if (object.material) materials.add(object.material)
      })
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) {
        material.map?.dispose()
        material.dispose()
      }
      outlineMaterial.dispose()
      environment.dispose()
      for (const light of lights) light.shadow?.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}

