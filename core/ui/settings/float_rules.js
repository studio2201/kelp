// SPDX-License-Identifier: GPL-3.0-or-later
// User-configurable and built-in floating window exception matcher (`Config`, `DEFAULT_RULES`).

import { Ok, Err } from '../../engine/ecs/events.js';

const MAX_RULE_COUNT = 512;
export const MAX_CONFIG_BYTES = 65_536;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const DEFAULT_RULES = Object.freeze([
    { class: 'steam' }, { class: 'caligula', title: 'caligula' },
    { class: 'btm', title: 'btm' }, { class: 'macchina', title: 'macchina' },
    { class: 'com.rastersoft.ding' }, { class: 'com.rastersoft.dingtest' },
    { title: '^Desktop Icons.*$' }, { title: '@!' },
    { class: 'Authy Desktop' }, { class: 'Bitwarden' }, { class: 'Blueman-manager' },
    { class: 'Com.github.amezin.ddterm' }, { class: 'Com.github.donadigo.eddy' },
    { class: 'Conky' }, { title: 'Discord Updater' },
    { class: 'Enpass', title: 'Enpass Assistant' }, { class: 'File-roller' },
    { class: 'Firstrun' }, { class: 'Floating Window Exceptions' },
    { class: 'Gdm-settings' }, { class: 'Gjs', title: 'Settings' },
    { class: 'Gnome-abrt' }, { class: 'Gnome-calculator' }, { class: 'Gnome-calendar' },
    { class: 'Gnome-characters' }, { class: 'Gnome-clocks' },
    { class: 'Gnome-Custom-Shortcut-Dialog' }, { class: 'Gnome-disks' },
    { class: 'Gnome-font-viewer' }, { class: 'Gnome-initial-setup' },
    { class: 'Gnome-logs' }, { class: 'Gnome-network-displays' },
    { class: 'Gnome-power-statistics' }, { class: 'Gnome-screenshot' },
    { class: 'Gnome-session-properties' }, { class: 'Gnome-Shell-Extension-Prefs' },
    { class: 'Gnome-software' }, { class: 'Gnome-system-monitor' },
    { class: 'Gnome-terminal', title: 'Preferences – General' }, { class: 'Gnome-tweaks' },
    { class: 'Guake' }, { class: 'Io.elementary.sideload' }, { title: 'JavaEmbeddedFrame' },
    { class: 'KeePassXC' }, { class: 'KotatogramDesktop', title: 'Media viewer' },
    { class: 'Lutris' }, { class: 'Mozilla VPN' }, { class: 'Nm-connection-editor' },
    { class: 'org.gnome.Calculator' }, { class: 'org.gnome.Characters' },
    { class: 'org.gnome.Clocks' }, { class: 'org.gnome.FileRoller' },
    { class: 'org.gnome.FontViewer' }, { class: 'org.gnome.Loupe' },
    { class: 'org.gnome.NautilusPreviewer' }, { class: 'org.gnome.Screenshot' },
    { class: 'org.gnome.Settings' }, { class: 'org.gnome.Shell.Extensions' },
    { class: 'org.gnome.Snapshot' }, { class: 'org.gnome.SystemMonitor' },
    { class: 'org.gnome.Tweaks' }, { class: 'org.gnome.Weather' },
    { class: 'Pavucontrol' }, { class: 'Pinentry' },
    { class: 'Polkit-gnome-authentication-agent-1' }, { class: 'ProtonUp-Qt' },
    { class: 'Strip' }, { class: 'Signal', title: '^$' }, { class: 'Simple-scan' },
    { class: 'Solaar' }, { class: 'Spotify', title: 'Spotify Free' },
    { class: 'Steam', title: '^(?!Steam$).*$' }, { class: 'System-config-printer' },
    { class: 'TelegramDesktop', title: 'Media viewer' }, { class: 'Totem' },
    { class: 'Transmission-gtk' }, { class: 'update-manager', title: 'Software Updater' },
    { class: 'VirtualBox Manager' }, { class: 'Wine' }, { class: 'Winetricks' },
    { class: 'Xdg-desktop-portal-gtk' }, { class: 'Zenity' },
    { class: 'Zotero', title: 'Quick Format Citation' },
    { class: 'firefox', title: '^(?!.*Mozilla Firefox).*$' }, { class: 'ibus-.*' },
    { class: 'jetbrains-toolbox' }, { class: 'krunner' }, { class: 'pritunl' },
    { class: 're.sonny.Junction' }, { class: 'system76-driver' }, { class: 'tilda' },
    { class: 'zoom' }, { class: '^.*action=join.*$' }, { class: 'gjs' },
    { title: '^.*(Bitwarden|KeePassXC).*Password.*$' },
    { title: '^(?:Open|Save|Select|Choose) (?:File|Folder|Directory|Image|As).*$' },
    { title: '^Picture-in-Picture$' },
]);

