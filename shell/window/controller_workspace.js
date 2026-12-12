// SPDX-License-Identifier: GPL-3.0-or-later
// Workspace indexing, directional focus, monitor/workspace moves, and tiling-mode switching.

import Meta from 'gi://Meta';
import * as Ecs from '../../core/engine/ecs/world.js';
import { cursor_rect } from '../../core/engine/geom/focus.js';
import * as log from '../../core/engine/ecs/events.js';
import { focus_in_strip, move_in_strip } from '../../core/engine/seahorse/seahorse_tiler.js';
import { NodeKind } from '../../core/engine/octopus/node.js';
import { TILING_MODES } from '../ui/settings/gsettings.js';
import {
    cascade_otter_windows, is_on_active_workspace, ordered_tilable_windows, snap_otter_window,
} from '../../core/engine/tilers.js';
import { set_edge_tiling } from './controller_display.js';

export function active_workspace() {
    const wsm = global.workspace_manager;
    return wsm ? wsm.get_active_workspace_index() : 0;
}

export function should_ignore_workspace(ext, monitor) {
    return ext.settings.workspaces_only_on_primary() && monitor !== global.display.get_primary_monitor();
}

export function workspace_id(ext, window = null) {
    const id = window
        ? [window.meta.get_monitor(), window.workspace_id()]
        : [ext.active_monitor(), active_workspace()];
    if (should_ignore_workspace(ext, id[0])) id[1] = 0;
    id[0] = Math.max(0, id[0]);
    id[1] = Math.max(0, id[1]);
    return id;
}

export function previously_focused(ext, active) {
    for (const idx of [1, 0]) {
        const prev = ext.prev_focused[idx];
        if (prev && !Ecs.entity_eq(active.entity, prev)) return prev;
    }
    return null;
}

export function cursor_status() {
    const cursor = cursor_rect(), n_monitors = global.display ? global.display.get_n_monitors() : 0;
    for (let i = 0; i < n_monitors; i += 1) {
        const geom = global.display.get_monitor_geometry(i);
        if (geom && cursor.x >= geom.x && cursor.x < geom.x + geom.width &&
            cursor.y >= geom.y && cursor.y < geom.y + geom.height) return [cursor, i];
    }
    return [cursor, global.display ? global.display.get_current_monitor() : 0];
}

export function* windows_at_pointer(ext, cursor, monitor, workspace) {
    const ignore_ws = should_ignore_workspace(ext, monitor);
    for (const entity of ext.monitors.find((m) => m[0] === monitor && (ignore_ws || m[1] === workspace))) {
        const win = ext.windows.with(entity, (w) => {
            if (w.stack_Previously_hidden || w.meta.minimized || w.meta.get_compositor_private()?.visible === false) {
                return null;
            }
            return w.is_tilable(ext) && w.rect().contains(cursor) ? w : null;
        });
        if (win) yield win;
    }
}

export function active_window_list(ext) {
    const ws = global.workspace_manager.get_active_workspace();
    if (!ws) return [];
    const matched = [];
    for (const win of global.display.get_tab_list(Meta.TabList.NORMAL_ALL, ws)) {
        const sw = ext.get_window(win);
        if (sw) matched.push(sw);
    }
    return matched;
}

export function focus_direction(ext, dir) {
    log.debug(`[kelp] focus ${dir} seahorse=${Boolean(ext.auto_tiler?.is_seahorse)}`);
    if (ext.auto_tiler?.is_seahorse) {
        focus_in_strip(ext, dir);
        return;
    }
    const win = ext.focus_window();
    if ((dir === 'left' || dir === 'right') && win && win.stack !== null && ext.auto_tiler) {
        const stack = ext.auto_tiler.forest.stacks.get(win.stack);
        let next_idx = -1;
        if (stack) next_idx = stack.active_id + (dir === 'left' ? -1 : 1);
        const tab = stack && next_idx >= 0 && next_idx < stack.tabs.length ? stack.tabs[next_idx] : null;
        if (tab) {
            stack.activate(tab.entity);
            const target = ext.windows.get(tab.entity);
            if (target) {
                target.activate(ext, true);
                ext.on_focused(target);
                return;
            }
        }
    }
    if (!win) return;
    const target = ext.focus_selector[dir](ext, win);
    if (target) {
        target.activate(ext, true);
        ext.on_focused(target);
    }
}

