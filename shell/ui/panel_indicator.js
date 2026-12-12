// SPDX-License-Identifier: GPL-3.0-or-later
// GNOME Shell top-bar status area menu and mode switcher indicator for Kelp.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { settings_new_schema } from './settings/gsettings.js';
import { focus_direction } from '../window/controller_workspace.js';

function number_entry(label, { value, min = 0, max = 128, get_current = null }, callback) {
    const entry = new St.Entry({
        text: String(value),
        input_purpose: Clutter.InputContentPurpose.NUMBER,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        style_class: 'kelp-entry',
    });
    const apply_val = (raw) => {
        const parsed = parseInt(raw, 10);
        const v = Number.isNaN(parsed) ? min : Math.max(min, Math.min(max, parsed));
        entry.set_text(String(v));
        callback(v);
    };
    const text = entry.clutter_text;
    text.set_max_length(3);
    entry.connect('key-release-event', (_actor, event) => {
        const sym = event.get_key_symbol?.(), code = event.get_key_code?.();
        if (sym !== Clutter.KEY_Return && sym !== Clutter.KEY_KP_Enter && code !== 36 && code !== 104) {
            return Clutter.EVENT_PROPAGATE;
        }
        apply_val(entry.get_text());
        return Clutter.EVENT_STOP;
    });
    text.connect('key-focus-out', () => {
        const raw = entry.get_text();
        if (get_current && raw === String(get_current())) return;
        apply_val(raw);
    });
    const adjust = (delta) => apply_val(parseInt(entry.get_text(), 10) + delta);
    entry.connect('scroll-event', (_actor, event) => {
        const dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) adjust(1);
        else if (dir === Clutter.ScrollDirection.DOWN) adjust(-1);
        else return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    });
    const dec = new St.Button({ label: '-', style_class: 'button kelp-button', y_align: Clutter.ActorAlign.CENTER });
    const inc = new St.Button({ label: '+', style_class: 'button kelp-button', y_align: Clutter.ActorAlign.CENTER });
    dec.connect('clicked', () => adjust(-1));
    inc.connect('clicked', () => adjust(1));
    const item = new PopupMenu.PopupBaseMenuItem({ reactive: false });
    item.add_child(new St.Label({ text: label, x_expand: true, y_align: Clutter.ActorAlign.CENTER }));
    item.add_child(dec);
    item.add_child(entry);
    item.add_child(inc);
    return [item, entry];
}

function toggle_item(label, active, connect) {
    const toggle = new PopupMenu.PopupSwitchMenuItem(label, active);
    toggle.label.set_y_align(Clutter.ActorAlign.CENTER);
    toggle.connect('toggled', (_item, state) => connect(state));
    return toggle;
}

