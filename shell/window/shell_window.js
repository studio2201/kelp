// SPDX-License-Identifier: GPL-3.0-or-later
// Mutter Meta.Window wrapper (`ShellWindow`) bridging ECS entities to GNOME Shell window actors.

import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import { entity_eq } from '../../core/engine/ecs/world.js';
import { Rectangle } from '../../core/engine/geom/rectangle.js';
import { place_cursor_on_rect } from './window_border.js';

// GNOME OS's lock screen (org.openooda.screensaver) is an ordinary NORMAL window
// that lives in the user session and is not signalled by a session-mode change.
// Tiling it squeezes the user's own windows into a corner and raising it can trip
// Mutter's stack_position assertion, so the lock screen is excluded entirely.
const SCREEN_LOCK_PATTERN = /screensaver|screen[-_ ]?shield/i;

export function is_screen_lock_window(meta) {
    const app_id = meta.get_gtk_application_id() ?? '';
    if (SCREEN_LOCK_PATTERN.test(app_id)) return true;

    const wm_class = meta.get_wm_class() ?? '';
    return SCREEN_LOCK_PATTERN.test(wm_class);
}

export class ShellWindow {
    constructor(entity, window, ext) {
        this.entity = entity;
        this.meta = window;
        this.ext = ext;
        this.known_workspace = this.workspace_id();
        this.grab = false;
        // Mutter asserts when a window is raised before it is in the stack.
        this.awaiting_first_restack = false;
        this.stack = null;
        this.stack_Previously_hidden = false;
        this.smart_gapped = false;
        this.prev_rect = null;
        this.target_rect = null;
        this._move_seq = 0;
        this._pending_move = false;
        this._float_cache = null;
        this.window_signals = [];
        this.bind_window_events();
        this.update_border_layout();
    }

    bind_window_events() {
        const connect = (sig, cb) => this.window_signals.push(this.meta.connect(sig, cb));
        connect('size-changed', () => this.window_changed());
        connect('position-changed', () => this.window_changed());
        connect('workspace-changed', () => this.workspace_changed());
        connect('notify::wm-class', () => this.wm_class_changed());
        connect('notify::window-type', () => this.wm_class_changed());
        connect('notify::title', () => this.wm_class_changed());
        connect('notify::minimized', () => this.ext.on_minimize(this));
        connect('notify::maximized-horizontally', () => this.update_border_layout());
        connect('notify::maximized-vertically', () => this.update_border_layout());
        connect('notify::fullscreen', () => {
            this.update_border_layout();
            if (this.meta.is_fullscreen()) {
                if (this.ext.auto_tiler?.is_seahorse) {
                    const wid = this.ext.workspace_id(this);
                    const strip = this.ext.auto_tiler.strips.get(`${wid[0]}:${wid[1]}`);
                    if (strip) this.ext.auto_tiler.arrange_strip(this.ext, strip);
                    else this.ext.sync_seahorse_peeks?.(wid, null);
                }
                for (const s of this.ext.auto_tiler?.forest?.stacks?.values?.() ?? []) s.sync_visibility?.();
            } else {
                this.ext.on_window_changed(this);
                if (this.ext.auto_tiler !== null) this.ext.retile_workspace();
            }
        });
    }

    activate(move_mouse = true) {
        // Mutter asserts on raise/focus before a new window is in its stack;
        // the window is activated once 'restacked' has been seen.
        if (this.awaiting_first_restack) return;
        if (!this.actor_exists()) return;
        const ext = this.ext;
        const ws = this.meta.get_workspace();
        this.meta.unminimize();
        if (ws) ws.activate_with_focus(this.meta, global.get_current_time());
        else this.meta.activate(global.get_current_time());
        this.meta.raise();
        if (move_mouse && ext.settings.mouse_cursor_follow()) {
            place_cursor_on_rect(this.target_rect ?? this.rect(), ext.settings.mouse_cursor_focus_location());
        }
    }

    actor_exists() {
        const actor = this.meta?.get_compositor_private();
        return Boolean(actor && !actor.is_destroyed());
    }

    is_maximized() { return Boolean(this.meta.is_maximized()); }

    is_tilable(ext) {
        if (ext.contains_tag(this.entity, 1) || this.meta.minimized || this.meta.is_always_on_all_workspaces()) {
            return false;
        }
        if (this.meta.get_window_type() !== Meta.WindowType.NORMAL) return false;
        if (is_screen_lock_window(this.meta)) return false;
        if (this.meta.is_override_redirect() || this.meta.get_transient_for() !== null) return false;
        if (this.meta.is_skip_taskbar() && !ext.settings.show_skip_taskbar()) return false;

        const wm_class = this.meta.get_wm_class(), wm_title = this.meta.get_title();
        if (wm_class === null && wm_title === null) return false;
        if (typeof wm_title === 'string' && (wm_title.startsWith('Desktop Icons ') || wm_title.includes('@!'))) {
            return false;
        }
        const gen = ext.conf.gen ?? 0;
        let cache = this._float_cache;
        if (!cache || cache.cls !== wm_class || cache.title !== wm_title || cache.gen !== gen) {
            cache = { cls: wm_class, title: wm_title, gen, val: ext.conf.window_shall_float(wm_class, wm_title) };
            this._float_cache = cache;
        }
        return cache.val ? ext.contains_tag(this.entity, 3) : true;
    }

    unmaximize() { this.meta.unmaximize(); }

