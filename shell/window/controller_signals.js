// SPDX-License-Identifier: GPL-3.0-or-later
// Mutter display, workspace-manager, overview, and grab-op signal handlers for `Ext`.

import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { GrabOp, is_keyboard_op, is_resize_op, is_move_op, on_active_workspace } from '../../core/engine/geom/focus.js';
import { drag_overlay_rect } from '../../core/engine/grid/grid_drop.js';
import * as log from '../../core/engine/ecs/events.js';
import {
    attach_display_signals, load_theme, set_gap_inner, set_gap_outer,
    sync_accent_styles, update_display_configuration, update_scale,
} from './controller_display.js';

export function cancel_drag_signal(ext) {
    if (ext.drag_signal !== null) {
        GLib.source_remove(ext.drag_signal);
        ext.drag_signal = null;
    }
    ext.grab_op = null;
}

function on_grab_start(ext, meta_win, op) {
    const win = ext.get_window(meta_win);
    if (!win) return;
    win.grab = true;
    win.prev_rect = win.rect();
    cancel_drag_signal(ext);
    ext.grab_op = new GrabOp(win.entity, win.prev_rect);
    ext.size_signals_block(win);

    if (
        Main.overview.visible || is_keyboard_op(op) || is_resize_op(op) ||
        !ext.auto_tiler || ext.auto_tiler.is_strip || !win.is_tilable(ext)
    ) {
        return;
    }

    const active_ws = ext.active_workspace();
    let last_rect = null;
    ext.drag_signal = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => {
        try {
            if (!win.grab || !ext.auto_tiler || !ext.grab_op || ext.grab_op.entity !== win.entity) {
                ext.overlay.visible = false;
                ext.drag_signal = null;
                return GLib.SOURCE_REMOVE;
            }
            const [cursor, monitor] = ext.cursor_status();
            const workspace = ext.should_ignore_workspace(monitor) ? 0 : active_ws;
            const rect = drag_overlay_rect(ext.auto_tiler, ext, win, cursor, monitor, workspace);
            if (!rect) {
                ext.overlay.visible = false;
                last_rect = null;
                return GLib.SOURCE_CONTINUE;
            }
            if (!last_rect || last_rect.x !== rect.x || last_rect.y !== rect.y ||
                last_rect.width !== rect.width || last_rect.height !== rect.height) {
                last_rect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
                ext.set_overlay(rect);
            }
            if (!ext.overlay.visible) ext.overlay.visible = true;
            return GLib.SOURCE_CONTINUE;
        } catch (err) {
            log.warn(`drag preview error: ${err}`);
            ext.drag_signal = null;
            return GLib.SOURCE_REMOVE;
        }
    });
    GLib.Source.set_name_by_id(ext.drag_signal, '[tile] drag-overlay-preview');
}

function on_grab_end(ext, meta_win, op) {
    cancel_drag_signal(ext);
    // Keep the overlay up while modal tiling owns a window, otherwise keyboard moves no-op.
    if (!ext.tiler?.window) ext.overlay.visible = false;

    const win = ext.get_window(meta_win);
    if (!win) return;
    win.grab = false;
    ext.size_signals_unblock(win);

    if (!ext.auto_tiler || !win.is_tilable(ext)) {
        win.floating_rect = win.rect();
        win.prev_rect = null;
        return;
    }

    if (is_move_op(op)) {
        if (win.prev_rect && win.rect().eq(win.prev_rect)) {
            win.prev_rect = null;
            return;
        }
        ext.auto_tiler.on_drop(ext, win, false);
        win.prev_rect = null;
        return;
    }

    if (ext.auto_tiler.is_strip) {
        if (win.prev_rect && ext.auto_tiler.on_resize) ext.auto_tiler.on_resize(ext, win);
        else ext.auto_tiler.reflow(ext, win.entity);
        win.prev_rect = null;
        return;
    }

    if (win.prev_rect) {
        const entity = ext.auto_tiler.attached.get(win.entity);
        const fork = entity ? ext.auto_tiler.forest.forks.get(entity) : null;
        if (entity && fork) {
            const grab_op = new GrabOp(win.entity, win.prev_rect);
            const crect = win.rect();
            ext.auto_tiler.forest.resize(ext, entity, fork, win.entity, grab_op.operation(crect), crect);
            ext.auto_tiler.forest.arrange(ext, win.workspace_id());
        }
        win.prev_rect = null;
    }
}

