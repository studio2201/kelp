// SPDX-License-Identifier: GPL-3.0-or-later
// Typed wrapper (ExtensionSettings) over the GSettings schemas plus the CSS colour codec it formats.

import Gio from 'gi://Gio';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const INTERFACE_KEY = 'gtk-theme';
const A11Y_INTERFACE_SCHEMA = 'org.gnome.desktop.a11y.interface';
const HIGH_CONTRAST_KEY = 'high-contrast';
const WM_PREFERENCES_SCHEMA = 'org.gnome.desktop.wm.preferences';
const WM_PREFERENCES_KEY = 'titlebar-uses-system-theme';
const MUTTER_SCHEMA = 'org.gnome.mutter';
const WORKSPACES_ONLY_ON_PRIMARY = 'workspaces-only-on-primary';

export function settings_new_schema(schema) {
    const source = Gio.SettingsSchemaSource.get_default();
    if (!source) return null;
    return source.lookup(schema, true) ? new Gio.Settings({ schema_id: schema }) : null;
}

const BOOL_KEYS = Object.freeze(['active-hint', 'enable-shortcuts', 'mouse-cursor-follows-active-window',
    'show-skip-taskbar', 'show-title', 'smart-gaps', 'snap-to-grid', 'stacking-with-mouse']);

const UINT_KEYS = Object.freeze(['active-hint-border-radius', 'column-size', 'gap-inner', 'gap-outer',
    'log-level', 'max-window-width', 'mouse-cursor-focus-location', 'row-size']);

export const TILING_MODES = Object.freeze(['octopus', 'seahorse', 'otter']);

export class ExtensionSettings {
    constructor(ext_settings) {
        this.ext = ext_settings;
        this.int = settings_new_schema(INTERFACE_SCHEMA); this.a11y = settings_new_schema(A11Y_INTERFACE_SCHEMA);
        this.wm = settings_new_schema(WM_PREFERENCES_SCHEMA); this.mutter = settings_new_schema(MUTTER_SCHEMA);

        for (const key of BOOL_KEYS) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => this.ext.get_boolean(key);
            this[`set_${prop}`] = (v) => this.ext.set_boolean(key, Boolean(v));
        }

        for (const key of UINT_KEYS) {
            const prop = key.replace(/-/g, '_');
            this[prop] = () => this.ext.get_uint(key);
            this[`set_${prop}`] = (v) => this.ext.set_uint(key, Math.max(0, Number(v) | 0));
        }

