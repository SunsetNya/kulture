// Las cuentas que sabe hacer un hilo del corro (pool.ts), por su nombre. Son funciones sueltas de archivos ligeros: cada hilo los carga al arrancar.

import "../mesh/manifold.ts"
import { createRequire } from "node:module"
import { regionsOf, sampleBlocks, scout, seams } from "../clay/blocks.ts"
import { contacts } from "../cloth/contacts.ts"
import { contractZones, priceEdges } from "../mesh/contract.ts"
import { terrainPoints } from "../mesh/crag.ts"
import { groundEdges, groundPatches, groundRims } from "../mesh/ground.ts"
import { castColumns } from "../mesh/rays.ts"
import { coverMany, nearestMany, nearestOfMany } from "../query/near.ts"
import { openParts, squeezeParts } from "../io/squeeze.ts"
import { objRead, objScan, plyFaceOut, plyFaces, plyPointOut, plyPoints, stlRead, stlWrite, textFaces, textLines } from "../io/text.ts"
import { weldClaim, weldFind } from "../io/weld.ts"
import { splitParts } from "../query/split.ts"
import { pulledReach } from "../rig/pull.ts"
import { soften } from "../rig/ease.ts"
import { pulls, strongestFour } from "../rig/pulls.ts"
import { paintRows, shrinkRows } from "../look/coat.ts"
import { pressParts } from "../look/press.ts"
import { drawStep } from "../look/raster.ts"
import { haloRows, printRows, shrinkAcross, shrinkDown, spreadRows } from "../render/darkroom.ts"
import { driftRows } from "../render/drift.ts"
import { bendPart } from "../rig/skinning.ts"
import { packMany } from "../tex/many.ts"

const need = createRequire(import.meta.url)
/** Lo que casi nunca se pide: su archivo se carga la primera vez que hace falta, y no al arrancar cada hilo. */
const late = (file: string, name: string) => (data: unknown, from: number, to: number): void => need(file)[name](data, from, to)

/** Las del laboratorio de imagen (src/lab/). */
const LAB = {
  softAcross: late("../lab/spread.ts", "softAcross"), softDown: late("../lab/spread.ts", "softDown"), roundRows: late("../lab/spread.ts", "roundRows"), streakRows: late("../lab/spread.ts", "streakRows"), halveRows: late("../lab/spread.ts", "halveRows"), fillRows: late("../lab/spread.ts", "fillRows"), cocRows: late("../lab/spread.ts", "cocRows"), pickRows: late("../lab/spread.ts", "pickRows"), layRows: late("../lab/spread.ts", "layRows"), overRows: late("../lab/spread.ts", "overRows"), moreRows: late("../lab/spread.ts", "moreRows"),
  brightRows: late("../lab/shine.ts", "brightRows"), tailRows: late("../lab/shine.ts", "tailRows"), sumRows: late("../lab/shine.ts", "sumRows"), ghostRows: late("../lab/shine.ts", "ghostRows"),
  moveRows: late("../lab/bend.ts", "moveRows"), lensRows: late("../lab/bend.ts", "lensRows"), joinRows: late("../lab/bend.ts", "joinRows"),
  tintRows: late("../lab/grade.ts", "tintRows"),
  sharpRows: late("../lab/touch.ts", "sharpRows"), grainRows: late("../lab/touch.ts", "grainRows"), vignetteRows: late("../lab/touch.ts", "vignetteRows"), blockRows: late("../lab/touch.ts", "blockRows"), specksRows: late("../lab/touch.ts", "specksRows"), edgeRows: late("../lab/touch.ts", "edgeRows"), flowRows: late("../lab/touch.ts", "flowRows"), strokeRows: late("../lab/touch.ts", "strokeRows"),
  maskRows: late("../lab/mask.ts", "maskRows"), growRows: late("../lab/mask.ts", "growRows"),
  keyRows: late("../lab/key.ts", "keyRows"), bareRows: late("../lab/key.ts", "bareRows"), foreRows: late("../lab/key.ts", "foreRows"),
  captureRows: late("../tex/capture.ts", "captureRows"), shadeRows: late("../tex/capture.ts", "shadeRows"), shadeOut: late("../tex/capture.ts", "shadeOut"),
  toneRows: late("../lab/curve.ts", "toneRows"), wireRows: late("../lab/curve.ts", "wireRows"),
}

export const KERNELS = { ...LAB, packMany, pulledReach, pulls, soften, strongestFour, nearestMany, nearestOfMany, coverMany, scout, sampleBlocks, seams, regionsOf, contacts, castColumns, terrainPoints, contractZones, priceEdges, splitParts, drawStep, paintRows, shrinkRows, pressParts, bendPart, printRows, driftRows, shrinkAcross, shrinkDown, spreadRows, haloRows, groundEdges, groundRims, groundPatches, squeezeParts, openParts, weldClaim, weldFind, objScan, objRead, plyPoints, plyFaces, plyPointOut, plyFaceOut, stlRead, stlWrite, textLines, textFaces, pressBlocks: late("../io/exr-codec.ts", "pressBlocks"), openBlocks: late("../io/exr-codec.ts", "openBlocks"), jpegRows: late("../io/jpeg.ts", "jpegRows"), tiffStrips: late("../io/tiff.ts", "tiffStrips"), settleParts: late("../render/settle.ts", "settleParts"), proresRows: late("../video/prores.ts", "proresRows"), webpGuess: late("../io/webp-write.ts", "webpGuess"), vp8Strips: late("../io/vp8-write.ts", "vp8Strips") }
export type KernelName = keyof typeof KERNELS
