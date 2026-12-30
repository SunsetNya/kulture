# Kulture

**Modelado 3D hecho para IAs.** Tú pides, tu IA modela, y lo ves en directo.

![Un bodegón modelado y renderizado en Kulture por una IA](docs/portada.jpg)

*English: a 3D modeling program built for AI agents (MCP, CLI and HTTP). You ask, your AI models, you watch it live. The interface and docs are in Spanish.*

## Instalar (Windows 10 y 11)

En PowerShell:

```powershell
irm https://github.com/SunsetNya/kulture/releases/latest/download/instalar.ps1 | iex
```

O baja [Kulture-Windows.zip](https://github.com/SunsetNya/kulture/releases/latest/download/Kulture-Windows.zip), extráelo entero y abre
`INSTALAR.bat`. Si Windows avisa de que no conoce el archivo: «Más información» y «Ejecutar de todas formas».

No hace falta ser administrador ni tener nada instalado antes.

## Usarlo

Abre una conversación nueva en tu IA y pídeselo:

> Hazme en Kulture una radio antigua de madera y un render

El instalador presenta Kulture a los programas de IA que encuentra: **Claude Code, Claude (escritorio), Codex, Cursor, VS Code con Copilot,
Gemini CLI, Antigravity, Windsurf, LM Studio y OpenCode**. No hay que darles direcciones ni puertos, ni tener Kulture abierto: lo abren ellas.
Para verlo trabajar, abre el acceso directo «Kulture».

- ¿Has instalado otra IA después? En Kulture, **Ajustes → Conectar**. O en la consola, `kulture connect`.
- ¿Usas otra que acepta servidores MCP? **Ajustes → Copiar los datos para otra IA**.
- ¿Una que solo sabe usar la consola? Dile: «usa la orden `kulture`; empieza por `kulture help`».
- Las IAs que solo viven en una página web no pueden usarlo: no llegan a los programas de tu equipo.

## Actualizaciones

Se actualiza solo: lo baja en segundo plano y cambia de versión cuando nadie está trabajando. En **Ajustes** se puede apagar, y entonces avisa y
esperas a pulsar «Actualizar ahora». En la consola: `kulture update` y `kulture update --auto off`.

Cada versión va firmada, y Kulture no instala nada que no lleve esa firma. Si una versión nueva no arranca, vuelve sola a la anterior. Para saber si
hay otra, pregunta a GitHub cada cuatro horas, sin enviar ningún dato tuyo.

## Tus archivos

Los proyectos, los renders y lo que exportes (GLB, FBX, USDZ, OBJ, STL, 3MF, PLY) están en `Kulture\proyectos`, dentro de tu carpeta de usuario.
Deja ahí las fotos o los modelos que quieras que use tu IA. Ni actualizar ni desinstalar los toca.

## Qué sabe hacer

- **Modelar**: figuras, extruir, biseles, booleanas, arcilla, escultura, curvas, modificadores vivos, componentes con parámetros.
- **Copiar de una foto midiendo**, no a ojo: averigua desde dónde se hizo y dice en centímetros qué sobra y qué falta.
- **Personajes**: esqueletos, pesos, caras, manos, andar, coger cosas, hablar; ropa a medida y pelo.
- **Física**: cosas que caen, se rompen, cuelgan o se vierten; telas, líquidos, humo, fuego y partículas.
- **Materiales y luz** con un trazador de caminos en la tarjeta gráfica, y fotos y cielos de Poly Haven (CC0).
- **Vídeo con sonido**, y salida para Blender, Unity, Unreal y Roblox.

Para que el render vaya rápido hace falta una tarjeta con trazado de rayos; sin ella funciona igual, más despacio.

## Desinstalar

Configuración → Aplicaciones → Kulture. Quita también lo que apuntó en los programas de IA.

## Desde el código

Necesita [Node 24](https://nodejs.org) o posterior. Aparte de Windows no hay instalador, y el trazado rápido en la tarjeta solo está compilado para Windows.

```sh
git clone https://github.com/SunsetNya/kulture && cd kulture
npm install
node src/cli.ts connect     # lo presenta a tus IAs
node src/cli.ts open        # abre el visor
npm test
```

La guía para agentes, y para quien toque el código, está en [AGENTS.md](AGENTS.md); cómo está hecho por dentro, en
[docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Licencia

[MIT](LICENSE). Lo que usa de otros, en [LICENCIAS.md](LICENCIAS.md).
