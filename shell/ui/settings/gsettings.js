// SPDX-License-Identifier: GPL-3.0-or-later
// Typed wrapper (ExtensionSettings) over Kelp and GNOME desktop GSettings schemas.

import Gio from 'gi://Gio';
import { format_rgba, parse_rgba } from './color.js';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const A11Y_INTERFACE_SCHEMA = 'org.gnome.desktop.a11y.interface';
const WM_PREFERENCES_SCHEMA = 'org.gnome.desktop.wm.preferences';
const MUTTER_SCHEMA = 'org.gnome.mutter';

export function settings_new_schema(schema) {
    const source = Gio.SettingsSchemaSource.get_default();
    if (!source) return null;
    return source.lookup(schema, true) ? new Gio.Settings({ schema_id: schema }) : null;
}

const BOOL_KEYS = Object.freeze(['active-hint', 'enable-shortcuts', 'mouse-cursor-follow',
    'show-skip-taskbar', 'smart-border', 'smart-gaps', 'snap-to-grid', 'stacking-with-mouse']);

const UINT_KEYS = Object.freeze(['active-hint-border-radius', 'active-hint-size', 'column-size',
    'gap-inner', 'gap-outer', 'log-level', 'max-window-width', 'mouse-cursor-focus-location', 'row-size']);

export const TILING_MODES = Object.freeze(['octopus', 'seahorse', 'otter']);

export class ExtensionSettings {
    constructor(ext_settings) {
        this.ext = ext_settings;
        this.int = settings_new_schema(INTERFACE_SCHEMA);
        this.a11y = settings_new_schema(A11Y_INTERFACE_SCHEMA);
        this.wm = settings_new_schema(WM_PREFERENCES_SCHEMA);
        this.mutter = settings_new_schema(MUTTER_SCHEMA);
        this._cache = new Map();
        this._signals = [];
        for (const [obj, prefix] of [[this.ext, 'ext'], [this.int, 'int'],
            [this.a11y, 'a11y'], [this.wm, 'wm'], [this.mutter, 'mutter']]) {
            if (obj) this._signals.push([obj, obj.connect('changed', (_s, key) => this._cache.delete(`${prefix}:${key}`))]);
        }

        for (const key of BOOL_KEYS) {
            const prop = key.replace(/-/g, '_'), ckey = `ext:${key}`;
            this[prop] = () => this._cached(ckey, () => this.ext.get_boolean(key));
            this[`set_${prop}`] = (v) => this.ext.set_boolean(key, Boolean(v));
        }

        for (const key of UINT_KEYS) {
            const prop = key.replace(/-/g, '_'), ckey = `ext:${key}`;
            this[prop] = () => this._cached(ckey, () => this.ext.get_uint(key));
            this[`set_${prop}`] = (v) => this.ext.set_uint(key, Math.max(0, Number(v) | 0));
        }

        const fr = this.ext.get_strv('focus-right');
        if (fr.includes('<Super>l')) this.ext.set_strv('focus-right', fr.filter((k) => k !== '<Super>l'));
    }

    _cached(ckey, read) {
        if (!this._cache.has(ckey)) this._cache.set(ckey, read());
        return this._cache.get(ckey);
    }

    tile_by_default() { return this._cached('ext:tile-by-default', () => this.ext.get_boolean('tile-by-default')); }

    tiling_mode() {
        return this._cached('ext:tiling-mode', () => {
            const raw = this.ext.get_string('tiling-mode');
            return TILING_MODES.includes(raw) ? raw : 'octopus';
        });
    }

    set_tiling_mode(mode) {
        const valid = TILING_MODES.includes(mode) ? mode : 'octopus';
        if (this.tiling_mode() !== valid) this.ext.set_string('tiling-mode', valid);
        const should_tile = valid !== 'otter';
        if (this.tile_by_default() !== should_tile) this.ext.set_boolean('tile-by-default', should_tile);
    }

    set_tile_by_default(enable) {
        const b = Boolean(enable);
        if (this.tile_by_default() !== b) this.ext.set_boolean('tile-by-default', b);
        const current = this.tiling_mode();
        const next = b ? (current === 'otter' ? 'octopus' : current) : 'otter';
        if (current !== next) this.ext.set_string('tiling-mode', next);
    }

    set_active_hint_size(size) {
        this.ext.set_uint('active-hint-size', Math.max(1, Math.min(16, Number(size) | 0)));
    }

    focus_follows_mouse() {
        return this.wm ? this._cached('wm:focus-mode', () => this.wm.get_string('focus-mode') !== 'click') : false;
    }

    set_focus_follows_mouse(enable) {
        if (this.wm) this.wm.set_string('focus-mode', enable ? 'sloppy' : 'click');
    }

    is_high_contrast() {
        return this.a11y ? this._cached('a11y:high-contrast', () => this.a11y.get_boolean('high-contrast')) : false;
    }

    is_dark() {
        return this.int ? this._cached('int:color-scheme', () => this.int.get_string('color-scheme') === 'prefer-dark') : true;
    }

    workspaces_only_on_primary() {
        return this.mutter
            ? this._cached('mutter:workspaces-only-on-primary', () => this.mutter.get_boolean('workspaces-only-on-primary'))
            : false;
    }

    float_rules_json() { return this.ext.get_string('float-rules'); }
    set_float_rules_json(json) { this.ext.set_string('float-rules', String(json)); }

    hint_color_rgba() {
        return this._cached('ext:hint-color-rgba', () => format_rgba(parse_rgba(this.ext.get_string('hint-color-rgba'))));
    }

    set_hint_color_rgba(css_str) {
        this.ext.set_string('hint-color-rgba', format_rgba(parse_rgba(css_str)));
    }

    reset_defaults() {
        this.ext.delay();
        try {
            this.set_tiling_mode('octopus');
            this.set_enable_shortcuts(true);
            this.set_smart_border(false);
            this.set_smart_gaps(false);
            this.set_snap_to_grid(false);
            this.set_stacking_with_mouse(true);
            this.set_show_skip_taskbar(true);
            this.set_max_window_width(0);
            this.set_mouse_cursor_follow(false);
            this.set_mouse_cursor_focus_location(0);
            this.set_log_level(0);
            this.set_active_hint(true);
            this.set_active_hint_size(2);
            this.set_active_hint_border_radius(2);
            this.set_gap_inner(6);
            this.set_gap_outer(6);
            this.set_hint_color_rgba('rgb(255,0,0)');
        } finally {
            this.ext.apply();
        }
    }

    destroy() {
        for (const [obj, sig] of this._signals) obj.disconnect(sig);
        this._signals = [];
        this._cache.clear();
    }
}
