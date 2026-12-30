# Lo que Kulture usa de otros

Kulture es de licencia MIT ([LICENSE](LICENSE)). Lleva dentro, o usa, cosas de otros, cada una con la suya:

| Qué | Para qué | Licencia |
|---|---|---|
| [three.js](https://threejs.org) | Dibujar el visor | MIT (`node_modules/three/LICENSE`) |
| [Manifold](https://github.com/elalish/manifold) | Unir, restar y cortar piezas | Apache 2.0 (`node_modules/manifold-3d/LICENSE`) |
| [webgpu (Dawn)](https://github.com/dawn-gpu/node-webgpu) | La tarjeta gráfica, si la otra vía no va | MIT y BSD (`node_modules/webgpu/`) |
| [wgpu](https://wgpu.rs) y otras de Rust | `kulture-gpu.exe`, el trazado en la tarjeta | [native/LICENCIAS.txt](native/LICENCIAS.txt) |
| Pesos de [Intel Open Image Denoise](https://www.openimagedenoise.org) | Quitar el ruido de los renders | Apache 2.0 (`src/gpu/weights/LICENSE.txt`) |
| Letra [Figtree](https://github.com/erikdkennedy/figtree) | El visor | OFL 1.1 (`viewer/fonts/OFL-figtree.txt`) |
| Letra Aileron | Los rótulos de las vistas | CC0 |
| [Node.js](https://nodejs.org) | Ejecutarlo; viene con el instalador de Windows | MIT (`runtime/LICENSE.txt`) |

Las fotos, los cielos y los modelos que un agente pide a la biblioteca son de [Poly Haven](https://polyhaven.com), CC0, y se
bajan en ese momento: no vienen con Kulture.
