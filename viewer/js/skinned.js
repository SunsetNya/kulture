// Una malla que se dobla en la tarjeta gráfica: la malla en reposo con sus huesos y pesos, y las matrices de piel que le vaya dando quien
// la mueve. Es la misma cuenta que el motor: posición = vínculo⁻¹ · Σ peso · piel · vínculo · reposo.

import * as THREE from "three"
import { midways } from "./midway.js"
import { binary, lists } from "./model.js"

/** La malla de un objeto, lista para doblarse y hacer gestos. `pose`: las matrices de sus huesos (16 números cada uno); se leen en cada dibujo. */
export async function skinned(entry, pose) {
  const r = await binary(`/api/skin/${encodeURIComponent(entry.rec.id)}?rev=${entry.rec.meshRev}`)
  if (!r || !entry.mesh) return null
  const { corners: n, shown, wide, bind, morphs, steps = 0, bones = 0 } = r.header, { geo: base, from } = entry.shape, geo = new THREE.BufferGeometry(), take = lists(r)
  const P = take(Float32Array, n * 3), N = take(Int16Array, n * 4), W = take(Uint16Array, n * 4), J = take(wide ? Uint16Array : Uint8Array, n * 4), of = shown ? take(Uint32Array, shown) : null
  // Los vértices de la malla que ya se ve salen de esas esquinas: con sus UV, alguna está partida en dos; con un gesto puesto, tienen otros números
  const count = base.getAttribute("position").count, which = from ? (of ? from.map((c) => of[c]) : from) : of
  const put = (list, size) => {
    if (!which) return list
    const out = new list.constructor(count * size)
    for (let v = 0; v < count; v++) for (let c = 0, a = which[v] * size, b = v * size; c < size; c++) out[b + c] = list[a + c]
    return out
  }
  geo.setAttribute("position", new THREE.BufferAttribute(put(P, 3), 3))
  geo.setAttribute("normal", new THREE.BufferAttribute(put(N, 4), 4, true))
  geo.setAttribute("skinWeight", new THREE.BufferAttribute(put(W, 4), 4, true))
  geo.setAttribute("skinIndex", new THREE.BufferAttribute(put(J, 4), 4))
  // Los gestos: lo que mueve cada uno, encima de la malla neutra
  if (morphs.length) {
    geo.morphAttributes.position = []
    geo.morphAttributes.normal = []
    for (const name of morphs) for (const list of [geo.morphAttributes.position, geo.morphAttributes.normal]) list.push(Object.assign(new THREE.BufferAttribute(put(take(Float32Array, n * 3), 3), 3), { name }))
    geo.morphTargetsRelative = true
  }
  // Los pasos entre huesos, que van detrás de ellos
  const mid = steps ? { at: take(Float32Array, steps * 3), bone: take(Uint16Array, steps * 4), part: take(Uint8Array, steps * 4) } : null
  // Las mismas UV, los mismos triángulos y los mismos grupos de material. En listas aparte para la tarjeta: a la otra pueden llegarle otras mientras tanto
  const uv = base.getAttribute("uv")
  if (uv) geo.setAttribute("uv", new THREE.BufferAttribute(uv.array, 2))
  geo.setIndex(new THREE.BufferAttribute(base.index.array, 1))
  for (const g of base.groups) geo.addGroup(g.start, g.count, g.materialIndex)
  const mesh = new THREE.SkinnedMesh(geo, entry.mesh.material), skeleton = new THREE.Skeleton(Array.from({ length: mid ? bones + steps : pose.length / 16 }, () => new THREE.Bone()))
  skeleton.update = function () {
    if (mid) midways(pose, bones, mid, this.boneMatrices)
    else this.boneMatrices.set(pose)
    if (this.boneTexture) this.boneTexture.needsUpdate = true
  }
  mesh.bindMode = THREE.DetachedBindMode
  mesh.bind(skeleton, new THREE.Matrix4().fromArray(bind))
  mesh.matrixAutoUpdate = false
  mesh.matrix.fromArray(entry.rec.matrix)
  mesh.frustumCulled = false
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}
export function discard(mesh) {
  mesh.userData.empty?.()
  mesh.geometry.dispose()
  mesh.skeleton?.dispose()
}
