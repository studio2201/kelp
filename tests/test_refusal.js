// SPDX-License-Identifier: GPL-3.0-or-later
// Refusal tests for the active hint: it must not leak across workspaces and must follow the focus.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
    HINT_DIALOG, HINT_NONE, HINT_WINDOW, hint_frame_rect, hint_target,
    on_active_workspace, window_hint_visible,
} from '../extension/engine/geom/workspace.js';

const DECODER = new TextDecoder('utf-8');
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const EXT_ROOT = GLib.build_filenamev([REPO_ROOT, 'extension']);

function assert(cond, msg) { if (!cond) throw new Error(`Refusal test failed: ${msg}`); }

function read_text(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `failed to read ${path}`);
    return DECODER.decode(bytes);
}

function fake_window(ws, monitor = 0, minimized = false) {
    return {
        meta: { minimized, get_monitor: () => monitor },
        workspace_id: () => ws,
    };
}

function fake_ext(active, ignored = false, hint_on = true) {
    return {
        active_workspace: () => active,
        should_ignore_workspace: () => ignored,
        settings: { active_hint: () => hint_on },
    };
}

function verify_workspace_guard() {
    const ext = fake_ext(2);
    assert(!on_active_workspace(fake_window(1), ext), 'a window off the active workspace is rejected');
    assert(!window_hint_visible(fake_window(1), ext), 'an off-workspace window shows no hint');
    assert(on_active_workspace(fake_window(2), ext), 'the active workspace is accepted');
    assert(window_hint_visible(fake_window(2), ext), 'the focused window shows the hint');
    assert(!window_hint_visible(fake_window(2), fake_ext(2, false, false)), 'the hint respects active-hint');
    assert(!window_hint_visible(fake_window(2, 0, true), ext), 'a minimized window shows no hint');
    assert(!on_active_workspace(null, ext), 'a missing window is rejected');

    // The ignored-monitor rule must not re-open the leak: only a window on the
    // workspace the ignored monitors are pinned to may show the hint.
    const ignored = fake_ext(2, true);
    assert(on_active_workspace(fake_window(0), ignored), 'the pinned workspace of an ignored monitor is accepted');
    assert(!on_active_workspace(fake_window(1), ignored), 'an ignored monitor must not accept any workspace');
}

function verify_hint_target() {
    assert(hint_target(true, true) === HINT_DIALOG, 'a focused dialog wins over the window');
    assert(hint_target(true, false) === HINT_DIALOG, 'a focused dialog is marked alone');
    assert(hint_target(false, true) === HINT_WINDOW, 'the focused window is marked without a dialog');
    assert(hint_target(false, false) === HINT_NONE, 'nothing is marked when nothing is focused');
}

function verify_frame_rect() {
    const frame = hint_frame_rect({ x: 10, y: 20, width: 100, height: 50 }, 2);
    assert(frame.x === 8 && frame.y === 18, 'the frame is drawn outside the target rect');
    assert(frame.width === 104 && frame.height === 54, 'the frame grows by the border width');
    const plain = hint_frame_rect({ x: 0, y: 0, width: 10, height: 10 }, 0);
    assert(plain.width === 10 && plain.height === 10, 'a zero offset leaves the size alone');
}

function verify_source_guards() {
    const border = read_text(GLib.build_filenamev([EXT_ROOT, 'window', 'window_border.js']));
    assert(border.includes('window_hint_visible(this.win, ext)'), 'the border consults the workspace guard');
    assert(border.includes('dialog_has_focus()'), 'the border yields to a focused dialog');
    assert(border.includes('addTopChrome'), 'the dialog hint is painted above the modal dialog group');

    const signals = read_text(GLib.build_filenamev([EXT_ROOT, 'window', 'controller_signals.js']));
    assert(signals.includes('ext.prev_focused[1] = null'), 'a workspace switch forgets the stale focus');
    assert(signals.includes('on_active_workspace'), 'a workspace switch checks the active workspace');

    const shell = read_text(GLib.build_filenamev([EXT_ROOT, 'window', 'shell_window.js']));
    assert(shell.includes('if (this.awaiting_first_restack) return;'), 'activate waits for the first restack');
}

verify_workspace_guard();
verify_hint_target();
verify_frame_rect();
verify_source_guards();
console.log('OK: refusal tests passed - hint workspace guard and dialog target verified.');