export function on_focused(ext, win) {
    if (!win) return;
    ext.size_signals_unblock(win);
    const prev_entity = ext.focused_window_entity();
    if (prev_entity && !Ecs.entity_eq(prev_entity, win.entity)) ext.windows.get(prev_entity)?.hide_border();
    ext.prev_focused = [ext.prev_focused[1], win.entity];
    win.show_border(ext);
    if (!ext.auto_tiler || !win.is_tilable(ext)) return;
    if (ext.auto_tiler.is_seahorse) {
        ext.auto_tiler.on_focused(ext, win);
        return;
    }
    const entity = ext.auto_tiler.attached.get(win.entity);
    const fork = entity ? ext.auto_tiler.forest.forks.get(entity) : null;
    if (!fork) return;
    let n = null;
    if (fork.left.is_in_stack(win.entity)) n = fork.left;
    else if (fork.right?.is_in_stack(win.entity)) n = fork.right;
    if (n && n.inner.kind === NodeKind.STACK) ext.auto_tiler.forest.stacks.get(n.inner.idx)?.activate(win.entity);
}

export function move_window_to_monitor(ext, direction) {
    const win = ext.focus_window(), display = global.display;
    if (!win || !display) return;
    const current_mon = win.meta.get_monitor();
    const next_mon = display.get_monitor_neighbor_index(current_mon, direction);
    if (next_mon < 0 || next_mon === current_mon) return;
    win.meta.move_to_monitor(next_mon);
    ext.register_fn(() => {
        if (win.meta.get_monitor() !== current_mon && ext.monitors.get(win.entity)?.[0] === current_mon) {
            win.window_changed();
        }
        win.activate(ext, true);
    });
}

export function move_window_to_workspace(ext, direction) {
    const win = ext.focus_window(), wsm = global.workspace_manager;
    if (!win || !wsm) return;
    const current_ws = win.meta.get_workspace();
    if (!current_ws) return;
    let dir = direction;
    if (wsm.layout_rows !== -1) {
        if (dir === Meta.MotionDirection.UP) dir = Meta.MotionDirection.LEFT;
        else if (dir === Meta.MotionDirection.DOWN) dir = Meta.MotionDirection.RIGHT;
    }
    let target_ws = current_ws.get_neighbor(dir);
    if (!target_ws || target_ws === current_ws) {
        const last = dir === Meta.MotionDirection.DOWN || dir === Meta.MotionDirection.RIGHT;
        if (last && current_ws.index() === wsm.get_n_workspaces() - 1) {
            target_ws = wsm.append_new_workspace(false, global.get_current_time());
        } else {
            return;
        }
    }
    win.meta.change_workspace_by_index(target_ws.index(), false);
    target_ws.activate_with_focus(win.meta, global.get_current_time());
}

export function switch_mode(ext, mode) {
    if (ext._switching_mode) return;
    const target = TILING_MODES.includes(mode) ? mode : 'octopus';
    if (ext.mode === target && Boolean(ext.auto_tiler) === (target !== 'otter')) {
        ext.indicator?.sync_mode(target);
        return;
    }
    ext._switching_mode = true;
    try {
        const focused = ext.focus_window(), ordered = ordered_tilable_windows(ext);
        log.debug(`[kelp] switch ${ext.mode} -> ${target} order=${ordered.map((w) => w.entity).join('|')}`);
        if (ext.mode === 'otter') for (const [, win] of ext.windows.iter()) win.floating_rect = win.rect();
        ext._destroy_auto_tiler();
        ext.mode = target;
        ext.auto_tiler = ext._create_tiler_for_mode(target);
        ext.settings.set_tiling_mode(target);
        set_edge_tiling(ext, target === 'otter');
        ext.indicator?.sync_mode(target);
        ext.keybindings.sync(ext);
        if (target !== 'seahorse') {
            for (const [, win] of ext.windows.iter()) {
                if (win.meta?.minimized) continue;
                win.stack_Previously_hidden = false;
                win.meta?.get_compositor_private?.()?.show?.();
            }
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
        if (focused && !focused.meta?.minimized && is_on_active_workspace(focused, ext)) {
            ext.register_fn(() => focused.activate(ext, false));
        }
        ext.show_border_on_focused();
    } finally {
        ext._switching_mode = false;
    }
}

export function move_global(ext, dir) {
    log.debug(`[kelp] move_global dir=${dir} seahorse=${Boolean(ext.auto_tiler?.is_seahorse)}`);
    if (ext.auto_tiler?.is_seahorse) {
        move_in_strip(ext, ['left', 'up', 'right', 'down'][dir]);
        return;
    }
    if (!ext.auto_tiler) {
        snap_otter_window(ext, dir);
        return;
    }
    ext.tiler[['move_left', 'move_up', 'move_right', 'move_down'][dir]](ext, ext.focus_window()?.entity);
}
