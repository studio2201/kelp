// SPDX-License-Identifier: GPL-3.0-or-later
// 2D axis-aligned bounding box (Rectangle), distance math, and BSP drop-zone classification.

export const Orientation = Object.freeze({
    HORIZONTAL: 0,
    VERTICAL: 1,
});

export const Side = Object.freeze({
    LEFT: 0,
    TOP: 1,
    RIGHT: 2,
    BOTTOM: 3,
    CENTER: 4,
});

export const Direction = Object.freeze({
    Left: 0,
    Up: 1,
    Right: 2,
    Down: 3,
});

export function round_increment(value, increment) {
    return Math.round(value / increment) * increment;
}

export class Rectangle {
    constructor(array) {
        this.array = array;
    }

    static from_meta(meta) {
        return new Rectangle([meta.x, meta.y, meta.width, meta.height]);
    }

    get x() {
        return this.array[0];
    }

    set x(x) {
        this.array[0] = x;
    }

    get y() {
        return this.array[1];
    }

    set y(y) {
        this.array[1] = y;
    }

    get width() {
        return this.array[2];
    }

    set width(width) {
        this.array[2] = width;
    }

    get height() {
        return this.array[3];
    }

    set height(height) {
        this.array[3] = height;
    }

    apply(other) {
        this.x += other.x;
        this.y += other.y;
        this.width += other.width;
        this.height += other.height;
        return this;
    }

    clamp(other) {
        this.width = Math.max(Math.min(1, other.width), Math.min(this.width, other.width));
        this.height = Math.max(Math.min(1, other.height), Math.min(this.height, other.height));
        this.x = Math.max(other.x, Math.min(this.x, other.x + other.width - this.width));
        this.y = Math.max(other.y, Math.min(this.y, other.y + other.height - this.height));
    }

    clone() {
        return new Rectangle([this.array[0], this.array[1], this.array[2], this.array[3]]);
    }

    contains(other) {
        return (
            this.x <= other.x &&
            this.y <= other.y &&
            this.x + this.width >= other.x + other.width &&
            this.y + this.height >= other.y + other.height
        );
    }

    diff(other) {
        return new Rectangle([
            other.x - this.x,
            other.y - this.y,
            other.width - this.width,
            other.height - this.height,
        ]);
    }

    eq(other) {
        return (
            this.x === other.x &&
            this.y === other.y &&
            this.width === other.width &&
            this.height === other.height
        );
    }
}

// The anchor point of a rectangle on one of its sides: the centre, or the
// midpoint of the named edge. `Side` names the edge.
function point_at(rect, side) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    if (side === Side.LEFT) return [rect.x, cy];
    if (side === Side.TOP) return [cx, rect.y];
    if (side === Side.RIGHT) return [rect.x + rect.width, cy];
    if (side === Side.BOTTOM) return [cx, rect.y + rect.height];
    return [cx, cy];
}

function distance([ax, ay], [bx, by]) {
    return Math.hypot(bx - ax, by - ay);
}

function directional_distance(a, b, side_a, side_b) {
    return distance(point_at(a, side_a), point_at(b, side_b));
}

export function upward_distance(rect_a, rect_b) {
    return directional_distance(rect_a, rect_b, Side.BOTTOM, Side.TOP);
}

export function rightward_distance(rect_a, rect_b) {
    return directional_distance(rect_a, rect_b, Side.LEFT, Side.RIGHT);
}

export function downward_distance(rect_a, rect_b) {
    return directional_distance(rect_a, rect_b, Side.TOP, Side.BOTTOM);
}

export function leftward_distance(rect_a, rect_b) {
    return directional_distance(rect_a, rect_b, Side.RIGHT, Side.LEFT);
}

export function nearest_side(ext, origin, rect) {
    const left_d = distance(origin, point_at(rect, Side.LEFT));
    const top_d = distance(origin, point_at(rect, Side.TOP));
    const right_d = distance(origin, point_at(rect, Side.RIGHT));
    const bottom_d = distance(origin, point_at(rect, Side.BOTTOM));
    const center_d = distance(origin, point_at(rect, Side.CENTER));

    let nearest = left_d < right_d ? [left_d, Side.LEFT] : [right_d, Side.RIGHT];
    if (top_d < nearest[0]) nearest = [top_d, Side.TOP];
    if (bottom_d < nearest[0]) nearest = [bottom_d, Side.BOTTOM];
    if (ext.settings.stacking_with_mouse() && center_d < nearest[0]) nearest = [center_d, Side.CENTER];
    return nearest;
}

export function shortest_side(origin, rect) {
    return Math.min(
        distance(origin, point_at(rect, Side.LEFT)),
        distance(origin, point_at(rect, Side.TOP)),
        distance(origin, point_at(rect, Side.RIGHT)),
        distance(origin, point_at(rect, Side.BOTTOM)),
    );
}

export const SEAHORSE_WIDTH_PRESETS = Object.freeze([1 / 3, 0.5, 2 / 3, 1.0]);

export function next_width_preset(current_ratio) {
    const r = Number(current_ratio);
    if (!Number.isFinite(r) || r <= 0) return SEAHORSE_WIDTH_PRESETS[0];
    for (let i = 0; i < SEAHORSE_WIDTH_PRESETS.length; i += 1) {
        if (Math.abs(r - SEAHORSE_WIDTH_PRESETS[i]) <= 0.03) {
            return SEAHORSE_WIDTH_PRESETS[(i + 1) % SEAHORSE_WIDTH_PRESETS.length];
        }
    }
    for (let i = 0; i < SEAHORSE_WIDTH_PRESETS.length; i += 1) {
        if (SEAHORSE_WIDTH_PRESETS[i] > r + 0.03) return SEAHORSE_WIDTH_PRESETS[i];
    }
    return SEAHORSE_WIDTH_PRESETS[0];
}

export function normalize_column_weights(weights, focus_idx, next_ratio) {
    const n = weights.length;
    if (n <= 1) return [1.0];
    const clamped = weights.map((w) => Math.max(0.1, Math.min(12, w)));
    if (focus_idx < 0 || focus_idx >= n) return clamped;
    const other_sum = clamped.reduce((acc, w, i) => (i === focus_idx ? acc : acc + w), 0);
    const scale = ((1 - next_ratio) * n) / Math.max(0.1, other_sum);
    return clamped.map((w, i) => Math.max(0.1, Math.min(12, i === focus_idx ? next_ratio * n : w * scale)));
}
