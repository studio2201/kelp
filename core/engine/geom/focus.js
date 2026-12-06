// SPDX-License-Identifier: GPL-3.0-or-later
// Directional window focus selection, pointer warp targets, move/resize operations, and active-hint predicates.

import * as Geom from './rectangle.js';

export const FocusPosition = Object.freeze({
    TopLeft: 'Top Left',
    TopRight: 'Top Right',
    BottomLeft: 'Bottom Left',
    BottomRight: 'Bottom Right',
    Center: 'Center',
});

export class FocusSelector {
    select(ext, direction, window) {
        window = window ?? ext.focus_window();
        if (window) {
            const window_list = ext.active_window_list();
            return select_nearest(direction, window, window_list);
        }
        return null;
    }

    down(ext, window) {
        return this.select(ext, window_down, window);
    }

    left(ext, window) {
        return this.select(ext, window_left, window);
    }

    right(ext, window) {
        return this.select(ext, window_right, window);
    }

    up(ext, window) {
        return this.select(ext, window_up, window);
    }
}

function is_visible_candidate(win) {
    return (
        !win.meta.minimized &&
        !win.stack_Previously_hidden &&
        win.meta.get_compositor_private?.()?.visible !== false
    );
}

function select_nearest(windows_fn, focused, window_list) {
    const array = windows_fn(focused, window_list);
    return array.length > 0 ? array[0] : null;
}

function window_down(focused, windows) {
    return windows
        .filter(
            (win) =>
                is_visible_candidate(win) &&
                win.meta.get_frame_rect().y > focused.meta.get_frame_rect().y
        )
        .sort(
            (a, b) =>
                Geom.downward_distance(a.meta, focused.meta) -
                Geom.downward_distance(b.meta, focused.meta)
        );
}

function window_left(focused, windows) {
    return windows
        .filter(
            (win) =>
                is_visible_candidate(win) &&
                win.meta.get_frame_rect().x < focused.meta.get_frame_rect().x
        )
        .sort(
            (a, b) =>
                Geom.leftward_distance(a.meta, focused.meta) -
                Geom.leftward_distance(b.meta, focused.meta)
        );
}

function window_right(focused, windows) {
    return windows
        .filter(
            (win) =>
                is_visible_candidate(win) &&
                win.meta.get_frame_rect().x > focused.meta.get_frame_rect().x
        )
        .sort(
            (a, b) =>
                Geom.rightward_distance(a.meta, focused.meta) -
                Geom.rightward_distance(b.meta, focused.meta)
        );
}

function window_up(focused, windows) {
    return windows
        .filter(
            (win) =>
                is_visible_candidate(win) &&
                win.meta.get_frame_rect().y < focused.meta.get_frame_rect().y
        )
        .sort(
            (a, b) =>
                Geom.upward_distance(a.meta, focused.meta) -
                Geom.upward_distance(b.meta, focused.meta)
        );
}

export const Movement = Object.freeze({
    NONE: 0,
    MOVED: 1,
    GROW: 2,
    SHRINK: 4,
    LEFT: 8,
    UP: 16,
    RIGHT: 32,
    DOWN: 64,
});

// Classifies a rectangle delta (`from` -> `change`) into directional grow/shrink bitflags
// so the BSP tree knows which fork boundary was dragged by the user.
export function calculate(from, change) {
    const xpos = from.x === change.x;
    const ypos = from.y === change.y;
    if (xpos && ypos) {
        if (from.width === change.width) {
            if (from.height === change.height) {
                return Movement.NONE;
            }
            if (from.height < change.height) {
                return Movement.GROW | Movement.DOWN;
            }
            return Movement.SHRINK | Movement.UP;
        }
        if (from.width < change.width) {
            return Movement.GROW | Movement.RIGHT;
        }
        return Movement.SHRINK | Movement.LEFT;
    }
    if (xpos) {
        if (from.height < change.height) {
            return Movement.GROW | Movement.UP;
        }
        return Movement.SHRINK | Movement.DOWN;
    }
    if (ypos) {
        if (from.width < change.width) {
            return Movement.GROW | Movement.LEFT;
        }
        return Movement.SHRINK | Movement.RIGHT;
    }
    return Movement.MOVED;
}

export class GrabOp {
    constructor(entity, rect) {
        this.entity = entity;
        this.rect = rect;
    }

    operation(change) {
        return calculate(this.rect, change);
    }
}

export function is_keyboard_op(op) {
    return (op & 0x0100) !== 0;
}

export function is_resize_op(op) {
    return (op & 0xf000) !== 0 || (op & 0x0300) === 0x0300;
}

export function is_move_op(op) {
    return !is_resize_op(op);
}

export function current_monitor() {
    return Rectangle.from_meta(
        global.display.get_monitor_geometry(global.display.get_current_monitor())
    );
}

export function cursor_rect() {
    const [x, y] = global.get_pointer();
    return new Rectangle([x, y, 1, 1]);
}

export const HINT_NONE = 'none';
export const HINT_WINDOW = 'window';
export const HINT_DIALOG = 'dialog';

export function on_active_workspace(win, ext) {
    if (!win || win.meta?.minimized) return false;
    const active = ext?.active_workspace?.();
    if (active === undefined || active === null) return true;
    const ws = win.workspace_id?.() ?? 0;
    if (ws === active) return true;
    // Mutter's workspaces-only-on-primary pins secondary monitors to workspace 0,
    // which is the workspace kelp maps the windows living there to.
    const mon = win.meta?.get_monitor?.() ?? 0;
    if (ext.should_ignore_workspace?.(mon)) return ws === 0;
    return false;
}

export function window_hint_visible(win, ext) {
    if (!win || !ext?.settings?.active_hint?.()) return false;
    return on_active_workspace(win, ext);
}

export function hint_target(dialog_focused, window_visible) {
    if (dialog_focused) return HINT_DIALOG;
    if (window_visible) return HINT_WINDOW;
    return HINT_NONE;
}

export function hint_frame_rect(rect, offset) {
    return {
        x: rect.x - offset,
        y: rect.y - offset,
        width: rect.width + offset * 2,
        height: rect.height + offset * 2,
    };
}
