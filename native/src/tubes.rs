//! Las tuberías con Node. Son dos con nombre, una para cada sentido, y Node las abre como si fueran archivos: así escribe y lee de una vez, sin
//! pasar por su cola de tareas, y lo que manda sale directo de su memoria a la de la tarjeta. Por la salida normal van solo avisos cortos.

use std::io::Write;
use std::sync::Mutex;

type Handle = *mut core::ffi::c_void;
#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(name: *const u16, open: u32, mode: u32, instances: u32, out: u32, inn: u32, wait: u32, security: *const core::ffi::c_void) -> Handle;
    fn ConnectNamedPipe(pipe: Handle, overlapped: *mut core::ffi::c_void) -> i32;
    fn ReadFile(file: Handle, to: *mut u8, n: u32, read: *mut u32, overlapped: *mut core::ffi::c_void) -> i32;
    fn WriteFile(file: Handle, from: *const u8, n: u32, written: *mut u32, overlapped: *mut core::ffi::c_void) -> i32;
}
const DUPLEX: u32 = 3;
const FIRST_INSTANCE: u32 = 0x0008_0000;
const REJECT_REMOTE: u32 = 8;
/// Lo que cabe en la tubería sin que nadie lea.
const ROOM: u32 = 1 << 20;
/// Lo que se lee o se escribe de una vez.
const BITE: usize = 4 << 20;

pub struct Tube(Handle);
unsafe impl Send for Tube {}

impl Tube {
    pub fn create(name: &str) -> Tube {
        let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
        let h = unsafe { CreateNamedPipeW(wide.as_ptr(), DUPLEX | FIRST_INSTANCE, REJECT_REMOTE, 1, ROOM, ROOM, 0, std::ptr::null()) };
        if h as isize == -1 {
            panic!("no se pudo crear la tubería: {}", std::io::Error::last_os_error());
        }
        Tube(h)
    }
    /// Espera a que Node la abra. Si ya la abrió, contesta que no con el mismo resultado.
    pub fn accept(&self) {
        unsafe { ConnectNamedPipe(self.0, std::ptr::null_mut()) };
    }
    /// Lee algo, lo que haya, hasta `n` bytes. Cero: Node la ha cerrado.
    unsafe fn some(&self, to: *mut u8, n: usize) -> usize {
        let mut got = 0u32;
        let ok = ReadFile(self.0, to, n.min(BITE) as u32, &mut got, std::ptr::null_mut());
        if ok == 0 { 0 } else { got as usize }
    }
    pub fn write_all(&self, mut from: &[u8]) -> bool {
        while !from.is_empty() {
            let mut sent = 0u32;
            if unsafe { WriteFile(self.0, from.as_ptr(), from.len().min(BITE) as u32, &mut sent, std::ptr::null_mut()) } == 0 {
                return false;
            }
            from = &from[sent as usize..];
        }
        true
    }
}

/// Lee las órdenes. Lo grande no pasa por aquí: va directo a donde le digan.
pub struct Reader {
    tube: Tube,
    room: Vec<u8>,
    at: usize,
    end: usize,
}
impl Reader {
    pub fn new(tube: Tube) -> Reader {
        Reader { tube, room: vec![0; 256 << 10], at: 0, end: 0 }
    }
    /// Lee `n` bytes en `to`. false: Node ha cerrado.
    pub unsafe fn pull(&mut self, mut to: *mut u8, mut n: usize) -> bool {
        while n > 0 {
            if self.at == self.end {
                if n >= self.room.len() {
                    let k = self.tube.some(to, n);
                    if k == 0 {
                        return false;
                    }
                    to = to.add(k);
                    n -= k;
                    continue;
                }
                self.at = 0;
                self.end = self.tube.some(self.room.as_mut_ptr(), self.room.len());
                if self.end == 0 {
                    return false;
                }
            }
            let k = n.min(self.end - self.at);
            std::ptr::copy_nonoverlapping(self.room.as_ptr().add(self.at), to, k);
            self.at += k;
            to = to.add(k);
            n -= k;
        }
        true
    }
    pub fn words(&mut self, n: usize, out: &mut Vec<u32>) -> bool {
        out.resize(n, 0);
        unsafe { self.pull(out.as_mut_ptr() as *mut u8, n * 4) }
    }
}

/// Los avisos a Node, por la salida normal: qué es, de qué petición y, detrás, lo que lleve.
pub mod say {
    pub const HELLO: u32 = 1;
    pub const DONE: u32 = 2;
    pub const FAILED: u32 = 3;
    /// Lo pedido va detrás, porque es corto.
    pub const DATA: u32 = 4;
    /// Lo pedido espera en la tubería: detrás va cuánto es.
    pub const WAITING: u32 = 5;
    /// Un error que no es de ninguna petición.
    pub const ERROR: u32 = 6;
    pub const LOST: u32 = 7;
}
static OUT: Mutex<()> = Mutex::new(());
pub fn tell(what: u32, id: u32, body: &[u8]) {
    let mut all = Vec::with_capacity(12 + body.len());
    for v in [what, id, body.len() as u32] {
        all.extend_from_slice(&v.to_le_bytes());
    }
    all.extend_from_slice(body);
    let _one = OUT.lock();
    let mut out = std::io::stdout().lock();
    if out.write_all(&all).and_then(|_| out.flush()).is_err() {
        std::process::exit(0);
    }
}