export function attach_controller_signals(ext) {
    const connect = (obj, sig, cb) => {
        if (obj) ext.signals.push([obj, obj.connect(sig, cb)]);
    };

    const display = global.display;
    const wsm = global.workspace_manager;
    const stage_ctx = St.ThemeContext.get_for_stage(global.stage);

    connect(stage_ctx, 'notify::scale-factor', () => {
        update_scale(ext);
        ext.retile_workspace();
        ext.show_border_on_focused();
    });
    connect(stage_ctx, 'changed', () => load_theme(ext));
    connect(display, 'grab-op-begin', (_d, win, op) => on_grab_start(ext, win, op));
    connect(display, 'grab-op-end', (_d, win, op) => on_grab_end(ext, win, op));
    attach_display_signals(ext, connect, display);
    // The focused item may be a modal dialog (the app launcher), which is not a
    // Meta.Window; the active hint follows the key focus to mark it.
    connect(global.stage, 'notify::key-focus',
        () => ext.register_fn(() => ext.show_border_on_focused()));
    connect(Main.layoutManager, 'monitors-changed', () => update_display_configuration(ext, false));

    const sync_workspaces = () => {
        const drifted = [];
        for (const [, w] of ext.windows.iter()) if (w.workspace_id() !== w.known_workspace) drifted.push(w);
        if (ext.auto_tiler) for (const w of drifted) ext.auto_tiler.detach_window(ext, w.entity, false, true);
        for (const w of drifted) w.workspace_changed();
    };
    connect(wsm, 'workspace-removed', sync_workspaces);
    connect(wsm, 'workspaces-reordered', sync_workspaces);
    connect(wsm, 'active-workspace-changed', () => {
        sync_workspaces();
        ext.hide_all_borders();
        if (ext.auto_tiler) {
            ext.auto_tiler.sync_workspace_visibility?.(ext);
        } else {
            for (const [, w] of ext.windows.iter()) {
                if (!w.meta?.minimized && on_active_workspace(w, ext)) w.meta?.get_compositor_private?.()?.show?.();
            }
        }
        const win = ext.focus_window();
        // The window focused before the switch may live on the workspace just left.
        const prev = ext.prev_focused[1] ? ext.windows.get(ext.prev_focused[1]) : null;
        if (prev && !on_active_workspace(prev, ext)) ext.prev_focused[1] = null;
        if (win && on_active_workspace(win, ext)) ext.on_focused(win);
    });

    connect(Main.overview, 'showing', () => {
        ext.exit_modes();
        ext.hide_all_borders();
        ext.auto_tiler?.overview_show?.(ext, true);
    });
    connect(Main.overview, 'hiding', () => {
        ext.auto_tiler?.overview_show?.(ext, false);
        const win = ext.focus_window();
        if (win) ext.on_focused(win);
    });
    connect(Main.sessionMode, 'updated', () => {
        if (Main.sessionMode.isLocked) ext.exit_modes();
    });

    attach_settings_signals(ext, connect);
}

function attach_settings_signals(ext, connect) {
    const s = ext.settings.ext;
    connect(s, 'changed::enable-shortcuts', () => {
        ext.keybindings.sync(ext);
        ext.indicator?.shortcuts?.setToggleState(ext.settings.enable_shortcuts());
    });
    connect(s, 'changed::tiling-mode', () => ext.set_mode(ext.settings.tiling_mode()));
    connect(s, 'changed::tile-by-default', () => {
        if (ext.settings.tile_by_default()) {
            if (ext.mode === 'float') ext.set_mode('grid');
        } else if (ext.mode !== 'float') {
            ext.set_mode('float');
        }
    });
    connect(s, 'changed::gap-inner', () => {
        const gap = ext.settings.gap_inner();
        set_gap_inner(ext, gap);
        ext.indicator?.entry_gaps?.set_text(String(gap));
        if (!ext._batch_retile) ext.retile_workspace();
    });
    connect(s, 'changed::gap-outer', () => {
        set_gap_outer(ext, ext.settings.gap_outer());
        if (!ext._batch_retile) ext.retile_workspace();
    });
    connect(s, 'changed::smart-border', () => ext.show_border_on_focused());
    connect(s, 'changed::smart-gaps', () => {
        ext.indicator?.smart_gaps?.setToggleState(ext.settings.smart_gaps());
        ext.retile_workspace();
    });
    connect(s, 'changed::max-window-width', () => ext.retile_workspace());
    connect(s, 'changed::show-skip-taskbar', () => ext.reload_config());
    connect(s, 'changed::active-hint', () => {
        ext.indicator?.active_hint?.setToggleState(ext.settings.active_hint());
        ext.show_border_on_focused();
    });
    connect(s, 'changed::active-hint-border-radius', () => {
        ext.indicator?.border_radius?.set_text(String(ext.settings.active_hint_border_radius()));
        ext.invalidate_hint_style();
        ext.show_border_on_focused();
    });
    connect(s, 'changed::active-hint-size', () => {
        ext.indicator?.border_size?.set_text(String(ext.settings.active_hint_size()));
        ext.invalidate_hint_style();
        ext.show_border_on_focused();
    });
    connect(s, 'changed::hint-color-rgba', () => {
        sync_accent_styles(ext);
        ext.invalidate_hint_style();
        ext.show_border_on_focused();
    });
    connect(s, 'changed::log-level', () => log.set_log_level(ext.settings.log_level()));
    if (ext.settings.int) connect(ext.settings.int, 'changed::color-scheme', () => load_theme(ext));
    if (ext.settings.a11y) connect(ext.settings.a11y, 'changed::high-contrast', () => {
        load_theme(ext);
        ext.invalidate_hint_style();
        ext.show_border_on_focused();
    });
}

export function await_first_restack(ext, sw) {
    const entry = [global.display, 0];
    entry[1] = global.display.connect('restacked', () => {
        ext._remove_signal(entry, true);
        sw.restack_sig = null;
        sw.awaiting_first_restack = false;
        if (sw.actor_exists() && ext.auto_tiler && sw.is_tilable(ext) && !sw.meta.minimized) {
            ext.auto_tiler.auto_tile(ext, sw, false);
        }
    });
    sw.restack_sig = entry;
    ext.signals.push(entry);
}
