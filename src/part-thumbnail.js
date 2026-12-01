import * as T from 'three'

// Small pictures of parts for the Workspace list. One offscreen renderer draws them all; a part mesh
// ({ positions, normals, indices } in metres, Z up) is looked at from the front right, above.

let stage = null

function setUp() {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(1)
  const scene = new T.Scene()
  scene.add(new T.HemisphereLight('#dfe8ff', '#30384a', 2.2))
  const sun = new T.DirectionalLight('#ffffff', 2.4)
  sun.position.set(2, -3, 4)
  scene.add(sun)
  const camera = new T.PerspectiveCamera(30, 1, 0.0001, 100)
  camera.up.set(0, 0, 1)
  const material = new T.MeshStandardMaterial({ color: '#9aa7c4', metalness: 0.35, roughness: 0.45 })
  return { renderer, scene, camera, material }
}

// Returns a PNG data URL of the mesh, or null when there is nothing to draw or WebGL is missing.
export function partThumbnail(mesh, size = 96) {
  if (!mesh?.positions?.length) return null
  try {
    stage ??= setUp()
  } catch {
    return null
  }
  const { renderer, scene, camera, material } = stage
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(mesh.positions, 3))
  if (mesh.normals?.length) geometry.setAttribute('normal', new T.BufferAttribute(mesh.normals, 3))
  else geometry.computeVertexNormals()
  if (mesh.indices?.length) geometry.setIndex(new T.BufferAttribute(mesh.indices, 1))
  geometry.computeBoundingSphere()
  const { center, radius } = geometry.boundingSphere
  const object = new T.Mesh(geometry, material)
  scene.add(object)
  const distance = radius / Math.sin(T.MathUtils.degToRad(camera.fov / 2)) * 1.05
  camera.position.copy(center).add(new T.Vector3(0.62, -1, 0.72).normalize().multiplyScalar(distance))
  camera.near = distance / 100
  camera.far = distance * 3
  camera.updateProjectionMatrix()
  camera.lookAt(center)
  renderer.setSize(size, size, false)
  renderer.render(scene, camera)
  const url = renderer.domElement.toDataURL('image/png')
  scene.remove(object)
  geometry.dispose()
  return url
}
