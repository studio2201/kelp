// SPDX-License-Identifier: GPL-3.0-or-later
// Otter floating and edge-snap engine with the Seahorse scrolling-column layout.

import * as Ecs from './ecs/world.js';
import { Rectangle } from './geom/rectangle.js';

const PEEK_WIDTH = 8;

export function is_on_active_workspace(win, ext) {
    if (!win || win.meta?.minimized) return false;
    if (!ext?.active_workspace) return true;
    const mon = win.meta?.get_monitor?.() ?? 0;
    if (ext.should_ignore_workspace?.(mon)) return true;
    return (win.workspace_id?.() ?? win.ws?.[1] ?? 0) === ext.active_workspace();
}

export function is_full_work_area_rect(rect, area, gap = 0) {
    if (!rect || !area) return false;
    return rect.width >= Math.max(1, area.width - gap * 2 - 24) &&
        rect.height >= Math.max(1, area.height - gap * 2 - 24);
}

function default_float_rect(area, div = 2, step = 0) {
    const w = Math.max(360, Math.round(area.width * 0.68)), h = Math.max(260, Math.round(area.height * 0.72));
    return new Rectangle([area.x + Math.round((area.width - w) / div) + step,
        area.y + Math.round((area.height - h) / div) + step, w, h]);
}

export function toggle_floating_window(tiler, ext) {
    const focused = ext.focus_window();
    if (!focused) return;
    const wm_class = focused.meta?.get_wm_class?.() ?? null, wm_title = focused.meta?.get_title?.() ?? null;
    const float_except = (wm_class !== null || wm_title !== null) && ext.conf?.window_shall_float(wm_class, wm_title);
    if (float_except) {
        if (ext.contains_tag(focused.entity, Ecs.ForceTile)) {
            ext.delete_tag(focused.entity, Ecs.ForceTile);
            if (tiler.attached.contains(focused.entity)) tiler.detach_window(ext, focused.entity);
        } else {
            ext.add_tag(focused.entity, Ecs.ForceTile);
            tiler.auto_tile(ext, focused, false);
        }
    } else if (ext.contains_tag(focused.entity, Ecs.Floating)) {
        ext.delete_tag(focused.entity, Ecs.Floating);
        tiler.auto_tile(ext, focused, false);
    } else if (tiler.attached.contains(focused.entity)) {
        tiler.detach_window(ext, focused.entity);
        ext.add_tag(focused.entity, Ecs.Floating);
    }
    ext.register_fn?.(() => (focused.activate(true), ext.show_border_on_focused?.()));
}

