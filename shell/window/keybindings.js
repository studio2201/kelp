// SPDX-License-Identifier: GPL-3.0-or-later
// WM keybinding manager registering and removing GNOME Shell shortcuts, plus the tiling-mode switch.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { TILING_MODES } from '../../shell/ui/settings/gsettings.js';
import { cascade_otter_windows, is_on_active_workspace } from '../../core/engine/tilers.js';
import { set_edge_tiling } from '../../shell/window/controller_display.js';

export class Keybindings {
    constructor(ext) {
        this.ext = ext;
        this.active_bindings = new Set();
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
            this.enable(this.global);
            if (!ext.tiler?.window) this.enable(this.window);
        } else {
            this.disable(this.global);
            this.disable(this.window);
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
        return this;
    }
}

export function ordered_tilable_windows(ext, target = null, focused = ext.focus_window()) {
    const order = [];
    if (ext.auto_tiler?.is_seahorse) {
        const seen = new Set();
        for (const strip of ext.auto_tiler.strips.values()) {
            for (const e of strip.cols) {
                const w = ext.windows.get(e);
                if (w) {
                    order.push(w);
                    seen.add(w);
                }
            }
        }
        for (const [, w] of ext.windows.iter()) if (!seen.has(w)) order.push(w);
    } else {
        order.push(...Array.from(ext.windows.values()).sort((a, b) =>
            (a.workspace_id() - b.workspace_id()) || (a.meta.get_monitor() - b.meta.get_monitor()) ||
            (a.rect().x - b.rect().x) || (a.rect().y - b.rect().y)));
    }
    if (target !== 'seahorse' && focused && order.indexOf(focused) > 0) {
        order.splice(order.indexOf(focused), 1);
        order.unshift(focused);
    }
    return order;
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
        const ordered = ordered_tilable_windows(ext, target, focused);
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
