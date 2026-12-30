// Donde nace cada hilo del motor (threads.ts, `born`): antes de cargar su programa y mientras lo carga.
//
// Un fallo de Node 24: si una recogida de basura da por muerto uno de sus envoltorios de C++ y el hilo se desmonta antes de que lo destruya, Node suelta el
// sitio donde ese envoltorio apunta que se va, y V8 lo destruye después: escribe en memoria soltada. Casi nunca se nota; una de cada dos mil veces el programa
// entero se cae (0xC0000005), y si no, puede estropear lo de otro. Cada hilo trae uno de esos envoltorios, del arranque. Aquí se destruye a tiempo: una recogida
// a la fuerza no deja nada pendiente. Nadie más los hace mientras no se use `node:vm` en un hilo.

import { workerData } from "node:worker_threads"

const collect = (globalThis as { gc?: () => void }).gc
collect?.()
// Y al irse por su pie, por si alguien ha hecho alguno
process.on("exit", () => collect?.())
// Sin `await` en la raíz: con él, este también sería de los que no se pueden cortar a medias
void import((workerData as { program: string }).program)
