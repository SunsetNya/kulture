<div align="center">

<img src="docs/img/logo.svg" width="120" alt="Icono de Kulture: una K morada">

# Kulture

**Modelado 3D hecho para IAs.**<br>
Se lo pides a Claude, Codex o Cursor. La IA modela, anima y renderiza, y tú lo ves en directo.

[![Estado: experimental](https://img.shields.io/badge/estado-experimental-ff9f43)](#-experimental)
[![Versión](https://img.shields.io/github/v/release/SunsetNya/kulture?label=versi%C3%B3n&color=a88beb)](https://github.com/SunsetNya/kulture/releases/latest)
[![Descargas](https://img.shields.io/github/downloads/SunsetNya/kulture/total?label=descargas&color=7ee2a8)](https://github.com/SunsetNya/kulture/releases)
![Windows 10 y 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4)
![Node 24 y TypeScript](https://img.shields.io/badge/Node%2024-TypeScript-3178c6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-listo-8f6ff0)
[![Licencia MIT](https://img.shields.io/badge/licencia-MIT-f3be62)](LICENSE)
[![Apóyalo en Ko-fi](https://img.shields.io/badge/Ko--fi-ap%C3%B3yalo-ff5e5b?logo=kofi&logoColor=white)](https://ko-fi.com/sunsetnya)

[**⬇️ Descargar**](https://github.com/SunsetNya/kulture/releases/latest) · [📲 Instalar](#-instalar) · [🛠️ Cómo funciona](#️-cómo-funciona) · [🤖 Guía para agentes](AGENTS.md) · [🌐 English](README.md)

</div>

![Un bodegón modelado y renderizado en Kulture por una IA](docs/img/still-life.webp)

> [!WARNING]
> **Kulture está en fase experimental.** Funciona y se usa a diario, pero es joven: algo puede fallar, cambiar o verse mal de una versión a otra. Guarda a menudo y [cuéntanos](https://github.com/SunsetNya/kulture/issues/new/choose) lo que se rompa.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/img/ice-cream.webp" alt="Una mano con un cucurucho de helado"><br><sub><b>Piel y comida</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/dining-room.webp" alt="Un comedor amueblado"><br><sub><b>Interiores</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/bearing.webp" alt="Un soporte de rodamiento con la pintura gastada"><br><sub><b>Piezas mecánicas</b></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img src="docs/img/fire.webp" alt="Una hoguera al anochecer"><br><sub><b>Fuego y humo</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/fog.webp" alt="Un cementerio con niebla baja"><br><sub><b>Niebla y partículas</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/glass.webp" alt="Un vaso de agua y una bola de cristal"><br><sub><b>Vidrio y líquidos</b></sub></td>
  </tr>
</table>

<div align="center"><sub>Todo esto lo ha hecho una IA en Kulture. Algunos materiales de foto y plantas son de Poly Haven (CC0).</sub></div>

### 🧍 Emma, un personaje en marcha

![Emma, un personaje realista visto de frente, de lado y de espaldas, con la cara, las manos y la chaqueta de cerca](docs/img/emma.webp)

<div align="center"><sub>La ha modelado una IA desde cero, de la piel a las cremalleras. Está hecha con la versión en desarrollo: el pelo y la piel nuevos llegan en una versión posterior.</sub></div>

## 🎯 Para qué sirve

Los programas de 3D están pensados para manos y ratón, así que una IA que los usa acaba peleándose con menús y adivinando. Kulture va al revés: cada operación son datos, los errores dicen qué falló y cómo arreglarlo, y la IA puede medir la escena, mirarla y compararla con una foto antes de darla por buena.

![El visor de Kulture, con la escena, sus piezas y lo que hace la IA](docs/img/viewer.webp)

## ✨ Qué hace

| Función | Qué te da |
|---|---|
| 🤖 **Tu IA lo encuentra por su nombre** | Di «hazlo en Kulture». El instalador se lo presenta a tus programas de IA: ni puertos, ni direcciones, ni tenerlo abierto |
| 🧱 **Modelado** | 193 operaciones: sólidos, biseles, booleanas, arcilla, escultura, curvas, modificadores vivos y componentes con parámetros |
| 📐 **Copia de una foto midiendo** | Averigua desde dónde se hizo y le dice a la IA, en centímetros, qué falta y qué mover |
| 🧍 **Personajes** | Esqueletos, pesos, caras, manos, ropa y pelo. Andan, suben escaleras, cogen cosas y hablan |
| 🌊 **Física** | Cosas que caen, se rompen, cuelgan o se vierten, y telas, líquidos, humo, fuego y partículas |
| 💡 **Imagen final** | Un trazador de caminos en tu tarjeta gráfica, con materiales por capas y limpieza de ruido con IA |
| 🎬 **Vídeo con sonido** | Pide un clip o una vuelta alrededor y sale un MP4, con efectos y voces casadas con los labios |
| 🎮 **Listo para tu motor** | Exporta GLB, FBX, USDZ, OBJ, STL, 3MF y PLY para Blender, Unity, Unreal y Roblox |
| 👥 **Varias IAs a la vez** | Cada una con su color, reservando lo que lleva entre manos y deshaciendo solo sus pasos |
| 🌐 **En tu idioma** | Español o inglés, el que tenga tu ordenador. También se puede elegir |
| 🔄 **Se actualiza solo** | En segundo plano, cuando nadie está trabajando. Se puede apagar |

## 📲 Instalar

| Requisito | Detalles |
|---|---|
| Ordenador | **Windows 10 u 11**, de 64 bits |
| Un programa de IA | Claude Code, Claude de escritorio, Codex, Cursor, VS Code con Copilot, Gemini CLI, Antigravity, Windsurf, LM Studio u OpenCode |
| Tarjeta gráfica | Mejor con trazado de rayos. Sin ella funciona igual, más despacio |

Abre PowerShell y pega esto:

```powershell
irm https://github.com/SunsetNya/kulture/releases/latest/download/install.ps1 | iex
```

Después abre una **conversación nueva** en tu IA y pégale esto (también está en la pantalla de inicio de Kulture, listo para copiar):

```text
Conéctate a Kulture con la herramienta kulture_session: preséntate con tu nombre y dime cuándo puedo pedirte un modelo.
```

Su nombre sale en Kulture en cuanto se conecta. Ya puedes pedirle algo: «hazme una radio antigua de madera y un render».

Ya está. No hace falta ser administrador ni instalar nada antes. Para verla trabajar, abre el acceso directo **Kulture**.

<details>
<summary><b>¿Prefieres no usar PowerShell?</b></summary>

1. Baja [Kulture-Windows.zip](https://github.com/SunsetNya/kulture/releases/latest/download/Kulture-Windows.zip).
2. Clic derecho y **Extraer todo**.
3. Abre `INSTALL.bat`. Si Windows avisa de que no conoce el archivo: **Más información** y **Ejecutar de todas formas**.

</details>

<details>
<summary><b>¿Tu IA no lo ve?</b></summary>

- Abre una conversación nueva o reinicia el programa: solo buscan herramientas al empezar.
- ¿Has instalado otra IA después? Abre Kulture y ve a **Ajustes** (el icono de los mandos) → **Conectar**. O ejecuta `kulture connect`.
- ¿Otro programa que acepta servidores MCP? **Ajustes** → **Copiar los datos para otra IA**.
- ¿Una IA que solo tiene consola? Dile: «usa la orden `kulture`, empieza por `kulture help`».

</details>

> [!IMPORTANT]
> Las IAs que solo viven en una página web no pueden usar Kulture: no llegan a los programas de tu ordenador.

## 🔐 Privacidad y actualizaciones

- **Sin cuentas, sin anuncios y sin analíticas.** Tus trabajos se quedan en la carpeta `Kulture` de tu usuario, y ni actualizar ni desinstalar los toca.
- Kulture solo sale a internet para dos cosas: preguntar a GitHub si hay otra versión y bajar materiales gratuitos de [Poly Haven](https://polyhaven.com) cuando una IA los pide. Lo que le pides a tu IA va a tu IA, como siempre.
- **Cada versión va firmada**, y Kulture no instala ninguna que no lo esté. Si una nueva no arranca, vuelve sola a la anterior.
- Para actualizar a mano, apaga **Actualizar solo** en los ajustes o ejecuta `kulture update --auto off`.

## 🛠️ Cómo funciona

```mermaid
flowchart LR
    A["Tu IA<br>Claude, Codex, Cursor…"] -->|MCP, consola<br>o HTTP| B((Motor de<br>Kulture))
    B -->|números, imágenes<br>y errores con arreglo| A
    B --> C["Visor en directo"]
    B --> D["Trazador de caminos<br>en la tarjeta gráfica"]
    B --> E["GLB, FBX, USDZ…<br>imágenes y vídeo"]
```

| Parte | Cómo está hecha | Dónde |
|---|---|---|
| Motor | TypeScript que Node 24 ejecuta tal cual, sin compilar | [`src/`](src) |
| Operaciones | Cada una declara sus parámetros, límites y ejemplos; de ahí salen la ayuda y las comprobaciones | [`src/ops/`](src/ops) |
| Trazador | Rust y trazado de rayos de Vulkan en su propio proceso, con WebGPU y el procesador de recambio | [`native/`](native), [`src/gpu/`](src/gpu), [`src/render/`](src/render) |
| Visor | JavaScript y three.js, solo para mirar: editan las IAs | [`viewer/`](viewer) |
| Puente MCP | Ocho herramientas, y arranca el motor si está cerrado | [`src/mcp/`](src/mcp) |
| Actualizaciones | Versiones firmadas, comprobadas antes de instalar, con vuelta atrás sola | [`src/update/`](src/update) |

El porqué de cada decisión está en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## 💻 Desde el código

Necesitas [Node 24](https://nodejs.org) o posterior:

```bash
git clone https://github.com/SunsetNya/kulture.git
cd kulture
npm install
node src/cli.ts connect   # lo presenta a tus programas de IA
node src/cli.ts open      # abre el visor
npm test
```

## 🧪 Experimental

Kulture está en fase experimental. En la práctica quiere decir que:

- Las operaciones, los archivos y los ajustes aún pueden cambiar entre versiones. La idea es que los proyectos anteriores se sigan abriendo, pero guarda copias de lo que te importe.
- El resultado depende mucho de la IA que uses y de cómo se lo pidas.
- Hay actualizaciones a menudo. Si prefieres decidir cuándo, apaga las automáticas.

Lo que aún no hace bien:

- El instalador es solo para Windows. De momento está probado en Windows 11.
- Las personas realistas y las animaciones complejas son lo más flojo, y es en lo que se está trabajando.
- El primer arranque tras instalar o actualizar tarda unos segundos más.

## 🤝 Colaborar

¿Un fallo o una idea? [Abre una incidencia](https://github.com/SunsetNya/kulture/issues/new/choose). Si quieres cambiar código, la segunda mitad de [AGENTS.md](AGENTS.md) tiene las reglas del proyecto.

## ☕ Apoyar

Kulture es gratis, sin anuncios y sin nada bloqueado detrás de un pago. Si te sirve y te apetece, puedes dejar una propina en Ko-fi. Ponerle una estrella al repositorio también ayuda.

[![Apóyame en Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/sunsetnya)

## 📄 Licencia

[MIT](LICENSE) © 2026 SunsetNya. Lo que hagas con Kulture es tuyo. Las librerías, letras y pesos que usa están en [LICENCIAS.md](LICENCIAS.md), cada uno con su licencia.
