# God's Aquarium · Bitling

**A tank of digital life that starts from a single byte and evolves in the corner of your screen.**

**▶ [Try it in your browser](https://feesy91-ops.github.io/gods-aquarium/)**: nothing to download — drop in the first byte right away (the web trial uses a made-up computer as its world; the desktop app lives in the corner of your screen and uses your real hardware).

[中文](README.md) · [Download the desktop app](../../releases) · [Contributing](CONTRIBUTING.en.md) · [Design notes (Chinese)](docs/设计记录.md)

![Dropping in the first byte → it draws in the letters you type → a tank full of life → creatures swim into the GPU and a current lights it up](docs/images/demo.gif)

While you type and click as usual, now and then a grain of food drops into the water. The creatures eat, divide, and occasionally make mistakes when they copy their genes, so over the generations they evolve different bodies, different ways of living and different species. The tank grows its terrain from your computer's configuration: the CPU is a field of hot springs, memory is the sea, the GPU is a sunlit shallow, each disk is a river, each network adapter a strait — and how busy the computer is becomes their weather.

**God writes the rules, not the species.** No creature and no way of feeding is designed in advance. The rules only say how food is made of bytes, how genes are translated into instructions and how copying goes wrong; everything else grows on its own. All you do is drop in the first byte, and now and then use a little "divine power".

*The interface is in Chinese for now; translations are very welcome.*

## Screenshots

![The observatory: a world 45 minutes old, swimming over the circuit board of the computer it lives on](docs/images/overview.jpg)

**Starting**: a short introduction → drop in the first byte (it is the founder's entire genome) → the character sinks, dissolves into its 8 bits, and wakes up.

![Introduction, first byte, the drop](docs/images/start.jpg)

**Lighting up**: at first only the memory sea is lit. Water lights up wherever creatures swim; the first time one of them enters a part of the computer, a current runs out along its traces and the part wakes up.

![A new world at minute 18: the disk rivers have not been found yet](docs/images/lighting.jpg)

| Up close: every body shape, fin and eyespot is written in the genes | The little tank in the corner |
|---|---|
| ![Close-up](docs/images/closeup.jpg) | ![Corner window](docs/images/corner.jpg) |

**The evolution atlas**: a page for every species that ever lived (the extinct ones too), and every "first" in this tank.

![Evolution atlas](docs/images/atlas.jpg)

## Download and run

- Windows 10 / 11, 64-bit. No dedicated GPU needed.
- Download `Bitling-<version>-win.zip` from [Releases](../../releases), **extract it**, and run `Bitling.exe`.
- The program is not code-signed, so Windows may say it "protected your PC" the first time: click "More info" → "Run anyway". Some antivirus tools warn about the global keyboard listener; what it does and does not record is under [Privacy](#privacy), and the code is all here to check.
- Resource use is light while it sits in the corner; the observatory (the big window) uses noticeably more CPU, so fold it back into the corner when you are done.

## How to play

- **The corner tank**: hover it for buttons: 喂 (feed), ⤢ (open the observatory), 记 (the keeper's journal), ⋯ or right-click for the menu.
- **The camera watches populations**: once the first byte has spread, an **automatic director** holds the camera by default. It moves between branches (bigger and newer ones get longer looks) and cuts away when a new species splits off, a "first" happens, or something is eaten. In the observatory, click a species in the list or the atlas to keep the camera on that branch (where most of it is), or click a creature to follow just that one. The tray item 镜头交给自动导播 hands the camera back to the director.
- **Feeding**: typing in any program drops a grain roughly every third key; mouse clicks count too, and the scroll wheel stirs a current. They keep living while you are away and never starve.
- **The observatory**: pan and zoom over the whole map; click a creature to see its genome, instincts, body plan and diet; zoomed all the way out, species become named clouds.
- **The atlas**: top right of the observatory (图册).
- **Chronicle and highlights**: turns in the story of the branches are written down as they happen: who took over as the biggest branch, who moved into new water, which line died out after hours (and where the last one died), who came back from the brink, who started living on whom, how long the oldest living line has lasted. The director cuts to them, and the camera keeps a small still of each big moment. The observatory card 鱼缸纪事 shows the latest; the journal tab 纪事与瞬间 has them all.
- **Stasis nudges**: when the tank has been quiet for an hour (no new "first", no new branch taking hold, no real shift in which branches are common), the corner window shows ✦ 等你出手 and the tray pops a notification; after that it waits 2 hours, then 4, and so on. The observatory card 演化动态 shows how long it has been quiet, what last changed, and two or three ideas that fit the moment (wall off the biggest branch, bait an unlit region, favour a small branch…), each one click away: the camera turns to that branch and the power is picked up. The ideas only ever use powers; they never change the laws for you. Using a power or changing a law also resets the clock. The notification can be turned off in the tray.
- **Runaway warnings**: when the tank starts to tip, you hear about it: one branch holding over 70% with every other one small (一家独大), the population losing 60% in half an hour or only one or two species left (濒临全灭), a feeding frenzy shrinking the population (吃光), or one creature three times the usual size and still growing (巨物失控). The corner shows ⚠ 鱼缸失衡, the tray pops a notification, and the observatory card 鱼缸开始失衡 says what is happening and offers a few ways to step in with powers. Or choose 随它去 (let it be) and watch it play out: no more warnings about it for three hours. Either way your choice goes into the chronicle.
- **Three ready-made rule sets**: pick one under 规则 when you create a tank, or later at the top of the observatory's laws: **温和 gentle** (the default; nothing is eaten, little pressure), **荒野 wild** (predation on, harder bites, less dust: fierce competition) and **丰饶 plenty** (more photons and dust, faster digestion: well fed, more variety). A set changes only the laws it names and resets the rest; edit a law by hand afterwards and it becomes "custom".
- **Predation (experimental)**: on in "wild", or raise the 捕食 law on its own. A cell that grabs a neighbour clearly smaller than itself may swallow it whole and digest it byte by byte. What counts is the **inherited build**, not how well fed either is, and a cell is only a quarter as likely to swallow its own kind as another branch. Newborns are safe, a very rare branch is hard to find, and who ate whom is kept as a food web.
- **Size and life span are inherited, and growth has no ceiling**: besides shape, silent sites set the build (about 0.55× to 1.8×) and the life span (about half an hour to two hours; long-lived lines also mature later). The body keeps growing as the genome gets longer and holds more energy as it grows, with no cap; it just costs more: more upkeep, slower swimming, dearer copies. Big ones reach further, hold more and win at predation; small ones are cheap and nimble. Neither is simply better.
- **Divine powers** (bottom left of the observatory, with cooldowns): scatter bait, move a nutrient vent with a warm current, a patch of sunlight, a temporary wall, and favour (pick a creature: for ten minutes its branch cannot be eaten and gets 30% more from food, shown by a gold ring). Agents will use the same interface.
- **Laws of chemistry**: a dozen low-level laws can be rewritten in the observatory (within limits, and logged).
- **Several tanks, several universes**: tray menu → new tank, in one of three universes:

| Universe | Genetic alphabet | One instruction | Notes |
|---|---|---|---|
| Carbon | A C G T | 3 bases | modelled on life on Earth |
| Octal | A C G T B S P Z | 2 bases | after the eight-letter "hachimoji" DNA synthesised in 2019 |
| Digital | 0 1 | 6 bits | pixel-block bodies that eat "compute packets": the idler the CPU, the more there are |

## The computer is their world

| Part | Terrain | Environment |
|---|---|---|
| Memory | the memory sea, one long basin per memory stick | every world starts here; the fuller the memory, the murkier the water |
| CPU | hot springs, one per hardware thread, grouped by core (two threads per performance core, efficiency cores in clusters of four) | a busy core's spring runs hot, and copying goes wrong more often nearby: an evolutionary hotspot |
| GPU | the shallows along the top, as wide as its memory | the busier the GPU, the stronger the light; photons appear only here |
| Disks | rivers along the bottom, one per disk | SSDs run fast, hard drives slow and winding; bad sectors become reefs, failing ones dead water |
| Network | straits along the right, one per adapter | with traffic, bytes from outside flow in; a disconnected adapter's strait is closed |

- Walls separate the parts; the openings in them are the buses, and the water in them sways back and forth like traffic, carrying anything that drifts close through to the other side.
- An undiscovered part sleeps: its springs give nothing, its shallows stay dark, its strait lets nothing in. The more creatures there are, and the further they spread, the sooner the next part is found.
- The floor of the tank is drawn as this computer's circuit board — memory chips and gold fingers, CPU cores and their ring bus, the GPU die and its memory, disk controllers and flash (platters and a head for hard drives), the network port and antenna. The same computer always gets the same board.
- Only what can actually be read is built; nothing is invented.

## How life works

- **Everything is bytes**: the food you type is a random byte from that key category's range (what you typed is not recorded); vents grow plankton, the GPU's light is photons, and creatures that die crumble into dust.
- **The genome is all there is**: the founder is a single byte. Every 6 bits translate into one instruction — move, turn, seek the nearest particle, avoid or follow others, extend, grab, break[template byte], expel, divide — plus conditions (if a particle is near, if hungry, if crowded, if rich in energy, if something is inside) and two structural genes, sense organs and fins.
- **Energy comes from matching**: `break` carries a template byte, and the closer it matches the food byte, the more energy it yields, like an enzyme and its substrate. The oldest way of living is to wrap whatever touches you and dissolve it slowly, so even a byte that can do nothing can live.
- **Copying goes wrong**: when a cell divides there are point mutations, insertions, deletions (sometimes frame shifts), duplications and inversions; when two touch, they occasionally swap a piece of DNA.
- **Body plans** live in "silent sites" that do not change what an instruction means, so they mutate freely: long bodies swim fast but turn slowly, wide discs sweep more water, frills absorb quickly but cost energy. Which is better is not decided in advance.
- **Species**: a line that drifts far enough from its species' founder (edit distance above 40%) becomes a new species, named after the lineage.
- **Gentle rules**: nothing starves (an empty cell goes dormant), nothing is drained to death by others; life span is inherited, about an hour on average; the last one alive leaves a spore. By default nothing is eaten either: predation is an optional law (see above).
- The engine is pure and deterministic, with exact saves (`src/engine.js`); it does not depend on the interface and its tests run on their own.

## Privacy

- Keyboard: only which kind of key was pressed (letter / digit / space / symbol) — **never which key**.
- Mouse: only clicks, scroll direction, and whether it moved far; no positions, no window names.
- **No network.** Saves, settings and logs stay on this computer, in `%APPDATA%\Bitling`.
- The hardware configuration is used only to build the terrain; model names are only displayed, never saved. Reading disk bad sectors needs administrator approval and happens only when you choose it from the menu.
- The diagnostic log records only the program itself (start and quit, stalls, CPU per process, which hardware items could be read) — no key content, mouse positions or window names.

## Running from source

Node.js 22 is recommended.

```bash
npm install
npm start               # the desktop app
npm run test:quick      # engine tests, about a minute
npm test                # all tests, including evolution experiments a few hours long (fast-forwarded), about 10 minutes
npm run build:win       # build the Windows release (easiest on Windows)
```

**No Windows needed to look around**: `src/` is a plain web page and runs in a browser (without global input or real hardware; a made-up computer stands in):

```bash
cd src && python -m http.server 8777
# open http://127.0.0.1:8777/pet.html?map=demo&setup=1
# ?universe=octal / digital for the other universes; bitlingDebug in the console can fast-forward and move the camera
```

`npm start` also runs on Linux (macOS is untested), but the hardware map then has only the CPU and memory: reading GPUs, disks and network adapters is written for Windows so far.

## Project layout

| File | What it is |
|---|---|
| `src/engine.js` | the life engine: byte chemistry, genetic code, mutation, species, the map, exploration, saves. Pure logic, no UI |
| `src/board.js` | builds the circuit board drawn under the water from the hardware map (pure) |
| `src/pet.js` / `pet.html` / `pet.css` | drawing: the corner porthole, the observatory, the atlas, the drop animation, the fog |
| `src/main.js` / `preload.js` | the Electron main process: windows, tray, global input, hardware reading, saves and backups, diagnostic log |
| `src/journal.*` | the keeper's journal window |
| `tests/engine.test.cjs` | engine tests |
| `docs/设计记录.md` | design principles, version history, observations, roadmap (Chinese) |
| `docs/画面风格.md` | conventions for visuals and motion (Chinese) |

## Contributing

This project needs many minds. Especially welcome:

- **New rules**: new laws of chemistry, new genetic alphabets (universes), new environmental factors. Write rules, not outcomes — see [CONTRIBUTING.en.md](CONTRIBUTING.en.md).
- **Observations**: what grew in your tank? Any strange way of living? Share screenshots and saves.
- **Other platforms**: reading hardware on macOS / Linux, a lighter shell, a web version.
- **Agents**: let language models read the world, use powers and amend laws through the same interface, and compare the worlds different models raise.
- **Performance, visuals, docs, translation** (the interface is Chinese only for now).

## Saves

One folder per tank: `%APPDATA%\Bitling\tanks\<id>\save.json`, backed up hourly into `backups\` in the same folder; a save that cannot be read is set aside in `damaged\` and never overwritten. The tray menu can export and import saves.

## License

[MIT](LICENSE)
