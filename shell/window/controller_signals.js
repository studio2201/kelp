// SPDX-License-Identifier: GPL-3.0-or-later
// Mutter display, workspace-manager, overview, and grab-op signal handlers for `Ext`.

import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { GrabOp, is_keyboard_op, is_move_op, is_resize_op } from '../../core/engine/geom/movement.js';
import { Orientation } from '../../core/engine/geom/rectangle.js';
import { on_active_workspace } from '../../core/engine/geom/workspace.js';
import { NodeKind } from '../../core/engine/octopus/node.js';
import { cursor_placement } from '../../core/engine/octopus/octopus_tiler.js';
import { set_log_level } from '../../core/ui/settings/log.js';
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

export function on_grab_start(ext, meta_win, op) {
    const win = ext.get_window(meta_win);
    if (!win) return;
    win.grab = true;
    win.prev_rect = win.rect();
    cancel_drag_signal(ext);
    ext.grab_op = new GrabOp(win.entity, win.prev_rect);
    ext.size_signals_block(win);

    if (
        Main.overview.visible || is_keyboard_op(op) || is_resize_op(op) ||
        !ext.auto_tiler || ext.auto_tiler.is_seahorse || !win.is_tilable(ext)
    ) {
        return;
    }

    const workspace = ext.active_workspace();
    ext.drag_signal = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => {
        ext.overlay.visible = false;
        if (!win.grab || !ext.auto_tiler || !ext.grab_op || ext.grab_op.entity !== win.entity) {
            ext.drag_signal = null;
            return GLib.SOURCE_REMOVE;
        }
        const [cursor, monitor] = ext.cursor_status();
        let attach_to = null;
        for (const found of ext.windows_at_pointer(cursor, monitor, workspace)) {
            if (found !== win && ext.auto_tiler.attached.contains(found.entity)) {
                attach_to = found;
                break;
            }
        }
        const fork = ext.auto_tiler.get_parent_fork(win.entity);
        if (!fork) return GLib.SOURCE_CONTINUE;
        const windowless = ext.auto_tiler.largest_on_workspace(ext, monitor, workspace) === null;
        if (attach_to === null && fork.left.inner.kind === NodeKind.WINDOW && fork.right?.inner.kind === NodeKind.WINDOW) {
            const attaching = fork.left.is_window(win.entity)
                ? fork.right.inner.entity
                : fork.left.inner.entity;
            attach_to = ext.windows.get(attaching);
        }
        let area = null;
        let monitor_attachment = false;
        if (windowless) {
            area = ext.monitor_work_area(monitor);
            area.x += ext.gap_outer; area.y += ext.gap_outer;
            area.width -= ext.gap_outer * 2; area.height -= ext.gap_outer * 2;
            monitor_attachment = true;
        } else if (attach_to) {
            const is_sibling = ext.auto_tiler.windows_are_siblings(win.entity, attach_to.entity);
            area = win.stack === null && is_sibling ? fork.area : attach_to.meta.get_frame_rect();
        } else {
            return GLib.SOURCE_CONTINUE;
        }
        const result = monitor_attachment ? null : cursor_placement(ext, area, cursor);
        if (!result) {
            ext.set_overlay(area);
            ext.overlay.visible = true;
            return GLib.SOURCE_CONTINUE;
        }
        const { orientation, swap } = result;
        const hw = Math.floor(area.width / 2), hh = Math.floor(area.height / 2);
        const [ox, oy, ow, oh] =
            orientation === Orientation.HORIZONTAL
                ? swap ? [area.x, area.y, hw, area.height] : [area.x + hw, area.y, hw, area.height]
                : swap ? [area.x, area.y, area.width, hh] : [area.x, area.y + hh, area.width, hh];
        ext.set_overlay({ x: ox, y: oy, width: ow, height: oh });
        ext.overlay.visible = true;
        return GLib.SOURCE_CONTINUE;
    });
    GLib.Source.set_name_by_id(ext.drag_signal, '[kelp] drag-overlay-preview');
}

