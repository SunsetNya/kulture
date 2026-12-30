//! Las órdenes, una detrás de otra: [qué, cuántas palabras, palabras…]. Las escribe src/gpu/remote.ts: si cambia una aquí, cambia allí.

use crate::card::{now, Card};
use crate::rounds::{Batch, Rounds, Size, Step};
use crate::tubes::{say, tell, Reader, Tube};
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use wgpu::{BindGroupEntry as Entry, BindingResource as Res, BindingType as Ty, BufferBindingType as Bt};

const BUFFER: u32 = 1;
const DROP: u32 = 2;
const WRITE: u32 = 3;
const SHADER: u32 = 4;
const LAYOUT: u32 = 5;
const PIPELINE_LAYOUT: u32 = 6;
const PIPELINE: u32 = 7;
const GROUP: u32 = 8;
const QUERIES: u32 = 9;
const SUBMIT: u32 = 10;
const READ: u32 = 11;
const IDLE: u32 = 12;
const BLAS: u32 = 13;
const TLAS: u32 = 14;
const PLACE: u32 = 15;
const REPORT: u32 = 16;
const PIPELINE_GROUP: u32 = 17;
const ROUNDS: u32 = 18;
const ROUNDED: u32 = 19;

/// Lo que se sube de una vez a la memoria de paso, y cuánto puede haber ahí esperando a que la tarjeta lo recoja.
const PIECE: u64 = 16 << 20;
const AFLOAT: u64 = 96 << 20;
/// Hasta aquí, lo que se lee va con el aviso; más, por la tubería.
const SHORT: u64 = 32 << 10;

struct Blas {
    blas: wgpu::Blas,
    flags: wgpu::AccelerationStructureFlags,
    sizes: Vec<wgpu::BlasTriangleGeometrySizeDescriptor>,
    placed: bool,
}
#[derive(Default)]
struct Things {
    buffers: HashMap<u32, (wgpu::Buffer, Vec<u32>)>,
    shaders: HashMap<u32, wgpu::ShaderModule>,
    layouts: HashMap<u32, wgpu::BindGroupLayout>,
    pipeline_layouts: HashMap<u32, wgpu::PipelineLayout>,
    groups: HashMap<u32, wgpu::BindGroup>,
    queries: HashMap<u32, wgpu::QuerySet>,
    blas: HashMap<u32, Blas>,
    tlas: HashMap<u32, wgpu::Tlas>,
    /// Sitio de trabajo para poner al día las mallas que cambian de forma.
    bench: Option<wgpu::Buffer>,
}
type Pipes = Arc<Mutex<HashMap<u32, wgpu::ComputePipeline>>>;

/// Lo que espera a que la tarjeta acabe una entrega.
enum Await {
    Read { id: u32, view: wgpu::Buffer, from: u64, size: u64, ok: mpsc::Receiver<bool> },
    Idle { id: u32 },
}

/// Lector de las palabras de una orden.
struct Words<'a>(&'a [u32], usize);
impl Words<'_> {
    fn u(&mut self) -> u32 {
        self.1 += 1;
        self.0[self.1 - 1]
    }
    fn long(&mut self) -> u64 {
        let lo = self.u() as u64;
        lo | (self.u() as u64) << 32
    }
    /// Un texto: cuántos bytes y los bytes, rellenos hasta la palabra.
    fn text(&mut self) -> String {
        let n = self.u() as usize;
        let k = n.div_ceil(4);
        let s = String::from_utf8_lossy(&bytemuck::cast_slice(&self.0[self.1..self.1 + k])[..n]).into_owned();
        self.1 += k;
        s
    }
    fn more(&self) -> bool {
        self.1 < self.0.len()
    }
}

