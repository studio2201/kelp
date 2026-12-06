// SPDX-License-Identifier: GPL-3.0-or-later
// Architectural lint and refusal assertions: the shape ladder must hold.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { SUITE_COLOR_TARGETS, sync_color_across_suite } from '../shell/ui/settings/prefs_pages.js';
import {
    HINT_DIALOG, HINT_NONE, HINT_WINDOW, hint_frame_rect, hint_target,
    on_active_workspace, window_hint_visible,
} from '../core/engine/geom/focus.js';
const DECODER = new TextDecoder('utf-8');
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const BANNED_STEMS = new Set(['util',
    'utils', 'lib', 'helper', 'helpers', 'common', 'misc', 'shared', 'base', 'core', 'types', 'mod']);
// GNOME 51's chrome API accepts only these two keys. Params.parse throws on
// any other one, so a stray key silently kills the actor that was added.
const CHROME_PARAMS = new Set(['trackFullscreen', 'affectsStruts']);
const CODE_ROOTS = ['core', 'shell'].map((name) => GLib.build_filenamev([REPO_ROOT, name]));
const is_code = (file) => CODE_ROOTS.some((root) => file.startsWith(root + '/'));
function assert(cond, msg) { if (!cond) throw new Error(`Verification failed: ${msg}`); }
function read_text(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `failed to read ${path}`); return DECODER.decode(bytes);
}

function walk_repo(dir_path, js_files, dirs) {
    dirs.push(dir_path);
    const enumerator = Gio.File.new_for_path(dir_path).enumerate_children('standard::name,standard::type',
        Gio.FileQueryInfoFlags.NONE, null);
    for (let info; (info = enumerator.next_file(null)) !== null;) {
        const name = info.get_name(), full = GLib.build_filenamev([dir_path, name]);
        if (name.startsWith('.') || name === 'dist' || name === 'target') continue;
        if (info.get_file_type() === Gio.FileType.DIRECTORY) walk_repo(full, js_files, dirs);
        else if (name.endsWith('.js')) js_files.push(full);
    }
    enumerator.close(null);
}

function verify_page_rules_and_lint(js_files, dirs) {
    assert(js_files.length <= 32, `expected <= 32 .js files, found ${js_files.length}`);
    const legacy = ['imports.gi', 'imports.ui', 'imports.misc', 'ExtensionUtils', 'Meta.LaterType', 'Clutter.Container'];
    for (const file of js_files) {
        const content = read_text(file);
        const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
        assert(lines.length >= 16 && lines.length <= 256, `Page Rule violation: ${file} has ${lines.length} lines (16..=256)`);
        assert(lines[0] === '// SPDX-License-Identifier: GPL-3.0-or-later', `Missing SPDX header in ${file}`);
        assert(lines[1].startsWith('// ') && lines[1].length >= 12, `Missing concise module description on line 2 of ${file}`);
        if (is_code(file)) for (const sym of legacy) assert(!content.includes(sym),
            `Forbidden legacy symbol '${sym}' in ${file}`);
        for (let idx = 0; idx < lines.length; idx += 1) {
            const raw = lines[idx], ln = idx + 1, code = raw.split('//')[0];
            assert(raw.length <= 200, `Line ${ln} of ${file} exceeds 200 chars (${raw.length})`);
            if (!is_code(file)) continue;
            assert(!code.trimStart().startsWith('var ') &&
                !code.includes(' var ') && !code.includes('(var '), `Forbidden var in ${file}:${ln}`);
            for (let i = 0; i < code.length - 1; i += 1) {
                const prev = i > 0 ? code[i - 1] : '';
                const prev_eq = prev === '=' || prev === '!' || prev === '<' || prev === '>';
                const next_eq = i + 2 < code.length && code[i + 2] === '=';
                assert(!(code[i] === '=' && code[i + 1] === '=' && !prev_eq && !next_eq), `Loose == in ${file}:${ln}`);
                assert(!(code[i] === '!' && code[i + 1] === '=' && !next_eq), `Loose != in ${file}:${ln}`);
            }
        }
    }
    for (const dir_path of dirs) {
        const enumerator = Gio.File.new_for_path(dir_path).enumerate_children('standard::name',
            Gio.FileQueryInfoFlags.NONE, null);
        const visible = [];
        for (let info; (info = enumerator.next_file(null)) !== null;) {
            const name = info.get_name();
            if (!name.startsWith('.') && name !== 'dist' && name !== 'target') visible.push(name);
        }
        enumerator.close(null);
        assert(visible.length <= 8,
            `Directory density violation: ${dir_path} has ${visible.length} visible entries (max 8): ${visible.join(', ')}`);
        for (const name of visible) {
            if (dir_path === REPO_ROOT && name === 'core') continue;
            const stem = (name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name).toLowerCase();
            assert(!BANNED_STEMS.has(stem), `Banned generic name '${name}' in ${dir_path}`);
        }
    }
}

