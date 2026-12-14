// SPDX-License-Identifier: GPL-3.0-or-later
// Tabbed window stack container managing St.BoxLayout tab headers and actor visibility.
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Ecs from '../../core/engine/ecs/world.js';
import { is_on_active_workspace } from '../../core/engine/tilers.js';
import { text_color_for_css } from './settings/color.js';
const TAB_HEIGHT = 24;
const INACTIVE_TAB_STYLE = null;
const URGENT_TAB_STYLE = 'background: #712600; color: white;';
function apply_tab_style(button, style_class, style) {
    button.style_class = style_class;
    button.style = style;
}
function active_tab_style(ext) {
    const color = ext.settings.hint_color_rgba();
    return `background: ${color}; color: ${text_color_for_css(color)};`;
}
function create_stack_tab(stack, window, active_style) {
    const ext = stack.ext, entity = window.entity;
    const label = new St.Label({ text: window.title() || window.name() || 'Window', y_align: Clutter.ActorAlign.CENTER });
    const button = new St.Button({
        reactive: true, can_focus: true, track_hover: true, x_expand: true,
        style_class: 'kelp-tab', style: active_style, child: label,
    });
    const entry = {
        active: true, entity, meta: window.meta, button, signals: [],
        window_changed: null, urgency_changed: null, attention_changed: null,
    };
    entry.signals.push(button.connect('clicked', () => {
        stack.activate(entity);
        const win = ext.windows.get(entity);
        if (win) {
            win.activate(false);
            ext.on_focused(win);
        }
    }));
    entry.window_changed = window.meta.connect('notify::title', () => {
        label.set_text(window.title() || window.name() || 'Window');
    });
    const on_urgency = () => {
        if (window.meta.demands_attention || window.meta.urgent) {
            apply_tab_style(button, 'kelp-tab kelp-tab-urgent', URGENT_TAB_STYLE);
        } else if (entry.active) apply_tab_style(button, 'kelp-tab kelp-tab-active', stack.active_style);
        else apply_tab_style(button, 'kelp-tab kelp-tab-inactive', INACTIVE_TAB_STYLE);
    };
    entry.urgency_changed = window.meta.connect('notify::urgent', on_urgency);
    entry.attention_changed = window.meta.connect('notify::demands-attention', on_urgency);
    return entry;
}
export class Stack {
    constructor(ext, active_entity, workspace, monitor = 0) {
        Object.assign(this, {
            ext, active: active_entity, active_id: 0, workspace, monitor, tabs: [],
            rect: null, restack: null, active_style: active_tab_style(ext),
            widgets: { tabs: new St.BoxLayout({ style_class: 'kelp-stack', reactive: true, x_expand: true }) },
        });
        global.window_group.add_child(this.widgets.tabs);
        this.restack = global.display.connect('restacked', () => this.restack_tabs());
        this.hint_signal = ext.settings.ext.connect('changed::hint-color-rgba', () => {
            this.active_style = active_tab_style(this.ext);
            const active_tab = this.tabs[this.active_id];
            const meta = active_tab ? (active_tab.meta ?? this.ext.windows.get(active_tab.entity)?.meta) : null;
            if (active_tab?.active && !meta?.urgent && !meta?.demands_attention) {
                active_tab.button.style = this.active_style;
            }
        });
    }
    on_active_workspace() {
        return this.ext.should_ignore_workspace(this.monitor) || this.workspace === this.ext.active_workspace();
    }
    sync_visibility(overview_visible = false) {
        if (!this.widgets) return;
        const on_active_ws = this.on_active_workspace();
        if (overview_visible) {
            this.widgets.tabs.hide();
            if (!on_active_ws) return;
            for (const c of this.tabs) {
                const win = this.ext.windows.get(c.entity);
                if (win && !win.meta.minimized) win.meta.get_compositor_private()?.show();
            }
        } else if (!on_active_ws) {
            this.widgets.tabs.hide();
            for (const c of this.tabs) this.comp_show(c.entity, false);
        } else if (this.ext.windows.get(this.active)?.meta.is_fullscreen()) this.widgets.tabs.hide();
        else {
            this.widgets.tabs.show();
            this.restack_tabs();
        }
    }
    restack_tabs() {
        const win = this.widgets ? this.ext.windows.get(this.active) : null;
        if (!win) return;
        if (win.meta.is_fullscreen()) {
            this.widgets.tabs.hide();
            return;
        }
        const actor = win.meta.get_compositor_private(), group = global.window_group;
        if (actor && this.widgets.tabs.get_parent() === group && actor.get_parent() === group) {
            group.set_child_below_sibling(this.widgets.tabs, actor);
        }
    }
    add(window, activate = true) {
        if (this.tabs.some((c) => Ecs.entity_eq(c.entity, window.entity))) return;
        const entry = create_stack_tab(this, window, this.active_style);
        this.tabs.push(entry);
        if (this.widgets) this.widgets.tabs.add_child(entry.button);
        if (activate) this.activate(this.active);
    }

