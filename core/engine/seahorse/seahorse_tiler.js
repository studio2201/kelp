// SPDX-License-Identifier: GPL-3.0-or-later
// Seahorse scrolling column strip engine (`SeahorseTiler`) with screen-edge peek slivers.

import * as Ecs from '../ecs/world.js';
import * as log from '../ecs/events.js';
import {
    _sync_scroll, arrange_strip, auto_tile, is_on_active_workspace,
    resize_column, retile_all, strip_viewport, toggle_floating_window,
} from '../tilers.js';

const strip_delta = (d) => (d === 'left' ? -1 : (d === 'right' ? 1 : null));

export function focus_in_strip(ext, direction) {
    const delta = strip_delta(direction);
    return delta === null ? false : ext.auto_tiler.focus_step(ext, delta);
}

export function move_in_strip(ext, direction) {
    const delta = strip_delta(direction);
    return delta === null ? false : ext.auto_tiler.move_step(ext, delta);
}

export function resolve_target(ext, captured = null) {
    const live = ext.focus_window();
    if (live && live.is_tilable(ext)) return live;
    if (captured && captured.is_tilable(ext)) return captured;
    log.debug('[kelp] seahorse target=none');
    return null;
}

export class SeahorseTiler {
    auto_tile(ext, win, ignore_focus = false, arrange = true) { auto_tile(this, ext, win, ignore_focus, arrange); }
    _sync_scroll(strip) { _sync_scroll(this, strip); }
    arrange_strip(ext, strip) { arrange_strip(this, ext, strip); }
    resize_column(ext, delta, target_win = null) { return resize_column(this, ext, delta, target_win); }
    toggle_floating(ext) { toggle_floating_window(this, ext); }
    toggle_stacking(ext, win) { this.toggle_orientation(ext, win); }
    retile_all(ext) { retile_all(this, ext); }
    _entity_key(entity) { return `${entity[0]}:${entity[1]}`; }
    _weight(entity) { return this.ratios.get(this._entity_key(entity)) ?? 1.0; }
    _is_alive(w) { return Boolean(w && w.actor_exists?.() !== false && !w.meta?.get_compositor_private?.()?.is_destroyed?.()); }
    _hide_actor(win) { if (!win?.meta?.minimized) win?.meta?.get_compositor_private?.()?.hide?.(); }

    constructor(attached) {
        Object.assign(this, {
            attached, is_seahorse: true, overview_visible: false,
            strips: new Map(), full_width: new Set(), ratios: new Map(),
        });
    }

    _get_strip(id) {
        return this.strips.get(`${id[0]}:${id[1]}`) ?? null;
    }

    _strip(id) {
        const key = `${id[0]}:${id[1]}`;
        if (!this.strips.has(key)) this.strips.set(key, { id: [id[0], id[1]], cols: [], active: 0, scroll: 0 });
        return this.strips.get(key);
    }

    _move_win(ext, win, rect) {
        ext.size_signals_block?.(win);
        win.move(ext, rect);
    }

    _show_actor(win, ext, force_ws = false) {
        if (win && !win.meta?.minimized && (force_ws || is_on_active_workspace(win, ext))) {
            win.meta?.get_compositor_private?.()?.show?.();
        }
    }

    detach_window(ext, entity, activate_next = false, preserve_state = false) {
        if (!entity) return;
        const ekey = this._entity_key(entity), win = ext.windows.get(entity);
        this.attached.remove(entity);
        if (!preserve_state) {
            this.full_width.delete(ekey);
            this.ratios.delete(ekey);
        }
        if (win && this._is_alive(win)) this._show_actor(win, ext);
        for (const [key, strip] of this.strips.entries()) {
            const idx = strip.cols.findIndex((e) => Ecs.entity_eq(e, entity)), prev_active = strip.active;
            if (idx === -1) continue;
            strip.cols.splice(idx, 1);
            if (strip.cols.length === 0) {
                this.strips.delete(key);
                ext.sync_seahorse_peeks?.(strip.id, null);
                continue;
            }
            if (idx < prev_active) strip.active = prev_active - 1;
            else if (idx === prev_active) strip.active = Math.min(idx, strip.cols.length - 1);
            strip.scroll = idx < strip.scroll
                ? Math.max(0, strip.scroll - 1)
                : Math.max(0, Math.min(Math.max(0, strip.cols.length - Math.min(strip.cols.length, 3)), strip.scroll));
            this._sync_scroll(strip);
            this.arrange_strip(ext, strip);
            const next = activate_next && idx === prev_active ? ext.windows.get(strip.cols[strip.active]) : null;
            if (next && is_on_active_workspace(next, ext)) ext.register_fn?.(() => next.activate(true));
        }
    }

