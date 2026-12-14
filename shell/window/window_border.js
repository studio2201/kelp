// SPDX-License-Identifier: GPL-3.0-or-later
// Active hint actors: the window border, the modal dialog hint, and the cursor warp helper.

import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { FocusPosition, hint_frame_rect, on_active_workspace, window_hint_visible } from '../../core/engine/geom/focus.js';

function hint_style(ext) {
    if (ext._hint_style === undefined) {
        const w = ext.settings.active_hint_size(), r = ext.settings.active_hint_border_radius();
        ext._hint_style = ext.settings.is_high_contrast()
            ? `border-width: ${w}px; border-radius: ${r}px;`
            : `border-width: ${w}px; border-color: ${ext.settings.hint_color_rgba()}; border-radius: ${r}px;`;
    }
    return ext._hint_style;
}

function make_hint_bin() {
    return new St.Bin({
        style_class: 'tile-active-hint',
        reactive: false,
        can_focus: false,
    });
}

function apply_hint_frame(border, state, ext, rect) {
    const style = hint_style(ext);
    if (state.style !== style) {
        border.style = style;
        state.style = style;
    }
    const frame = hint_frame_rect(rect, ext.settings.active_hint_size() * (ext.dpi || 1));
    if (state.x !== frame.x || state.y !== frame.y) {
        border.set_position(frame.x, frame.y);
        state.x = frame.x;
        state.y = frame.y;
    }
    if (state.w !== frame.width || state.h !== frame.height) {
        border.set_size(frame.width, frame.height);
        state.w = frame.width;
        state.h = frame.height;
    }
    if (!state.visible) {
        border.show();
        state.visible = true;
    }
}

function destroy_hint_bin(border) {
    if (!border) return null;
    const parent = border.get_parent();
    if (parent === Main.uiGroup) Main.layoutManager.removeChrome(border);
    else parent?.remove_child(border);
    border.destroy();
    return null;
}

export function focused_dialog_panel() {
    const focus = global.stage.get_key_focus();
    if (!focus) return null;
    const group = Main.layoutManager.modalDialogGroup;
    let dialog = null;
    for (let node = focus; node; node = node.get_parent()) {
        if (node.get_parent() === group) {
            dialog = node;
            break;
        }
    }
    if (!dialog) return null;
    const layout = dialog.dialogLayout ?? null;
    if (!layout) return dialog;
    for (let node = focus; node; node = node.get_parent()) {
        if (node.get_parent() === layout) return node;
    }
    return layout;
}

function dialog_has_focus() {
    return focused_dialog_panel() !== null;
}

function smart_border_hidden(win, ext) {
    if (!ext.settings?.smart_border?.()) return false;
    const mon = win.meta.get_monitor();
    let count = 0;
    for (const [, w] of ext.windows?.iter?.() ?? []) {
        const meta = w?.meta;
        if (!meta || meta.minimized || w.stack_Previously_hidden || meta.get_monitor() !== mon) continue;
        if (!on_active_workspace(w, ext) || meta.get_window_type?.() !== Meta.WindowType.NORMAL) continue;
        if (meta.is_attached_dialog?.() || meta.is_override_redirect?.() || meta.is_skip_taskbar?.()) continue;
        const title = meta.get_title?.() ?? '';
        if (title.startsWith('Desktop Icons ') || title.includes('@!')) continue;
        const actor = meta.get_compositor_private?.();
        if (!actor || actor.is_destroyed() || !actor.visible) continue;
        count += 1;
        if (count > 1) return false;
    }
    return true;
}

export function ui_group_rect(actor) {
    const [ax, ay] = actor.get_transformed_position();
    const [gx, gy] = Main.uiGroup.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return { x: ax - gx, y: ay - gy, width, height };
}

export class WindowBorder {
    constructor(ext) {
        this.ext = ext;
        this.win = null;
        this.border = null;
        this._last = { x: NaN, y: NaN, w: NaN, h: NaN, style: undefined, actor: null, visible: false };
    }

    hide() {
        this.win = null;
        if (this.border && this._last.visible) {
            this.border.hide();
            this._last.visible = false;
            this._last.actor = null;
        }
    }

    show(win) {
        if (!win || !window_hint_visible(win, this.ext) || dialog_has_focus()) {
            this.hide();
            return;
        }
        const meta = win.meta, title = meta.get_title() ?? '';
        if (
            meta.minimized || meta.is_fullscreen() || meta.is_attached_dialog() ||
            meta.get_window_type() !== Meta.WindowType.NORMAL ||
            title.startsWith('Desktop Icons ') || title.includes('@!') ||
            win.is_maximized() || (win.smart_gapped && this.ext.settings.smart_gaps()) ||
            smart_border_hidden(win, this.ext)
        ) {
            this.hide();
            return;
        }
        const actor = meta.get_compositor_private();
        if (!actor || actor.is_destroyed() || !actor.visible) {
            this.hide();
            return;
        }
        this.win = win;
        if (!this.border) this.border = make_hint_bin();
        const group = global.window_group;
        if (!this.border.get_parent()) group.add_child(this.border);
        apply_hint_frame(this.border, this._last, this.ext, win.target_rect ?? win.rect());
        if (this.border.get_parent() === group && actor.get_parent() === group &&
            (this._last.actor !== actor || this.border.get_previous_sibling() !== actor)) {
            group.set_child_above_sibling(this.border, actor);
        }
        this._last.actor = actor;
    }

    destroy() {
        this.win = null;
        this.border = destroy_hint_bin(this.border);
    }
}

export class DialogHint {
    constructor(ext) {
        this.ext = ext;
        this.border = null;
        this._last = { x: NaN, y: NaN, w: NaN, h: NaN, style: undefined, visible: false };
    }

    hide() {
        if (this.border && this._last.visible) {
            this.border.hide();
            this._last.visible = false;
        }
    }

    show(rect) {
        if (!rect || !this.ext.settings.active_hint()) {
            this.hide();
            return;
        }
        if (!this.border) {
            this.border = make_hint_bin();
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
        apply_hint_frame(this.border, this._last, this.ext, rect);
    }

    destroy() {
        this.border = destroy_hint_bin(this.border);
    }
}

export function place_cursor_on_rect(rect, focus_position) {
    let x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const pad = 16, keys = Object.keys(FocusPosition);
    const resolved = typeof focus_position === 'number' ? FocusPosition[keys[focus_position]] : focus_position;
    if (resolved === FocusPosition.TopLeft) [x, y] = [rect.x + pad, rect.y + pad];
    else if (resolved === FocusPosition.TopRight) [x, y] = [rect.x + Math.max(pad, rect.width - pad), rect.y + pad];
    else if (resolved === FocusPosition.BottomLeft) [x, y] = [rect.x + pad, rect.y + Math.max(pad, rect.height - pad)];
    else if (resolved === FocusPosition.BottomRight) {
        [x, y] = [rect.x + Math.max(pad, rect.width - pad), rect.y + Math.max(pad, rect.height - pad)];
    }
    try {
        global.stage.get_context().get_backend().get_default_seat().warp_pointer(Math.round(x), Math.round(y));
    } catch (_e) {
        // Wayland seat pointer warp may be restricted during modal grab
    }
}
