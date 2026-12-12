# AGENTS.md — Kelp Architectural Invariants & Engineering Standards

## 1. Global Engineering Philosophy

Kelp (`kelp@studio2201.github.io`) is built on five uncompromising engineering pillars:

1. **Linus Torvalds' "Good Taste"**: Eliminate special-case branching through clean data representation (generational ECS arenas, binary space partitioning trees, and immutable frozen enums).
2. **UNIX Philosophy**: Each module ("page") does one thing well, composes cleanly via explicit imports, and avoids hidden global state.
3. **NASA JPL Power-of-10 Safety Rules**:
   - All recursive or iterative tree traversals (`forest_resize.js`) enforce an explicit upper iteration bound (`MAX_PARENT_DEPTH = 64`).
   - All event-loop drains (`events.js`) enforce an explicit per-tick bound (`MAX_EVENTS_PER_TICK = 256`).
   - Zero dynamic code evaluation (`eval`, `Function`) and zero synchronous subprocess or blocking disk I/O in the compositor.
4. **Layering**: `core/` modules are free of compositor typelibs. The single exception is `core/engine/ecs/events.js`, which hosts the `GLibExecutor` and therefore imports `gi://GLib` — GLib is safe in the GTK4 preferences process and is not on the compositor-only list (`gi://Meta`, `gi://Clutter`, `gi://St`, `gi://Shell`, `resource:///org/gnome/shell/*`).
5. **OWASP Zero-Trust Security**:
   - Float-rule JSON configuration (`core/ui/settings/float_rules.js`) is validated for byte size (`MAX_CONFIG_BYTES = 65_536`), prototype-pollution keys (`__proto__`, `constructor`, `prototype`), and schema before parsing.
   - All user regex patterns are compiled inside defensive `try / catch` blocks (`safe_regex_match`) with a bounded cache cleared on `disable()`.

---

## 2. The Page Rule & Directory Density (Enforced by `tests/test_refusal.js`)

- **File Line Bounds**: Every `.js` source file in the repository (`core/`, `shell/`, `tests/`) **must** be between **16 and 256 lines** (`16..=256`), every line **must** be at most **128 characters** (`<= 128`), and the repository **must** hold at most **32 `.js` pages** in total.
- **Directory Density**: Every directory in the repository (`root`, `core/`, `shell/`, `tests/`, and all subdirectories) **must** contain **at most 8 visible entries** (`<= 8`).
- **Banned Generic Names**: Generic grab-bag names (`util`, `utils`, `lib`, `helper`, `helpers`, `common`, `misc`, `shared`, `base`, `core`, `types`, `mod`) are strictly forbidden, the single exception being the repository-root `core/` domain tree that the openOODA anatomy mandates.
- **2-Line SPDX + Concise Module Header**:
   - Line 1 of every `.js` file must be `// SPDX-License-Identifier: GPL-3.0-or-later`.
   - Line 2 of every `.js` file must be a concise single-line module description (`// <Concise module description>`).

---

## 3. Process-Boundary & GNOME Shell / EGO Lifecycle Invariants (`tests/test_refusal.js`)

- **ES2022 Strictness**: Zero `var` declarations (`const`/`let` only) and zero loose equality operators (`===`/`!==` only).
- **Process Boundary Separation**: `shell/prefs.js` runs in the GTK4 `gnome-extensions-app` process. Neither `prefs.js` nor any module in its import chain (`core/engine/geom/focus.js`, `core/engine/geom/rectangle.js`, `core/engine/ecs/events.js`, `shell/ui/settings/color.js`, `shell/ui/settings/gsettings.js`, `shell/ui/settings/prefs_pages.js`) may import compositor-only typelibs (`gi://Meta`, `gi://Clutter`, `gi://St`, `gi://Shell`, `resource:///org/gnome/shell/*`).
- **Deterministic EGO Teardown**: `shell/extension.js` performs zero top-level work at import time and deterministically cleans up all named `GLib` sources, signals, keybindings, borders, stacks, modal dialogs, themes, and Mutter `edge-tiling` / `focus-mode` preferences in `disable()`.

