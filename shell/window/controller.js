// SPDX-License-Identifier: GPL-3.0-or-later
// Primary ECS World and window controller (`Ext extends Ecs.World`) coordinating tiling and UI.

import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Ecs from '../../core/engine/ecs/world.js';
import * as log from '../../core/engine/ecs/events.js';
import { ExtEvent, GlobalEvent, WakeupExecutor } from '../../core/engine/ecs/events.js';
import { FocusSelector } from '../../core/engine/geom/focus.js';
import { ModalTiler } from '../engine/modal/modal_tiler.js';
import { Forest } from '../../core/engine/octopus/forest.js';
import { OctopusTiler } from '../../core/engine/octopus/octopus_tiler.js';
import { cascade_otter_windows, is_on_active_workspace, snap_otter_window } from '../../core/engine/tilers.js';
import { SeahorseTiler, move_in_strip } from '../../core/engine/seahorse/seahorse_tiler.js';
import { ExtensionSettings, TILING_MODES } from '../ui/settings/gsettings.js';
import { Config, clear_regex_cache } from '../../core/ui/settings/float_rules.js';
import { Indicator } from '../ui/panel_indicator.js';
import { ExceptionDialog } from '../ui/exception_dialog.js';
import { ShellWindow, is_screen_lock_window } from './shell_window.js';
import { DialogHint, focused_dialog_panel, ui_group_rect } from './window_border.js';
import { Keybindings, switch_mode } from './keybindings.js';
import {
    clear_seahorse_peeks, load_theme, monitor_work_area, restore_edge_tiling,
    set_edge_tiling, sync_seahorse_peeks, unload_theme, update_scale,
} from './controller_display.js';
import {
    active_window_list, active_workspace, cursor_status, focus_down, focus_left,
    focus_right, focus_up, move_window_to_monitor, move_window_to_workspace,
    on_focused, previously_focused, should_ignore_workspace, tab_list,
    windows_at_pointer, workspace_id,
} from './controller_workspace.js';
import { attach_controller_signals, cancel_drag_signal } from './controller_signals.js';

export class Ext extends Ecs.World {
    constructor(extension) {
        super();
        this.extension = extension; this.path = extension.path;
        this.settings = new ExtensionSettings(extension.getSettings());
        log.set_log_level(this.settings.log_level());
        this.conf = new Config(this.settings); this.conf.reload();
        this.monitors = this.register_storage(); this.windows = this.register_storage();
        this.id_map = new Map(); this.signals = []; this.size_signals_blocked = new Set();
        this.prev_focused = [null, null]; this.drag_signal = null; this.grab_op = null;
        this._started = false; this.dialog_hint = new DialogHint(this);
        this.ignore_display_update = false; this.current_style = null;
        this.focus_selector = new FocusSelector(); this._switching_mode = false;
        try {
            this.overlay = new St.BoxLayout({ style_class: 'kelp-overlay', visible: false });
            if (global.window_group) global.window_group.add_child(this.overlay);
            update_scale(this); load_theme(this);
            this.events = new WakeupExecutor(); this.tiler = new ModalTiler(this);
            this.mode = this.settings.tiling_mode(); this.auto_tiler = this._create_tiler_for_mode(this.mode);
            set_edge_tiling(this, this.mode === 'otter'); this.keybindings = new Keybindings(this).sync(this);
            this.exception_dialog = new ExceptionDialog(this); this.indicator = new Indicator(this);
            attach_controller_signals(this);
            const actors = global.get_window_actors?.() ?? [];
            for (const actor of actors) {
                const win = actor.get_meta_window();
                if (win) this.on_window_create(win);
            }
            this._started = true;
        } catch (err) { this.destroy(); throw err; }
    }

    _create_auto_tiler() {
        const f = new Forest()
            .connect_on_attach((p, c) => this.auto_tiler?.attached.insert(c, p))
            .connect_on_detach((c) => this.auto_tiler?.attached.remove(c));
        return new OctopusTiler(f, this.register_storage());
    }
    _create_tiler_for_mode(mode) {
        if (mode === 'octopus') return this._create_auto_tiler();
        return mode === 'seahorse' ? new SeahorseTiler(this.register_storage()) : null;
    }
    _destroy_auto_tiler() {
        if (!this.auto_tiler) return;
        const old_att = this.auto_tiler.attached;
        this.auto_tiler.destroy(this); this.unregister_storage(old_att); this.auto_tiler = null;
    }

    register(event) { this.events?.send(event, (ev) => this.run(ev)); }
    register_fn(callback) { this.register(ExtEvent.Callback(callback)); }