export function on_grab_end(ext, meta_win, op) {
    cancel_drag_signal(ext);
    ext.overlay.visible = false;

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

    if (ext.auto_tiler.is_seahorse) {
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
    connect(display, 'grab-op-begin', (_d, win, op) => on_grab_start(ext, win, op));
    connect(display, 'grab-op-end', (_d, win, op) => on_grab_end(ext, win, op));
    attach_display_signals(ext, connect, display);
    // The focused item may be a modal dialog (the app launcher), which is not a
    // Meta.Window; the active hint follows the key focus to mark it.
    connect(global.stage, 'notify::key-focus',
        () => ext.register_fn(() => ext.show_border_on_focused()));
    connect(Main.layoutManager, 'monitors-changed', () => update_display_configuration(ext, false));

    connect(wsm, 'active-workspace-changed', () => {
        ext.hide_all_borders();
        ext.auto_tiler?.sync_workspace_visibility?.(ext);
        if (ext.auto_tiler?.is_seahorse) ext.auto_tiler.retile_all(ext);
        const win = ext.focus_window();
        // The window focused before the switch may live on the workspace just left.
        const prev = ext.prev_focused[1] ? ext.windows.get(ext.prev_focused[1]) : null;
        if (prev && !on_active_workspace(prev, ext)) ext.prev_focused[1] = null;
        if (win && on_active_workspace(win, ext)) ext.on_focused(win);
    });

    if (Main.overview) {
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
    }

    if (Main.sessionMode) {
        connect(Main.sessionMode, 'updated', () => { if (Main.sessionMode.isLocked) ext.exit_modes(); });
    }

    attach_settings_signals(ext, connect);
}

function attach_settings_signals(ext, connect) {
    const s = ext.settings.ext;
    connect(s, 'changed::enable-shortcuts', () => {
        ext.keybindings.sync(ext);
        ext.indicator?.shortcuts?.setToggleState(ext.settings.enable_shortcuts());
    });
    if (s.settings_schema.has_key('tiling-mode')) {
        connect(s, 'changed::tiling-mode', () => ext.set_mode(ext.settings.tiling_mode()));
    }
    connect(s, 'changed::tile-by-default', () => {
        if (ext.settings.tile_by_default()) {
            if (ext.mode === 'otter') ext.set_mode('octopus');
        } else if (ext.mode !== 'otter') {
            ext.set_mode('otter');
        }
    });
    connect(s, 'changed::gap-inner', () => {
        const gap = ext.settings.gap_inner();
        set_gap_inner(ext, gap);
        ext.indicator?.entry_gaps?.set_text(String(gap));
        ext.retile_workspace();
    });
    connect(s, 'changed::gap-outer', () => {
        set_gap_outer(ext, ext.settings.gap_outer());
        ext.retile_workspace();
    });
    connect(s, 'changed::smart-gaps', () => {
        ext.indicator?.smart_gaps?.setToggleState(ext.settings.smart_gaps());
        ext.retile_workspace();
    });
    connect(s, 'changed::active-hint', () => {
        ext.indicator?.active_hint?.setToggleState(ext.settings.active_hint());
        ext.show_border_on_focused();
    });
    connect(s, 'changed::active-hint-border-radius', () => {
        ext.indicator?.border_radius?.set_text(String(ext.settings.active_hint_border_radius()));
        ext.show_border_on_focused();
    });
        if (s.settings_schema.has_key('active-hint-size')) {
        connect(s, 'changed::active-hint-size', () => {
            ext.indicator?.border_size?.set_text(String(ext.settings.active_hint_size()));
            ext.show_border_on_focused();
        });
    }
    if (s.settings_schema.has_key('hint-color-rgba')) {
        connect(s, 'changed::hint-color-rgba', () => { sync_accent_styles(ext); ext.show_border_on_focused(); });
    }
    connect(s, 'changed::log-level', () => set_log_level(ext.settings.log_level()));
    if (ext.settings.int) {
        connect(ext.settings.int, 'changed::gtk-theme', () => load_theme(ext));
        if (ext.settings.int.settings_schema.has_key('color-scheme')) {
            connect(ext.settings.int, 'changed::color-scheme', () => load_theme(ext));
        }
    }
    if (ext.settings.a11y?.settings_schema?.has_key('high-contrast')) {
        connect(ext.settings.a11y, 'changed::high-contrast', () => load_theme(ext));
    }
}