    on_resize(ext, win) {
        if (!win || !this.attached.contains(win.entity)) return;
        const strip = this._get_strip(ext.workspace_id(win));
        if (!strip) return;
        const idx = strip.cols.findIndex((e) => Ecs.entity_eq(e, win.entity));
        if (strip.cols.length <= 1 || idx === -1 || this.full_width.has(this._entity_key(win.entity))) {
            return this.arrange_strip(ext, strip);
        }
        const vp = strip_viewport(this, ext, strip);
        if (idx < vp.vis0 || idx > vp.vis_end) return this.arrange_strip(ext, strip);
        const cols_avail = Math.max(128, vp.avail_w - vp.inner * (vp.vis_count - 1));
        const frac = Math.max(0.15, Math.min(0.8, (win.rect?.()?.width ?? cols_avail / vp.vis_count) / cols_avail));
        let other_w = 0;
        for (let i = vp.vis0; i <= vp.vis_end; i += 1) {
            if (!Ecs.entity_eq(strip.cols[i], win.entity)) other_w += Math.max(0.1, Math.min(12, this._weight(strip.cols[i])));
        }
        const ratio = Math.max(0.1, Math.min(12, (frac / (1 - frac)) * Math.max(0.1, other_w)));
        this.ratios.set(this._entity_key(win.entity), ratio);
        this.arrange_strip(ext, strip);
    }

    on_focused(ext, win) {
        if (!win || !this.attached.contains(win.entity)) return;
        const strip = this._get_strip(ext.workspace_id(win));
        if (!strip) return this.auto_tile(ext, win, false);
        let pruned = false;
        for (const e of [...strip.cols]) {
            if (!this._is_alive(ext.windows.get(e))) {
                this.detach_window(ext, e, false);
                pruned = true;
            }
        }
        const idx = strip.cols.findIndex((e) => Ecs.entity_eq(e, win.entity));
        if (idx === -1) return this.auto_tile(ext, win, false);
        const prev_active = strip.active, prev_scroll = strip.scroll;
        const prev_single = strip_viewport(this, ext, strip).single_view;
        strip.active = idx;
        this._sync_scroll(strip);
        const cur_vp = strip_viewport(this, ext, strip);
        const vis = idx >= cur_vp.vis0 && idx <= cur_vp.vis_end;
        const same_view = strip.scroll === prev_scroll && cur_vp.single_view === prev_single &&
            (strip.active === prev_active || !cur_vp.single_view);
        if (pruned || !same_view || !vis) this.arrange_strip(ext, strip);
    }

    focus_step(ext, delta, peek = false, strip_id = null) {
        const win = ext.focus_window();
        const wid = strip_id ?? (win ? ext.workspace_id(win) : [ext.active_monitor?.() ?? 0, ext.active_workspace?.() ?? 0]);
        const strip = this._get_strip(wid), n = strip ? strip.cols.length : 0;
        if (n === 0) return false;
        if (win && (!strip_id || (ext.workspace_id(win)[0] === wid[0] && ext.workspace_id(win)[1] === wid[1]))) {
            const cur = strip.cols.findIndex((e) => Ecs.entity_eq(e, win.entity));
            if (cur !== -1) strip.active = cur;
        }
        let target_idx = strip.active + delta;
        if (peek) {
            const vp = strip_viewport(this, ext, strip);
            target_idx = delta < 0 ? vp.vis0 - 1 : vp.vis_end + 1;
        }
        const next_idx = Math.max(0, Math.min(n - 1, target_idx));
        strip.active = next_idx;
        this._sync_scroll(strip);
        this.arrange_strip(ext, strip);
        const target = ext.windows.get(strip.cols[next_idx]);
        if (!target) return false;
        log.debug(`[kelp] seahorse focus delta=${delta} peek=${peek} active=${strip.active} scroll=${strip.scroll}`);
        this._show_actor(target, ext);
        target.activate(true);
        ext.on_focused(target);
        return true;
    }