function verify_boundaries_and_invariants() {
    const shared = new Set(['shell/prefs.js',
        'core/engine/geom/focus.js', 'core/engine/geom/rectangle.js', 'core/engine/octopus/forest.js',
        'core/engine/tilers.js', 'core/engine/seahorse/seahorse_tiler.js', 'core/engine/ecs/events.js',
        'shell/ui/settings/gsettings.js', 'shell/ui/settings/prefs_pages.js']);
    const queue = Array.from(shared),
        compositor_only = ['gi://Meta', 'gi://Clutter', 'gi://St', 'gi://Shell', 'resource:///org/gnome/shell/'];
    while (queue.length > 0) {
        const rel = queue.pop(), full = GLib.build_filenamev([REPO_ROOT, rel]), dir = Gio.File.new_for_path(full).get_parent();
        for (const raw of read_text(full).split('\n')) {
            const trimmed = raw.trimStart();
            if (trimmed.startsWith('//')) continue;
            for (const sym of compositor_only) assert(!trimmed.includes(sym),
                `Process-boundary violation: ${rel} imports '${sym}'`);
            const m = trimmed.match(/from\s+['"](\.[^'"]+)['"]/),
                target = m ? dir.resolve_relative_path(m[1]).get_path() : null;
            if (target?.startsWith(`${REPO_ROOT}/`)) {
                const target_rel = target.slice(REPO_ROOT.length + 1);
                if (!shared.has(target_rel)) { shared.add(target_rel); queue.push(target_rel); }
            }
        }
    }
    const check_files = [
        'shell/extension.js', 'shell/prefs.js', 'shell/ui/settings/prefs_pages.js', 'shell/ui/settings/color.js',
        'shell/window/controller_display.js', 'shell/ui/exception_dialog.js', 'metadata.json',
        'shell/schemas/org.gnome.shell.extensions.kelp.gschema.xml', 'shell/ui/panel_indicator.js'];
    const combined = check_files.map((rel) => read_text(GLib.build_filenamev([REPO_ROOT, rel]))).join('\n');
    const reqs = [
        'export default class KelpExtension extends Extension', 'this.unload_theme()', 'this.ext.destroy()',
        'this.exception_dialog.close()', 'fillPreferencesWindow(window)', 'Adw.PreferencesPage', 'close-request',
        'Settings & About…', 'openPreferences', 'Star on GitHub', 'GNOME Extensions Page (extensions.gnome.org)',
        'https://extensions.gnome.org/extension/11479/kelp/', 'Default Tiling Mode &amp; Behavior',
        'Support &amp; Community', 'Tuition, Not Coffee — Help send my daughter to college',
        'https://ubermetroid.github.io/tuition-not-coffee', 'c.hint_signal', 'disconnect(c.hint_signal)',
        'notify::demands-attention', 'restore_edge_tiling', 'destroyOnClose: true', '"51"',
        'name="tiling-mode"', 'name="enable-shortcuts"', 'name="active-hint-size"', 'name="tile-move-left-global"',
        'name="kelp-monitor-left"', 'name="kelp-workspace-up"', "'rgb(255,0,0)'", 'Octopus (2D Grid)',
        'Seahorse (Scrolling Strip)', 'Otter (Floating)', 'Keyboard Shortcuts', 'Focus Follows Mouse',
        'Retile Workspace', 'Smart Gaps', "addToStatusArea('kelp'", 'this._clickGesture.set_enabled(false)',
        'button-press-event', 'scroll-event', 'touch-event', 'icons/kelp-octopus-symbolic.svg',
        'icons/kelp-seahorse-symbolic.svg', 'icons/kelp-otter-symbolic.svg', 'Octopus (2D BSP)',
        'Seahorse (Scrolling Columns)', 'Otter (Floating & Snap)', 'Tiling Mode &amp; Window Control',
        'Toggle Maximize / Close Focused Window', 'v2.8.7', 'match_preset(', 'Three instant layout modes:',
        '"name": "Studio 2201: Kelp (Auto-Tiler)"', 'Sync Color Across Suite', 'sync_color_across_suite',
        'Select your default layout mode and tiling behavior', 'Customize the focus border ring and 1-click color presets',
    ];
    for (const req of reqs) assert(combined.includes(req), `Missing invariant: ${req}`);
    assert(!combined.includes('Rust installer') &&
        !combined.includes('cargo install'), 'Extension must not mention Rust installer');
    assert(!combined.toLowerCase().includes('kelp-forest') &&
        !combined.toLowerCase().includes('kelp forest'), 'No kelp-forest theme claim');
}