const REGEX_CACHE = new Map();
const MAX_PATTERN_LEN = 256;
const MAX_TARGET_LEN = 512;
const NESTED_QUANT_RX = /\([^()]*[+*][^()]*\)[+*?{]/;
// Alternation whose branches can match the same text, repeated: (a|a)*$ style blowups.
const ALT_REPEAT_RX = /\\([^()]*\|[^()]*\\)[+*?{]/;
const REGEX_META_RX = /[\\^$.*+?()[\]{}|]/;
const escape_re = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

const DEFAULT_CLASS_SET = new Set();
const DEFAULT_CLASS_LITERALS = [];
const DEFAULT_COMPLEX_RULES = [];
for (const rule of DEFAULT_RULES) {
    if (rule.class && !rule.title && !REGEX_META_RX.test(rule.class)) {
        const lit = rule.class.trim();
        if (lit.length > 0) {
            DEFAULT_CLASS_SET.add(lit.toLowerCase());
            DEFAULT_CLASS_LITERALS.push(lit);
        }
    } else {
        DEFAULT_COMPLEX_RULES.push(rule);
    }
}
const DEFAULT_CLASS_RX = DEFAULT_CLASS_LITERALS.length > 0
    ? new RegExp(DEFAULT_CLASS_LITERALS.map(escape_re).join('|'), 'i')
    : null;

export function clear_regex_cache() {
    REGEX_CACHE.clear();
}

function safe_regex_match(pattern, target) {
    if (typeof pattern !== 'string' || typeof target !== 'string') return false;
    if (pattern.length === 0 || pattern.length > MAX_PATTERN_LEN) return false;
    const bounded = target.length > MAX_TARGET_LEN ? target.slice(0, MAX_TARGET_LEN) : target;
    if (pattern.toLowerCase() === bounded.toLowerCase()) return true;
    try {
        let rx = REGEX_CACHE.get(pattern);
        if (!rx) {
            if (NESTED_QUANT_RX.test(pattern) || ALT_REPEAT_RX.test(pattern)) return false;
            if (REGEX_CACHE.size >= MAX_RULE_COUNT) REGEX_CACHE.clear();
            rx = new RegExp(pattern, 'i');
            REGEX_CACHE.set(pattern, rx);
        }
        return rx.test(bounded);
    } catch (_e) {
        /* Invalid user regex pattern — ignore match safely */
        return false;
    }
}

function rule_matches(rule, wm_class, wm_title) {
    if (!rule || typeof rule !== 'object') return false;
    const has_class = typeof rule.class === 'string' && rule.class.length > 0;
    const has_title = typeof rule.title === 'string' && rule.title.length > 0;
    if (!has_class && !has_title) return false;
    if (has_class && !safe_regex_match(rule.class.trim(), wm_class)) return false;
    if (has_title && !safe_regex_match(rule.title, wm_title)) return false;
    return true;
}

function sanitize_rule(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    for (const k of Object.keys(r)) if (FORBIDDEN_KEYS.has(k)) return null;
    const has_c = typeof r.class === 'string' && r.class.length > 0 && r.class.length <= MAX_PATTERN_LEN;
    const has_t = typeof r.title === 'string' && r.title.length > 0 && r.title.length <= MAX_PATTERN_LEN;
    if (!has_c && !has_t) return null;
    const out = {};
    if (has_c) out.class = r.class;
    if (has_t) out.title = r.title;
    if (typeof r.disabled === 'boolean') out.disabled = r.disabled;
    return out;
}

export class Config {
    constructor(settings = null) {
        this.settings = settings;
        this.float = [];
        this.gen = 0;
    }

    add_app_exception(wm_class) {
        if (!wm_class) return;
        for (const r of this.float) {
            if (!r.disabled && r.class === wm_class && r.title === undefined) return;
        }
        this.float.push({ class: String(wm_class), disabled: false });
        this.gen += 1;
        this.save();
    }

    window_shall_float(wm_class, wm_title) {
        const cls = String(wm_class ?? '');
        const title = String(wm_title ?? '');
        for (const rule of this.float) {
            if (rule_matches(rule, cls, title)) return !rule.disabled;
        }
        if (cls) {
            const bounded = cls.length > MAX_TARGET_LEN ? cls.slice(0, MAX_TARGET_LEN) : cls;
            if (DEFAULT_CLASS_SET.has(bounded.toLowerCase()) || DEFAULT_CLASS_RX?.test(bounded)) {
                return true;
            }
        }
        for (const rule of DEFAULT_COMPLEX_RULES) {
            if (rule_matches(rule, cls, title)) return true;
        }
        return false;
    }

    rule_disabled(rule) {
        for (const value of this.float.values()) {
            if (value.disabled && rule.class === value.class && rule.title === value.title) return true;
        }
        return false;
    }

    toggle_system_exception(wm_class, wm_title, disabled) {
        if (disabled) {
            for (const value of this.float.values()) {
                if (value.disabled && value.class === wm_class && value.title === wm_title) {
                    return;
                }
            }
            this.float.push({ class: wm_class, title: wm_title, disabled: true });
            this.gen += 1;
            this.save();
            return;
        }
        this.float = this.float.filter((v) => !(v.disabled && v.class === wm_class && v.title === wm_title));
        this.gen += 1;
        this.save();
    }

    remove_user_exception(wm_class, wm_title) {
        this.float = this.float.filter((v) => !(!v.disabled && v.class === wm_class && v.title === wm_title));
        this.gen += 1;
        this.save();
    }

    to_json() {
        return JSON.stringify({ float: this.float }, null, 2);
    }

    static from_json(json) {
        if (typeof json !== 'string' || json.length > MAX_CONFIG_BYTES) {
            return Err('config JSON exceeds MAX_CONFIG_BYTES or is not a string');
        }
        try {
            const parsed = JSON.parse(json, (key, value) => (FORBIDDEN_KEYS.has(key) ? undefined : value));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return Err('config JSON root must be an object');
            }
            const c = new Config();
            c.float = Array.isArray(parsed.float)
                ? parsed.float.slice(0, MAX_RULE_COUNT).map(sanitize_rule).filter(Boolean)
                : [];
            return Ok(c);
        } catch (error) {
            return Err(`failed to parse config JSON: ${error}`);
        }
    }

    save() {
        if (this.settings?.set_float_rules_json) {
            this.settings.set_float_rules_json(this.to_json());
        }
    }

    reload() {
        if (!this.settings?.float_rules_json) return;
        const res = Config.from_json(this.settings.float_rules_json());
        if (res.kind === 1) {
            this.float = res.value.float;
            this.gen += 1;
        }
    }
}
