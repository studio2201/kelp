// SPDX-License-Identifier: GPL-3.0-or-later
// Otter floating and edge-snap engine with the Seahorse scrolling-column layout.

import { Rectangle } from './geom/rectangle.js';

export const PEEK_WIDTH = 8;

export function is_on_active_workspace(win, ext) {
    if (!win || win.meta?.minimized) return false;
    if (!ext?.active_workspace) return true;
    const mon = win.meta?.get_monitor?.() ?? 0;
    if (ext.should_ignore_workspace?.(mon)) return true;
    return (win.workspace_id?.() ?? 0) === ext.active_workspace();
}

export function is_full_work_area_rect(rect, area, gap = 0) {
    if (!rect || !area) return false;
    const min_w = Math.max(1, area.width - gap * 2 - 24);
    const min_h = Math.max(1, area.height - gap * 2 - 24);
    return rect.width >= min_w && rect.height >= min_h;
}

export function cascade_otter_windows(ext, focused = ext.focus_window?.()) {
    const groups = new Map();
    for (const [, win] of ext.windows.iter()) {
        if (!win.is_tilable(ext) || win.meta?.minimized) continue;
        const [mon,
            ws] = ext.workspace_id ? ext.workspace_id(win) : [win.meta?.get_monitor?.() ?? 0, win.workspace_id?.() ?? 0];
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
            if (is_on_active_workspace(win, ext)) win.meta?.get_compositor_private?.()?.show?.();
            else win.meta?.get_compositor_private?.()?.hide?.();
            const mon = win.meta?.get_monitor?.() ?? 0;
            const area = ext.monitor_work_area(mon);
            const saved = win.floating_rect;
            const is_full = is_full_work_area_rect(saved, area, ext.gap_outer ?? 0);
            const sig = saved && !is_full ? `${mon}:${saved.x}:${saved.y}:${saved.width}:${saved.height}` : null;
            if (sig && !seen.has(sig)) {
                seen.add(sig);
                win.move(ext, saved.clone());
                continue;
            }
            const step = (idx % 6) * 28;
            const w = Math.max(360, Math.round(area.width * 0.68));
            const h = Math.max(260, Math.round(area.height * 0.72));
            const x = area.x + Math.round((area.width - w) / 4) + step;
            const y = area.y + Math.round((area.height - h) / 4) + step;
            const rect = new Rectangle([x, y, w, h]);
            win.floating_rect = rect.clone();
            win.move(ext, rect);
            idx += 1;
        }
    }
}

export function snap_otter_window(ext, dir) {
    const win = ext.focus_window();
    if (!win) return;
    const area = ext.monitor_work_area(win.meta.get_monitor());
    const g = ext.gap_outer;
    const hw = Math.floor((area.width - g * 3) / 2);
    const fh = Math.max(120, area.height - g * 2);
    let rect;
    if (dir === 0) {
        rect = new Rectangle([area.x + g, area.y + g, hw, fh]);
    } else if (dir === 2) {
        rect = new Rectangle([area.x + g * 2 + hw, area.y + g, hw, fh]);
    } else if (dir === 1) {
        rect = new Rectangle([area.x + g, area.y + g, area.width - g * 2, fh]);
    } else {
        const w = Math.max(360, Math.round(area.width * 0.68));
        const h = Math.max(260, Math.round(area.height * 0.72));
        rect = new Rectangle([
            area.x + Math.round((area.width - w) / 2),
            area.y + Math.round((area.height - h) / 2),
            w,
            h,
        ]);
    }
    win.floating_rect = rect.clone();
    win.move(ext, rect);
    ext.register_fn(() => win.activate(ext, true));
}

export function auto_tile(tiler, ext, win, ignore_focus = false) {
        if (!win) return;
        tiler.detach_window(ext, win.entity);
        const strip = tiler._strip(ext.workspace_id(win));
        const insert_at = !ignore_focus &&
            strip.cols.length > 0 ? Math.min(strip.cols.length, strip.active + 1) : strip.cols.length;
        strip.cols.splice(insert_at, 0, win.entity); strip.active = insert_at;
        tiler.attached.insert(win.entity, win.entity); tiler._sync_scroll(strip); tiler.arrange_strip(ext, strip);
    }

export function _sync_scroll(tiler, strip) {
        const n = strip.cols.length;
        if (n <= 1) { strip.active = 0; strip.scroll = 0; return; }
        strip.active = Math.max(0, Math.min(n - 1, strip.active));
        const active_ent = strip.cols[strip.active];
        if (active_ent && tiler.full_width.has(tiler._entity_key(active_ent))) { strip.scroll = strip.active; return; }
        const max_vis = Math.min(n, 3);
        if (strip.active < strip.scroll) strip.scroll = strip.active;
        else if (strip.active >= strip.scroll + max_vis) strip.scroll = strip.active - max_vis + 1;
        strip.scroll = Math.max(0, Math.min(Math.max(0, n - max_vis), strip.scroll));
    }

