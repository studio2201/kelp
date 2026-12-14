// SPDX-License-Identifier: GPL-3.0-or-later
// Primary ECS World and window controller (`Ext extends Ecs.World`) coordinating tiling and UI.
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Ecs from '../../core/engine/ecs/world.js';
import * as log from '../../core/engine/ecs/events.js';
import { FocusSelector } from '../../core/engine/geom/focus.js';
import { ModalTiler } from '../engine/modal/modal_tiler.js';
import { Forest } from '../../core/engine/octopus/forest.js';
import { OctopusTiler } from '../../core/engine/octopus/octopus_tiler.js';
import { cascade_otter_windows, is_on_active_workspace } from '../../core/engine/tilers.js';
import { SeahorseTiler } from '../../core/engine/seahorse/seahorse_tiler.js';
import { ExtensionSettings, TILING_MODES } from '../ui/settings/gsettings.js';
import { Config, clear_regex_cache } from '../../core/ui/settings/float_rules.js';
import { Indicator } from '../ui/panel_indicator.js';
import { ExceptionDialog } from '../ui/exception_dialog.js';
import { Stack } from '../ui/stack.js';
import { ShellWindow, is_screen_lock_window } from './shell_window.js';
import { DialogHint, WindowBorder, focused_dialog_panel, ui_group_rect } from './window_border.js';
import { Keybindings } from './keybindings.js';
import * as Display from './controller_display.js';
import * as Workspace from './controller_workspace.js';
import { attach_controller_signals, await_first_restack, cancel_drag_signal } from './controller_signals.js';
export class Ext extends Ecs.World {
    constructor(extension) {
        super();
        const settings = new ExtensionSettings(extension.getSettings()), conf = new Config(settings);
        log.set_log_level(settings.log_level());
        conf.reload();
        Object.assign(this, {
            extension, path: extension.path, settings, conf,
            monitors: this.register_storage(), windows: this.register_storage(), id_map: new Map(),
            signals: [], size_signals_blocked: new Set(), prev_focused: [null, null], drag_signal: null,
            grab_op: null, _started: false, dialog_hint: new DialogHint(this), window_border: new WindowBorder(this),
            current_style: null, _current_style_name: null, _hint_style: undefined, _last_accent_key: undefined,
            _batch_retile: false, focus_selector: new FocusSelector(), _switching_mode: false,
            overlay: new St.BoxLayout({ style_class: 'kelp-overlay', visible: false }),
        });
        try {
            global.window_group.add_child(this.overlay);
            Display.update_scale(this);
            Display.load_theme(this);
            const mode = this.settings.tiling_mode();
            Display.set_edge_tiling(this, mode === 'otter');
            Object.assign(this, {
                events: new log.GLibExecutor(), tiler: new ModalTiler(this), mode,
                auto_tiler: this._create_tiler_for_mode(mode), keybindings: new Keybindings(this).sync(this),
                exception_dialog: new ExceptionDialog(this), indicator: new Indicator(this),
            });
            attach_controller_signals(this);
            for (const actor of global.get_window_actors()) this.on_window_create(actor.get_meta_window());
            this._started = true;
        } catch (err) {
            this.destroy();
            throw err;
        }
    }
    _create_tiler_for_mode(mode) {
        if (mode === 'octopus') {
            const f = new Forest()
                .connect_on_attach((p, c) => this.auto_tiler?.attached.insert(c, p))
                .connect_on_detach((c) => this.auto_tiler?.attached.remove(c));
            return new OctopusTiler(f, this.register_storage());
        }
        return mode === 'seahorse' ? new SeahorseTiler(this.register_storage()) : null;
    }
    _destroy_auto_tiler() {
        if (!this.auto_tiler) return;
        const old_att = this.auto_tiler.attached;
        this.auto_tiler.destroy(this);
        this.unregister_storage(old_att);
        this.auto_tiler = null;
    }
    _remove_signal(entry, disconnect = true) {
        if (!entry) return;
        if (disconnect) entry[0].disconnect(entry[1]);
        const idx = this.signals.indexOf(entry);
        if (idx !== -1) this.signals.splice(idx, 1);
    }
    register(event) { this.events?.send(event, (ev) => this.run(ev)); }
    register_fn(callback) { this.register(log.ExtEvent.Callback(callback)); }

