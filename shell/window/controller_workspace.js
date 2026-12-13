// SPDX-License-Identifier: GPL-3.0-or-later
// Workspace indexing, directional focus, monitor/workspace moves, and tiling-mode switching.

import Meta from 'gi://Meta';
import * as Ecs from '../../core/engine/ecs/world.js';
import { cursor_rect } from '../../core/engine/geom/focus.js';
import { next_width_preset, normalize_column_weights } from '../../core/engine/geom/rectangle.js';
import * as log from '../../core/engine/ecs/events.js';
import { focus_in_strip, move_in_strip } from '../../core/engine/seahorse/seahorse_tiler.js';
import { promote_to_master } from '../../core/engine/octopus/forest_resize.js';
import { NodeKind } from '../../core/engine/octopus/node.js';
import { TILING_MODES } from '../ui/settings/gsettings.js';
import {
    cascade_otter_windows, is_on_active_workspace, ordered_tilable_windows, snap_otter_window, strip_viewport,
} from '../../core/engine/tilers.js';
import { set_edge_tiling } from './controller_display.js';

export function active_workspace() { return global.workspace_manager.get_active_workspace_index(); }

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
    const cursor = cursor_rect(), n_monitors = global.display.get_n_monitors();
    for (let i = 0; i < n_monitors; i += 1) {
        const geom = global.display.get_monitor_geometry(i);
        if (geom && cursor.x >= geom.x && cursor.x < geom.x + geom.width &&
            cursor.y >= geom.y && cursor.y < geom.y + geom.height) return [cursor, i];
    }
    return [cursor, global.display.get_current_monitor()];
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
        const next_idx = stack ? stack.active_id + (dir === 'left' ? -1 : 1) : -1;
        const tab = stack && next_idx >= 0 && next_idx < stack.tabs.length ? stack.tabs[next_idx] : null;
        const target = tab ? ext.windows.get(tab.entity) : null;
        if (target) {
            stack.activate(tab.entity);
            target.activate(true);
            ext.on_focused(target);
            return;
        }
    }
    const target = win ? ext.focus_selector[dir](ext, win) : null;
    if (target) {
        target.activate(true);
        ext.on_focused(target);
    }
}

export function on_focused(ext, win) {
    if (!win) return;
    ext.size_signals_unblock(win);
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
    const win = ext.focus_window();
    if (!win) return;
    const current_mon = win.meta.get_monitor();
    const next_mon = global.display.get_monitor_neighbor_index(current_mon, direction);
    if (next_mon < 0 || next_mon === current_mon) return;
    win.meta.move_to_monitor(next_mon);
    ext.register_fn(() => {
        if (win.meta.get_monitor() !== current_mon && ext.monitors.get(win.entity)?.[0] === current_mon) {
            win.window_changed();
        }
        win.activate(true);
    });
}

export function move_window_to_workspace(ext, direction) {
    const win = ext.focus_window(), wsm = global.workspace_manager;
    if (!win) return;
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
        } else return;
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
        Object.assign(ext, { mode: target, auto_tiler: ext._create_tiler_for_mode(target) });
        ext.settings.set_tiling_mode(target);
        set_edge_tiling(ext, target === 'otter');
        ext.indicator?.sync_mode(target);
        if (target !== 'seahorse') {
            for (const [, win] of ext.windows.iter()) {
                if (!win.meta?.minimized && !(win.stack_Previously_hidden = false)) {
                    win.meta?.get_compositor_private?.()?.show?.();
                }
            }
        }
        if (ext.auto_tiler) {
            for (const win of ordered) {
                if (win.is_tilable(ext) && !win.meta?.minimized) ext.auto_tiler.auto_tile(ext, win, true, false);
            }
            ext.auto_tiler.retile_all(ext);
            if (focused && !focused.meta?.minimized && ext.auto_tiler.is_seahorse) {
                ext.auto_tiler.on_focused(ext, focused);
            }
        } else cascade_otter_windows(ext, focused);
        if (focused && !focused.meta?.minimized && is_on_active_workspace(focused, ext)) {
            ext.register_fn(() => focused.activate(false));
        }
        ext.show_border_on_focused();
    } finally { ext._switching_mode = false; }
}

