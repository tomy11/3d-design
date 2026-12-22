// CAD parts standing in the robot scene. A part's placement is where its own origin goes and how it is
// turned, in the robot's base frame, the one TCP poses are read in: mm, and degrees in ZYX order, like a
// TCP pose. Z points up and the floor is at Z 0.

export const placeLimit = 5000

const round = (value) => Math.round(value * 1000) / 1000 + 0

// Returns a clean placement, or throws when it cannot be used.
export function checkPlacement(value) {
  const valid = (list, limit) => Array.isArray(list) && list.length === 3 && list.every((item) => Number.isFinite(item) && Math.abs(item) <= limit)
  if (!valid(value?.position, placeLimit)) throw new Error('A part must stand within ' + placeLimit + ' mm of the robot.')
  if (!valid(value.rotation, 1e6)) throw new Error('A part\'s turn must be three angles in degrees.')
  // Turns are kept from -180 to 180.
  const turn = (angle) => round(angle - 360 * Math.ceil((angle - 180) / 360))
  return { position: value.position.map(round), rotation: value.rotation.map(turn) }
}

// The rows of the rotation matrix for ZYX degrees.
function turned([x, y, z]) {
  const [a, b, c] = [x, y, z].map((angle) => angle * Math.PI / 180)
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)]
  return [
    [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa],
    [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa],
    [-sb, cb * sa, cb * ca],
  ]
}

// The placement moved up or down until its lowest point is on the floor. positions: the mesh's points as
// a flat list in mm.
export function onFloor(placement, positions) {
  const [, , [x, y, z]] = turned(placement.rotation)
  let lowest = Infinity
  for (let at = 0; at < positions.length; at += 3) lowest = Math.min(lowest, x * positions[at] + y * positions[at + 1] + z * positions[at + 2])
  if (!Number.isFinite(lowest)) return placement
  return checkPlacement({ ...placement, position: [placement.position[0], placement.position[1], -lowest] })
}

// Where a part goes at first: upright on the floor beside the robot, clear of its base, on the side the
// view looks from. others: how many parts stand there already, so that each gets its own spot.
export function firstPlacement(positions, others = 0) {
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  for (let at = 0; at < positions.length; at++) {
    low[at % 3] = Math.min(low[at % 3], positions[at])
    high[at % 3] = Math.max(high[at % 3], positions[at])
  }
  const reach = Math.max(500, 300 + (high[1] - low[1]) / 2)
  const centre = [-100 - others * 300, Math.ceil(reach / 50) * 50]
  return onFloor({ position: [centre[0] - (low[0] + high[0]) / 2, centre[1] - (low[1] + high[1]) / 2, 0], rotation: [0, 0, 0] }, positions)
}