        if (this.ext.settings_schema?.has_key('focus-right')) {
            const fr = this.ext.get_strv('focus-right');
            if (fr.includes('<Super>l')) this.ext.set_strv('focus-right', fr.filter((k) => k !== '<Super>l'));
        }
    }

    tile_by_default() { return this.ext.get_boolean('tile-by-default'); }

    tiling_mode() {
        if (!this.ext.settings_schema.has_key('tiling-mode')) {
            return this.tile_by_default() ? 'octopus' : 'otter';
        }
        const raw = this.ext.get_string('tiling-mode');
        return TILING_MODES.includes(raw) ? raw : 'octopus';
    }

    set_tiling_mode(mode) {
        const valid = TILING_MODES.includes(mode) ? mode : 'octopus';
        if (this.ext.settings_schema.has_key('tiling-mode') && this.ext.get_string('tiling-mode') !== valid) {
            this.ext.set_string('tiling-mode', valid);
        }
        const should_tile = valid !== 'otter';
        if (this.ext.get_boolean('tile-by-default') !== should_tile) {
            this.ext.set_boolean('tile-by-default', should_tile);
        }
    }

    set_tile_by_default(enable) {
        const b = Boolean(enable);
        if (this.ext.get_boolean('tile-by-default') !== b) {
            this.ext.set_boolean('tile-by-default', b);
        }
        if (this.ext.settings_schema.has_key('tiling-mode')) {
            const current = this.tiling_mode();
            const next = b ? (current === 'otter' ? 'octopus' : current) : 'otter';
            if (current !== next) this.ext.set_string('tiling-mode', next);
        }
    }

    active_hint_size() {
        return this.ext.settings_schema?.has_key('active-hint-size') ? this.ext.get_uint('active-hint-size') : 2;
    }

    set_active_hint_size(size) {
        if (this.ext.settings_schema?.has_key('active-hint-size')) {
            const v = Math.max(1, Math.min(16, Number(size) | 0));
            this.ext.set_uint('active-hint-size', v);
        }
    }

    focus_follows_mouse() {
        return this.wm ? this.wm.get_string('focus-mode') !== 'click' : false;
    }

    set_focus_follows_mouse(enable) {
        if (this.wm) this.wm.set_string('focus-mode', enable ? 'sloppy' : 'click');
    }

    is_high_contrast() {
        const a11y_hc = this.a11y?.settings_schema?.has_key(HIGH_CONTRAST_KEY)
            ? this.a11y.get_boolean(HIGH_CONTRAST_KEY)
            : false;
        const gtk_hc = this.int ? this.int.get_string(INTERFACE_KEY).startsWith('HighContrast') : false;
        return a11y_hc || gtk_hc;
    }

    is_dark() {
        if (!this.int) return true;
        const theme = this.int.get_string(INTERFACE_KEY).toLowerCase();
        const color_scheme = this.int.settings_schema.has_key('color-scheme')
            ? this.int.get_string('color-scheme')
            : '';
        return theme.endsWith('dark') || theme.endsWith('inverse') || color_scheme === 'prefer-dark';
    }

    is_dark_shell() {
        return this.is_dark();
    }

    titlebar_uses_system_theme() {
        return this.wm?.settings_schema?.has_key(WM_PREFERENCES_KEY)
            ? this.wm.get_boolean(WM_PREFERENCES_KEY)
            : true;
    }

    workspaces_only_on_primary() {
        return this.mutter?.settings_schema?.has_key(WORKSPACES_ONLY_ON_PRIMARY)
            ? this.mutter.get_boolean(WORKSPACES_ONLY_ON_PRIMARY)
            : false;
    }

    float_rules_json() {
        return this.ext.settings_schema?.has_key('float-rules')
            ? this.ext.get_string('float-rules')
            : '{"float":[]}';
    }

    set_float_rules_json(json) {
        if (this.ext.settings_schema?.has_key('float-rules')) {
            this.ext.set_string('float-rules', String(json));
        }
    }

    hint_color_rgba() {
        const raw = this.ext.get_string('hint-color-rgba');
        return format_rgba(parse_rgba(raw));
    }

    set_hint_color_rgba(css_str) {
        this.ext.set_string('hint-color-rgba', format_rgba(parse_rgba(css_str)));
    }

    set_gap_inner(gap) {
        const v = Math.max(0, Number(gap) | 0);
        this.ext.set_uint('gap-inner', v);
    }

    set_gap_outer(gap) {
        const v = Math.max(0, Number(gap) | 0);
        this.ext.set_uint('gap-outer', v);
    }

    reset_defaults() {
        this.set_tiling_mode('octopus');
        this.set_enable_shortcuts(true);
        this.set_smart_gaps(false);
        this.set_snap_to_grid(false);
        this.set_stacking_with_mouse(true);
        this.set_show_skip_taskbar(true);
        this.set_max_window_width(0);
        this.set_mouse_cursor_follows_active_window(false);
        this.set_mouse_cursor_focus_location(0);
        this.set_log_level(0);
        this.set_active_hint(true);
        this.set_active_hint_size(2);
        this.set_active_hint_border_radius(2);
        this.set_gap_inner(6);
        this.set_gap_outer(6);
        this.set_hint_color_rgba('rgb(255,0,0)');
    }
}

const DEFAULT_RGBA = Object.freeze({ red: 255, green: 0, blue: 0, alpha: 1.0 });

function clamp_byte(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(255, Math.round(n)));
}

function clamp_alpha(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1.0;
    return Math.max(0.0, Math.min(1.0, n));
}

export function parse_rgba(input) {
    if (typeof input !== 'string') return { ...DEFAULT_RGBA };
    const s = input.trim();

    if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) {
        const hex = s.slice(1);
        if (hex.length <= 4) {
            const alpha = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1.0;
            return {
                red: clamp_byte(parseInt(hex[0] + hex[0], 16)),
                green: clamp_byte(parseInt(hex[1] + hex[1], 16)),
                blue: clamp_byte(parseInt(hex[2] + hex[2], 16)),
                alpha: clamp_alpha(alpha),
            };
        }
        const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1.0;
        return {
            red: clamp_byte(parseInt(hex.slice(0, 2), 16)),
            green: clamp_byte(parseInt(hex.slice(2, 4), 16)),
            blue: clamp_byte(parseInt(hex.slice(4, 6), 16)),
            alpha: clamp_alpha(alpha),
        };
    }

    const num = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?';
    const match = s.match(new RegExp(`^rgba?\\(\\s*(${num})\\s*,\\s*(${num})\\s*,\\s*(${num})(?:\\s*,\\s*(${num}%?))?\\s*\\)$`,
        'i'));
    if (match) {
        let alpha = 1.0;
        if (match[4] !== undefined) {
            const raw_a = match[4];
            alpha = raw_a.endsWith('%') ? parseFloat(raw_a) / 100 : parseFloat(raw_a);
        }
        return {
            red: clamp_byte(parseFloat(match[1])),
            green: clamp_byte(parseFloat(match[2])),
            blue: clamp_byte(parseFloat(match[3])),
            alpha: clamp_alpha(alpha),
        };
    }

    return { ...DEFAULT_RGBA };
}

export function format_rgba(rgba) {
    const src = rgba && typeof rgba === 'object' ? rgba : DEFAULT_RGBA;
    const r = clamp_byte(src.red);
    const g = clamp_byte(src.green);
    const b = clamp_byte(src.blue);
    const a = clamp_alpha(src.alpha);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}