pub fn serve(card: Card, mut from: Reader, out: Tube) {
    let Card { device, queue, .. } = card;
    device.on_uncaptured_error(Arc::new(|e: wgpu::Error| tell(say::ERROR, 0, e.to_string().as_bytes())));
    device.set_device_lost_callback(|_, why| {
        tell(say::LOST, 0, format!("se perdió la tarjeta: {why}").as_bytes());
        std::process::exit(3);
    });
    let pipes: Pipes = Default::default();
    let (send, wait) = mpsc::channel::<(Await, Option<wgpu::SubmissionIndex>)>();
    {
        // Quien espera a la tarjeta es otro hilo, dormido en el sistema: mientras, este sigue recibiendo órdenes
        let device = device.clone();
        std::thread::spawn(move || {
            for (what, after) in wait {
                if let Err(e) = device.poll(wgpu::PollType::Wait { submission_index: after, timeout: None }) {
                    // Esa entrega no llegó a salir (ya se ha dicho por qué): quien la espera tiene que saberlo, no quedarse esperando
                    let (Await::Idle { id } | Await::Read { id, .. }) = what;
                    tell(say::FAILED, id, format!("esperando a la tarjeta: {e}").as_bytes());
                    continue;
                }
                match what {
                    Await::Idle { id } => tell(say::DONE, id, &[]),
                    Await::Read { id, view, from, size, ok } => {
                        if !ok.recv().unwrap_or(false) {
                            tell(say::FAILED, id, b"no se pudo leer la memoria de la tarjeta");
                            continue;
                        }
                        // En cuanto le llegue el último byte, Node puede volver a usar ese búfer: hay que haberlo cerrado antes
                        let slice = view.slice(from..from + size);
                        match slice.get_mapped_range() {
                            Ok(m) if size <= SHORT => {
                                let all = m.to_vec();
                                drop(m);
                                view.unmap();
                                tell(say::DATA, id, &all);
                            }
                            Ok(m) => {
                                tell(say::WAITING, id, &(size as u32).to_le_bytes());
                                let (most, last) = m.split_at(m.len() - 64);
                                let last = last.to_vec();
                                let sent = out.write_all(most);
                                drop(m);
                                view.unmap();
                                if !sent || !out.write_all(&last) {
                                    std::process::exit(0);
                                }
                            }
                            Err(e) => {
                                view.unmap();
                                tell(say::FAILED, id, e.to_string().as_bytes());
                            }
                        }
                    }
                }
            }
        });
    }
    let mut t = Things::default();
    let mut last: Option<wgpu::SubmissionIndex> = None;
    let mut afloat = 0u64;
    let (mut rounds, mut batch) = (Rounds::default(), None);
    let (mut head, mut body) = (vec![], vec![]);
    while from.words(2, &mut head) && from.words(head[1] as usize, &mut body) {
        let mut w = Words(&body, 0);
        match head[0] {
            WRITE => {
                let (id, mut at, size) = (w.u(), w.long(), w.long());
                let end = at + size;
                let Some((b, _)) = t.buffers.get(&id) else {
                    // Lo que venía detrás hay que leerlo igual
                    let mut sink = vec![0u8; PIECE as usize];
                    let mut left = size;
                    while left > 0 {
                        let k = left.min(PIECE);
                        if !unsafe { from.pull(sink.as_mut_ptr(), k as usize) } {
                            return;
                        }
                        left -= k;
                    }
                    missing("búfer", id);
                    continue;
                };
                while at < end {
                    let n = (end - at).min(PIECE);
                    let Some(mut view) = queue.write_buffer_with(b, at, wgpu::BufferSize::new(n).unwrap()) else {
                        tell(say::ERROR, 0, b"no cabe lo que se quiere escribir");
                        std::process::exit(4);
                    };
                    // De la tubería a la memoria de paso, sin escala
                    let to = view.slice(..).as_raw_element_ptr().as_ptr();
                    if !unsafe { from.pull(to, n as usize) } {
                        return;
                    }
                    drop(view);
                    at += n;
                    afloat += n;
                    if afloat >= AFLOAT {
                        let s = queue.submit([]);
                        let _ = device.poll(wgpu::PollType::Wait { submission_index: Some(s.clone()), timeout: None });
                        last = Some(s);
                        afloat = 0;
                    }
                }
            }
            SUBMIT => {
                if let Some(all) = record(&device, &mut t, &pipes, w) {
                    last = Some(queue.submit(all));
                    afloat = 0;
                }
            }
            READ => {
                let (id, b, from, size) = (w.u(), w.u(), w.long(), w.long());
                let Some((b, _)) = t.buffers.get(&b) else {
                    tell(say::FAILED, id, b"ese bufer ya no existe");
                    continue;
                };
                let (yes, ok) = mpsc::channel();
                b.slice(from..from + size).map_async(wgpu::MapMode::Read, move |r| {
                    let _ = yes.send(r.is_ok());
                });
                let _ = send.send((Await::Read { id, view: b.clone(), from, size, ok }, last.clone()));
            }
            IDLE => {
                let _ = send.send((Await::Idle { id: w.u() }, last.clone()));
            }
            PIPELINE => {
                let (id, reply, here) = (w.u(), w.u(), w.u() != 0);
                let (module, layout) = (w.u(), w.u());
                let entry = w.text();
                let consts: Vec<(String, f64)> = (0..w.u()).map(|_| (w.text(), f64::from_bits(w.long()))).collect();
                let (Some(module), layout) = (t.shaders.get(&module).cloned(), t.pipeline_layouts.get(&layout).cloned()) else {
                    tell(say::FAILED, reply, b"ese sombreador ya no existe");
                    continue;
                };
                let (device, pipes) = (device.clone(), pipes.clone());
                let make = move || {
                    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
                    let deep = device.push_error_scope(wgpu::ErrorFilter::Internal);
                    let consts: Vec<(&str, f64)> = consts.iter().map(|(k, v)| (k.as_str(), *v)).collect();
                    let p = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                        label: Some(&entry),
                        layout: layout.as_ref(),
                        module: &module,
                        entry_point: Some(&entry),
                        compilation_options: wgpu::PipelineCompilationOptions { constants: &consts, zero_initialize_workgroup_memory: false },
                        cache: None,
                    });
                    let bad = now(deep.pop()).or(now(scope.pop()));
                    match bad {
                        Some(e) => tell(say::FAILED, reply, e.to_string().as_bytes()),
                        None => {
                            pipes.lock().unwrap().insert(id, p);
                            tell(say::DONE, reply, &[]);
                        }
                    }
                };
                // Compilar tarda segundos: aparte, para no dejar de atender, salvo que se pida para ya
                if here {
                    make();
                } else {
                    std::thread::spawn(make);
                }
            }
            ROUNDS => {
                if let Some(b) = t.batch(&pipes, w) {
                    last = rounds.run(&device, &queue, &b).or(last);
                    afloat = 0;
                    batch = Some(b);
                }
            }
            ROUNDED => {
                let id = w.u();
                let how = rounds.report(&device, batch.as_ref());
                batch = None;
                tell(say::DATA, id, how.as_bytes());
            }
            REPORT => {
                let id = w.u();
                let r = device.generate_allocator_report();
                let (used, held) = r.map_or((0, 0), |r| (r.total_allocated_bytes, r.total_reserved_bytes));
                tell(say::DATA, id, format!("{{\"used\":{used},\"held\":{held},\"free\":{},{}}}", crate::card::free(&device).map_or("null".into(), |n| n.to_string()), crate::card::usage()).as_bytes());
            }
            what => t.make(&device, &pipes, what, w),
        }
    }
}

