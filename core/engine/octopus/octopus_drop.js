// SPDX-License-Identifier: GPL-3.0-or-later
// Interactive drag-and-drop placement, window tree swapping, and unstacking.

import * as geom from '../geom/rectangle.js';
import * as node from './node.js';

function cursor_placement(ext, area, cursor) {
    const { LEFT, RIGHT, TOP, BOTTOM } = geom.Side;
    const { HORIZONTAL, VERTICAL } = geom.Orientation;
    const [, side] = geom.nearest_side(ext, [cursor.x, cursor.y], area);
    const sides = new Map([
        [LEFT, [HORIZONTAL, true]], [RIGHT, [HORIZONTAL, false]],
        [TOP, [VERTICAL, true]], [BOTTOM, [VERTICAL, false]],
    ]);
    const res = sides.get(side) ?? null;
    return res ? { orientation: res[0], swap: res[1] } : null;
}

function find_drop_target(auto_tiler, ext, win, cursor, monitor, workspace) {
    let attach_to = null;
    for (const found of ext.windows_at_pointer(cursor, monitor, workspace)) {
        if (found !== win && auto_tiler.attached.contains(found.entity)) {
            attach_to = found;
            break;
        }
    }
    const fork = auto_tiler.get_parent_fork(win.entity);
    if (!fork) return null;
    const both_windows = fork.left.inner.kind === node.NodeKind.WINDOW &&
        fork.right?.inner.kind === node.NodeKind.WINDOW;
    if (attach_to === null && both_windows) {
        const attaching = fork.left.is_window(win.entity) ? fork.right.inner.entity : fork.left.inner.entity;
        attach_to = ext.windows.get(attaching);
    }
    return { fork, attach_to };
}

// The overlay rectangle that previews where a dragged window lands: the work
// area of the monitor, the area of the fork, or the half of that area the
// cursor picks. Null when the window has no place to land.
export function drag_overlay_rect(auto_tiler, ext, win, cursor, monitor, workspace) {
    const ws = ext.should_ignore_workspace?.(monitor) ? 0 : workspace;
    const target = find_drop_target(auto_tiler, ext, win, cursor, monitor, ws);
    if (!target) return null;
    const { fork, attach_to } = target;
    if (auto_tiler.largest_on_workspace(ext, monitor, ws) === null) {
        const area = ext.monitor_work_area(monitor);
        area.x += ext.gap_outer;
        area.y += ext.gap_outer;
        area.width -= ext.gap_outer * 2;
        area.height -= ext.gap_outer * 2;
        return area;
    }
    if (!attach_to) return null;
    const is_sibling = auto_tiler.windows_are_siblings(win.entity, attach_to.entity);
    const area = win.stack === null && is_sibling ? fork.area : attach_to.meta.get_frame_rect();
    const placement = cursor_placement(ext, area, cursor);
    if (!placement) return area;
    const { orientation, swap } = placement;
    const hw = Math.floor(area.width / 2), hh = Math.floor(area.height / 2);
    if (orientation === geom.Orientation.HORIZONTAL) {
        return { x: swap ? area.x : area.x + hw, y: area.y, width: hw, height: area.height };
    }
    return { x: area.x, y: swap ? area.y : area.y + hh, width: area.width, height: hh };
}

export function attach_swap(auto_tiler, ext, a, b) {
    const a_ent = auto_tiler.attached.get(a), b_ent = auto_tiler.attached.get(b);
    const a_raw = ext.windows.get(a), b_raw = ext.windows.get(b);
    if (!a_ent || !b_ent || !a_raw || !b_raw) return;
    const a_fork = auto_tiler.forest.forks.get(a_ent), b_fork = auto_tiler.forest.forks.get(b_ent);
    if (!a_fork || !b_fork) return;
    const resolve_stacked = (ent, win) => {
        if (win.stack === null) return [ent, win, null];
        const stack_obj = ext.auto_tiler?.forest.stacks.get(win.stack);
        if (!stack_obj) return [ent, win, null];
        const next_win = ext.windows.get(stack_obj.active);
        return next_win ? [stack_obj.active, next_win, stack_obj] : null;
    };
    const res_a = resolve_stacked(a, a_raw), res_b = resolve_stacked(b, b_raw);
    if (!res_a || !res_b) return;
    const [next_a, a_win, a_stack_obj] = res_a;
    const [next_b, b_win, b_stack_obj] = res_b;
    const a_stack = a_raw.stack, b_stack = b_raw.stack;
    const a_fn = a_fork.replace_window(ext, a_win, b_win);
    const b_fn = b_fork.replace_window(ext, b_win, a_win);
    if (!a_fn || !b_fn) return;
    a_stack_obj?.deactivate(a_win);
    b_stack_obj?.deactivate(b_win);
    auto_tiler.forest.on_attach(a_ent, next_b);
    auto_tiler.forest.on_attach(b_ent, next_a);
    a_fn();
    b_fn();
    a_win.stack = b_stack;
    b_win.stack = a_stack;
    const act_ws = ext.active_workspace();
    for (const w of [a_win, b_win]) {
        if (ext.should_ignore_workspace(w.meta.get_monitor()) || w.workspace_id() === act_ws) {
            w.meta.get_compositor_private()?.show();
        }
    }
    auto_tiler.tile(ext, a_fork, a_fork.area);
    auto_tiler.tile(ext, b_fork, b_fork.area);
}