    activate(entity) {
        if (!Ecs.entity_eq(entity, this.active) && !this.tabs.some((c) => Ecs.entity_eq(c.entity, entity))) return;
        this.active = entity;
        for (let i = 0; i < this.tabs.length; i += 1) {
            const c = this.tabs[i], is_active = Ecs.entity_eq(c.entity, entity);
            c.active = is_active;
            if (is_active) {
                this.active_id = i;
                apply_tab_style(c.button, 'kelp-tab kelp-tab-active', this.active_style);
            } else apply_tab_style(c.button, 'kelp-tab kelp-tab-inactive', INACTIVE_TAB_STYLE);
            this.comp_show(c.entity, is_active);
        }
        this.restack_tabs();
    }

    comp_show(entity, show, force = false) {
        const win = this.ext.windows.get(entity), actor = win?.meta.get_compositor_private();
        if (!actor) return;
        const on_active_ws = force || is_on_active_workspace(win, this.ext);
        if (show && !win.meta.minimized && on_active_ws) {
            actor.show();
            win.stack_Previously_hidden = false;
        } else if (!show && !win.meta.minimized) {
            actor.hide();
            win.stack_Previously_hidden = true;
        }
    }

    auto_activate() {
        if (this.tabs.length === 0) return null;
        if (this.active_id >= this.tabs.length) this.active_id = this.tabs.length - 1;
        const c = this.tabs[this.active_id];
        this.activate(c.entity);
        return c.entity;
    }

    deactivate(window) {
        for (const c of this.tabs) {
            if (!Ecs.entity_eq(c.entity, window.entity)) continue;
            this.tab_disconnect(c);
            this.comp_show(c.entity, true);
        }
    }

    remove_by_pos(idx) {
        const c = this.tabs[idx];
        if (!c) return;
        this.remove_tab_component(c);
        this.tabs.splice(idx, 1);
    }

    remove_tab(entity) {
        for (let idx = 0; idx < this.tabs.length; idx += 1) {
            if (!Ecs.entity_eq(this.tabs[idx].entity, entity)) continue;
            this.remove_by_pos(idx);
            if (this.tabs.length > 0) this.auto_activate();
            return idx;
        }
        return null;
    }

    remove_tab_component(c, restore_actor = true) {
        this.tab_disconnect(c);
        if (this.widgets && c.button.get_parent() === this.widgets.tabs) this.widgets.tabs.remove_child(c.button);
        c.button.destroy();
        if (restore_actor) this.comp_show(c.entity, true);
    }

    tab_disconnect(c) {
        for (const s of c.signals) {
            try {
                c.button.disconnect(s);
            } catch (_e) {
                /* ignore disposed button */
            }
        }
        c.signals = [];
        const meta = c.meta ?? this.ext.windows.get(c.entity)?.meta;
        for (const key of ['window_changed', 'urgency_changed', 'attention_changed']) {
            if (!c[key]) continue;
            if (meta) {
                try {
                    meta.disconnect(c[key]);
                } catch (_e) {
                    /* ignore disposed meta */
                }
            }
            c[key] = null;
        }
        c.meta = null;
    }

    update_positions(rect) {
        this.rect = { x: rect.x, y: rect.y, width: rect.width, height: Math.max(1, rect.height) };
        if (!this.widgets) return;
        const tab_h = TAB_HEIGHT * (this.ext.dpi || 1);
        const min_y = this.ext.monitor_work_area(this.monitor).y;
        this.widgets.tabs.set_position(this.rect.x, Math.max(min_y, this.rect.y - tab_h));
        this.widgets.tabs.set_size(this.rect.width, tab_h);
        this.sync_visibility();
    }

    sync_entities(entities, stack_idx) {
        for (const entity of entities) {
            const win = this.ext.windows.get(entity);
            if (win) win.stack = stack_idx;
        }
        if (this.tabs.length === entities.length &&
            this.tabs.every((c, i) => Ecs.entity_eq(c.entity, entities[i]))) return;
        this.clear(false);
        for (const entity of entities) {
            const win = this.ext.windows.get(entity);
            if (win) this.add(win, false);
        }
        if (this.tabs.length > 0) this.activate(this.active);
    }

    replace(window, idx = null) {
        const slot = idx !== null && idx !== undefined ? idx : this.active_id, c = this.tabs[slot];
        if (!c) return;
        this.remove_tab_component(c);
        const entry = create_stack_tab(this, window, this.active_style);
        this.tabs[slot] = entry;
        if (this.widgets) this.widgets.tabs.insert_child_at_index(entry.button, slot);
        this.activate(window.entity);
    }

    clear(restore_actors = true) {
        for (const c of this.tabs) this.remove_tab_component(c, restore_actors);
        this.tabs = [];
    }

    destroy() {
        if (this.restack !== null) global.display.disconnect(this.restack);
        this.restack = null;
        if (this.hint_signal && this.ext.settings?.ext) this.ext.settings.ext.disconnect(this.hint_signal);
        this.hint_signal = null;
        for (const c of this.tabs) {
            this.tab_disconnect(c);
            this.comp_show(c.entity, true, true);
        }
        this.tabs = [];
        this.widgets?.tabs.destroy();
        this.widgets = null;
    }
}
