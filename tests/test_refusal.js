// SPDX-License-Identifier: GPL-3.0-or-later
// Architectural lint and refusal assertions: the shape ladder must hold.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { hint_frame_rect, on_active_workspace, window_hint_visible } from '../core/engine/geom/focus.js';

const DECODER = new TextDecoder('utf-8');
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const BANNED_STEMS = new Set(['util',
    'utils', 'lib', 'helper', 'helpers', 'common', 'misc', 'shared', 'base', 'core', 'types', 'mod']);
// GNOME 51's chrome API accepts only these two keys. Params.parse throws on
// any other one, so a stray key silently kills the actor that was added.
const CHROME_PARAMS = new Set(['trackFullscreen', 'affectsStruts']);
const CODE_ROOTS = ['core', 'shell'].map((name) => GLib.build_filenamev([REPO_ROOT, name]));
const is_code = (file) => CODE_ROOTS.some((root) => file.startsWith(root + '/'));

function assert(cond, msg) {
    if (!cond) throw new Error(`Verification failed: ${msg}`);
}

function read_text(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `failed to read ${path}`);
    return DECODER.decode(bytes);
}

function list_dir(dir_path, attrs) {
    const entries = [], en = Gio.File.new_for_path(dir_path).enumerate_children(attrs, Gio.FileQueryInfoFlags.NONE, null);
    for (let info; (info = en.next_file(null)) !== null;) entries.push([info.get_name(), info.get_file_type()]);
    en.close(null);
    return entries;
}

function walk_repo(dir_path, js_files, dirs) {
    dirs.push(dir_path);
    for (const [name, ftype] of list_dir(dir_path, 'standard::name,standard::type')) {
        if (name.startsWith('.') || name === 'dist' || name === 'target') continue;
        const full = GLib.build_filenamev([dir_path, name]);
        if (ftype === Gio.FileType.DIRECTORY) walk_repo(full, js_files, dirs);
        else if (name.endsWith('.js')) js_files.push(full);
    }
}

