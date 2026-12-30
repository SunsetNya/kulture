// Los pases de una imagen (passes.ts), para la ayuda.

/** Lo que se puede pedir, y lo que es cada cosa. */
export const PASSES = {
  diffuse: "la luz que devuelve mate cada superficie: directa, indirecta y su color",
  glossy: "la que refleja: directa, indirecta y su color",
  transmission: "la que se ve a través del vidrio y los líquidos: directa, indirecta y su color",
  volume: "la del aire, el humo y el fuego: directa e indirecta",
  emission: "lo que brilla visto de frente",
  environment: "el fondo",
  shadow: "qué parte de la luz directa llega: 1 sin sombra, 0 tapado",
  catcher: "por cuánto multiplican el fondo las sombras que recoge el suelo invisible",
  ao: "cuánto se abre cada punto a lo de alrededor (oclusión)",
  depth: "distancia a la cámara, en metros, a lo largo de su eje",
  mist: "lo lejos que está cada cosa, de 0 (cerca) a 1 (lejos y el fondo), con los cantos suaves: para poner niebla o apagar el fondo después",
  normal: "hacia dónde mira la superficie, con su relieve, en el mundo",
  position: "el punto del mundo que se ve",
  uv: "las coordenadas de la imagen que lleva pegada",
  vector: "cuánto se ha movido desde el fotograma anterior y hasta el siguiente, en píxeles",
  objects: "un recorte por objeto, con bordes finos (Cryptomatte)",
  materials: "un recorte por material, con bordes finos (Cryptomatte)",
  guides: "las guías con las que otro programa quita el ruido: color, normal y distancia, medias de cada punto (Denoising Data de Blender). Con denoise: false, la imagen sale con el suyo",
} as const
