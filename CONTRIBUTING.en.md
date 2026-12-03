# Contributing

Thank you for helping to keep this tank of life. [中文](CONTRIBUTING.md)

Small changes (fixes, wording, tests) can go straight to a pull request. For new rules, save-format changes or new features, please open an issue first so we can talk it through.

## Getting started

```bash
npm install
npm start               # the desktop app
npm run test:quick      # about a minute
npm test                # all tests, about 10 minutes
```

Without Windows you can use the browser preview: `cd src && python -m http.server 8777`, then open `http://127.0.0.1:8777/pet.html?map=demo&setup=1`. In the browser console, `bitlingDebug` can fast-forward (`bitlingDebug.fastForward(seconds)`), move the camera (`bitlingDebug.cam`) and hand you the engine (`bitlingDebug.engine`).

The interface and design notes are in Chinese for now. English issues and pull requests are welcome.

## Principles

These are the project's laws of physics; pull requests are read against them.

**1. Write rules, not outcomes.**
Do not decree that a certain creature should appear or that a certain way of feeding should win. Add lower-level things instead: a new law of chemistry, a new genetic alphabet, a new environmental factor, and let whatever grows grow.
If a population collapses, suspect the rules before calling it evolution. `docs/设计记录.md` records several such lessons.

**2. The rules are gentle.**
Nothing starves (an empty cell goes dormant), nothing is drained to death by others. This is a companion on someone's desktop, not a survival contest.

**3. Privacy is a hard line.** None of these will be merged:
- recording, saving or sending which key was pressed or what text was typed;
- recording mouse positions, window titles or which program is in use;
- any network access (analytics, update checks, remote resources included);
- writing hardware model or serial numbers into saves or logs.

The keyboard only reports which kind of key (letter / digit / space / symbol); the mouse only reports clicks, scroll direction and whether it moved far. The diagnostic log only describes the program itself.

**4. Nothing invented.**
The hardware map builds only the parts that were actually read. If the GPU cannot be read, there are no shallows; do not fill in guesses.

**5. The engine stays pure and reproducible.**
- `src/engine.js` touches neither the UI nor Node/Electron APIs; it runs in Node and in a browser.
- All randomness in the engine goes through its own generator (`this._random()`, `this._range()`, `this._int()`), never `Math.random()`, so the same save and the same inputs give the same result.
- The renderer (`pet.js`) reads the engine's state and never changes it. Everything a creature can feel lives in the engine; the circuit board on screen is scenery.

**6. Saves are never lost.**
Saves are strictly validated on load. If you change the save structure, bump the save version, keep reading older versions, and add tests for an exact round trip and for opening old saves. Never silently drop someone's world.

**7. Stay light.**
It is always open in a corner of the desktop. When you change drawing or the engine, watch the CPU use in corner mode.

## Before opening a pull request

- `npm run test:quick` passes; for rule or engine changes, run the full `npm test`.
- For rule changes: say what phenomenon you are modelling, what you expect might grow from it, and how you checked (for example, "from one byte, fast-forwarded two hours: population compared with before"). Use several seeds; evolution is noisy and one run proves little.
- For visual changes: attach screenshots or a recording (the browser preview is enough).
- If behaviour changes, add a line to the version table and observations in `docs/设计记录.md` (in English is fine).
- Style: plain JavaScript, no build step, no frameworks; comments explain why.

## Sharing observations

What grew in your tank? Post it with the "Observation" issue template and a screenshot; if you like, attach the save too (tray menu → 带走存档…).

## License

Contributions are released under the [MIT License](LICENSE).