    run(event) {
        if (event.kind === GlobalEvent.Callback) event.callback();
        else if (event.kind === GlobalEvent.WindowCreate) this.on_window_create(event.window);
    }

    on_window_create(window) {
        const actor = window.get_compositor_private();
        if (!actor || window.is_override_redirect?.() || window.get_window_type?.() !== Meta.WindowType.NORMAL ||
            is_screen_lock_window(window)) return null;
        let sw = this.get_window(window);
        if (sw) return sw;
        const entity = this.create_entity(), seq = window.get_stable_sequence();
        this.id_map.set(seq, entity);
        sw = new ShellWindow(entity, window, window.get_window_type(), this);
        sw.seq = seq; sw.awaiting_first_restack = this._started;
        const tilable = sw.is_tilable(this);
        log.debug(`window create: ${window.get_wm_class() ?? '?'} tilable=${tilable}`);
        sw.floating_rect = !this.auto_tiler || !tilable ? sw.rect() : null;
        this.windows.insert(entity, sw); this.monitors.insert(entity, [window.get_monitor(), sw.workspace_id()]);
        sw.actor_destroy_sig = [actor, actor.connect('destroy', () => this.on_destroy(entity))];
        this.signals.push(sw.actor_destroy_sig);
        if (sw.awaiting_first_restack) this._await_first_restack(sw);
        else if (this.auto_tiler && tilable) this.auto_tiler.auto_tile(this, sw, false);
        return sw;
    }

    _await_first_restack(sw) {
        const display = global.display;
        if (!display) return;
        const entry = [display, 0];
        const id = display.connect('restacked', () => {
            display.disconnect(id);
            const idx = this.signals.indexOf(entry);
            if (idx !== -1) this.signals.splice(idx, 1);
            sw.restack_sig = null; sw.awaiting_first_restack = false;
            if (sw.actor_exists() && this.auto_tiler && sw.is_tilable(this) && !sw.meta.minimized) {
                this.auto_tiler.auto_tile(this, sw, false);
            }
        });
        entry[1] = id; sw.restack_sig = entry; this.signals.push(entry);
    }

    on_destroy(entity) {
        const win = this.windows.get(entity);
        if (!win) return;
        this.size_signals_unblock(win);
        if (win.restack_sig) {
            win.restack_sig[0].disconnect(win.restack_sig[1]);
            const r_idx = this.signals.indexOf(win.restack_sig);
            if (r_idx !== -1) this.signals.splice(r_idx, 1);
            win.restack_sig = null;
        }
        const seq = win.seq, idx = win.actor_destroy_sig ? this.signals.indexOf(win.actor_destroy_sig) : -1;
        if (seq !== undefined && seq !== null) this.id_map.delete(seq);
        if (idx !== -1) this.signals.splice(idx, 1);
        win.actor_destroy_sig = null;
        if (this.auto_tiler) this.auto_tiler.detach_window(this, entity, true);
        win.destroy(); this.delete_entity(entity);
        this.register_fn(() => this.show_border_on_focused());
    }

    on_minimize(win) {
        if (!win.meta.minimized && is_on_active_workspace(win, this)) win.meta.get_compositor_private()?.show();
        if (!this.auto_tiler) return;
        if (win.meta.minimized) this.auto_tiler.detach_window(this, win.entity, true);
        else if (win.is_tilable(this)) this.auto_tiler.auto_tile(this, win, false);
    }

    on_window_changed(win) {
        if (win.meta.is_fullscreen()) return;
        if (!this.auto_tiler) { win.floating_rect = win.rect(); return; }
        if (this.size_signals_blocked.has(`${win.entity[0]}:${win.entity[1]}`) || win.grab) return;
        this.auto_tiler.reflow(this, win.entity);
    }

    get_window(meta) {
        if (!meta) return null;
        const entity = this.id_map.get(meta.get_stable_sequence());
        return entity ? this.windows.get(entity) : null;
    }