    run(event) {
        if (event.kind === log.GlobalEvent.Callback) event.callback();
        else if (event.kind === log.GlobalEvent.WindowCreate) this.on_window_create(event.window);
    }

    on_window_create(window) {
        const actor = window?.get_compositor_private();
        if (!actor || actor.is_destroyed() || window.is_override_redirect() ||
            window.get_window_type() !== Meta.WindowType.NORMAL || is_screen_lock_window(window)) return null;
        const existing = this.get_window(window);
        if (existing) return existing;
        const entity = this.create_entity(), seq = window.get_stable_sequence();
        this.id_map.set(seq, entity);
        const sw = new ShellWindow(entity, window, this), tilable = sw.is_tilable(this);
        Object.assign(sw, { seq, awaiting_first_restack: this._started,
            floating_rect: !this.auto_tiler || !tilable ? sw.rect() : null });
        log.debug(`window create: ${window.get_wm_class() ?? '?'} tilable=${tilable}`);
        this.windows.insert(entity, sw);
        this.monitors.insert(entity, [window.get_monitor(), sw.workspace_id()]);
        sw.actor_destroy_sig = [actor, actor.connect('destroy', () => this.on_destroy(entity))];
        this.signals.push(sw.actor_destroy_sig);
        if (sw.awaiting_first_restack) await_first_restack(this, sw);
        else if (this.auto_tiler && tilable) this.auto_tiler.auto_tile(this, sw, false);
        return sw;
    }

    on_destroy(entity) {
        const win = this.windows.get(entity);
        if (!win) return;
        if (Ecs.entity_eq(this.grab_op?.entity, entity)) {
            [win.grab = false, cancel_drag_signal(this)];
            if (this.overlay) this.overlay.visible = false;
        }
        if (this.tiler && Ecs.entity_eq(this.tiler.window, entity)) this.tiler.exit(this);
        else if (this.tiler && Ecs.entity_eq(this.tiler.swap_window, entity)) this.tiler.swap_window = null;
        this.size_signals_unblock(win);
        this._remove_signal(win.restack_sig, true);
        win.restack_sig = null;
        if (win.seq !== undefined && win.seq !== null) this.id_map.delete(win.seq);
        this._remove_signal(win.actor_destroy_sig, false);
        win.actor_destroy_sig = null;
        if (this.auto_tiler) this.auto_tiler.detach_window(this, entity, true);
        win.destroy();
        this.delete_entity(entity);
        this.register_fn(() => this.show_border_on_focused());
    }

    on_minimize(win) {
        if (!win.meta.minimized && is_on_active_workspace(win, this)) win.meta.get_compositor_private()?.show();
        if (this.auto_tiler) {
            if (win.meta.minimized) this.auto_tiler.detach_window(this, win.entity, true);
            else if (win.is_tilable(this)) this.auto_tiler.auto_tile(this, win, false);
        }
        this.register_fn(() => this.show_border_on_focused());
    }

    on_window_changed(win) {
        if (win.meta.is_fullscreen()) return;
        if (!this.auto_tiler) {
            win.floating_rect = win.rect();
            return;
        }
        if (this.size_signals_blocked.has(`${win.entity[0]}:${win.entity[1]}`) || win.grab) return;
        this.auto_tiler.reflow(this, win.entity);
    }

    get_window(meta) {
        const entity = meta ? this.id_map.get(meta.get_stable_sequence()) : null;
        return entity ? this.windows.get(entity) : null;
    }

