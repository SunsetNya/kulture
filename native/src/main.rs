//! La tarjeta gráfica de Kulture, en un proceso aparte. Node (src/gpu/remote.ts) le manda órdenes con la forma de WebGPU por una tubería, y aquí se
//! hacen con wgpu sobre Vulkan, que además sabe trazar rayos con las unidades que la tarjeta trae para eso. Si algo la tumba, cae este proceso y no
//! Kulture. Va por debajo de los programas del usuario y, mientras espera, duerme.
//!
//! kulture-gpu <tubería de ida> <tubería de vuelta> [turno en la tarjeta] [turno de la cola]

mod card;
mod orders;
mod rounds;
mod tubes;

use std::io::Read;
use tubes::{say, tell, Reader, Tube};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("Lo lanza Kulture: no se usa a mano.");
        std::process::exit(2);
    }
    let (inn, out) = (Tube::create(&args[1]), Tube::create(&args[2]));
    let num = |i: usize, or: u32| args.get(i).and_then(|a| a.parse().ok()).unwrap_or(or);
    // Por la entrada normal llega el encargo que ya no quiere nadie. Si Node se va sin despedirse, se le cierra: no hay nada más que hacer aquí
    std::thread::spawn(|| {
        let mut n = [0u8; 4];
        while std::io::stdin().lock().read_exact(&mut n).is_ok() {
            rounds::UNWANTED.store(u32::from_le_bytes(n), std::sync::atomic::Ordering::Relaxed);
        }
        std::process::exit(0);
    });
    let card = match card::open(num(3, 1), num(4, 1)) {
        Ok(c) => c,
        Err(why) => {
            tell(say::LOST, 0, why.as_bytes());
            std::process::exit(1);
        }
    };
    tell(say::HELLO, 0, card.about.as_bytes());
    inn.accept();
    out.accept();
    orders::serve(card, Reader::new(inn), out);
    // Sin deshacer nada con cuidado: el sistema recoge la memoria antes que wgpu
    std::process::exit(0);
}