    move(ext, rect, on_complete) {
        if (!this.actor_exists() || this.meta.is_fullscreen()) {
            ext.size_signals_unblock(this);
            if (on_complete) on_complete();
            return;
        }
        const clone = Rectangle.from_meta(rect);
        const mtk_rect = new Mtk.Rectangle({
            x: Math.round(clone.x), y: Math.round(clone.y),
            width: Math.max(1, Math.round(clone.width)), height: Math.max(1, Math.round(clone.height)),
        });
        let target_mon = global.display.get_monitor_index_for_rect(mtk_rect);
        if (target_mon < 0) target_mon = this.meta.get_monitor();
        const work_area = ext.monitor_work_area(target_mon);
        if (work_area) clone.clamp(work_area);
        const x = Math.round(clone.x), y = Math.round(clone.y);
        const w = Math.max(1, Math.round(clone.width)), h = Math.max(1, Math.round(clone.height));
        const cur = this.meta.get_frame_rect();
        if (!this._pending_move && target_mon === this.meta.get_monitor() && !this.is_maximized() &&
            cur.x === x && cur.y === y && cur.width === w && cur.height === h) {
            ext.size_signals_unblock(this);
            if (on_complete) on_complete();
            return;
        }
        const seq = (this._move_seq = (this._move_seq || 0) + 1);
        this._pending_move = true;
        this.target_rect = new Rectangle([x, y, w, h]);
        this.hide_border();
        ext.size_signals_block(this);
        if (target_mon !== this.meta.get_monitor()) {
            ext.monitors.insert(this.entity, [target_mon, this.workspace_id()]);
            this.meta.move_to_monitor(target_mon);
        }
        if (this.is_maximized()) this.unmaximize();

        const apply = () => {
            if (seq !== this._move_seq) {
                if (on_complete) on_complete();
                return;
            }
            this._pending_move = false;
            if (!this.actor_exists() || this.meta.is_fullscreen()) {
                ext.size_signals_unblock(this);
                if (on_complete) on_complete();
                return;
            }
            try {
                this.meta.get_compositor_private()?.remove_all_transitions();
                this.meta.move_resize_frame(true, x, y, w, h);
                ext.monitors.insert(this.entity, [this.meta.get_monitor(), this.workspace_id()]);
                if (on_complete) on_complete();
                this.show_border(ext);
            } finally {
                ext.register_fn(() => seq === this._move_seq && ext.size_signals_unblock(this));
            }
        };
        ext.register_fn(apply);
    }

    name() { return this.meta.get_wm_class() || 'Application'; }
    rect() { return Rectangle.from_meta(this.meta.get_frame_rect()); }
    title() { return this.meta.get_title() || this.meta.get_wm_class() || ''; }
    workspace_id() {
        const ws = this.meta.get_workspace();
        return ws ? ws.index() : 0;
    }
    hide_border() { if (this.ext.window_border?.win === this) this.ext.window_border.hide(); }
    show_border(ext = this.ext) {
        const f = ext.focus_window();
        if (f === this || entity_eq(ext.focused_window_entity(), this.entity)) ext.window_border?.show(this);
    }
    update_border_layout() {
        const f = this.ext.focus_window();
        if (f === this || entity_eq(this.ext.focused_window_entity(), this.entity)) this.ext.window_border?.show(this);
        else this.hide_border();
    }

    window_changed() {
        if (this.meta.minimized) {
            this.target_rect = null;
            return;
        }
        const r = this.rect(), t = this.target_rect;
        if (t && Math.abs(r.x - t.x) <= 4 && Math.abs(r.y - t.y) <= 4 &&
            Math.abs(r.width - t.width) <= 4 && Math.abs(r.height - t.height) <= 4) {
            this.target_rect = null;
            this.update_border_layout();
            return;
        }
        this.target_rect = null;
        const mon = this.meta.get_monitor(), prev_mon = this.ext.monitors.get(this.entity)?.[0];
        const mon_moved = prev_mon !== undefined && mon !== prev_mon && !this.grab;
        if (mon_moved) {
            this.ext.monitors.insert(this.entity, [mon, this.workspace_id()]);
            if (this.ext.auto_tiler && this.is_tilable(this.ext)) {
                this.ext.auto_tiler.detach_window(this.ext, this.entity);
                this.ext.auto_tiler.auto_tile(this.ext, this, false);
                this.ext.show_border_on_focused();
                return;
            }
        }
        this.ext.on_window_changed(this);
        if (mon_moved) this.ext.show_border_on_focused();
        else this.update_border_layout();
    }

    workspace_changed() {
        const nw = this.workspace_id();
        if (nw !== this.known_workspace) {
            this.known_workspace = nw;
            this.ext.monitors.insert(this.entity, [this.meta.get_monitor(), nw]);
            if (this.ext.auto_tiler && !this.meta.minimized && this.is_tilable(this.ext)) {
                this.ext.auto_tiler.auto_tile(this.ext, this, false);
            }
        }
        if (!this.meta.minimized) this.ext.register_fn(() => this.ext.show_border_on_focused());
    }

    wm_class_changed() {
        if (!this.ext.auto_tiler || this.meta.minimized) return;
        const tilable = this.is_tilable(this.ext);
        if (!tilable) this.ext.auto_tiler.detach_window(this.ext, this.entity);
        else if (!this.ext.auto_tiler.attached.contains(this.entity) && !this.awaiting_first_restack) {
            this.ext.auto_tiler.auto_tile(this.ext, this, false);
        }
        this.ext.register_fn(() => this.ext.show_border_on_focused());
    }

    destroy() {
        if (this.meta) for (const sig of this.window_signals) this.meta.disconnect(sig);
        this.window_signals = [];
        this.hide_border();
        this._float_cache = null;
    }
}
