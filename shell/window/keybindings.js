// SPDX-License-Identifier: GPL-3.0-or-later
// WM keybinding manager registering and removing GNOME Shell shortcuts, plus the tiling-mode switch.

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { TILING_MODES } from '../../shell/ui/settings/gsettings.js';
import { cascade_otter_windows, is_on_active_workspace, ordered_tilable_windows } from '../../core/engine/tilers.js';
import * as log from '../../core/engine/ecs/events.js';
import { set_edge_tiling } from '../../shell/window/controller_display.js';

const WM_SCHEMA = 'org.gnome.desktop.wm.keybindings';
// Mutter keeps exactly one binding per (keycode, modifier) and the winner is
// decided by hash-table order, so a stock accelerator that shares one with a
// kelp binding can win or lose at random - and it can change on any rebuild.
// These are the stock accelerators kelp claims for itself.
const CLAIMED = Object.freeze({
    'maximize': ['<Super>Up'],
    'unmaximize': ['<Super>Down'],
    'minimize': ['<Super>h'],
    'move-to-monitor-left': ['<Super><Shift>Left'],
    'move-to-monitor-right': ['<Super><Shift>Right'],
    'move-to-monitor-up': ['<Super><Shift>Up'],
    'move-to-monitor-down': ['<Super><Shift>Down'],
});
const SNAPSHOT_KEY = 'wm-overrides';

function same_accels(a, b) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}

// The stock accelerators are Mutter builtins: they cannot be removed through
// Main.wm.removeKeybinding and there is no priority to outrank them with. The
// only way to take an accelerator away from Mutter is to clear it in the
// GSettings key, and to write the original back when kelp is disabled.
export class WmOverrides {
    constructor(settings) { this.settings = settings; this.originals = null; this.wm = null; }

    _settings() {
        if (!this.wm) this.wm = new Gio.Settings({ schema_id: WM_SCHEMA });
        return this.wm;
    }

    _snapshot() {
        try { return JSON.parse(this.settings.get_string(SNAPSHOT_KEY) || '{}'); }
        catch (err) { log.warn(`[kelp] the wm override snapshot is unreadable: ${err}`); return {}; }
    }

    _write_snapshot(value) { this.settings.set_string(SNAPSHOT_KEY, JSON.stringify(value)); }

    apply() {
        const wm = this._settings(), snapshot = this._snapshot(), originals = {};
        for (const [key, claimed] of Object.entries(CLAIMED)) {
            const live = wm.get_strv(key), prior = snapshot[key];
            const priorOverride = prior ? prior.filter((accel) => !claimed.includes(accel)) : null;
            // A snapshot left by a session that died keeps the original alive; if
            // the live value is no longer our override, the user changed it.
            originals[key] = priorOverride && same_accels(live, priorOverride) ? prior : live;
        }
        // The snapshot goes down before the first accelerator is touched: if the
        // session dies half way through, the next enable still knows what the
        // stock accelerators used to be and can put them back.
        this._write_snapshot(originals);
        for (const [key, claimed] of Object.entries(CLAIMED)) {
            const next = originals[key].filter((accel) => !claimed.includes(accel));
            // Writing the same value rebuilds Mutter's whole binding table.
            if (!same_accels(wm.get_strv(key), next)) wm.set_strv(key, next);
        }
        this.originals = originals;
        log.debug(`[kelp] the stock accelerators ${Object.keys(originals).join(',')} are suppressed`);
    }

    restore() {
        if (!this.originals) return;
        const wm = this._settings();
        for (const [key, value] of Object.entries(this.originals)) wm.set_strv(key, value);
        this._write_snapshot({});
        this.originals = null;
        log.debug('[kelp] the stock accelerators are restored');
    }
}