    move_step(ext, delta, target_win = null) {
        const win = target_win ?? ext.focus_window();
        if (!win || !this.attached.contains(win.entity)) return false;
        const strip = this._get_strip(ext.workspace_id(win));
        if (!strip) return false;
        const idx = strip.cols.findIndex((e) => Ecs.entity_eq(e, win.entity)), target_idx = idx + delta;
        if (idx === -1 || target_idx < 0 || target_idx >= strip.cols.length) return false;
        [strip.cols[idx], strip.cols[target_idx]] = [strip.cols[target_idx], strip.cols[idx]];
        strip.active = target_idx;
        this._sync_scroll(strip);
        this.arrange_strip(ext, strip);
        log.debug(`[kelp] seahorse move delta=${delta} from=${idx} to=${target_idx}`);
        ext.register_fn?.(() => (win.activate(true), ext.on_focused(win)));
        return true;
    }

    toggle_orientation(ext, win) {
        const target = win ?? ext.focus_window();
        if (!target || !this.attached.contains(target.entity)) return;
        const key = this._entity_key(target.entity);
        if (this.full_width.has(key)) this.full_width.delete(key);
        else this.full_width.add(key);
        const strip = this._get_strip(ext.workspace_id(target));
        if (strip) this.arrange_strip(ext, strip);
    }

    on_drop(ext, win) {
        if (!win || !win.is_tilable(ext)) return;
        this.detach_window(ext, win.entity, false, true);
        const strip = this._strip(ext.workspace_id(win)), area = ext.monitor_work_area(strip.id[0]);
        const cx = ext.cursor_status?.()?.[0]?.x ?? win.rect?.()?.x ?? area.x;
        const vis_count = Math.max(1, Math.min(strip.cols.length + 1, 3));
        const slot = Math.min(vis_count - 1, Math.max(0, Math.floor(((cx - area.x) / Math.max(1, area.width)) * vis_count)));
        const insert_at = strip.cols.length === 0 ? 0 : Math.min(strip.cols.length, strip.scroll + slot);
        strip.cols.splice(insert_at, 0, win.entity);
        strip.active = insert_at;
        this.attached.insert(win.entity, win.entity);
        this._sync_scroll(strip);
        this.arrange_strip(ext, strip);
    }

    reflow(ext, ent) {
        const w = this.attached.contains(ent) ? ext.windows.get(ent) : null;
        if (!w) return;
        const strip = this._get_strip(ext.workspace_id(w));
        if (!strip || !strip.cols.some((e) => Ecs.entity_eq(e, ent))) this.auto_tile(ext, w, false);
        else this.arrange_strip(ext, strip);
    }

    sync_workspace_visibility(ext) {
        ext.clear_seahorse_peeks?.();
        for (const [ent] of this.attached.iter()) {
            const win = ext.windows.get(ent);
            if (win && !is_on_active_workspace(win, ext)) this._hide_actor(win);
        }
        this.retile_all(ext);
    }

    overview_show(ext, showing) {
        this.overview_visible = Boolean(showing);
        if (!showing) {
            this.sync_workspace_visibility(ext);
            return;
        }
        ext.clear_seahorse_peeks?.();
        for (const [ent] of this.attached.iter()) {
            const win = ext.windows.get(ent);
            if (win && is_on_active_workspace(win, ext)) win.meta?.get_compositor_private?.()?.show?.();
        }
    }

    destroy(ext) {
        ext.clear_seahorse_peeks?.();
        for (const [ent] of this.attached.iter()) this._show_actor(ext.windows.get(ent), ext, false);
        this.strips.clear();
        this.full_width.clear();
        this.ratios.clear();
        this.attached.clear();
        ext.show_border_on_focused();
    }
}