    set_overlay(rect) {
        if (!this.overlay || !rect) return;
        Object.assign(this.overlay, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        if (global.window_group && this.overlay.get_parent() === global.window_group) {
            global.window_group.set_child_above_sibling(this.overlay, null);
        }
    }
    focus_window() { return this.get_window(global.display.get_focus_window()); }
    focused_window_entity() { return this.prev_focused[1]; }
    previously_focused(win) { return previously_focused(this, win); }
    active_monitor() { return global.display.get_current_monitor(); }
    active_workspace() { return active_workspace(); }
    should_ignore_workspace(monitor) { return should_ignore_workspace(this, monitor); }
    workspace_id(win) { return workspace_id(this, win); }
    cursor_status() { return cursor_status(); }
    windows_at_pointer(c, m, w) { return windows_at_pointer(this, c, m, w); }
    monitor_work_area(monitor) { return monitor_work_area(this, monitor); }
    active_window_list() { return active_window_list(this); }
    tab_list(soort, ws) { return tab_list(this, soort, ws); }
    on_focused(win) { on_focused(this, win); }
    focus_left() { focus_left(this); }
    focus_right() { focus_right(this); }
    focus_down() { focus_down(this); }
    focus_up() { focus_up(this); }
    move_monitor(dir) { move_window_to_monitor(this, dir); }
    move_workspace(dir) { move_window_to_workspace(this, dir); }
    size_signals_block(win) { if (win) this.size_signals_blocked.add(`${win.entity[0]}:${win.entity[1]}`); }
    size_signals_unblock(win) { if (win) this.size_signals_blocked.delete(`${win.entity[0]}:${win.entity[1]}`); }
    show_border_on_focused() {
        this.hide_all_borders();
        const panel = focused_dialog_panel();
        if (panel) { this.dialog_hint.show(ui_group_rect(panel)); return; }
        const win = this.focus_window() ?? (this.prev_focused[1] ? this.windows.get(this.prev_focused[1]) : null);
        win?.show_border(this);
    }
    hide_all_borders() { for (const [, win] of this.windows.iter()) win.hide_border(); this.dialog_hint.hide(); }
    toggle_floating() { if (this.auto_tiler) this.auto_tiler.toggle_floating(this); }
    toggle_tiling() { this.cycle_mode(); }
    cycle_mode() { this.set_mode(TILING_MODES[(TILING_MODES.indexOf(this.mode) + 1) % TILING_MODES.length]); }
    set_mode(mode) { switch_mode(this, mode); }

    move_global(dir) {
        log.debug(`[kelp] move_global dir=${dir} seahorse=${Boolean(this.auto_tiler?.is_seahorse)}`);
        if (this.auto_tiler?.is_seahorse) { move_in_strip(this, ['left', 'up', 'right', 'down'][dir]); return; }
        if (!this.auto_tiler) { snap_otter_window(this, dir); return; }
        const ent = this.focus_window()?.entity;
        if (dir === 0) this.tiler.move_left(this, ent); else if (dir === 1) this.tiler.move_up(this, ent);
        else if (dir === 2) this.tiler.move_right(this, ent); else this.tiler.move_down(this, ent);
    }

    retile_workspace() {
        if (!this.auto_tiler) cascade_otter_windows(this);
        else this.auto_tiler.retile_all(this);
    }

    reload_config() {
        this.conf.reload();
        if (!this.auto_tiler) return;
        for (const [, win] of this.windows.iter()) {
            if (!win.is_tilable(this)) this.auto_tiler.detach_window(this, win.entity);
            else if (!this.auto_tiler.attached.contains(win.entity)) this.auto_tiler.auto_tile(this, win, false);
        }
    }
    exception_drawer() { this.exception_dialog.open(); }
    unload_theme() { unload_theme(this); }
    sync_seahorse_peeks(id, rects) { sync_seahorse_peeks(this, id, rects); }
    clear_seahorse_peeks() { clear_seahorse_peeks(this); }
    exit_modes() { this.tiler?.exit(this); this.exception_dialog?.close(); if (this.overlay) this.overlay.visible = false; }

    destroy() {
        this.exit_modes(); cancel_drag_signal(this);
        this.events?.stop(); this.events = null; this.tiler?.disable(); this.keybindings?.disable();
        for (const [obj, sig] of this.signals) obj.disconnect(sig);
        this.signals = []; this._destroy_auto_tiler(); this.clear_seahorse_peeks(); restore_edge_tiling(this);
        for (const [ent, win] of this.windows.iter()) {
            if (!win.meta?.minimized) win.meta?.get_compositor_private?.()?.show?.();
            win.destroy(); this.delete_entity(ent);
        }
        this.id_map.clear();
        if (this.indicator) { this.indicator.destroy(); this.indicator = null; }
        if (this.overlay) { this.overlay.destroy(); this.overlay = null; }
        if (this.dialog_hint) { this.dialog_hint.destroy(); this.dialog_hint = null; }
        this.focus_selector = null; clear_regex_cache(); this.unload_theme();
    }
}