function verify_page_rules_and_lint(js_files, dirs) {
    assert(js_files.length <= 32, `expected <= 32 .js files, found ${js_files.length}`);
    const legacy = ['imports.gi', 'imports.ui', 'imports.misc', 'ExtensionUtils', 'Meta.LaterType', 'Clutter.Container'];
    for (const file of js_files) {
        const content = read_text(file);
        const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
        assert(lines.length >= 16 && lines.length <= 256, `Page Rule violation: ${file} has ${lines.length} lines (16..=256)`);
        assert(lines[0] === '// SPDX-License-Identifier: GPL-3.0-or-later', `Missing SPDX header in ${file}`);
        assert(lines[1].startsWith('// ') && lines[1].length >= 12,
            `Missing concise module description on line 2 of ${file}`);
        if (is_code(file)) {
            for (const sym of legacy) assert(!content.includes(sym), `Forbidden legacy symbol '${sym}' in ${file}`);
        }
        for (let idx = 0; idx < lines.length; idx += 1) {
            const raw = lines[idx], ln = idx + 1, code = raw.split('//')[0];
            assert(raw.length <= 128, `Line ${ln} of ${file} exceeds 128 chars (${raw.length})`);
            if (!is_code(file)) continue;
            assert(!code.trimStart().startsWith('var ') && !code.includes(' var ') && !code.includes('(var '),
                `Forbidden var in ${file}:${ln}`);
            for (let i = 0; i < code.length - 1; i += 1) {
                const prev = i > 0 ? code[i - 1] : '', next_eq = i + 2 < code.length && code[i + 2] === '=';
                const prev_eq = prev === '=' || prev === '!' || prev === '<' || prev === '>';
                assert(!(code[i] === '=' && code[i + 1] === '=' && !prev_eq && !next_eq), `Loose == in ${file}:${ln}`);
                assert(!(code[i] === '!' && code[i + 1] === '=' && !next_eq), `Loose != in ${file}:${ln}`);
            }
        }
    }
    for (const dir_path of dirs) {
        const visible = list_dir(dir_path, 'standard::name').map(([n]) => n)
            .filter((n) => !n.startsWith('.') && n !== 'dist' && n !== 'target');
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
    const shared = new Set(['shell/prefs.js', 'core/engine/geom/focus.js', 'core/engine/geom/rectangle.js',
        'core/engine/octopus/forest.js', 'core/engine/octopus/octopus_tiler.js', 'core/engine/tilers.js',
        'core/engine/seahorse/seahorse_tiler.js', 'core/engine/ecs/events.js', 'shell/ui/settings/color.js',
        'shell/ui/settings/gsettings.js', 'shell/ui/settings/prefs_pages.js']);
    const queue = Array.from(shared);
    const compositor_only = ['gi://Meta', 'gi://Clutter', 'gi://St', 'gi://Shell', 'resource:///org/gnome/shell/'];
    while (queue.length > 0) {
        const rel = queue.pop(), full = GLib.build_filenamev([REPO_ROOT, rel]);
        const dir = Gio.File.new_for_path(full).get_parent();
        for (const raw of read_text(full).split('\n')) {
            const trimmed = raw.trimStart();
            if (trimmed.startsWith('//')) continue;
            for (const sym of compositor_only) {
                assert(!trimmed.includes(sym), `Process-boundary violation: ${rel} imports '${sym}'`);
            }
            const m = trimmed.match(/from\s+['"](\.[^'"]+)['"]/);
            const target = m ? dir.resolve_relative_path(m[1]).get_path() : null;
            if (target?.startsWith(`${REPO_ROOT}/`)) {
                const target_rel = target.slice(REPO_ROOT.length + 1);
                if (!shared.has(target_rel)) {
                    shared.add(target_rel);
                    queue.push(target_rel);
                }
            }
        }
    }
    const check_files = ['shell/extension.js', 'shell/prefs.js', 'shell/ui/settings/prefs_pages.js',
        'shell/ui/settings/color.js', 'shell/ui/stack.js', 'shell/window/controller_display.js',
        'shell/ui/exception_dialog.js', 'metadata.json', 'shell/schemas/org.gnome.shell.extensions.kelp.gschema.xml',
        'shell/ui/panel_indicator.js'];
    const combined = check_files.map((rel) => read_text(GLib.build_filenamev([REPO_ROOT, rel]))).join('\n');
    const reqs = ['export default class KelpExtension extends Extension', 'this.unload_theme()', 'this.ext.destroy()',
        'this.exception_dialog.close()', 'fillPreferencesWindow(window)', 'Adw.PreferencesPage', 'close-request',
        'Settings & About…', 'openPreferences', 'Star on GitHub', 'GNOME Extensions Page (extensions.gnome.org)',
        'https://extensions.gnome.org/extension/11479/kelp/', 'Default Tiling Mode &amp; Behavior',
        'Support &amp; Community', 'Tuition, Not Coffee — Help send my daughter to college',
        'https://ubermetroid.github.io/tuition-not-coffee', 'this.hint_signal', 'disconnect(this.hint_signal)',
        'notify::demands-attention', 'restore_edge_tiling', 'destroyOnClose: true', '"51"', 'name="tiling-mode"',
        'name="enable-shortcuts"', 'name="active-hint-size"', 'name="tile-move-left-global"', 'name="kelp-monitor-left"',
        'name="kelp-workspace-up"', "'rgb(255,0,0)'", 'Octopus (2D Grid)', 'Seahorse (Scrolling Strip)',
        'Otter (Floating)', 'Keyboard Shortcuts', 'Focus Follows Mouse', 'Retile Workspace', 'Smart Gaps',
        "addToStatusArea('kelp'", 'this._clickGesture.set_enabled(false)', 'button-press-event', 'scroll-event',
        'touch-event', 'icons/kelp-octopus-symbolic.svg', 'icons/kelp-seahorse-symbolic.svg',
        'icons/kelp-otter-symbolic.svg', 'Octopus (2D BSP)', 'Seahorse (Scrolling Columns)',
        'Otter (Floating & Snap)', 'Tiling Mode &amp; Window Control', 'Toggle Maximize / Close Focused Window',
        'v3.0.0', 'match_preset(', 'Three instant layout modes:', '"name": "Studio 2201: Kelp (Auto-Tiler)"',
        'Sync Color Across Suite', 'sync_color_across_suite', 'Select your default layout mode and tiling behavior',
        'Customize the focus border ring and 1-click color presets', 'name="smart-border"', 'name="cycle-column-width"',
        'name="promote-to-master"', 'Smart Focus Border', 'Sync Border Geometry', 'sync_geometry_across_suite'];
    for (const req of reqs) assert(combined.includes(req), `Missing invariant: ${req}`);
    assert(!combined.includes('Rust installer') && !combined.includes('cargo install') &&
        !combined.toLowerCase().includes('kelp-forest') && !combined.toLowerCase().includes('kelp forest'),
        'No Rust installer or kelp-forest theme claim');
}

function verify_installed_layout() {
    const dist = GLib.build_filenamev([REPO_ROOT, 'dist']);
    if (!Gio.File.new_for_path(dist).query_exists(null)) return;
    const pattern = /(?:from|import\()\s*['"](\.[^'"]+)['"]/g, stack = [dist];
    while (stack.length > 0) {
        const dir = stack.pop();
        for (const [name, ftype] of list_dir(dir, 'standard::name,standard::type')) {
            if (name.startsWith('.')) continue;
            const full = GLib.build_filenamev([dir, name]);
            if (ftype === Gio.FileType.DIRECTORY) {
                stack.push(full);
                continue;
            }
            if (!name.endsWith('.js')) continue;
            for (const match of read_text(full).matchAll(pattern)) {
                const target = Gio.File.new_for_path(full).get_parent().resolve_relative_path(match[1]);
                assert(target.query_exists(null), `the installed layout does not resolve ${match[1]} from ${name}`);
            }
        }
    }
}

function fake_window(ws, monitor = 0, minimized = false) {
    return { meta: { minimized, get_monitor: () => monitor }, workspace_id: () => ws };
}

function fake_ext(active, ignored = false, hint_on = true) {
    return { active_workspace: () => active, should_ignore_workspace: () => ignored, settings: { active_hint: () => hint_on } };
}

function verify_hint_guards() {
    const ext = fake_ext(2);
    assert(!on_active_workspace(fake_window(1), ext), 'a window off the active workspace is rejected');
    assert(!window_hint_visible(fake_window(1), ext), 'an off-workspace window shows no hint');
    assert(on_active_workspace(fake_window(2), ext), 'the active workspace is accepted');
    assert(window_hint_visible(fake_window(2), ext), 'the focused window shows the hint');
    assert(!window_hint_visible(fake_window(2), fake_ext(2, false, false)), 'the hint respects active-hint');
    assert(!window_hint_visible(fake_window(2, 0, true), ext), 'a minimized window shows no hint');
    assert(!on_active_workspace(null, ext), 'a missing window is rejected');
    const ignored = fake_ext(2, true);
    assert(on_active_workspace(fake_window(0), ignored), 'the pinned workspace of an ignored monitor is accepted');
    assert(!on_active_workspace(fake_window(1), ignored), 'an ignored monitor must not accept any workspace');
    const frame = hint_frame_rect({ x: 10, y: 20, width: 100, height: 50 }, 2);
    const plain = hint_frame_rect({ x: 0, y: 0, width: 10, height: 10 }, 0);
    assert(frame.x === 8 && frame.y === 18 && frame.width === 104 && frame.height === 54 &&
        plain.width === 10 && plain.height === 10, 'hint_frame_rect');
}

function verify_source_guards(js_files) {
    const border = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'window_border.js']));
    const signals = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'controller_signals.js']));
    const shell = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'shell_window.js']));
    const keys = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'keybindings.js']));
    const cw = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'controller_workspace.js']));
    const mt = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'engine', 'modal', 'modal_tiler.js']));
    const xml = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', 'org.gnome.shell.extensions.kelp.gschema.xml']));
    const ma = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'engine', 'modal', 'modal_actions.js']));
    const ctrl = read_text(GLib.build_filenamev([REPO_ROOT, 'shell', 'window', 'controller.js']));
    assert(border.includes('window_hint_visible(win, this.ext)') && border.includes('dialog_has_focus()') &&
        border.includes('smart_border_hidden(win, this.ext)') && border.includes('addTopChrome') &&
        !border.includes('kelp-border-normal') && signals.includes('ext.prev_focused[1] = null') &&
        signals.includes('on_active_workspace') && shell.includes('if (this.awaiting_first_restack) return;') &&
        shell.includes('!actor.is_destroyed()') && !shell.includes('in_destruction') &&
        ctrl.includes('cancel_drag_signal(this)') && !ma.includes('Node.stack_remove(ext.auto_tiler.forest'), 'guards');
    const apply_at = keys.indexOf('this.wm.apply('), enable_at = keys.indexOf('this.enable(this.global)');
    assert(apply_at !== -1 && enable_at !== -1 && apply_at < enable_at &&
        keys.includes('if (!keybindings) this.wm.restore();') && keys.includes("'maximize': ['<Super>Up']") &&
        keys.includes("'unmaximize': ['<Super>Down']") && keys.includes("'minimize': ['<Super>h']") &&
        keys.includes("'move-to-monitor-left': ['<Super><Shift>Left']") &&
        keys.includes("'toggle-tiled-left': ['<Super>Left']") && keys.includes("'toggle-tiled-right': ['<Super>Right']") &&
        keys.includes("'org.gnome.mutter.keybindings'") && keys.includes("'org.gnome.shell.keybindings'") &&
        keys.includes('Object.entries(snapshot)') && keys.includes('ours ?? live') &&
        keys.indexOf('const prior =') < keys.indexOf('if (same_accels(live, next)) continue;'), 'wm overrides');
    assert(!cw.includes('focus_step(') && mt.includes('resolve_target(') && !xml.includes('show-title') &&
        shell.includes('is_always_on_all_workspaces()') && shell.includes('this.meta.minimized') &&
        shell.includes('this.ext.auto_tiler !== null') && cw.includes('layout_rows') && !cw.includes("'hide'") &&
        cw.includes('next_width_preset') && cw.includes('promote_to_master') && keys.includes("'cycle-column-width'") &&
        keys.includes("'promote-to-master'") && !xml.includes("'<Super><Ctrl>Up'") &&
        !xml.includes("'<Super><Ctrl>Down'"), 'seahorse core & gschema');
    const empty = /(?:^|\n)\s*(?:async\s+|static\s+|get\s+|set\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{\s*\}/;
    for (const file of js_files) {
        const content = read_text(file);
        if (file.startsWith(`${CODE_ROOTS[0]}/`)) assert(!content.includes('/shell/'), `Layering violation in ${file}`);
        assert(!empty.test(content), `Empty method body in ${file}: a stub is a regression`);
        for (let at = content.indexOf('addTopChrome('); at !== -1; at = content.indexOf('addTopChrome(', at + 13)) {
            const body = content.slice(at + 13, content.indexOf(')', at + 13)).replace(/\/\/[^\n]*/g, '');
            for (const key of body.matchAll(/([A-Za-z_$][\w$]*)\s*:/g)) {
                assert(CHROME_PARAMS.has(key[1]), `Unsupported chrome parameter '${key[1]}' in ${file}`);
            }
        }
    }
    for (const [n, d] of [['move_left', 'Left'], ['move_down', 'Down'], ['move_up', 'Up'], ['move_right', 'Right']]) {
        const at = mt.indexOf(`${n}(ext,`), body = at === -1 ? '' : mt.slice(at, mt.indexOf(';', at));
        assert(at !== -1 && body.includes(`Direction.${d}`) && body.includes('this.move('),
            `${n} must delegate to move() towards ${d}`);
    }
}

const js_files = [], dirs = [];
walk_repo(REPO_ROOT, js_files, dirs);
verify_page_rules_and_lint(js_files, dirs);
verify_boundaries_and_invariants();
verify_installed_layout();
print(`OK: verified ${js_files.length} JS pages across ${dirs.length} directories against the shape ladder.`);
verify_hint_guards();
verify_source_guards(js_files);
console.log('OK: refusal tests passed - hint workspace guard, dialog target and regression guards verified.');
