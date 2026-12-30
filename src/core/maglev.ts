// Un fallo de V8 (13.6, el de Node 24): el compilador rápido, Maglev, quita de en medio los objetos que cree que nadie más ve, y a veces deja a dos hechos por
// la misma línea con la caja de un número con decimales en común. Lo que se escribe en el segundo cambia el primero, sin avisar: una lámina de agua salía con el
// líquido de la siguiente, y un dedo, con la medida de otro. Pasa muy de vez en cuando, cuando pilla la función a medio correr, y puede pasar en cualquier sitio:
// por eso no se rodea allí donde se vio, sino que se apaga esa parte. No se nota en lo que tarda (12 de 60 veces; sin ella, 0 de 60).
//
// Va lo primero de todo: vale para el programa entero, también para sus hilos, y solo para lo que se compile después.

import { setFlagsFromString } from "node:v8"

setFlagsFromString("--no-maglev-escape-analysis")