const KelpButton = GObject.registerClass(
    class KelpButton extends PanelMenu.Button {
        _init(ext) {
            super._init(0.0, _('Kelp Auto-Tiler'), false);
            this.ext = ext;
            this._disable_click_gesture();
            this.icon_octopus = Gio.icon_new_for_string(`${ext.path}/icons/kelp-octopus-symbolic.svg`);
            this.icon_seahorse = Gio.icon_new_for_string(`${ext.path}/icons/kelp-seahorse-symbolic.svg`);
            this.icon_otter = Gio.icon_new_for_string(`${ext.path}/icons/kelp-otter-symbolic.svg`);
            this.icon = new St.Icon({ gicon: this._icon_for_mode(ext.mode), style_class: 'system-status-icon' });
            this.add_child(this.icon);
            this.connect('button-press-event', (_actor, event) => this._on_button_press(event));
            this.connect('touch-event', (_actor, event) => this._on_touch_event(event));
            this.connect('scroll-event', (_actor, event) => this._on_scroll_event(event));
        }

        _disable_click_gesture() {
            if (!this._clickGesture) return;
            this._clickGesture.set_enabled(false);
            if (this._clickGesture.get_actor?.() === this) this.remove_action(this._clickGesture);
        }

        setMenu(menu) {
            super.setMenu(menu);
            this._disable_click_gesture();
        }

        _icon_for_mode(mode) {
            if (mode === 'seahorse') return this.icon_seahorse;
            return mode === 'otter' ? this.icon_otter : this.icon_octopus;
        }

        sync_icon(mode_or_bool) {
            if (!this.icon) return;
            let mode = mode_or_bool;
            if (typeof mode_or_bool === 'boolean') mode = mode_or_bool ? 'octopus' : 'otter';
            this.icon.gicon = this._icon_for_mode(mode);
        }

        _on_button_press(event) {
            const btn = event.get_button();
            if (btn === Clutter.BUTTON_PRIMARY) {
                this.menu.close(true);
                this.ext.cycle_mode();
                return Clutter.EVENT_STOP;
            }
            if (btn === Clutter.BUTTON_SECONDARY) {
                this.menu.toggle();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        _on_touch_event(event) {
            if (event.type() !== Clutter.EventType.TOUCH_BEGIN) return Clutter.EVENT_PROPAGATE;
            this.menu.toggle();
            return Clutter.EVENT_STOP;
        }

        _on_scroll_event(event) {
            if (!this.ext.auto_tiler?.is_seahorse) return Clutter.EVENT_PROPAGATE;
            const dir = event.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) {
                focus_direction(this.ext, 'left');
                return Clutter.EVENT_STOP;
            }
            if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) {
                focus_direction(this.ext, 'right');
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
    },
);

const MODE_LABELS = Object.freeze([
    ['octopus', 'Octopus (2D Grid)'],
    ['seahorse', 'Seahorse (Scrolling Strip)'],
    ['otter', 'Otter (Floating)'],
]);

export class Indicator {
    constructor(ext) {
        this.ext = ext;
        this.button = new KelpButton(ext);
        this.wm_prefs = ext.settings?.wm ?? settings_new_schema('org.gnome.desktop.wm.preferences');
        this._signals = [];
        this.mode_items = new Map();
        const menu = this.button.menu;
        this._build_mode_menu(ext, menu);
        this._build_controls_menu(ext, menu);
        this.sync_mode(ext.mode);
        Main.panel.addToStatusArea('kelp', this.button);
    }

    _build_mode_menu(ext, menu) {
        for (const [mode_id, title] of MODE_LABELS) {
            const item = new PopupMenu.PopupMenuItem(_(title));
            item.connect('activate', () => {
                menu.close(true);
                ext.set_mode(mode_id);
            });
            this.mode_items.set(mode_id, item);
            menu.addMenuItem(item);
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.shortcuts = toggle_item(_('Keyboard Shortcuts'), ext.settings.enable_shortcuts(), (v) =>
            ext.settings.set_enable_shortcuts(v),
        );
        const is_ffm = () => (this.wm_prefs ? this.wm_prefs.get_string('focus-mode') !== 'click' : false);
        this.focus_follows_mouse = toggle_item(_('Focus Follows Mouse'), is_ffm(), (state) => {
            if (this.wm_prefs) this.wm_prefs.set_string('focus-mode', state ? 'sloppy' : 'click');
        });
        if (this.wm_prefs) {
            this._signals.push([
                this.wm_prefs,
                this.wm_prefs.connect('changed::focus-mode', () => this.focus_follows_mouse.setToggleState(is_ffm())),
            ]);
        }
        menu.addMenuItem(this.shortcuts);
        menu.addMenuItem(this.focus_follows_mouse);
    }

    _build_controls_menu(ext, menu) {
        this.active_hint = toggle_item(_('Show Active Hint'),
            ext.settings.active_hint(), (v) => ext.settings.set_active_hint(v));
        this.smart_gaps = toggle_item(_('Smart Gaps'), ext.settings.smart_gaps(), (v) => ext.settings.set_smart_gaps(v));
        const [gap_item, gap_entry] = number_entry(_('Gaps'),
            { value: ext.settings.gap_inner(), min: 0, max: 64, get_current: () => ext.settings.gap_inner() }, (v) => {
                ext.settings.set_gap_inner(v);
                ext.settings.set_gap_outer(v);
            });
        this.entry_gaps = gap_entry;
        const [size_item, size_entry] = number_entry(_('Active Hint Thickness'),
            { value: ext.settings.active_hint_size(), min: 1, max: 16 }, (v) => ext.settings.set_active_hint_size(v));
        this.border_size = size_entry;
        const [border_item, border_entry] = number_entry(_('Active Hint Border Radius'),
            { value: ext.settings.active_hint_border_radius(), min: 0, max: 32 },
            (v) => ext.settings.set_active_hint_border_radius(v));
        this.border_radius = border_entry;
        const add_action = (label, cb) => {
            const item = new PopupMenu.PopupMenuItem(_(label));
            item.connect('activate', () => {
                menu.close(true);
                cb();
            });
            menu.addMenuItem(item);
        };
        add_action('Retile Workspace', () => ext.retile_workspace());
        add_action('Floating Window Exceptions', () => ext.exception_dialog.open());
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        for (const item of [this.active_hint, this.smart_gaps, size_item, border_item, gap_item]) menu.addMenuItem(item);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add_action('Settings & About…', () => ext.extension?.openPreferences?.());
    }

    sync_mode(mode) {
        this.button.sync_icon(mode);
        for (const [mode_id, item] of this.mode_items.entries()) {
            item.setOrnament(mode_id === mode ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
        }
    }

    destroy() {
        for (const [obj, sig] of this._signals) obj.disconnect(sig);
        this._signals = [];
        this.wm_prefs = null;
        this.button?.destroy();
        this.button = null;
    }
}
