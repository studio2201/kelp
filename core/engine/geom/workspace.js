// SPDX-License-Identifier: GPL-3.0-or-later
// Pure predicates deciding which actor the active hint marks and where its frame goes.

export const HINT_NONE = 'none';
export const HINT_WINDOW = 'window';
export const HINT_DIALOG = 'dialog';

export function on_active_workspace(win, ext) {
    if (!win || win.meta?.minimized) return false;
    const active = ext?.active_workspace?.();
    if (active === undefined || active === null) return true;
    const ws = win.workspace_id?.() ?? 0;
    if (ws === active) return true;
    // Mutter's workspaces-only-on-primary pins secondary monitors to workspace 0,
    // which is the workspace kelp maps the windows living there to.
    const mon = win.meta?.get_monitor?.() ?? 0;
    if (ext.should_ignore_workspace?.(mon)) return ws === 0;
    return false;
}

export function window_hint_visible(win, ext) {
    if (!win || !ext?.settings?.active_hint?.()) return false;
    return on_active_workspace(win, ext);
}

export function hint_target(dialog_focused, window_visible) {
    if (dialog_focused) return HINT_DIALOG;
    if (window_visible) return HINT_WINDOW;
    return HINT_NONE;
}

export function hint_frame_rect(rect, offset) {
    return {
        x: rect.x - offset,
        y: rect.y - offset,
        width: rect.width + offset * 2,
        height: rect.height + offset * 2,
    };
}
