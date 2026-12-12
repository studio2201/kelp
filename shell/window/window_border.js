// SPDX-License-Identifier: GPL-3.0-or-later
// Active hint actors: the window border, the modal dialog hint, and the cursor warp helper.

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { FocusPosition, hint_frame_rect, window_hint_visible } from '../../core/engine/geom/focus.js';

function hint_style(ext) {
    const width = ext.settings.active_hint_size();
    const radius = ext.settings.active_hint_border_radius();
    const color = ext.settings.hint_color_rgba();
    return `border-width: ${width}px; border-color: ${color}; border-radius: ${radius}px;`;
}

function hint_offset(ext) {
    const scale = ext.dpi || St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
    return ext.settings.active_hint_size() * scale;
}

export function focused_dialog_panel() {
    const focus = global.stage?.get_key_focus?.();
    if (!focus) return null;
    const group = Main.layoutManager?.modalDialogGroup ?? null;
    if (!group) return null;
    let dialog = null;
    for (let node = focus; node; node = node.get_parent?.()) {
        if (node.get_parent?.() === group) {
            dialog = node;
            break;
        }
    }
    if (!dialog) return null;
    const layout = dialog.dialogLayout ?? null;
    if (!layout) return dialog;
    for (let node = focus; node; node = node.get_parent?.()) {
        if (node.get_parent?.() === layout) return node;
    }
    return layout;
}

function dialog_has_focus() {
    return focused_dialog_panel() !== null;
}

export function ui_group_rect(actor) {
    const group = Main.layoutManager?.uiGroup ?? null;
    const [ax, ay] = actor.get_transformed_position();
    const [gx, gy] = group ? group.get_transformed_position() : [0, 0];
    const [width, height] = actor.get_transformed_size();
    return { x: ax - gx, y: ay - gy, width, height };
}

export class WindowBorder {
    constructor(win) {
        this.win = win;
        this.border = null;
    }

    hide() {
        if (this.border) {
            this.border.hide();
        }
    }

    show(ext) {
        if (!window_hint_visible(this.win, ext)) {
            this.hide();
            return;
        }
        if (dialog_has_focus()) {
            this.hide();
            return;
        }
        const meta = this.win.meta;
        const title = meta.get_title() ?? '';
        if (
            meta.minimized ||
            meta.is_fullscreen() ||
            meta.is_attached_dialog?.() ||
            meta.get_window_type() !== Meta.WindowType.NORMAL ||
            title.startsWith('Desktop Icons ') ||
            title.includes('@!') ||
            this.win.is_maximized() ||
            (this.win.smart_gapped && ext.settings.smart_gaps())
        ) {
            this.hide();
            return;
        }
        const actor = meta.get_compositor_private();
        if (!actor || !actor.visible) {
            this.hide();
            return;
        }
        if (!this.border) {
            this.border = new St.Bin({
                style_class: 'kelp-active-hint kelp-border-normal',
                reactive: false,
                can_focus: false,
            });
        }
        if (global.window_group && !this.border.get_parent()) {
            global.window_group.add_child(this.border);
        }

        this.border.style = hint_style(ext);
        const rect = this.win.target_rect ?? this.win.rect();
        const frame = hint_frame_rect(rect, hint_offset(ext));
        this.border.set_position(frame.x, frame.y);
        this.border.set_size(frame.width, frame.height);

        const group = global.window_group;
        if (group && this.border.get_parent() === group && actor.get_parent() === group) {
            group.set_child_above_sibling(this.border, actor);
        }
        this.border.show();
    }

    destroy() {
        if (this.border) {
            if (this.border.get_parent?.()) Main.layoutManager.removeChrome(this.border);
            this.border.destroy();
            this.border = null;
        }
    }
}

export class DialogHint {
    constructor(ext) {
        this.ext = ext;
        this.border = null;
    }

    hide() {
        if (this.border) {
            this.border.hide();
        }
    }

    show(rect) {
        if (!rect || !this.ext.settings.active_hint()) {
            this.hide();
            return;
        }
        if (!this.border) {
            this.border = new St.Bin({
                style_class: 'kelp-active-hint kelp-border-normal',
                reactive: false,
                can_focus: false,
            });
            // A border in global.window_group would sit below the modal dialog
            // group and never be seen; addTopChrome paints above every window.
            // GNOME 51's chrome API accepts trackFullscreen and affectsStruts
            // only; Params.parse rejects any other key, so passing one throws
            // and the dialog hint is never painted. The hint stays out of the
            // input region through `reactive: false` above, not a chrome param.
            Main.layoutManager.addTopChrome(this.border, {
                affectsStruts: false,
                trackFullscreen: false,
            });
        }
        this.border.style = hint_style(this.ext);
        const frame = hint_frame_rect(rect, hint_offset(this.ext));
        this.border.set_position(frame.x, frame.y);
        this.border.set_size(frame.width, frame.height);
        this.border.show();
    }

    destroy() {
        if (this.border) {
            if (this.border.get_parent?.()) Main.layoutManager.removeChrome(this.border);
            this.border.destroy();
            this.border = null;
        }
    }
}

export function place_cursor_on_rect(rect, focus_position) {
    let x = rect.x + rect.width / 2;
    let y = rect.y + rect.height / 2;
    const pad = 16;
    const keys = Object.keys(FocusPosition);
    const resolved = typeof focus_position === 'number'
        ? FocusPosition[keys[focus_position]]
        : focus_position;

    if (resolved === FocusPosition.TopLeft) {
        x = rect.x + pad;
        y = rect.y + pad;
    } else if (resolved === FocusPosition.TopRight) {
        x = rect.x + Math.max(pad, rect.width - pad);
        y = rect.y + pad;
    } else if (resolved === FocusPosition.BottomLeft) {
        x = rect.x + pad;
        y = rect.y + Math.max(pad, rect.height - pad);
    } else if (resolved === FocusPosition.BottomRight) {
        x = rect.x + Math.max(pad, rect.width - pad);
        y = rect.y + Math.max(pad, rect.height - pad);
    }

    try {
        const seat =
            global.stage?.get_context?.()?.get_backend?.()?.get_default_seat?.() ??
            Clutter.get_default_backend?.()?.get_default_seat?.();
        if (seat && typeof seat.warp_pointer === 'function') {
            seat.warp_pointer(Math.round(x), Math.round(y));
        }
    } catch (_e) {
        // Wayland seat pointer warp may be restricted during modal grab
    }
}
