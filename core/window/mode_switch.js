// SPDX-License-Identifier: GPL-3.0-or-later
// Tiling mode switching and the window ordering it relies on.

import { TILING_MODES } from '../../shell/ui/settings/gsettings.js';
import { cascade_otter_windows, is_on_active_workspace } from '../engine/otter/otter_tiler.js';
import { set_edge_tiling } from '../../shell/window/controller_display.js';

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