export function move_global(ext, dir) {
    log.debug(`[kelp] move_global dir=${dir} seahorse=${Boolean(ext.auto_tiler?.is_seahorse)}`);
    if (ext.auto_tiler?.is_seahorse) move_in_strip(ext, ['left', 'up', 'right', 'down'][dir]);
    else if (!ext.auto_tiler) snap_otter_window(ext, dir);
    else ext.tiler[['move_left', 'move_up', 'move_right', 'move_down'][dir]](ext, ext.focus_window()?.entity);
}

export function cycle_column_width(ext) {
    const tiler = ext.auto_tiler, win = ext.focus_window();
    if (!tiler?.is_seahorse || !win || !tiler.attached.contains(win.entity)) return false;
    const strip = tiler._get_strip(ext.workspace_id(win));
    const idx = strip ? strip.cols.findIndex((e) => Ecs.entity_eq(e, win.entity)) : -1;
    if (!strip || strip.cols.length <= 1 || idx === -1) return false;
    strip.active = idx;
    const ekey = tiler._entity_key(win.entity), is_full = tiler.full_width.has(ekey);
    if (is_full) tiler.full_width.delete(ekey);
    tiler._sync_scroll(strip);
    const vp = strip_viewport(tiler, ext, strip), vis = strip.cols.slice(vp.vis0, vp.vis_end + 1);
    const f_idx = vis.findIndex((e) => Ecs.entity_eq(e, win.entity));
    const weights = vis.map((e) => Math.max(0.1, Math.min(12, tiler._weight(e))));
    const sum_w = weights.reduce((a, b) => a + b, 0);
    const next_ratio = next_width_preset(is_full || f_idx === -1 ? 1.0 : weights[f_idx] / Math.max(0.01, sum_w));
    if (next_ratio >= 0.99) tiler.full_width.add(ekey);
    else if (f_idx !== -1) normalize_column_weights(weights, f_idx, next_ratio).forEach((w, i) =>
        tiler.ratios.set(tiler._entity_key(vis[i]), w));
    tiler.arrange_strip(ext, strip);
    ext.register_fn?.(() => (win.activate(true), ext.show_border_on_focused?.()));
    return true;
}

export function promote_to_master_action(ext) {
    const tiler = ext.auto_tiler, win = ext.focus_window();
    if (!tiler || !win || !tiler.attached.contains(win.entity)) return false;
    if (tiler.is_seahorse) {
        const strip = tiler._get_strip(ext.workspace_id(win));
        const idx = strip ? strip.cols.findIndex((e) => Ecs.entity_eq(e, win.entity)) : -1;
        if (!strip || idx < 0 || (idx === 0 && strip.scroll === 0)) return false;
        if (idx > 0) strip.cols.unshift(...strip.cols.splice(idx, 1));
        Object.assign(strip, { active: 0, scroll: 0 });
        tiler.arrange_strip(ext, strip);
        ext.register_fn?.(() => (win.activate(true), ext.show_border_on_focused?.()));
        return true;
    }
    if (!promote_to_master(tiler.forest, win)) return false;
    const tl_e = tiler.forest.find_toplevel(ext.workspace_id(win)), tl_fk = tl_e ? tiler.forest.forks.get(tl_e) : null;
    if (tl_fk) {
        for (const n of tiler.forest.iter(tl_e)) {
            const w = n.inner.kind === NodeKind.WINDOW ? ext.windows.get(n.inner.entity) : null;
            if (!w) continue;
            Object.assign(w, { stack: null, stack_Previously_hidden: false });
            if (is_on_active_workspace(w, ext)) w.meta?.get_compositor_private?.()?.show?.();
        }
        tiler.tile(ext, tl_fk, tl_fk.area);
    }
    ext.register_fn?.(() => (win.activate(true), ext.show_border_on_focused?.()));
    return true;
}