fn missing(what: &str, id: u32) {
    tell(say::ERROR, 0, format!("no existe el {what} {id}").as_bytes());
}

impl Things {
    /// Lee una tanda de las que dan vueltas (rounds.rs).
    fn batch(&self, pipes: &Pipes, mut w: Words) -> Option<Batch> {
        let pipes = pipes.lock().unwrap();
        let (order, scene, counts) = (w.u(), w.u(), w.u());
        let Some((counts, _)) = self.buffers.get(&counts) else {
            missing("búfer", counts);
            return None;
        };
        let (alive, left, turns) = (w.u() as usize, w.u() as usize, w.u() as usize);
        let (target, most, stuck, timed) = (f32::from_bits(w.u()), w.u() as usize, w.u(), w.u() != 0);
        let mut steps = || -> Option<Vec<Step>> {
            (0..w.u())
                .map(|_| {
                    let (tag, pipe, group) = (w.u(), w.u(), w.u());
                    let (Some(pipe), Some(group)) = (pipes.get(&pipe).cloned(), self.groups.get(&group).cloned()) else {
                        missing("programa o el grupo", pipe);
                        return None;
                    };
                    let size = if w.u() == 0 {
                        Size::Fixed(w.u(), w.u(), w.u())
                    } else {
                        let id = w.u();
                        let Some((b, _)) = self.buffers.get(&id) else {
                            missing("búfer", id);
                            return None;
                        };
                        Size::From(b.clone(), w.long())
                    };
                    Some(Step { tag, pipe, group, size })
                })
                .collect()
        };
        let (first, turn, last) = (steps()?, steps()?, steps()?);
        Some(Batch { order, scene, counts: counts.clone(), alive, left, turns, target, most, stuck, timed, first, turn, last })
    }
    fn make(&mut self, device: &wgpu::Device, pipes: &Pipes, what: u32, mut w: Words) {
        match what {
            BUFFER => {
                let (id, usage, size) = (w.u(), w.u(), w.long());
                // Se escribe siempre con órdenes de copia, también lo que en WebGPU nace abierto
                let usage = wgpu::BufferUsages::from_bits_truncate(usage) | wgpu::BufferUsages::COPY_DST;
                self.buffers.insert(id, (device.create_buffer(&wgpu::BufferDescriptor { label: None, size, usage, mapped_at_creation: false }), vec![]));
            }
            DROP => {
                while w.more() {
                    let (kind, id) = (w.u(), w.u());
                    match kind {
                        BUFFER => {
                            // Con él se van los grupos que lo usaban: si no, seguirían ocupando su memoria
                            if let Some((_, groups)) = self.buffers.remove(&id) {
                                for g in groups {
                                    self.groups.remove(&g);
                                }
                            }
                        }
                        SHADER => drop(self.shaders.remove(&id)),
                        LAYOUT => drop(self.layouts.remove(&id)),
                        PIPELINE_LAYOUT => drop(self.pipeline_layouts.remove(&id)),
                        PIPELINE => drop(pipes.lock().unwrap().remove(&id)),
                        GROUP => drop(self.groups.remove(&id)),
                        QUERIES => drop(self.queries.remove(&id)),
                        BLAS => drop(self.blas.remove(&id)),
                        TLAS => drop(self.tlas.remove(&id)),
                        _ => {}
                    }
                }
            }
            SHADER => {
                let (id, reply, checks) = (w.u(), w.u(), w.u());
                let code = w.text();
                let checks = if checks != 0 { wgpu::ShaderRuntimeChecks::checked() } else { wgpu::ShaderRuntimeChecks::unchecked() };
                let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
                let m = unsafe { device.create_shader_module_trusted(wgpu::ShaderModuleDescriptor { label: None, source: wgpu::ShaderSource::Wgsl(code.into()) }, checks) };
                let failed = now(scope.pop());
                let mut said = String::new();
                for m in now(m.get_compilation_info()).messages {
                    let kind = match m.message_type {
                        wgpu::CompilationMessageType::Error => 'E',
                        wgpu::CompilationMessageType::Warning => 'W',
                        wgpu::CompilationMessageType::Info => 'I',
                    };
                    let (line, col) = m.location.map_or((0, 0), |l| (l.line_number, l.line_position));
                    said += &format!("{kind}{line}:{col}:{}\0", m.message);
                }
                if let (Some(e), false) = (failed, said.contains('E')) {
                    said += &format!("E0:0:{e}\0");
                }
                self.shaders.insert(id, m);
                tell(say::DATA, reply, said.as_bytes());
            }
            LAYOUT => {
                let id = w.u();
                let mut entries = vec![];
                while w.more() {
                    let binding = w.u();
                    let ty = match w.u() {
                        0 => Ty::Buffer { ty: Bt::Uniform, has_dynamic_offset: false, min_binding_size: None },
                        1 => Ty::Buffer { ty: Bt::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None },
                        2 => Ty::Buffer { ty: Bt::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None },
                        _ => Ty::AccelerationStructure { vertex_return: false },
                    };
                    entries.push(wgpu::BindGroupLayoutEntry { binding, visibility: wgpu::ShaderStages::COMPUTE, ty, count: None });
                }
                self.layouts.insert(id, device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: None, entries: &entries }));
            }
            PIPELINE_GROUP => {
                let (id, of, index) = (w.u(), w.u(), w.u());
                let Some(p) = pipes.lock().unwrap().get(&of).cloned() else { return missing("programa", of) };
                self.layouts.insert(id, p.get_bind_group_layout(index));
            }
            PIPELINE_LAYOUT => {
                let id = w.u();
                let mut l = vec![];
                while w.more() {
                    l.push(self.layouts.get(&w.u()));
                }
                self.pipeline_layouts.insert(id, device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &l, immediate_size: 0 }));
            }
            GROUP => {
                let (id, layout) = (w.u(), w.u());
                let Some(layout) = self.layouts.get(&layout) else { return missing("reparto", layout) };
                let (mut entries, mut uses) = (vec![], vec![]);
                while w.more() {
                    let (binding, kind, of, offset, size) = (w.u(), w.u(), w.u(), w.long(), w.long());
                    if kind == 0 {
                        let Some((buffer, _)) = self.buffers.get(&of) else { return missing("búfer", of) };
                        entries.push(Entry { binding, resource: Res::Buffer(wgpu::BufferBinding { buffer, offset, size: wgpu::BufferSize::new(size) }) });
                        uses.push(of);
                    } else {
                        let Some(t) = self.tlas.get(&of) else { return missing("árbol", of) };
                        entries.push(Entry { binding, resource: t.as_binding() });
                    }
                }
                let g = device.create_bind_group(&wgpu::BindGroupDescriptor { label: None, layout, entries: &entries });
                drop(entries);
                self.groups.insert(id, g);
                for b in uses {
                    let list = &mut self.buffers.get_mut(&b).unwrap().1;
                    if list.len() > 64 {
                        list.retain(|g| self.groups.contains_key(g));
                    }
                    list.push(id);
                }
            }
            QUERIES => {
                let (id, count) = (w.u(), w.u());
                self.queries.insert(id, device.create_query_set(&wgpu::QuerySetDescriptor { label: None, ty: wgpu::QueryType::Timestamp, count }));
            }
            BLAS => {
                // Una malla para trazar: tandas de triángulos, cada una opaca o no, con sus esquinas seguidas o con índices
                let (id, placed, bends) = (w.u(), w.u() != 0, w.u() != 0);
                let mut sizes = vec![];
                while w.more() {
                    let (corners, indices, opaque) = (w.u(), w.u(), w.u());
                    sizes.push(wgpu::BlasTriangleGeometrySizeDescriptor {
                        vertex_format: wgpu::VertexFormat::Float32x3,
                        vertex_count: corners,
                        index_format: (indices > 0).then_some(wgpu::IndexFormat::Uint32),
                        index_count: (indices > 0).then_some(indices),
                        flags: if opaque != 0 { wgpu::AccelerationStructureGeometryFlags::OPAQUE } else { wgpu::AccelerationStructureGeometryFlags::NO_DUPLICATE_ANY_HIT_INVOCATION },
                    });
                }
                // También lo que se dobla: tarda un tercio más en hacerse, ocupa menos y se recorre bastante más deprisa
                let mut flags = wgpu::AccelerationStructureFlags::PREFER_FAST_TRACE;
                // Cada tanda, con la matriz que la pone en su sitio
                flags.set(wgpu::AccelerationStructureFlags::USE_TRANSFORM, placed);
                flags.set(wgpu::AccelerationStructureFlags::ALLOW_UPDATE, bends);
                let blas = device.create_blas(
                    &wgpu::CreateBlasDescriptor { label: None, flags, update_mode: wgpu::AccelerationStructureUpdateMode::Build },
                    wgpu::BlasGeometrySizeDescriptors::Triangles { descriptors: sizes.clone() },
                );
                self.blas.insert(id, Blas { blas, flags, sizes, placed });
            }
            TLAS => {
                let (id, max) = (w.u(), w.u());
                let t = device.create_tlas(&wgpu::CreateTlasDescriptor {
                    label: None,
                    max_instances: max,
                    flags: wgpu::AccelerationStructureFlags::PREFER_FAST_TRACE,
                    update_mode: wgpu::AccelerationStructureUpdateMode::Build,
                });
                self.tlas.insert(id, t);
            }
            PLACE => {
                // Las copias de un árbol a partir de una: qué malla, dónde (3 filas de 4), qué número lleva y para qué rayos cuenta
                let (id, first) = (w.u(), w.u() as usize);
                let Some(t) = self.tlas.get_mut(&id) else { return missing("árbol", id) };
                let mut i = first;
                while w.more() {
                    let (mesh, data, mask) = (w.u(), w.u(), w.u());
                    let at: [f32; 12] = std::array::from_fn(|_| f32::from_bits(w.u()));
                    let one = self.blas.get(&mesh).map(|b| wgpu::TlasInstance::new(&b.blas, at, data, mask as u8));
                    match t.get_mut_single(i) {
                        Some(s) => *s = one,
                        None => return missing("sitio para la copia", i as u32),
                    }
                    i += 1;
                }
            }
            _ => tell(say::ERROR, 0, format!("orden desconocida: {what}").as_bytes()),
        }
    }
}

