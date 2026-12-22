import * as T from 'three'

// Finds out whether two triangle meshes cross, exactly rather than by their boxes, so that an arm may
// reach through a hole or past a hollow part. Each mesh is sorted once into a tree of boxes. Meshes that
// only touch do not cross. A mesh wholly inside a closed one crosses none of its faces and is not found,
// nor are two whose sides are exactly flush where they overlap, which look the same as touching ones.

const leaf = 4
// Triangles that overlap by less than this, in metres, only touch.
const touch = 2e-5

const trees = new WeakMap()

export function treeOf(geometry) {
  if (!trees.has(geometry)) trees.set(geometry, buildTree(geometry))
  return trees.get(geometry)
}

// { points: nine numbers a triangle, boxes: centre and half size a node, first, count, right }: a node with
// a count is a leaf; the others' left child comes right after them.
function buildTree(geometry) {
  const { attributes: { position }, index } = geometry
  const total = Math.floor((index ? index.count : position?.count ?? 0) / 3)
  const corners = new Float32Array(total * 9)
  for (let at = 0; at < total * 3; at++) {
    const from = index ? index.getX(at) : at
    corners[at * 3] = position.getX(from)
    corners[at * 3 + 1] = position.getY(from)
    corners[at * 3 + 2] = position.getZ(from)
  }
  const middle = (item, axis) => corners[item * 9 + axis] + corners[item * 9 + 3 + axis] + corners[item * 9 + 6 + axis]
  const order = Uint32Array.from({ length: total }, (_, at) => at)
  const boxes = []
  const first = []
  const count = []
  const right = []
  const split = (from, to) => {
    const node = first.length
    const low = [Infinity, Infinity, Infinity]
    const high = [-Infinity, -Infinity, -Infinity]
    for (let at = from; at < to; at++) for (let value = 0; value < 9; value++) {
      const number = corners[order[at] * 9 + value]
      if (number < low[value % 3]) low[value % 3] = number
      if (number > high[value % 3]) high[value % 3] = number
    }
    for (let axis = 0; axis < 3; axis++) boxes.push((low[axis] + high[axis]) / 2)
    for (let axis = 0; axis < 3; axis++) boxes.push((high[axis] - low[axis]) / 2)
    first.push(from)
    count.push(to - from)
    right.push(0)
    if (to - from <= leaf) return
    const size = high.map((value, axis) => value - low[axis])
    const axis = size.indexOf(Math.max(...size))
    order.subarray(from, to).sort((a, b) => middle(a, axis) - middle(b, axis))
    count[node] = 0
    const half = (from + to) >> 1
    split(from, half)
    right[node] = first.length
    split(half, to)
  }
  if (total) split(0, total)
  const points = new Float32Array(total * 9)
  order.forEach((item, at) => points.set(corners.subarray(item * 9, item * 9 + 9), at * 9))
  return { points, boxes: Float64Array.from(boxes), first, count, right }
}

const a = new Float64Array(9)
const b = new Float64Array(9)

// Whether an axis keeps the triangles in a and b apart. An axis of no length says nothing.
function apart(x, y, z) {
  const length = Math.sqrt(x * x + y * y + z * z)
  if (length < 1e-14) return false
  let lowA = Infinity
  let highA = -Infinity
  let lowB = Infinity
  let highB = -Infinity
  for (let at = 0; at < 9; at += 3) {
    const onA = a[at] * x + a[at + 1] * y + a[at + 2] * z
    const onB = b[at] * x + b[at + 1] * y + b[at + 2] * z
    if (onA < lowA) lowA = onA
    if (onA > highA) highA = onA
    if (onB < lowB) lowB = onB
    if (onB > highB) highB = onB
  }
  return Math.min(highA - lowB, highB - lowA) <= touch * length
}

const edge = (corners, at, axis) => corners[(at + 1) % 3 * 3 + axis] - corners[at * 3 + axis]
function crossApart(ux, uy, uz, vx, vy, vz) {
  return apart(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
}

function trianglesCross() {
  for (const corners of [a, b]) {
    if (crossApart(edge(corners, 0, 0), edge(corners, 0, 1), edge(corners, 0, 2), edge(corners, 1, 0), edge(corners, 1, 1), edge(corners, 1, 2))) return false
  }
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    if (crossApart(edge(a, i, 0), edge(a, i, 1), edge(a, i, 2), edge(b, j, 0), edge(b, j, 1), edge(b, j, 2))) return false
  }
  return true
}

const matrix = new T.Matrix4()

// Whether two meshes cross as their world matrices place them.
export function meshesCross(one, other) {
  const A = treeOf(one.geometry)
  const B = treeOf(other.geometry)
  if (!A.first.length || !B.first.length) return false
  // From other into one, where one's boxes are straight.
  const m = matrix.copy(one.matrixWorld).invert().multiply(other.matrixWorld).elements
  const meet = (i, j) => {
    const p = i * 6
    const q = j * 6
    for (let axis = 0; axis < 3; axis++) {
      const centre = m[axis] * B.boxes[q] + m[axis + 4] * B.boxes[q + 1] + m[axis + 8] * B.boxes[q + 2] + m[axis + 12]
      const half = Math.abs(m[axis]) * B.boxes[q + 3] + Math.abs(m[axis + 4]) * B.boxes[q + 4] + Math.abs(m[axis + 8]) * B.boxes[q + 5]
      if (Math.abs(centre - A.boxes[p + axis]) > half + A.boxes[p + 3 + axis]) return false
    }
    return true
  }
  const size = (tree, node) => tree.boxes[node * 6 + 3] + tree.boxes[node * 6 + 4] + tree.boxes[node * 6 + 5]
  const waiting = [0, 0]
  while (waiting.length) {
    const j = waiting.pop()
    const i = waiting.pop()
    if (!meet(i, j)) continue
    if (A.count[i] && B.count[j]) {
      for (let s = B.first[j]; s < B.first[j] + B.count[j]; s++) {
        for (let corner = 0; corner < 9; corner += 3) {
          const [x, y, z] = [B.points[s * 9 + corner], B.points[s * 9 + corner + 1], B.points[s * 9 + corner + 2]]
          for (let axis = 0; axis < 3; axis++) b[corner + axis] = m[axis] * x + m[axis + 4] * y + m[axis + 8] * z + m[axis + 12]
        }
        for (let r = A.first[i]; r < A.first[i] + A.count[i]; r++) {
          for (let value = 0; value < 9; value++) a[value] = A.points[r * 9 + value]
          if (trianglesCross()) return true
        }
      }
    } else if (B.count[j] || (!A.count[i] && size(A, i) > size(B, j))) waiting.push(i + 1, j, A.right[i], j)
    else waiting.push(i, j + 1, i, B.right[j])
  }
  return false
}