    set_overlay(rect) {
        if (!this.overlay || !rect) return;
        Object.assign(this.overlay, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        if (this.overlay.get_parent() === global.window_group) {
            global.window_group.set_child_above_sibling(this.overlay, null);
        }
    }

    focus_window() { return this.get_window(global.display.get_focus_window()); }
    focused_window_entity() { return this.prev_focused[1]; }
    previously_focused(win) { return Workspace.previously_focused(this, win); }
    active_monitor() { return global.display.get_current_monitor(); }
    active_workspace() { return Workspace.active_workspace(); }
    should_ignore_workspace(monitor) { return Workspace.should_ignore_workspace(this, monitor); }
    workspace_id(win) { return Workspace.workspace_id(this, win); }
    cursor_status() { return Workspace.cursor_status(); }
    windows_at_pointer(c, m, w) { return Workspace.windows_at_pointer(this, c, m, w); }
    monitor_work_area(monitor) { return Display.monitor_work_area(monitor); }
    active_window_list() { return Workspace.active_window_list(this); }
    on_focused(win) { Workspace.on_focused(this, win); }
    size_signals_block(win) { if (win) this.size_signals_blocked.add(`${win.entity[0]}:${win.entity[1]}`); }
    size_signals_unblock(win) { if (win) this.size_signals_blocked.delete(`${win.entity[0]}:${win.entity[1]}`); }
    cycle_mode() { this.set_mode(TILING_MODES[(TILING_MODES.indexOf(this.mode) + 1) % TILING_MODES.length]); }
    set_mode(mode) { Workspace.switch_mode(this, mode); }
    make_stack(active_entity, workspace, monitor = 0) { return new Stack(this, active_entity, workspace, monitor); }
    unload_theme() { Display.unload_theme(this); }
    sync_seahorse_peeks(id, rects) { Display.sync_seahorse_peeks(this, id, rects); }
    clear_seahorse_peeks() { Display.clear_seahorse_peeks(this); }

    invalidate_hint_style() { this._hint_style = undefined; }
    hide_all_borders() {
        this.window_border?.hide();
        this.dialog_hint?.hide();
    }

    show_border_on_focused() {
        const panel = focused_dialog_panel();
        if (panel) {
            this.window_border?.hide();
            this.dialog_hint?.show(ui_group_rect(panel));
            return;
        }
        this.dialog_hint?.hide();
        const win = this.focus_window() ?? (this.prev_focused[1] ? this.windows.get(this.prev_focused[1]) : null);
        win ? this.window_border?.show(win) : this.window_border?.hide();
    }

    move_global(dir) { Workspace.move_global(this, dir); }

    retile_workspace() {
        if (!this.auto_tiler) cascade_otter_windows(this);
        else this.auto_tiler.retile_all(this);
        this.register_fn(() => this.show_border_on_focused());
    }

    reload_config() {
        this.conf.reload();
        if (this.auto_tiler) {
            for (const [, win] of this.windows.iter()) {
                if (win.meta?.minimized) continue;
                if (!win.is_tilable(this)) this.auto_tiler.detach_window(this, win.entity);
                else if (!this.auto_tiler.attached.contains(win.entity)) this.auto_tiler.auto_tile(this, win, false);
            }
        }
        this.show_border_on_focused();
    }

    exit_modes() {
        this.tiler?.exit(this);
        this.exception_dialog?.close();
        if (this.overlay) this.overlay.visible = false;
    }

    destroy() {
        this.exit_modes();
        this.indicator = (this.indicator?.destroy(), null);
        cancel_drag_signal(this);
        this.events?.stop();
        this.tiler?.disable();
        this.keybindings?.disable();
        for (const [obj, sig] of this.signals) {
            try {
                obj.disconnect(sig);
            } catch (_e) {
                /* ignore disposed object during teardown */
            }
        }
        this._destroy_auto_tiler();
        this.clear_seahorse_peeks();
        Display.restore_edge_tiling(this);
        for (const [ent, win] of this.windows.iter()) {
            if (!win.meta?.minimized) win.meta?.get_compositor_private?.()?.show?.();
            win.destroy();
            this.delete_entity(ent);
        }
        this.id_map.clear();
        for (const k of ['overlay', 'window_border', 'dialog_hint']) this[k] = (this[k]?.destroy(), null);
        this.settings?.destroy?.();
        Object.assign(this, { signals: [], events: null, tiler: null, keybindings: null, focus_selector: null });
        clear_regex_cache();
        this.unload_theme();
    }
}
