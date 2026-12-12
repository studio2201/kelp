// SPDX-License-Identifier: GPL-3.0-or-later
// Stack tab bar widgets with the relative-luminance helpers that pick their text colour.

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import { DEFAULT_RGBA, clamp_byte, parse_rgba } from './gsettings.js';


export const INACTIVE_TAB_STYLE = null;
const URGENT_TAB_STYLE = 'background: #712600; color: white;';

/**
 * Computes the inline CSS style for the active stack tab from the user's configured
 * active-hint color, choosing white or black text via WCAG relative luminance.
 */
export function active_tab_style(ext) {
    const color = ext.settings.hint_color_rgba();
    const text = text_color_for_css(color);
    return `background: ${color}; color: ${text};`;
}

/**
 * Disconnects all window and GSettings signals registered for a single stack tab entry `c`.
 */
export function disconnect_stack_tab(ext, c) {
    const window = ext.windows.get(c.entity);
    if (window) {
        if (c.window_changed) {
            window.meta.disconnect(c.window_changed);
            c.window_changed = null;
        }
        if (c.urgency_changed) {
            window.meta.disconnect(c.urgency_changed);
            c.urgency_changed = null;
        }
        if (c.attention_changed) {
            window.meta.disconnect(c.attention_changed);
            c.attention_changed = null;
        }
    }
    if (c.hint_signal && ext.settings && ext.settings.ext) {
        ext.settings.ext.disconnect(c.hint_signal);
        c.hint_signal = null;
    }
}

/**
 * Constructs a clickable `St.Button` tab widget for `window` inside `stack` and binds
 * title-change, urgency/attention, and hint-color update signals.
 */
export function create_stack_tab(stack, window, active_style) {
    const ext = stack.ext;
    const entity = window.entity;
    const title_text = window.title() || window.name(ext) || 'Window';
    const label = new St.Label({
        text: title_text,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const button = new St.Button({
        reactive: true,
        can_focus: true,
        track_hover: true,
        x_expand: true,
        style_class: 'kelp-tab',
        style: active_style,
        child: label,
    });

    const entry = {
        active: true,
        entity,
        button,
        signals: [],
        window_changed: null,
        urgency_changed: null,
        attention_changed: null,
        hint_signal: null,
    };

    entry.signals.push(
        button.connect('clicked', () => {
            stack.activate(entity);
            const win = ext.windows.get(entity);
            if (win) {
                win.activate(ext, false);
                ext.on_focused(win);
            }
        }),
    );

    entry.window_changed = window.meta.connect('notify::title', () => {
        label.set_text(window.title() || window.name(ext) || 'Window');
    });

    const on_urgency = () => {
        if (window.meta.demands_attention || window.meta.urgent) {
            button.style_class = 'kelp-tab kelp-tab-urgent';
            button.style = URGENT_TAB_STYLE;
        } else if (entry.active) {
            button.style_class = 'kelp-tab kelp-tab-active';
            button.style = stack.active_style;
        } else {
            button.style_class = 'kelp-tab kelp-tab-inactive';
            button.style = INACTIVE_TAB_STYLE;
        }
    };

    entry.urgency_changed = window.meta.connect('notify::urgent', on_urgency);
    entry.attention_changed = window.meta.connect('notify::demands-attention', on_urgency);

    entry.hint_signal = ext.settings.ext.connect('changed::hint-color-rgba', () => {
        stack.active_style = active_tab_style(ext);
        if (entry.active) {
            button.style = stack.active_style;
        }
    });

    return entry;
}

function is_dark_rgba(rgba) {
    const src = rgba && typeof rgba === 'object' ? rgba : DEFAULT_RGBA;
    const to_linear = (channel) => {
        const c = clamp_byte(channel) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const luminance =
        0.2126 * to_linear(src.red) +
        0.7152 * to_linear(src.green) +
        0.0722 * to_linear(src.blue);
    return luminance <= 0.179;
}

function text_color_for_css(css_color) {
    const parsed = parse_rgba(css_color);
    return is_dark_rgba(parsed) ? '#ffffff' : '#000000';
}