export class Keybindings {
    constructor(ext) {
        this.ext = ext;
        this.active_bindings = new Set();
        this.wm = new WmOverrides(ext.settings.ext);
        this.global = {
            'tile-enter': () => ext.tiler.enter(ext),
        };
        this.window_focus = {
            'focus-left': () => ext.focus_left(),
            'focus-down': () => ext.focus_down(),
            'focus-up': () => ext.focus_up(),
            'focus-right': () => ext.focus_right(),
            'tile-orientation': () => {
                const win = ext.focus_window();
                if (win && ext.auto_tiler) {
                    ext.auto_tiler.toggle_orientation(ext, win);
                    ext.register_fn(() => win.activate(ext, true));
                }
            },
            'toggle-floating': () => ext.toggle_floating(),
            'toggle-tiling': () => ext.toggle_tiling(),
            'toggle-stacking-global': () => ext.auto_tiler?.toggle_stacking(ext),
            'tile-move-left-global': () => ext.move_global(0),
            'tile-move-up-global': () => ext.move_global(1),
            'tile-move-right-global': () => ext.move_global(2),
            'tile-move-down-global': () => ext.move_global(3),
            'kelp-monitor-left': () => ext.move_monitor(Meta.DisplayDirection.LEFT),
            'kelp-monitor-right': () => ext.move_monitor(Meta.DisplayDirection.RIGHT),
            'kelp-monitor-up': () => ext.move_monitor(Meta.DisplayDirection.UP),
            'kelp-monitor-down': () => ext.move_monitor(Meta.DisplayDirection.DOWN),
            'kelp-workspace-up': () => ext.move_workspace(Meta.MotionDirection.UP),
            'kelp-workspace-down': () => ext.move_workspace(Meta.MotionDirection.DOWN),
        };
        this.window = this.window_focus;
    }

    sync(ext) {
        if (ext.settings.enable_shortcuts()) {
            // The stock accelerators go first, so ours own them outright.
            this.wm.apply();
            this.enable(this.global);
            if (!ext.tiler?.window) this.enable(this.window);
        } else {
            this.disable(this.global);
            this.disable(this.window);
            this.wm.restore();
        }
        return this;
    }

    enable(keybindings) {
        for (const name of Object.keys(keybindings)) {
            if (this.active_bindings.has(name)) {
                Main.wm.removeKeybinding(name);
            }
            Main.wm.addKeybinding(
                name,
                this.ext.settings.ext,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL,
                keybindings[name],
            );
            this.active_bindings.add(name);
        }
        return this;
    }

    disable(keybindings) {
        const targets = keybindings ? Object.keys(keybindings) : Array.from(this.active_bindings);
        for (const name of targets) {
            if (this.active_bindings.has(name)) {
                Main.wm.removeKeybinding(name);
                this.active_bindings.delete(name);
            }
        }
        // Only the call that drops every binding restores the stock ones: the
        // management mode swaps its own set in and out while kelp stays on.
        if (!keybindings) this.wm.restore();
        return this;
    }
}

export function switch_mode(ext, mode) {
    if (ext._switching_mode) return;
    const target = TILING_MODES.includes(mode) ? mode : 'octopus';
    const unchanged = ext.mode === target && Boolean(ext.auto_tiler) === (target !== 'otter');
    if (unchanged) {
        ext.indicator?.sync_mode(target);
        return;
    }
    ext._switching_mode = true;
    try {
        const focused = ext.focus_window();
        const ordered = ordered_tilable_windows(ext);
        log.debug(`[kelp] switch ${ext.mode} -> ${target} order=${ordered.map((w) => w.entity).join('|')}`);
        if (ext.mode === 'otter') {
            for (const [, win] of ext.windows.iter()) win.floating_rect = win.rect();
        }
        ext._destroy_auto_tiler();
        ext.mode = target;
        ext.auto_tiler = ext._create_tiler_for_mode(target);
        ext.settings.set_tiling_mode(target);
        set_edge_tiling(ext, target === 'otter');
        ext.indicator?.sync_mode(target);
        ext.keybindings.sync(ext);
        for (const [, win] of ext.windows.iter()) {
            if (win.meta?.minimized) continue;
            const actor = win.meta?.get_compositor_private?.();
            actor?.[is_on_active_workspace(win, ext) ? 'show' : 'hide']?.();
        }
        if (ext.auto_tiler) {
            for (const win of ordered) {
                if (win.is_tilable(ext) && !win.meta?.minimized) ext.auto_tiler.auto_tile(ext, win, true);
            }
            ext.auto_tiler.retile_all(ext);
            if (focused && !focused.meta?.minimized && ext.auto_tiler.is_seahorse) {
                ext.auto_tiler.on_focused(ext, focused);
            }
        } else {
            cascade_otter_windows(ext, focused);
        }
        const focusable = focused && !focused.meta?.minimized && is_on_active_workspace(focused, ext);
        if (focusable) ext.register_fn(() => focused.activate(ext, false));
        ext.show_border_on_focused();
    } finally {
        ext._switching_mode = false;
    }
}
