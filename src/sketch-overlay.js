import * as T from 'three'

// Drawing an extrude outline by clicking on its sketch plane in the CAD viewport. The CAD part is
// drawn in its own frame, in metres, so a sketch plane through at (mm) is the same plane in the scene.
// Points are [u, v] in mm relative to at, along the plane's width and height axes (see feature-spec).

const planeAxes = {
  XY: { normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], view: 'front' },
  XZ: { normal: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1], view: 'top' },
  YZ: { normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], view: 'right' },
}

// The plane's axes and origin in scene units, and the camera view that looks straight at it.
export function sketchFrame(plane, at) {
  const { normal, u, v, view } = planeAxes[plane]
  const origin = new T.Vector3(...at).multiplyScalar(0.001)
  return { origin, normal: new T.Vector3(...normal), u: new T.Vector3(...u), v: new T.Vector3(...v), view }
}

// A scene point on the plane as sketch [u, v] in mm, rounded to the snap step.
export function toSketch(point, frame, snap = 1) {
  const offset = point.clone().sub(frame.origin).multiplyScalar(1000)
  const round = (value) => Math.round(value / snap) * snap
  return [round(offset.dot(frame.u)), round(offset.dot(frame.v))]
}

export function fromSketch([u, v], frame) {
  return frame.origin.clone().addScaledVector(frame.u, u / 1000).addScaledVector(frame.v, v / 1000)
}

// Whether a click at [u, v] closes the outline: on the first point, with at least three points.
export function closesOutline(points, at, reach) {
  return points.length >= 3 && Math.hypot(at[0] - points[0][0], at[1] - points[0][1]) <= reach
}

// The overlay: a grid on the plane, the points so far, the next segment to the cursor and a marker.
// render() asks the viewport for a frame. Returns { start, stop, active, pointer, click, key }.
export function createSketchOverlay({ scene, camera, render }) {
  const group = new T.Group()
  group.name = 'Sketch overlay'
  group.visible = false
  group.renderOrder = 5
  scene.add(group)
  const lineMaterial = new T.LineBasicMaterial({ color: '#ff7a1a', depthTest: false, transparent: true })
  const nextMaterial = new T.LineDashedMaterial({ color: '#ff7a1a', dashSize: 0.002, gapSize: 0.0015, depthTest: false, transparent: true })
  const pointMaterial = new T.PointsMaterial({ color: '#ff7a1a', size: 8, sizeAttenuation: false, depthTest: false, transparent: true })
  const cursorMaterial = new T.PointsMaterial({ color: '#ff3d7f', size: 11, sizeAttenuation: false, depthTest: false, transparent: true })
  const outline = new T.Line(new T.BufferGeometry(), lineMaterial)
  const next = new T.Line(new T.BufferGeometry(), nextMaterial)
  const corners = new T.Points(new T.BufferGeometry(), pointMaterial)
  const cursor = new T.Points(new T.BufferGeometry(), cursorMaterial)
  for (const part of [outline, next, corners, cursor]) {
    part.renderOrder = 6
    part.frustumCulled = false
    group.add(part)
  }
  let grid = null
  let session = null
  const raycaster = new T.Raycaster()
  const plane = new T.Plane()
  const hit = new T.Vector3()

  // A fresh geometry each time: setFromPoints cannot grow a buffer it made for fewer points.
  function setPoints(part, points) {
    part.geometry.dispose()
    part.geometry = new T.BufferGeometry().setFromPoints(points)
  }

  function redraw() {
    if (!session) return
    const { frame, points, hover } = session
    const scene = points.map((point) => fromSketch(point, frame))
    setPoints(outline, scene)
    setPoints(corners, scene)
    setPoints(cursor, hover ? [fromSketch(hover, frame)] : [])
    setPoints(next, hover && points.length ? [scene.at(-1), fromSketch(hover, frame)] : [])
    next.computeLineDistances()
    render()
  }

  // The sketch point under a pointer at normalised device coordinates, or null off the plane.
  function underPointer(ndc) {
    raycaster.setFromCamera(ndc, camera)
    return raycaster.ray.intersectPlane(plane, hit) ? toSketch(hit, session.frame, session.snap) : null
  }

  const api = {
    // options: { plane, at (mm), points, snap (mm), size (mm across the grid), onChange(points), onFinish(points), onCancel() }.
    start(options) {
      api.stop()
      const frame = sketchFrame(options.plane, options.at)
      plane.setFromNormalAndCoplanarPoint(frame.normal, frame.origin)
      const size = Math.max(20, Math.ceil(options.size / 10) * 10) / 1000
      grid = new T.GridHelper(size, Math.round(size * 100), '#5a7fd0', '#2c3a55')
      // GridHelper lies in the XZ plane; turn it onto the sketch plane.
      grid.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), frame.normal)
      grid.position.copy(frame.origin)
      grid.material.depthTest = false
      grid.material.transparent = true
      grid.material.opacity = 0.55
      grid.renderOrder = 5
      group.add(grid)
      group.visible = true
      session = { ...options, frame, points: [...(options.points ?? [])], hover: null }
      redraw()
      return frame.view
    },
    stop() {
      if (grid) {
        group.remove(grid)
        grid.geometry.dispose()
        grid.material.dispose()
        grid = null
      }
      session = null
      group.visible = false
      render()
    },
    active: () => Boolean(session),
    pointer(ndc) {
      if (!session) return
      session.hover = underPointer(ndc)
      redraw()
    },
    // A click adds a point, or finishes on the first point. Returns true when it was used.
    click(ndc) {
      if (!session) return false
      const at = underPointer(ndc)
      if (!at) return true
      const reach = Math.max(session.snap * 1.5, session.size / 60)
      if (closesOutline(session.points, at, reach)) {
        api.finish()
        return true
      }
      const last = session.points.at(-1)
      if (last && last[0] === at[0] && last[1] === at[1]) return true
      session.points.push(at)
      session.onChange?.([...session.points])
      redraw()
      return true
    },
    finish() {
      if (!session) return
      const { points, onFinish } = session
      api.stop()
      onFinish?.(points)
    },
    cancel() {
      if (!session) return
      const { onCancel } = session
      api.stop()
      onCancel?.()
    },
    undoPoint() {
      if (!session?.points.length) return
      session.points.pop()
      session.onChange?.([...session.points])
      redraw()
    },
  }
  return api
}