export function arrange_strip(tiler, ext, strip) {
        const next_cols = [];
        for (const e of strip.cols) {
            const w = ext.windows.get(e), wid = w ? ext.workspace_id(w) : null;
            if (w &&
                wid &&
                tiler._is_alive(w) &&
                w.is_tilable(ext) &&
                !w.meta.minimized && wid[0] === strip.id[0] && wid[1] === strip.id[1]) { next_cols.push(e); continue; }
            if (w && tiler._is_alive(w)) tiler._show_actor(w, ext);
            tiler.attached.remove(e); tiler.full_width.delete(tiler._entity_key(e)); tiler.ratios.delete(tiler._entity_key(e));
            if (next_cols.length <= strip.active && strip.active > 0) strip.active -= 1;
            if (next_cols.length <= strip.scroll && strip.scroll > 0) strip.scroll -= 1;
        }
        strip.cols = next_cols;
        const n = strip.cols.length;
        if (n === 0) { tiler.strips.delete(`${strip.id[0]}:${strip.id[1]}`); ext.sync_seahorse_peeks?.(strip.id,
            null); return; }
        tiler._sync_scroll(strip);
        const area = ext.monitor_work_area(strip.id[0]), smart = ext.settings.smart_gaps() && n === 1;
        const outer = smart ? 0 : ext.gap_outer, inner = ext.gap_inner, active_ent = strip.cols[strip.active];
        const single_view = n === 1 || Boolean(active_ent && tiler.full_width.has(tiler._entity_key(active_ent)));
        const vis_count = single_view ? 1 : Math.min(n, 3);
        const vis0 = single_view ? strip.active : strip.scroll, vis_end = vis0 + vis_count - 1;
        const peek_w = PEEK_WIDTH * (ext.dpi || 1), has_left = vis0 > 0, has_right = vis_end < n - 1;
        // The viewport reserves the peek gutter on both sides as soon as the strip
        // holds more columns than the viewport shows, so the available width - and
        // with it every column width - does not change when the scroll moves.
        const overflow = !single_view && n > vis_count;
        const peek_l = overflow ? peek_w + inner : (has_left ? peek_w + inner : 0);
        const peek_r = overflow ? peek_w + inner : (has_right ? peek_w + inner : 0);
        const x0 = area.x + outer + peek_l, y0 = area.y + outer;
        const avail_w = Math.max(64, area.width - outer * 2 - peek_l - peek_r), avail_h = Math.max(64, area.height - outer * 2);
        let any_fs = false;
        for (let i = vis0; i <= vis_end; i += 1)
            if (ext.windows.get(strip.cols[i])?.meta?.is_fullscreen?.()) { any_fs = true; break; }
        ext.sync_seahorse_peeks?.(strip.id, any_fs ? null : {
            left: has_left ? new Rectangle([area.x + outer, y0, peek_w, avail_h]) : null,
            right: has_right ? new Rectangle([area.x + area.width - outer - peek_w, y0, peek_w, avail_h]) : null,
        });
        if (single_view) strip.scroll = strip.active;
        const cols_avail_w = Math.max(64, avail_w - inner * (vis_count - 1));
        let sum_w = 0, cur_x = x0;
        for (let i = vis0; i <= vis_end; i += 1) sum_w += Math.max(0.35, Math.min(2.85, tiler._weight(strip.cols[i])));
        for (let i = 0; i < n; i += 1) {
            const win = ext.windows.get(strip.cols[i]);
            if (!win) continue;
            win.smart_gapped = single_view && smart;
            if (i >= vis0 && i <= vis_end) {
                const frac = Math.max(0.35, Math.min(2.85, tiler._weight(strip.cols[i]))) / Math.max(0.01, sum_w);
                // Every visible column gets its share of the width; the last one no
                // longer absorbs the remainder, so a scroll slides the band instead
                // of re-fitting it.
                const col_w = Math.max(32, Math.floor(cols_avail_w * frac));
                if (tiler._is_active_ws(win, ext)) tiler._show_actor(win, ext);
                else if (!tiler.overview_visible) tiler._hide_actor(win);
                if (!win.meta?.is_fullscreen?.()) tiler._move_win(ext, win, new Rectangle([cur_x, y0, col_w, avail_h]));
                cur_x += col_w + inner;
            } else if (!tiler.overview_visible) tiler._hide_actor(win);
        }
    }

export function ordered_tilable_windows(ext) {
    const order = [];
    if (ext.auto_tiler?.is_seahorse) {
        const seen = new Set();
        for (const strip of ext.auto_tiler.strips.values()) {
            for (const e of strip.cols) {
                const w = ext.windows.get(e);
                if (w) { order.push(w); seen.add(w); }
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
        if (tiler.full_width.has(key)) { tiler.full_width.delete(key); tiler.ratios.set(key, delta < 0 ? 1.8 : 1.0); }
        else tiler.ratios.set(key, Math.max(0.35, Math.min(2.85, tiler._weight(win.entity) + delta * 0.25)));
        tiler.arrange_strip(ext, tiler._strip(ext.workspace_id(win)));
        return true;
    }
