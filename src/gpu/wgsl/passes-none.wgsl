// Sin pases: las funciones de passes.wgsl, que no hacen nada. Una imagen corriente no lleva nada de aquello.

fn opens() -> bool { return false; }
fn credit(c: vec3f) {}
fn creditGlow(c: vec3f) -> bool { return false; }
fn creditShade(kind: u32, c: vec3f) {}
fn shadePart(leaving: bool) -> u32 { return 0u; }
fn airPart() -> u32 { return 0u; }
fn turned(b: Bsdf, lw: vec3f, s: Scatter, leaving: bool) {}
fn scattered() {}
fn openCell(i: u32, sample: u32) {}
fn creditAround(open: f32) {}
const PASSES = false;
const GROUPS = false;
fn owes(who: u32) {}
fn lampGroup(id: u32) -> u32 { return 0u; }
fn skyGroup() -> u32 { return 0u; }
fn thingGroup(obj: u32) -> u32 { return 0u; }
fn tagged(group: u32) -> u32 { return 0u; }
struct Parts { events: u32 }
var<private> SPLIT: Parts;
fn noteTouch(at: Strike) {}
fn firstTouch(b: Bsdf, lw: vec3f, n: vec3f) {}
fn askAround(pixel: u32, sample: u32, p: vec3f, n: vec3f) {}
fn aimPart(b: Bsdf, lw: vec3f, wi: vec3f, light: vec3f, sent: vec3f) {}