/// Pone al día unas mallas que ya estaban hechas, con sus esquinas en otro sitio: cuesta mucho menos que rehacerlas, y si han cambiado poco se
/// recorren igual de bien. wgpu solo sabe rehacer, así que esto va directo a Vulkan, en una entrega suya. `list`: malla y, por tanda, sus esquinas (búfer,
/// la primera y el paso) y sus índices (búfer y el primero).
fn bend(device: &wgpu::Device, t: &mut Things, list: &[(u32, Vec<[u32; 5]>)]) -> Option<wgpu::CommandBuffer> {
    use wgpu::hal::{self, vulkan::Api as Vulkan, AccelerationStructureUses as Uses, CommandEncoder as _, Device as _};
    let mut meshes = vec![];
    for (id, _) in list {
        let Some(b) = t.blas.get(id) else {
            missing("malla", *id);
            return None;
        };
        meshes.push((b.blas.clone(), b.flags, b.sizes.clone()));
    }
    let mut buffers: HashMap<u32, wgpu::Buffer> = HashMap::new();
    for id in list.iter().flat_map(|(_, parts)| parts).flat_map(|p| [p[0], p[3]]) {
        let Some((b, _)) = t.buffers.get(&id) else {
            missing("búfer", id);
            return None;
        };
        buffers.insert(id, b.clone());
    }
    let held: HashMap<u32, _> = unsafe { buffers.iter().map(|(id, b)| Some((*id, b.as_hal::<Vulkan>()?))).collect::<Option<_>>()? };
    let entries: Vec<_> = list
        .iter()
        .zip(&meshes)
        .map(|((_, parts), (_, _, sizes))| {
            hal::AccelerationStructureEntries::Triangles(
                parts
                    .iter()
                    .zip(sizes)
                    .map(|(&[v, first, stride, index, from], size)| hal::AccelerationStructureTriangles {
                        vertex_buffer: Some(&*held[&v]),
                        vertex_format: size.vertex_format,
                        first_vertex: first,
                        vertex_count: size.vertex_count,
                        vertex_stride: stride as u64,
                        indices: size.index_count.map(|count| hal::AccelerationStructureTriangleIndices { format: wgpu::IndexFormat::Uint32, buffer: Some(&*held[&index]), offset: from * 4, count }),
                        transform: None,
                        flags: size.flags,
                    })
                    .collect(),
            )
        })
        .collect();
    // Van de una en una, todas en el mismo sitio de trabajo: con un personaje, a cada una le hacen falta cien megas
    let mut room = 16;
    {
        let raw = unsafe { device.as_hal::<Vulkan>() }?;
        for (entries, (_, flags, _)) in entries.iter().zip(&meshes) {
            let sizes = unsafe { raw.get_acceleration_structure_build_sizes(&hal::GetAccelerationStructureBuildSizesDescriptor { entries, flags: *flags }) };
            room = room.max(sizes.update_scratch_size);
        }
    }
    if t.bench.as_ref().is_none_or(|b| b.size() < room) {
        let usage = wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::BLAS_INPUT;
        t.bench = Some(device.create_buffer(&wgpu::BufferDescriptor { label: None, size: room, usage, mapped_at_creation: false }));
    }
    let bench = unsafe { t.bench.as_ref()?.as_hal::<Vulkan>() }?;
    let flags: Vec<_> = meshes.iter().map(|m| m.1).collect();
    let raw: Vec<_> = unsafe { meshes.iter_mut().map(|m| m.0.as_hal::<Vulkan>()).collect::<Option<_>>()? };
    let mut e = device.create_command_encoder(&Default::default());
    unsafe {
        e.as_hal_mut::<Vulkan, _, _>(|e| {
            let e = e?;
            let ready = held.values().map(|b| hal::BufferBarrier {
                buffer: &**b,
                usage: hal::StateTransition { from: wgpu::BufferUses::STORAGE_READ_WRITE, to: wgpu::BufferUses::BOTTOM_LEVEL_ACCELERATION_STRUCTURE_INPUT },
            });
            e.transition_buffers(ready);
            for i in 0..entries.len() {
                e.place_acceleration_structure_barrier(hal::AccelerationStructureBarrier { usage: hal::StateTransition { from: Uses::SHADER_INPUT | Uses::BUILD_OUTPUT, to: Uses::BUILD_INPUT | Uses::BUILD_OUTPUT } });
                let one = hal::BuildAccelerationStructureDescriptor {
                    entries: &entries[i],
                    mode: hal::AccelerationStructureBuildMode::Update,
                    flags: flags[i],
                    source_acceleration_structure: Some(&*raw[i]),
                    destination_acceleration_structure: &*raw[i],
                    scratch_buffer: &*bench,
                    scratch_buffer_offset: 0,
                };
                e.build_acceleration_structures(1, [one]);
            }
            e.place_acceleration_structure_barrier(hal::AccelerationStructureBarrier { usage: hal::StateTransition { from: Uses::BUILD_OUTPUT, to: Uses::BUILD_INPUT | Uses::SHADER_INPUT } });
            Some(())
        })?;
    }
    drop((raw, held, bench));
    Some(e.finish())
}

