<div align="center">

<img src="docs/img/logo.svg" width="120" alt="Kulture icon: a purple K">

# Kulture

**3D modeling built for AI agents.**<br>
You ask Claude, Codex or Cursor. It models, animates and renders, and you watch it happen live.

[![Status: experimental](https://img.shields.io/badge/status-experimental-ff9f43)](#-experimental)
[![Release](https://img.shields.io/github/v/release/SunsetNya/kulture?label=release&color=a88beb)](https://github.com/SunsetNya/kulture/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SunsetNya/kulture/total?label=downloads&color=7ee2a8)](https://github.com/SunsetNya/kulture/releases)
![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4)
![Node 24 and TypeScript](https://img.shields.io/badge/Node%2024-TypeScript-3178c6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-ready-8f6ff0)
[![MIT License](https://img.shields.io/badge/license-MIT-f3be62)](LICENSE)
[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-support-ff5e5b?logo=kofi&logoColor=white)](https://ko-fi.com/sunsetnya)

[**⬇️ Download**](https://github.com/SunsetNya/kulture/releases/latest) · [📲 Install](#-install) · [🛠️ How it works](#️-how-it-works) · [🤖 Agent guide](AGENTS.md) · [🌐 Español](README.es.md)

</div>

![A still life modeled and rendered in Kulture by an AI](docs/img/still-life.webp)

> [!WARNING]
> **Kulture is experimental.** It works and it is used every day, but it is young: things can fail, change or look wrong from one version to the next. Save your work often and [tell us](https://github.com/SunsetNya/kulture/issues/new/choose) what breaks.

> [!NOTE]
> Kulture speaks **English and Spanish**, and follows the language of your computer. The help that the AIs read and the technical docs are still in Spanish, which AIs handle fine: talk to yours in any language.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/img/ice-cream.webp" alt="A hand holding an ice cream cone"><br><sub><b>Skin and food</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/dining-room.webp" alt="A furnished dining room"><br><sub><b>Interiors</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/bearing.webp" alt="A bearing housing with worn paint"><br><sub><b>Hard surface</b></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img src="docs/img/fire.webp" alt="A campfire at dusk"><br><sub><b>Fire and smoke</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/fog.webp" alt="A graveyard in low fog"><br><sub><b>Fog and particles</b></sub></td>
    <td align="center" width="33%"><img src="docs/img/glass.webp" alt="A glass of water and a crystal ball"><br><sub><b>Glass and liquids</b></sub></td>
  </tr>
</table>

<div align="center"><sub>Everything here was made in Kulture by an AI. Some photo materials and plants come from Poly Haven (CC0).</sub></div>

### 🧍 Emma, a character in progress

![Emma, a realistic character seen from the front, side and back, with close-ups of her face, hands and jacket](docs/img/emma.webp)

<div align="center"><sub>Modeled from scratch by an AI, from the skin to the zips. She is made with the development version: the new hair and skin arrive in a later release.</sub></div>

## 🎯 What it is for

3D programs are made for hands and a mouse, so an AI that uses them ends up fighting menus and guessing. Kulture works the other way round: every operation is data, errors say what went wrong and how to fix it, and the AI can measure the scene, look at it and compare it with a photo before calling it done.

![The Kulture viewer, with the scene, its pieces and what the AI is doing](docs/img/viewer.webp)

## ✨ Features

| Feature | What you get |
|---|---|
| 🤖 **Your AI finds it by name** | Say "make it in Kulture". The installer introduces it to your AI apps: no ports, no addresses, and no need to have it open |
| 🧱 **Modeling** | 193 operations: solids, bevels, booleans, clay, sculpting, curves, live modifiers and parametric components |
| 📐 **Copies from a photo by measuring** | Works out where the photo was taken from and tells the AI, in centimetres, what is missing and what to move |
| 🧍 **Characters** | Skeletons, weights, faces, hands, clothes and hair. They walk, climb stairs, pick things up and talk |
| 🌊 **Physics** | Things that fall, break, hang or pour, plus cloth, liquids, smoke, fire and particles |
| 💡 **Final renders** | A path tracer on your graphics card, with layered materials and AI denoising |
| 🎬 **Video with sound** | Ask for a clip or a turntable and get an MP4, with foley and voices synced to the lips |
| 🎮 **Ready for your engine** | Exports GLB, FBX, USDZ, OBJ, STL, 3MF and PLY for Blender, Unity, Unreal and Roblox |
| 👥 **Several AIs at once** | Each one has its colour, reserves what it is working on and can undo only its own steps |
| 🌐 **In your language** | English or Spanish, whichever your computer uses. You can choose it too |
| 🔄 **Updates itself** | In the background, when nobody is working. You can turn it off |

## 📲 Install

| Requirement | Details |
|---|---|
| Computer | **Windows 10 or 11**, 64-bit |
| An AI app | Claude Code, Claude Desktop, Codex, Cursor, VS Code with Copilot, Gemini CLI, Antigravity, Windsurf, LM Studio or OpenCode |
| Graphics card | Best with ray tracing. It works without it, only slower |

Open PowerShell and paste this:

```powershell
irm https://github.com/SunsetNya/kulture/releases/latest/download/install.ps1 | iex
```

Then start a **new conversation** in your AI and paste this (it is also on the start screen of Kulture, ready to copy):

```text
Connect to Kulture with the kulture_session tool: introduce yourself by name and tell me when I can ask you for a model.
```

Its name shows up in Kulture as soon as it connects. Now ask it for something: "make an old wooden radio and render it".

That is all. You do not need to be an administrator or install anything else first. To watch it work, open the **Kulture** shortcut.

<details>
<summary><b>Rather not use PowerShell?</b></summary>

1. Download [Kulture-Windows.zip](https://github.com/SunsetNya/kulture/releases/latest/download/Kulture-Windows.zip).
2. Right-click it and choose **Extract all**.
3. Open `INSTALL.bat`. If Windows says it does not know the file, choose **More info** and **Run anyway**.

</details>

<details>
<summary><b>Your AI does not see it?</b></summary>

- Start a new conversation, or restart the app: they only look for tools when they start.
- Installed another AI later? Open Kulture, then the settings (the sliders icon) → **Connect**. Or run `kulture connect`.
- Another app that takes MCP servers? Settings → **Copy the details for another AI**.
- An AI that only has a terminal? Tell it: "use the `kulture` command, start with `kulture help`".

</details>

> [!IMPORTANT]
> AIs that only live on a web page cannot use Kulture: they cannot reach the programs on your computer.

## 🔐 Privacy and updates

- **No accounts, no ads, no analytics.** Your work stays in the `Kulture` folder of your user, and neither updating nor uninstalling touches it.
- Kulture only goes online for two things: asking GitHub if there is a new version, and downloading free materials from [Poly Haven](https://polyhaven.com) when an AI asks for one. What you ask your AI goes to your AI, as always.
- **Every version is signed**, and Kulture will not install one that is not. If a new version does not start, it goes back to the previous one on its own.
- To update by hand, turn off **Update automatically** in the settings, or run `kulture update --auto off`.

## 🛠️ How it works

```mermaid
flowchart LR
    A["Your AI<br>Claude, Codex, Cursor…"] -->|MCP, command line<br>or HTTP| B((Kulture<br>engine))
    B -->|numbers, images<br>and errors with a fix| A
    B --> C["Live viewer"]
    B --> D["Path tracer<br>on the graphics card"]
    B --> E["GLB, FBX, USDZ…<br>images and video"]
```

| Part | How it is built | Where |
|---|---|---|
| Engine | TypeScript run directly by Node 24, with no build step | [`src/`](src) |
| Operations | Each one declares its parameters, limits and examples; the help and the checks come from there | [`src/ops/`](src/ops) |
| Path tracer | Rust and Vulkan ray tracing in its own process, with WebGPU and the processor as fallbacks | [`native/`](native), [`src/gpu/`](src/gpu), [`src/render/`](src/render) |
| Viewer | Plain JavaScript and three.js, read-only: you look, the AIs edit | [`viewer/`](viewer) |
| MCP bridge | Eight tools, and it starts the engine if it is closed | [`src/mcp/`](src/mcp) |
| Updates | Signed releases, checked before installing, with automatic rollback | [`src/update/`](src/update) |

The reasons behind each decision are in [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) (in Spanish).

## 💻 Run it from the code

You need [Node 24](https://nodejs.org) or later:

```bash
git clone https://github.com/SunsetNya/kulture.git
cd kulture
npm install
node src/cli.ts connect   # introduces it to your AI apps
node src/cli.ts open      # opens the viewer
npm test
```

## 🧪 Experimental

Kulture is in an experimental phase. In practice that means:

- Operations, files and settings can still change between versions. Projects from earlier versions are meant to keep opening, but keep copies of what matters to you.
- Results depend a lot on the AI you use and on how you ask.
- Updates are frequent. If you prefer to choose when, turn off automatic updates.

Known limits:

- The installer is for Windows only. So far it has been tested on Windows 11.
- Realistic people and complex animation are the weakest part, and what is being worked on now.
- The first start after installing or updating takes a few seconds longer.

## 🤝 Contribute

A bug or an idea? [Open an issue](https://github.com/SunsetNya/kulture/issues/new/choose). If you want to change the code, the second half of [AGENTS.md](AGENTS.md) has the rules of the project.

## ☕ Support

Kulture is free, with no ads and nothing locked behind a payment. If it helps you and you feel like it, you can leave a tip on Ko-fi. Starring the repository helps too.

[![Support me on Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/sunsetnya)

## 📄 License

[MIT](LICENSE) © 2026 SunsetNya. What you make with Kulture is yours. The libraries, fonts and weights it uses are listed in [LICENCIAS.md](LICENCIAS.md), each with its own license.