export function cascade_otter_windows(ext, focused = ext.focus_window?.()) {
    const groups = new Map();
    for (const [, win] of ext.windows.iter()) {
        if (!win.is_tilable(ext) || win.meta?.minimized) continue;
        const [mon, ws] = ext.workspace_id
            ? ext.workspace_id(win) : [win.meta?.get_monitor?.() ?? 0, win.workspace_id?.() ?? 0];
        const key = `${mon}:${ws}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(win);
    }
    for (const wins of groups.values()) {
        if (focused && wins.indexOf(focused) !== -1 && wins.indexOf(focused) < wins.length - 1) {
            wins.splice(wins.indexOf(focused), 1);
            wins.push(focused);
        }
        let idx = 0;
        const seen = new Set();
        for (const win of wins) {
            win.meta?.get_compositor_private?.()?.show?.();
            const mon = win.meta?.get_monitor?.() ?? 0, area = ext.monitor_work_area(mon), saved = win.floating_rect;
            const is_full = is_full_work_area_rect(saved, area, ext.gap_outer ?? 0);
            const sig = saved && !is_full ? `${mon}:${saved.x}:${saved.y}:${saved.width}:${saved.height}` : null;
            if (sig && !seen.has(sig)) {
                seen.add(sig);
                win.move(ext, saved.clone());
                continue;
            }
            const rect = default_float_rect(area, 4, (idx % 6) * 28);
            win.floating_rect = rect.clone();
            win.move(ext, rect);
            idx += 1;
        }
    }
}

export function snap_otter_window(ext, dir) {
    const win = ext.focus_window();
    if (!win) return;
    const area = ext.monitor_work_area(win.meta.get_monitor()), g = ext.gap_outer;
    const hw = Math.floor((area.width - g * 3) / 2), fh = Math.max(120, area.height - g * 2);
    let rect;
    if (dir === 0) rect = new Rectangle([area.x + g, area.y + g, hw, fh]);
    else if (dir === 2) rect = new Rectangle([area.x + g * 2 + hw, area.y + g, hw, fh]);
    else if (dir === 1) rect = new Rectangle([area.x + g, area.y + g, area.width - g * 2, fh]);
    else rect = default_float_rect(area, 2, 0);
    win.floating_rect = rect.clone();
    win.move(ext, rect);
    ext.register_fn(() => win.activate(true));
}

export function auto_tile(tiler, ext, win, ignore_focus = false, arrange = true) {
    if (!win) return;
    tiler.detach_window(ext, win.entity);
    const strip = tiler._strip(ext.workspace_id(win));
    const insert_at = !ignore_focus && strip.cols.length > 0
        ? Math.min(strip.cols.length, strip.active + 1) : strip.cols.length;
    strip.cols.splice(insert_at, 0, win.entity);
    strip.active = insert_at;
    tiler.attached.insert(win.entity, win.entity);
    tiler._sync_scroll(strip);
    if (arrange) tiler.arrange_strip(ext, strip);
}

export function _sync_scroll(tiler, strip) {
    const n = strip.cols.length;
    if (n <= 1) {
        strip.active = 0;
        strip.scroll = 0;
        return;
    }
    strip.active = Math.max(0, Math.min(n - 1, strip.active));
    const active_ent = strip.cols[strip.active];
    if (active_ent && tiler.full_width.has(tiler._entity_key(active_ent))) {
        strip.scroll = strip.active;
        return;
    }
    const max_vis = Math.min(n, 3);
    if (strip.active < strip.scroll) strip.scroll = strip.active;
    else if (strip.active >= strip.scroll + max_vis) strip.scroll = strip.active - max_vis + 1;
    strip.scroll = Math.max(0, Math.min(Math.max(0, n - max_vis), strip.scroll));
}

export function strip_viewport(tiler, ext, strip) {
    const n = strip.cols.length, area = ext.monitor_work_area(strip.id[0]);
    const smart = ext.settings.smart_gaps() && n === 1, outer = smart ? 0 : ext.gap_outer, inner = ext.gap_inner;
    const active_ent = strip.cols[strip.active];
    const single_view = n === 1 || Boolean(active_ent && tiler.full_width.has(tiler._entity_key(active_ent)));
    const vis_count = single_view ? 1 : Math.min(n, 3), vis0 = single_view ? strip.active : strip.scroll;
    const vis_end = vis0 + vis_count - 1, peek_w = PEEK_WIDTH * (ext.dpi || 1), has_left = vis0 > 0;
    const has_right = vis_end < n - 1, overflow = !single_view && n > vis_count;
    const peek_l = overflow || has_left ? peek_w + inner : 0, peek_r = overflow || has_right ? peek_w + inner : 0;
    return {
        n, area, smart, outer, inner, single_view, vis_count, vis0, vis_end, peek_w, has_left, has_right, peek_l,
        avail_w: Math.max(64, area.width - outer * 2 - peek_l - peek_r), avail_h: Math.max(64, area.height - outer * 2),
    };
}

function prune_strip(tiler, ext, strip) {
    const next_cols = [];
    for (const e of strip.cols) {
        const w = ext.windows.get(e), wid = w ? ext.workspace_id(w) : null;
        const alive = w && wid && tiler._is_alive(w) && w.is_tilable(ext) && !w.meta.minimized;
        if (alive && wid[0] === strip.id[0] && wid[1] === strip.id[1]) {
            next_cols.push(e);
            continue;
        }
        if (w && tiler._is_alive(w)) tiler._show_actor(w, ext);
        tiler.attached.remove(e);
        tiler.full_width.delete(tiler._entity_key(e));
        tiler.ratios.delete(tiler._entity_key(e));
        if (next_cols.length <= strip.active && strip.active > 0) strip.active -= 1;
        if (next_cols.length <= strip.scroll && strip.scroll > 0) strip.scroll -= 1;
    }
    strip.cols = next_cols;
}

export function arrange_strip(tiler, ext, strip) {
    prune_strip(tiler, ext, strip);
    if (strip.cols.length === 0) {
        tiler.strips.delete(`${strip.id[0]}:${strip.id[1]}`);
        ext.sync_seahorse_peeks?.(strip.id, null);
        return;
    }
    tiler._sync_scroll(strip);
    const vp = strip_viewport(tiler, ext, strip), y0 = vp.area.y + vp.outer;
    let any_fs = false;
    for (let i = vp.vis0; i <= vp.vis_end; i += 1) {
        if (ext.windows.get(strip.cols[i])?.meta?.is_fullscreen?.() && (any_fs = true)) break;
    }
    ext.sync_seahorse_peeks?.(strip.id, any_fs ? null : {
        left: vp.has_left ? new Rectangle([vp.area.x + vp.outer, y0, vp.peek_w, vp.avail_h]) : null,
        right: vp.has_right
            ? new Rectangle([vp.area.x + vp.area.width - vp.outer - vp.peek_w, y0, vp.peek_w, vp.avail_h]) : null,
    });
    if (vp.single_view) strip.scroll = strip.active;
    const cols_avail_w = Math.max(64, vp.avail_w - vp.inner * (vp.vis_count - 1));
    let sum_w = 0, cur_x = vp.area.x + vp.outer + vp.peek_l;
    for (let i = vp.vis0; i <= vp.vis_end; i += 1) sum_w += Math.max(0.1, Math.min(12, tiler._weight(strip.cols[i])));
    for (let i = 0; i < vp.n; i += 1) {
        const win = ext.windows.get(strip.cols[i]);
        if (!win) continue;
        win.smart_gapped = vp.single_view && vp.smart;
        if (i >= vp.vis0 && i <= vp.vis_end) {
            const frac = Math.max(0.1, Math.min(12, tiler._weight(strip.cols[i]))) / Math.max(0.01, sum_w);
            const col_w = Math.max(32, Math.floor(cols_avail_w * frac));
            if (is_on_active_workspace(win, ext)) tiler._show_actor(win, ext);
            else if (!tiler.overview_visible) tiler._hide_actor(win);
            if (!win.meta?.is_fullscreen?.()) tiler._move_win(ext, win, new Rectangle([cur_x, y0, col_w, vp.avail_h]));
            cur_x += col_w + vp.inner;
        } else if (!tiler.overview_visible) tiler._hide_actor(win);
    }
    ext.register_fn?.(() => ext.show_border_on_focused?.());
}

export function ordered_tilable_windows(ext) {
    const order = [];
    if (ext.auto_tiler?.is_seahorse) {
        const seen = new Set();
        for (const strip of ext.auto_tiler.strips.values()) {
            for (const e of strip.cols) {
                const w = ext.windows.get(e);
                if (!w) continue;
                order.push(w);
                seen.add(w);
            }
        }
        for (const [, w] of ext.windows.iter()) if (!seen.has(w)) order.push(w);
    } else {
        order.push(...Array.from(ext.windows.values()).sort((a, b) =>
            (a.workspace_id() - b.workspace_id()) || (a.meta.get_monitor() - b.meta.get_monitor()) ||
            (a.rect().x - b.rect().x) || (a.rect().y - b.rect().y)));
    }
    return order;
}
export function resize_column(tiler, ext, delta, target_win = null) {
    const win = target_win ?? ext.focus_window();
    if (!win || !tiler.attached.contains(win.entity)) return false;
    const key = tiler._entity_key(win.entity);
    if (tiler.full_width.has(key)) {
        tiler.full_width.delete(key);
        tiler.ratios.set(key, delta < 0 ? 1.8 : 1.0);
    } else {
        tiler.ratios.set(key, Math.max(0.1, Math.min(12, tiler._weight(win.entity) + delta * 0.25)));
    }
    tiler.arrange_strip(ext, tiler._strip(ext.workspace_id(win)));
    return true;
}

export function retile_all(tiler, ext) {
    const displaced = [];
    for (const [ent] of tiler.attached.iter()) {
        const win = ext.windows.get(ent);
        if (!win || !tiler._is_alive(win) || win.meta?.minimized || !win.is_tilable(ext)) continue;
        const wid = ext.workspace_id(win), strip = tiler.strips.get(`${wid[0]}:${wid[1]}`);
        if (!strip || !strip.cols.some((e) => Ecs.entity_eq(e, ent))) displaced.push(win);
    }
    for (const strip of Array.from(tiler.strips.values())) tiler.arrange_strip(ext, strip);
    for (const win of displaced) {
        ext.monitors?.insert?.(win.entity, ext.workspace_id(win));
        tiler.auto_tile(ext, win, true);
    }
}