/// Lo que se le entrega a la tarjeta de una vez: casi siempre, una sola lista.
fn record(device: &wgpu::Device, t: &mut Things, pipes: &Pipes, mut w: Words) -> Option<Vec<wgpu::CommandBuffer>> {
    let mut e = device.create_command_encoder(&Default::default());
    let mut done = vec![];
    let pipes = pipes.lock().unwrap();
    macro_rules! get {
        ($from:expr, $what:literal) => {{
            let id = w.u();
            match $from.get(&id) {
                Some(x) => x,
                None => {
                    missing($what, id);
                    return None;
                }
            }
        }};
    }
    while w.more() {
        match w.u() {
            1 => {
                let (q, a, b) = (w.u(), w.u(), w.u());
                let marks = t.queries.get(&q).map(|query_set| wgpu::ComputePassTimestampWrites {
                    query_set,
                    beginning_of_pass_write_index: (a != u32::MAX).then_some(a),
                    end_of_pass_write_index: (b != u32::MAX).then_some(b),
                });
                let mut p = e.begin_compute_pass(&wgpu::ComputePassDescriptor { label: None, timestamp_writes: marks });
                loop {
                    match w.u() {
                        2 => p.set_pipeline(get!(pipes, "programa")),
                        3 => {
                            let i = w.u();
                            p.set_bind_group(i, get!(t.groups, "grupo"), &[]);
                        }
                        4 => p.dispatch_workgroups(w.u(), w.u(), w.u()),
                        5 => {
                            let (b, _) = get!(t.buffers, "búfer");
                            p.dispatch_workgroups_indirect(b, w.long());
                        }
                        12 => {
                            let q = get!(t.queries, "juego de marcas");
                            p.write_timestamp(q, w.u());
                        }
                        _ => break,
                    }
                }
            }
            7 => {
                let (a, _) = get!(t.buffers, "búfer");
                let from = w.long();
                let (b, _) = get!(t.buffers, "búfer");
                let (to, n) = (w.long(), w.long());
                e.copy_buffer_to_buffer(a, from, b, to, n);
            }
            8 => {
                let (b, _) = get!(t.buffers, "búfer");
                let (from, n) = (w.long(), w.long());
                e.clear_buffer(b, from, (n != u64::MAX).then_some(n));
            }
            9 => {
                let q = get!(t.queries, "juego de marcas");
                let (first, count) = (w.u(), w.u());
                let (b, _) = get!(t.buffers, "búfer");
                e.resolve_query_set(q, first..first + count, b, w.long());
            }
            10 => {
                let mut entries = vec![];
                for _ in 0..w.u() {
                    let b = get!(t.blas, "malla");
                    let mut parts = vec![];
                    let places = if b.placed { Some(&get!(t.buffers, "búfer").0) } else { None };
                    for (i, size) in b.sizes.iter().enumerate() {
                        let (v, _) = get!(t.buffers, "búfer");
                        let (first, stride) = (w.u(), w.u());
                        let index = w.u();
                        let from = w.u();
                        let index = if index == 0 { None } else { Some(&t.buffers.get(&index)?.0) };
                        parts.push(wgpu::BlasTriangleGeometry {
                            size,
                            vertex_buffer: v,
                            first_vertex: first,
                            vertex_stride: stride as u64,
                            index_buffer: index,
                            first_index: index.map(|_| from),
                            transform_buffer: places,
                            transform_buffer_offset: places.map(|_| i as u64 * 48),
                        });
                    }
                    entries.push(wgpu::BlasBuildEntry { blas: &b.blas, geometry: wgpu::BlasGeometries::TriangleGeometries(parts) });
                }
                let mut trees = vec![];
                for _ in 0..w.u() {
                    trees.push(get!(t.tlas, "árbol"));
                }
                e.build_acceleration_structures(entries.iter(), trees);
            }
            11 => {
                let q = get!(t.queries, "juego de marcas");
                e.write_timestamp(q, w.u());
            }
            13 => {
                let list: Vec<(u32, Vec<[u32; 5]>)> = (0..w.u()).map(|_| (w.u(), (0..w.u()).map(|_| std::array::from_fn(|_| w.u())).collect())).collect();
                let bent = bend(device, t, &list)?;
                done.push(std::mem::replace(&mut e, device.create_command_encoder(&Default::default())).finish());
                done.push(bent);
            }
            other => {
                tell(say::ERROR, 0, format!("paso desconocido: {other}").as_bytes());
                return None;
            }
        }
    }
    done.push(e.finish());
    Some(done)
}