function verify_installed_layout() {
    const dist = GLib.build_filenamev([REPO_ROOT, 'dist']);
    if (!Gio.File.new_for_path(dist).query_exists(null)) return;
    const pattern = /(?:from|import\()\s*['"](\.[^'"]+)['"]/g;
    const stack = [dist];
    while (stack.length > 0) {
        const dir = stack.pop();
        const enumerator = Gio.File.new_for_path(dir).enumerate_children(
            'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        for (let info; (info = enumerator.next_file(null)) !== null;) {
            const name = info.get_name();
            if (name.startsWith('.')) continue;
            const full = GLib.build_filenamev([dir, name]);
            if (info.get_file_type() === Gio.FileType.DIRECTORY) { stack.push(full); continue; }
            if (!name.endsWith('.js')) continue;
            for (const match of read_text(full).matchAll(pattern)) {
                const target = Gio.File.new_for_path(full).get_parent().resolve_relative_path(match[1]);
                assert(target.query_exists(null), 'the installed layout does not resolve ' + match[1] + ' from ' + name);
            }
        }
        enumerator.close(null);
    }
}

const js_files = [], dirs = [];
walk_repo(REPO_ROOT, js_files, dirs);
verify_page_rules_and_lint(js_files, dirs);
verify_boundaries_and_invariants();
verify_installed_layout();
print(`OK: verified ${js_files.length} JS pages across ${dirs.length} directories against the shape ladder.`);




function fake_window(ws, monitor = 0, minimized = false) {
    return { meta: { minimized, get_monitor: () => monitor }, workspace_id: () => ws };
}

function fake_ext(active, ignored = false, hint_on = true) {
    return { active_workspace: () => active, should_ignore_workspace: () => ignored,
        settings: { active_hint: () => hint_on } };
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
    const border = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'window_border.js']));
    assert(border.includes('window_hint_visible(this.win, ext)'), 'the border consults the workspace guard');
    assert(border.includes('dialog_has_focus()'), 'the border yields to a focused dialog');
    assert(border.includes('addTopChrome'), 'the dialog hint is painted above the modal dialog group');

    const signals = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'controller_signals.js']));
    assert(signals.includes('ext.prev_focused[1] = null'), 'a workspace switch forgets the stale focus');
    assert(signals.includes('on_active_workspace'), 'a workspace switch checks the active workspace');

    const shell = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'shell_window.js']));
    assert(shell.includes('if (this.awaiting_first_restack) return;'), 'activate waits for the first restack');

    const keys = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'keybindings.js']));
    const apply_at = keys.indexOf('this.wm.apply('), enable_at = keys.indexOf('this.enable(this.global)');
    assert(apply_at !== -1 && enable_at !== -1 && apply_at < enable_at, 'the stock accelerators go before ours');
    assert(keys.includes('if (!keybindings) this.wm.restore();'), 'the stock accelerators come back when kelp stops');
}

function verify_regression_guards() {
    const empty = /(?:^|\n)\s*(?:async\s+|static\s+|get\s+|set\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{\s*\}/;
    for (const file of js_files) {
        const content = read_text(file);
        assert(!empty.test(content), `Empty method body in ${file}: a stub is a regression`);
        for (let at = content.indexOf('addTopChrome('); at !== -1; at = content.indexOf('addTopChrome(', at + 13)) {
            const body = content.slice(at + 13, content.indexOf(')', at + 13)).replace(/\/\/[^\n]*/g, '');
            for (const key of body.matchAll(/([A-Za-z_$][\w$]*)\s*:/g))
                assert(CHROME_PARAMS.has(key[1]), `Unsupported chrome parameter '${key[1]}' in ${file}`);
        }
    }
    const modal = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'engine', 'modal', 'modal_tiler.js']));
    for (const [n, d] of [['move_left', 'Left'], ['move_down', 'Down'], ['move_up', 'Up'], ['move_right', 'Right']]) {
        const at = modal.indexOf(`${n}(ext,`), body = at === -1 ? '' : modal.slice(at, modal.indexOf(';', at));
        assert(at !== -1 && body.includes(`Direction.${d}`) && body.includes('this.move('),
            `${n} must delegate to move() towards ${d}`);
    }
}
verify_workspace_guard();
verify_hint_target();
verify_frame_rect();
verify_source_guards();
verify_regression_guards();
console.log('OK: refusal tests passed - hint workspace guard, dialog target and regression guards verified.');