---

## 4. Functional Page Map

### Verification & Test Suite (`tests/` — 2 pages)
- [`tests/test_refusal.js`](tests/test_refusal.js): Zero-dependency GJS architectural lint and refusal assertions: Page Rule (`16..=256` lines, `<= 8` entries/dir) and the process-boundary check (`gjs -m tests/test_refusal.js`).
- [`tests/test_functional.js`](tests/test_functional.js): Headless behavioural test suite: the extension logic must keep working (`gjs -m tests/test_functional.js`).

### GNOME Shell Extension (`core/` + `shell/` — 30 JS pages across 2 domain trees)
- **Root Entrypoints**:
  - [`shell/extension.js`](shell/extension.js): `KelpExtension extends Extension` EGO lifecycle entrypoint.
  - [`shell/prefs.js`](shell/prefs.js): `KelpPreferences extends ExtensionPreferences` GTK4 preferences UI.
- **Engine (`core/engine/` + `shell/engine/` — 5 domain subdirectories)**:
  - `core/engine/ecs/`: [`world.js`](core/engine/ecs/world.js) (world + slot arena), [`events.js`](core/engine/ecs/events.js) (event tags, `Result`, logging, GLib event scheduler)
  - `core/engine/geom/`: [`rectangle.js`](core/engine/geom/rectangle.js) (bounding box, `Direction`, distance math, BSP drop-zone classification), [`focus.js`](core/engine/geom/focus.js) (focus selection, move/resize ops, active-hint predicates)
  - `core/engine/octopus/`: [`octopus_tiler.js`](core/engine/octopus/octopus_tiler.js), [`octopus_drop.js`](core/engine/octopus/octopus_drop.js), [`forest.js`](core/engine/octopus/forest.js), [`forest_resize.js`](core/engine/octopus/forest_resize.js), [`fork.js`](core/engine/octopus/fork.js), [`node.js`](core/engine/octopus/node.js)
  - `core/engine/seahorse/`: [`seahorse_tiler.js`](core/engine/seahorse/seahorse_tiler.js)
  - [`tilers.js`](core/engine/tilers.js) (Otter floating/edge-snap engine + Seahorse column layout)
  - `shell/engine/modal/`: [`modal_tiler.js`](shell/engine/modal/modal_tiler.js), [`modal_actions.js`](shell/engine/modal/modal_actions.js)
- **Window Management (`shell/window/`)**:
  - [`controller.js`](shell/window/controller.js), [`controller_signals.js`](shell/window/controller_signals.js), [`controller_display.js`](shell/window/controller_display.js), [`controller_workspace.js`](shell/window/controller_workspace.js) (workspace queries, directional focus, monitor/workspace moves, tiling-mode switch), [`shell_window.js`](shell/window/shell_window.js), [`window_border.js`](shell/window/window_border.js), [`keybindings.js`](shell/window/keybindings.js) (shortcuts + stock accelerator overrides)
- **UI & Settings (`core/ui/` + `shell/ui/`)**:
  - `core/ui/settings/`: [`float_rules.js`](core/ui/settings/float_rules.js) (built-in + user floating-exception matcher, byte-bounded JSON config)
  - `shell/ui/`: [`stack.js`](shell/ui/stack.js) (tabbed stack container + tab widgets), [`panel_indicator.js`](shell/ui/panel_indicator.js), [`exception_dialog.js`](shell/ui/exception_dialog.js), `shell/ui/dark.css`, `shell/ui/light.css`, `shell/ui/highcontrast.css`
  - `shell/ui/settings/`: [`color.js`](shell/ui/settings/color.js) (CSS color parser, sRGB relative luminance, suite-wide accent color sync), [`gsettings.js`](shell/ui/settings/gsettings.js) (typed GSettings wrapper), [`prefs_pages.js`](shell/ui/settings/prefs_pages.js) (preferences row builders, shortcuts and about pages, border presets)