export function unstack_window(auto_tiler, ext, fork, win, toggled = false) {
    const stack_toggle = (f, branch) => {
        if (branch.inner.entities.length === 1) {
            win.stack = null;
            auto_tiler.forest.stacks.remove(branch.inner.idx)?.destroy();
            f.measure(auto_tiler.forest, ext, f.area, auto_tiler.forest.on_record());
            return node.Node.window(win.entity);
        }
        return null;
    };
    if (toggled && fork.left.is_window(win.entity)) {
        auto_tiler.stack_branch(ext, fork, win, 'left');
    } else if (fork.left.is_in_stack(win.entity)) {
        const n = stack_toggle(fork, fork.left);
        if (n) {
            fork.left = n;
            if (!fork.right) auto_tiler.forest.reassign_to_parent(fork, n);
        }
    } else if (toggled && fork.right?.is_window(win.entity)) {
        auto_tiler.stack_branch(ext, fork, win, 'right');
    } else if (fork.right?.is_in_stack(win.entity)) {
        const n = stack_toggle(fork, fork.right);
        if (n) fork.right = n;
    }
    auto_tiler.tile(ext, fork, fork.area);
}

export function on_drop(auto_tiler, ext, win, via_overview = false) {
    const [cursor, monitor] = ext.cursor_status();
    const workspace = ext.should_ignore_workspace?.(monitor) ? 0 : ext.active_workspace();
    if (win.rect().contains(cursor)) via_overview = false;
    const attach_mon = () => {
        const attach_to = auto_tiler.largest_on_workspace(ext, monitor, workspace);
        if (attach_to) auto_tiler.attach_to_window(ext, attach_to, win, { auto: 0 });
        else auto_tiler.attach_to_monitor(ext, win, [monitor, workspace], ext.settings.smart_gaps());
    };
    if (via_overview) {
        auto_tiler.detach_window(ext, win.entity);
        attach_mon();
        return;
    }
    const target = find_drop_target(auto_tiler, ext, win, cursor, monitor, workspace);
    if (!target) return;
    const { fork, attach_to } = target;
    const windowless = auto_tiler.largest_on_workspace(ext, monitor, workspace) === null;
    if (attach_to === null && !windowless) {
        auto_tiler.tile(ext, fork, fork.area);
        return;
    }
    if (windowless) {
        auto_tiler.detach_window(ext, win.entity);
        auto_tiler.attach_to_monitor(ext, win, [monitor, workspace], ext.settings.smart_gaps());
    } else if (attach_to) {
        place_or_stack(auto_tiler, ext, win, attach_to, cursor);
    } else {
        auto_tiler.detach_window(ext, win.entity);
        attach_mon();
    }
}

function place_or_stack(auto_tiler, ext, win, attach_to, cursor) {
    const fork = auto_tiler.get_parent_fork(attach_to.entity);
    if (!fork) return true;
    const is_sibling = auto_tiler.windows_are_siblings(win.entity, attach_to.entity);
    const attach_area = (win.stack === null && is_sibling) ? fork.area : attach_to.meta.get_frame_rect();
    let placement = cursor_placement(ext, attach_area, cursor);
    const stack = ext.auto_tiler?.find_stack(attach_to.entity);
    const matching_stack = win.stack !== null && win.stack === attach_to.stack;
    const { Left, Up, Right, Down } = geom.Direction;
    const swap = (o, d) => {
        fork.set_orientation(o);
        const is_left = fork.left.is_window(win.entity);
        if ((is_left && (d === Right || d === Down)) || (!is_left && (d === Left || d === Up))) {
            fork.swap_branches();
        }
        auto_tiler.tile(ext, fork, fork.area);
    };
    if (placement) {
        let direction;
        if (placement.orientation === geom.Orientation.HORIZONTAL) direction = placement.swap ? Left : Right;
        else direction = placement.swap ? Up : Down;
        if (stack) {
            if (matching_stack) {
                ext.tiler.move_from_stack(ext, stack, win, direction, true);
                return true;
            }
            if (attach_to.stack !== null) {
                if (is_sibling && win.stack === null) swap(placement.orientation, direction);
                else ext.tiler.move_alongside_stack(ext, stack, win, direction);
                return true;
            }
        } else if (is_sibling && win.stack === null) {
            swap(placement.orientation, direction);
            return true;
        } else if (fork.is_toplevel && fork.right === null) {
            auto_tiler.detach_window(ext, win.entity);
            auto_tiler.attach_to_window(ext, attach_to, win, placement);
            return true;
        }
    } else if (matching_stack) {
        auto_tiler.tile(ext, fork, fork.area);
        return true;
    } else {
        if (attach_to.stack === null) auto_tiler.create_stack(ext, attach_to);
        placement = { auto: 0 };
    }
    auto_tiler.detach_window(ext, win.entity);
    return auto_tiler.attach_to_window(ext, attach_to, win, placement);
}
