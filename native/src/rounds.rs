//! Dar vueltas a unas tareas hasta que no quede trabajo, sin pasar por Node: el trazador por oleadas (src/gpu/waves.ts) encarga la tanda entera y sigue con
//! lo suyo. Cada entrega lleva las tareas que quepan en unos milisegundos, según lo que tardó cada una la última vez, para no tener parados a los programas
//! del usuario; y trae de vuelta cuánto falta.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::Instant;

/// Qué encargo ya no quiere nadie (los demás siguen). Lo pone Node por la entrada normal, que se atiende aunque aquí se esté en plena tanda.
pub static UNWANTED: AtomicU32 = AtomicU32::new(0);

/// Entregas en vuelo.
const FLYING: usize = 3;

pub enum Size {
    Fixed(u32, u32, u32),
    From(wgpu::Buffer, u64),
}
/// Una tarea: con qué número la conoce Node, su programa, sus búferes y cuánto mide.
pub struct Step {
    pub tag: u32,
    pub pipe: wgpu::ComputePipeline,
    pub group: wgpu::BindGroup,
    pub size: Size,
}
/// Una tanda. Las vueltas son todas iguales: cuando ya no queda nada, no hacen nada.
pub struct Batch {
    /// De qué encargo es, y de qué escena: con otra, lo que tardaba cada tarea ya no vale.
    pub order: u32,
    pub scene: u32,
    /// Dónde van las cuentas, y en qué puesto está cuántos caminos siguen, cuántas muestras faltan por empezar y cuántas vueltas se han dado.
    pub counts: wgpu::Buffer,
    pub alive: usize,
    pub left: usize,
    pub turns: usize,
    /// Milisegundos por entrega, tareas como mucho en una, y entregas sin que nada se mueva para darlo por atascado.
    pub target: f32,
    pub most: usize,
    pub stuck: u32,
    pub timed: bool,
    pub first: Vec<Step>,
    pub turn: Vec<Step>,
    pub last: Vec<Step>,
}
struct Slot {
    marks: Option<(wgpu::QuerySet, wgpu::Buffer)>,
    back: wgpu::Buffer,
}
struct Flight {
    tags: Vec<u32>,
    slot: usize,
    batch: u64,
    at: wgpu::SubmissionIndex,
    ok: mpsc::Receiver<bool>,
    sent: Instant,
}
#[derive(Default)]
pub struct Rounds {
    slots: Vec<Slot>,
    /// Lo que cabe en los de ahora: bytes de cuentas y tareas.
    room: (u64, usize, bool),
    flying: VecDeque<Flight>,
    cost: HashMap<u32, f32>,
    scene: u32,
    batch: u64,
    done: u64,
    idle: u32,
    // Para contárselo a Node
    spent: BTreeMap<u32, f64>,
    turned: u32,
    orders: u32,
    /// Muestras que se quedaron sin empezar, si se atascó.
    missing: u32,
    cut: bool,
}
impl Rounds {
    /// Da vueltas a una tanda. Al volver está todo encargado, no todo hecho: la siguiente puede ir detrás.
    pub fn run(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, b: &Batch) -> Option<wgpu::SubmissionIndex> {
        let unwanted = || b.order == UNWANTED.load(Ordering::Relaxed);
        if self.missing > 0 || self.cut || unwanted() {
            self.cut |= self.missing == 0;
            return None;
        }
        if self.scene != b.scene {
            self.scene = b.scene;
            self.cost.clear();
        }
        self.fit(device, b);
        self.batch += 1;
        self.idle = 0;
        let mut next = 0;
        let mut last = None;
        while self.done < self.batch {
            if unwanted() || self.missing > 0 {
                self.drain(device, b);
                self.cut |= self.missing == 0;
                return last;
            }
            if self.flying.len() >= FLYING {
                self.land(device, b);
                continue;
            }
            // Lo que quepa: primero lo del principio, y luego vueltas
            let (mut list, mut guess) = (vec![], 0.0);
            while list.len() < b.most {
                let s = if next < b.first.len() { &b.first[next] } else { &b.turn[(next - b.first.len()) % b.turn.len()] };
                let ms = self.cost.get(&s.tag).copied().unwrap_or(2.0);
                if !list.is_empty() && guess + ms > b.target {
                    break;
                }
                guess += ms;
                list.push(s);
                next += 1;
            }
            last = Some(self.send(device, queue, b, &list));
        }
        // Sin esperar a que vuelva: la tanda siguiente se encarga ya, y la tarjeta la encuentra al acabar esta
        while self.flying.len() >= FLYING {
            self.land(device, b);
        }
        Some(self.send(device, queue, b, &b.last.iter().collect::<Vec<_>>()))
    }
    fn fit(&mut self, device: &wgpu::Device, b: &Batch) {
        let want = (b.counts.size(), b.most.max(b.last.len()), b.timed);
        if self.room.0 >= want.0 && self.room.1 >= want.1 && self.room.2 == want.2 {
            return;
        }
        self.drain(device, b);
        self.room = want;
        let bytes = (want.1 as u64 + 1) * 8;
        let make = |size, usage| device.create_buffer(&wgpu::BufferDescriptor { label: None, size, usage, mapped_at_creation: false });
        self.slots = (0..FLYING)
            .map(|_| Slot {
                marks: want.2.then(|| {
                    let set = device.create_query_set(&wgpu::QuerySetDescriptor { label: None, ty: wgpu::QueryType::Timestamp, count: want.1 as u32 + 1 });
                    (set, make(bytes, wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC))
                }),
                back: make(bytes + want.0, wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ),
            })
            .collect();
    }
    fn send(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, b: &Batch, list: &[&Step]) -> wgpu::SubmissionIndex {
        let slot = self.orders as usize % FLYING;
        self.orders += 1;
        let Slot { marks, back } = &self.slots[slot];
        let mut e = device.create_command_encoder(&Default::default());
        {
            let mut p = e.begin_compute_pass(&Default::default());
            if let Some((set, _)) = marks {
                p.write_timestamp(set, 0);
            }
            for (i, s) in list.iter().enumerate() {
                p.set_pipeline(&s.pipe);
                p.set_bind_group(0, &s.group, &[]);
                match &s.size {
                    Size::Fixed(x, y, z) => p.dispatch_workgroups(*x, *y, *z),
                    Size::From(b, at) => p.dispatch_workgroups_indirect(b, *at),
                }
                if let Some((set, _)) = marks {
                    p.write_timestamp(set, i as u32 + 1);
                }
            }
        }
        let n = list.len() as u32 + 1;
        if let Some((set, from)) = marks {
            e.resolve_query_set(set, 0..n, from, 0);
            e.copy_buffer_to_buffer(from, 0, back, self.room.0, n as u64 * 8);
        }
        e.copy_buffer_to_buffer(&b.counts, 0, back, 0, b.counts.size());
        let at = queue.submit([e.finish()]);
        let (yes, ok) = mpsc::channel();
        back.slice(..).map_async(wgpu::MapMode::Read, move |r| {
            let _ = yes.send(r.is_ok());
        });
        self.flying.push_back(Flight { tags: list.iter().map(|s| s.tag).collect(), slot, batch: self.batch, at: at.clone(), ok, sent: Instant::now() });
        at
    }
    /// Espera a la entrega más antigua, aprende de lo que ha tardado y mira si su tanda ha acabado.
    fn land(&mut self, device: &wgpu::Device, b: &Batch) {
        let Some(f) = self.flying.pop_front() else { return };
        let _ = device.poll(wgpu::PollType::Wait { submission_index: Some(f.at), timeout: None });
        let back = &self.slots[f.slot].back;
        if !f.ok.recv().unwrap_or(false) {
            // No llegó a salir, y ya se ha dicho por qué: no hay cuentas que mirar
            self.missing = self.missing.max(1);
            return;
        }
        let n = f.tags.len();
        let (counts, times): (Vec<u32>, Vec<u64>) = {
            let Ok(m) = back.slice(..).get_mapped_range() else {
                self.missing = self.missing.max(1);
                return;
            };
            let from = self.room.0 as usize;
            (
                m[..b.counts.size() as usize].chunks_exact(4).map(|x| u32::from_le_bytes(x.try_into().unwrap())).collect(),
                m[from..from + (n + 1) * 8].chunks_exact(8).map(|x| u64::from_le_bytes(x.try_into().unwrap())).collect(),
            )
        };
        back.unmap();
        // Sin marcas, a partes iguales lo que haya tardado en volver: solo hace falta para no encargar demasiado de una vez
        let even = f.sent.elapsed().as_secs_f64() * 1e3 / n as f64 / FLYING as f64;
        let mut sum: BTreeMap<u32, (f64, u32)> = BTreeMap::new();
        for (i, tag) in f.tags.iter().enumerate() {
            let ms = if b.timed { times[i + 1].saturating_sub(times[i]) as f64 / 1e6 } else { even };
            let s = sum.entry(*tag).or_default();
            *s = (s.0 + ms, s.1 + 1);
            *self.spent.entry(*tag).or_default() += ms;
        }
        for (tag, (ms, n)) in sum {
            self.cost.insert(tag, (ms / n as f64) as f32);
        }
        if f.batch <= self.done {
            return;
        }
        if counts[b.alive] == 0 && counts[b.left] == 0 {
            self.done = f.batch;
            self.turned += counts[b.turns];
        }
        // Quedan muestras por empezar y nadie las empieza: antes decirlo que esperar para siempre
        self.idle = if counts[b.alive] == 0 && counts[b.left] > 0 { self.idle + 1 } else { 0 };
        if self.idle > b.stuck {
            self.missing = counts[b.left];
        }
    }
    fn drain(&mut self, device: &wgpu::Device, b: &Batch) {
        while !self.flying.is_empty() {
            self.land(device, b);
        }
        self.done = self.batch;
    }
    /// Espera a que esté todo hecho y dice cómo ha ido desde la última vez, en JSON.
    pub fn report(&mut self, device: &wgpu::Device, b: Option<&Batch>) -> String {
        if let Some(b) = b {
            self.drain(device, b);
        }
        let ms: Vec<String> = self.spent.iter().map(|(k, v)| format!("\"{k}\":{v:.4}")).collect();
        let s = format!("{{\"ms\":{{{}}},\"turns\":{},\"orders\":{},\"missing\":{},\"cut\":{}}}", ms.join(","), self.turned, self.orders, self.missing, self.cut);
        self.spent.clear();
        (self.turned, self.missing, self.cut) = (0, 0, false);
        s
    }
}
