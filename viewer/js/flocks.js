// Bandadas: las copias de una misma forma con el mismo material se dibujan todas de una vez. Mil hojas son una sola orden a
// la tarjeta gráfica en lugar de mil (y otras tantas para las sombras y el reflejo). Cada pieza conserva su propia malla, que
// es la que se mide, se señala y se anima; mientras va en una bandada, esa malla no se dibuja.

import * as THREE from "three"

/** A partir de cuántas compensa. */
const MANY = 8

/** Las aristas de una bandada: three sabe repetir mallas; a unas líneas basta con decirles que también se repiten. */
class Strands extends THREE.LineSegments {
  isInstancedMesh = true
  instanceColor = null
  morphTexture = null
  frustumCulled = false
  matrixAutoUpdate = false
}

const number = new WeakMap()
let numbers = 0
const idOf = (x) => number.get(x) ?? (number.set(x, ++numbers), numbers)
const looks = (m) => (Array.isArray(m) ? m : [m])
/** El material de una pieza dentro de una bandada: el que comparte con las que solo cambian de tono, si es una de esas. */
const common = (mesh) => mesh.userData.shared ?? mesh.material
const plain = new THREE.Color(1, 1, 1), tint = new THREE.Color()

/** Con quién puede ir una pieza: misma forma, mismos materiales y mismo lado del espejo. `null` si tiene que ir sola. */
function kindOf({ mesh, shape }) {
  // Lo transparente se dibuja de atrás hacia delante, y en una bandada no hay orden
  if (looks(mesh.material).some((m) => m.transparent || m.transmission > 0)) return null
  const e = mesh.matrix.elements, dot = (a, b) => e[a] * e[b] + e[a + 1] * e[b + 1] + e[a + 2] * e[b + 2], xx = dot(0, 0), yy = dot(4, 4), zz = dot(8, 8)
  // Las torcidas (un giro dentro de una escala desigual) tendrían mal la luz: three no las admite al repetir
  if (Math.abs(dot(0, 4)) > 1e-3 * Math.sqrt(xx * yy) || Math.abs(dot(0, 8)) > 1e-3 * Math.sqrt(xx * zz) || Math.abs(dot(4, 8)) > 1e-3 * Math.sqrt(yy * zz)) return null
  return `${shape.id}|${looks(common(mesh)).map(idOf)}|${mesh.matrix.determinant() < 0 ? "espejo" : ""}`
}

/** Las bandadas de un grupo de three. `arrange(entries, edges)` reparte: `entries` son { mesh, wire, shape }; `edges(shape)`, sus aristas si se ven. */
export function flocksIn(world) {
  const flocks = new Map() // clave → { mesh, wire }

  function disband(key) {
    const { mesh, wire } = flocks.get(key)
    world.remove(mesh)
    if (wire) world.remove(wire)
    mesh.dispose()
    wire?.dispatchEvent({ type: "dispose" })
    flocks.delete(key)
  }

  function gather(key, members, edges) {
    const { shape, mesh: one } = members[0], mirrored = key.endsWith("espejo")
    if (flocks.get(key)?.mesh.instanceMatrix.count < members.length) disband(key)
    let flock = flocks.get(key)
    if (!flock) {
      const mesh = new THREE.InstancedMesh(shape.geo, common(one), Math.ceil(members.length * 1.3))
      mesh.castShadow = mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      // three decide para todas a la vez de qué lado está el espejo: lo lleva la bandada, y a cada una se le quita
      if (mirrored) mesh.matrix.makeScale(-1, 1, 1)
      world.add(mesh)
      flocks.set(key, (flock = { mesh, wire: null }))
    }
    const { mesh } = flock, to = mesh.instanceMatrix.array
    members.forEach((e, i) => {
      e.mesh.matrix.toArray(to, i * 16)
      if (mirrored) for (let c = 0; c < 16; c += 4) to[i * 16 + c] *= -1
    })
    if (mesh.instanceColor || members.some((e) => e.mesh.userData.shared)) {
      members.forEach((e, i) => mesh.setColorAt(i, e.mesh.userData.shared ? tint.setRGB(...e.mesh.userData.tone) : plain))
      mesh.instanceColor.needsUpdate = true
    }
    mesh.count = members.length
    mesh.instanceMatrix.needsUpdate = true
    mesh.boundingSphere = null
    // También si son otras: las de antes ya se han soltado
    if (flock.wire && flock.wire.geometry !== edges) {
      world.remove(flock.wire)
      flock.wire = null
    }
    if (edges && !flock.wire) {
      flock.wire = new Strands(edges, members[0].wire.material)
      flock.wire.instanceMatrix = mesh.instanceMatrix
      flock.wire.matrix.copy(mesh.matrix)
      world.add(flock.wire)
    }
    if (flock.wire) flock.wire.count = mesh.count
  }

  return {
    arrange(entries, edges = () => null) {
      const kinds = new Map(), alone = []
      for (const e of entries) {
        if (!e.mesh) continue
        const key = e.mesh.visible ? kindOf(e) : null
        if (key === null) alone.push(e)
        else if (kinds.has(key)) kinds.get(key).push(e)
        else kinds.set(key, [e])
      }
      for (const [key, members] of kinds) {
        if (members.length >= MANY) continue
        alone.push(...members)
        kinds.delete(key)
      }
      for (const key of [...flocks.keys()]) if (!kinds.has(key)) disband(key)
      for (const [key, members] of kinds) {
        gather(key, members, edges(members[0].shape))
        for (const e of members) for (const x of [e.mesh, e.wire]) if (x?.parent) world.remove(x)
      }
      for (const e of alone) for (const x of [e.mesh, e.wire]) if (x && !x.parent) world.add(x)
    },
    /** Cuántas bandadas hay y cuántas piezas van en ellas. */
    stats: () => ({ flocks: flocks.size, pieces: [...flocks.values()].reduce((n, f) => n + f.mesh.count, 0) }),
  }
}
