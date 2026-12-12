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
// Mutter keeps exactly one binding per (keycode, modifier) and re-indexes the
// whole table from the preferences whenever a keybinding setting changes, so
// two bindings that share a chord fight over one slot and the winner is the
// one the hash table hands over last - it can change on any rebuild. These are
// the stock accelerators that share a chord with kelp: GNOME 51 added
// toggle-tiled-left and toggle-tiled-right on plain <Super>Left/Right.
const CLAIMED = Object.freeze({
    'org.gnome.desktop.wm.keybindings': {
        'maximize': ['<Super>Up'], 'unmaximize': ['<Super>Down'], 'minimize': ['<Super>h'],
        'move-to-monitor-left': ['<Super><Shift>Left'], 'move-to-monitor-right': ['<Super><Shift>Right'],
        'move-to-monitor-up': ['<Super><Shift>Up'], 'move-to-monitor-down': ['<Super><Shift>Down'],
        'switch-to-workspace-left': ['<Super><Control>Left', '<Super><Control>Up',
            '<Super><Control>h', '<Super><Control>k'],
        'switch-to-workspace-right': ['<Super><Control>Right', '<Super><Control>Down',
            '<Super><Control>l', '<Super><Control>j'],
        'move-to-workspace-left': ['<Super><Shift><Control>Left', '<Super><Shift><Control>Up',
            '<Super><Shift><Control>h', '<Super><Shift><Control>k', '<Super><Shift>Page_Up'],
        'move-to-workspace-right': ['<Super><Shift><Control>Right', '<Super><Shift><Control>Down',
            '<Super><Shift><Control>l', '<Super><Shift><Control>j', '<Super><Shift>Page_Down'],
    },
    'org.gnome.mutter.keybindings': {
        'toggle-tiled-left': ['<Super>Left'], 'toggle-tiled-right': ['<Super>Right'],
    },
    'org.gnome.shell.keybindings': { 'toggle-quick-settings': ['<Super>s'] },
});
const SNAPSHOT_KEY = 'wm-overrides';

function norm_accel(s) { return String(s).replace(/<(?:Primary|Ctrl)>/gi, '<Control>'); }
function same_accels(a, b) { return a.length === b.length && a.every((v, i) => v === b[i]); }

// The snapshot used to be a flat map of the org.gnome.desktop.wm.keybindings
// keys; it is nested by schema now.
function normalize_snapshot(raw) {
    const out = {};
    for (const [key, value] of Object.entries(raw ?? {})) {
        if (Array.isArray(value)) {
            out[WM_SCHEMA] ??= {};
            out[WM_SCHEMA][key] = value;
        } else if (value && typeof value === 'object') {
            out[key] = value;
        }
    }
    return out;
}

// The stock accelerators are Mutter builtins: they cannot be removed through
// Main.wm.removeKeybinding and there is no priority to outrank them with. The
// only way to take one away from Mutter is to clear it in the GSettings key.
export class WmOverrides {
    constructor(settings) {
        this.settings = settings;
        this.schemas = new Map();
        this.originals = null;
    }

    _schema(id) {
        if (!this.schemas.has(id)) {
            try {
                this.schemas.set(id, new Gio.Settings({ schema_id: id }));
            } catch (err) {
                log.warn(`[kelp] the stock schema ${id} is not there: ${err}`);
            }
        }
        return this.schemas.get(id);
    }

    _snapshot() {
        try {
            return normalize_snapshot(JSON.parse(this.settings.get_string(SNAPSHOT_KEY) || '{}'));
        } catch (err) {
            log.warn(`[kelp] the accelerator snapshot is unreadable: ${err}`);
            return {};
        }
    }

    _write_snapshot(value) {
        this.settings.set_string(SNAPSHOT_KEY, JSON.stringify(value));
    }

    apply() {
        const snapshot = this._snapshot(), originals = {}, pending = [];
        // The snapshot keeps every accelerator we took away: a key this pass
        // does not touch is still ours to put back, one the user changed is
        // theirs and must survive.
        for (const [id, values] of Object.entries(snapshot)) originals[id] = { ...values };
        for (const [id, keys] of Object.entries(CLAIMED)) {
            const settings = this._schema(id);
            if (!settings) continue;
            for (const [key, claimed] of Object.entries(keys)) {
                const live = settings.get_strv(key), norm_set = new Set(claimed.map(norm_accel));
                const next = live.filter((accel) => !norm_set.has(norm_accel(accel)));
                const prior = snapshot[id]?.[key];
                const override = prior ? prior.filter((accel) => !norm_set.has(norm_accel(accel))) : null;
                // our override is still in place: the original stays ours to put back.
                const ours = prior && override && same_accels(live, override) ? prior : null;
                if (prior && !ours) delete originals[id]?.[key];
                if (same_accels(live, next)) continue;
                originals[id] ??= {};
                originals[id][key] = ours ?? live;
                pending.push({ settings, key, next });
            }
        }
        // The snapshot goes down before the first accelerator is touched: if
        // the session dies half way through, the next enable still knows what
        // the stock accelerators used to be and can put them back.
        this._write_snapshot(originals);
        for (const { settings, key, next } of pending) settings.set_strv(key, next);
        this.originals = originals;
        log.debug(`[kelp] the stock accelerators of ${Object.keys(originals).join(',')} are suppressed`);
    }

    restore() {
        const originals = this.originals ?? this._snapshot();
        if (Object.keys(originals).length === 0) return;
        for (const [id, values] of Object.entries(originals)) {
            const settings = this._schema(id);
            if (!settings) continue;
            for (const [key, value] of Object.entries(values)) settings.set_strv(key, value);
        }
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
        this.global = { 'tile-enter': () => ext.tiler.enter(ext) };
        this.window_focus = {
            'focus-left': () => ext.focus_left(), 'focus-down': () => ext.focus_down(),
            'focus-up': () => ext.focus_up(), 'focus-right': () => ext.focus_right(),
            'tile-orientation': () => {
                const win = ext.focus_window();
                if (win && ext.auto_tiler) {
                    ext.auto_tiler.toggle_orientation(ext, win); ext.register_fn(() => win.activate(ext, true));
                }
            },
            'toggle-floating': () => ext.toggle_floating(), 'toggle-tiling': () => ext.toggle_tiling(),
            'toggle-stacking-global': () => ext.auto_tiler?.toggle_stacking(ext),
            'tile-move-left-global': () => ext.move_global(0), 'tile-move-up-global': () => ext.move_global(1),
            'tile-move-right-global': () => ext.move_global(2), 'tile-move-down-global': () => ext.move_global(3),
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
            Main.wm.addKeybinding(name, this.ext.settings.ext, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL, keybindings[name]);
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
            actor?.[target === 'otter' || is_on_active_workspace(win, ext) ? 'show' : 'hide']?.();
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
