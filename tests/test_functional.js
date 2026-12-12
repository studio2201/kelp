// SPDX-License-Identifier: GPL-3.0-or-later
// Headless behavioural test suite: the extension logic must keep working.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { SUITE_COLOR_TARGETS, sync_color_across_suite, BORDER_PRESETS } from '../shell/ui/settings/prefs_pages.js';
import { DEFAULT_RGBA, ExtensionSettings, TILING_MODES, clamp_byte } from '../shell/ui/settings/gsettings.js';
import { Config, DEFAULT_FLOAT_RULES, MAX_CONFIG_BYTES } from '../core/ui/settings/float_rules.js';
import { cursor_rect } from '../core/engine/geom/focus.js';
import { GLibExecutor, MAX_EVENTS_PER_TICK, WakeupExecutor } from '../core/engine/ecs/events.js';
import { Arena } from '../core/engine/ecs/world.js';
import * as Ecs from '../core/engine/ecs/world.js';
import { Orientation, Rectangle } from '../core/engine/geom/rectangle.js';
import { Fork } from '../core/engine/octopus/fork.js';
import { Forest } from '../core/engine/octopus/forest.js';
import { Node } from '../core/engine/octopus/node.js';
import { cascade_otter_windows, is_full_work_area_rect, ordered_tilable_windows,
    snap_otter_window } from '../core/engine/tilers.js';
import { SeahorseTiler, focus_in_strip, resolve_target } from '../core/engine/seahorse/seahorse_tiler.js';
import { resize_fork_in_forest } from '../core/engine/octopus/forest_resize.js';
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
function assert(cond, msg) { if (!cond) throw new Error(`Verification failed: ${msg}`); }
const read = (rel) => new TextDecoder('utf-8').decode(GLib.file_get_contents(GLib.build_filenamev([REPO_ROOT, rel]))[1]);
function verify_settings_suite() {
    const tmp_dir = GLib.dir_make_tmp('kelp-verify-XXXXXX'), schema_xml = 'org.gnome.shell.extensions.kelp.gschema.xml';
    const dst_xml = Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, schema_xml]));
    Gio.File.new_for_path(GLib.build_filenamev([REPO_ROOT,
        'shell', 'schemas', schema_xml])).copy(dst_xml, Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(Gio.Subprocess.new(['glib-compile-schemas',
        tmp_dir], Gio.SubprocessFlags.NONE).wait_check(null), 'glib-compile-schemas');
    const src = Gio.SettingsSchemaSource.new_from_directory(tmp_dir, Gio.SettingsSchemaSource.get_default(), false);
    const mem_backend = Gio.memory_settings_backend_new();
    const raw_gs = new Gio.Settings({ settings_schema: src.lookup('org.gnome.shell.extensions.kelp',
        true), backend: mem_backend });
    raw_gs.set_strv('focus-right', ['<Super>Right', '<Super>KP_Right', '<Super>l']); const s = new ExtensionSettings(raw_gs);
    const suite_dir = GLib.build_filenamev([tmp_dir,
        'kelp@studio2201.github.io', 'schemas']), suite_comp = GLib.build_filenamev([suite_dir, 'gschemas.compiled']);
    GLib.mkdir_with_parents(suite_dir, 0o755); Gio.File.new_for_path(GLib.build_filenamev([tmp_dir,
        'gschemas.compiled'])).copy(Gio.File.new_for_path(suite_comp), Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(SUITE_COLOR_TARGETS.length === 5 && sync_color_across_suite('#6ad7e1',
        tmp_dir, mem_backend) === 1 && s.hint_color_rgba() === 'rgba(106, 215, 225, 1)', 'suite sync');
    s.set_hint_color_rgba('rgb(255,0,0)'); for (const p of [suite_comp,
        suite_dir, GLib.build_filenamev([tmp_dir, 'kelp@studio2201.github.io'])]) Gio.File.new_for_path(p).delete(null);
    assert(s.tiling_mode() === 'octopus' && TILING_MODES.length === 3 && BORDER_PRESETS.length === 4, 'mode default');
    s.set_tiling_mode('seahorse'); assert(s.tiling_mode() === 'seahorse' && s.tile_by_default(), 'seahorse mode');
    s.set_tiling_mode('otter'); assert(s.tiling_mode() === 'otter' && !s.tile_by_default(), 'otter mode');
    s.set_tile_by_default(true); assert(s.tiling_mode() === 'octopus', 'restore octopus');
    s.set_active_hint_size(5); assert(s.active_hint_size() === 5, 'active_hint_size'); s.set_active_hint_size(2);
    const cfg_res = Config.from_json('{"__proto__":{"polluted":true},"float":[{"class":"test","__proto__":{"x":1}}]}');
    assert(cfg_res.kind === 1 && Config.from_json('x'.repeat(MAX_CONFIG_BYTES + 1)).kind === 2 &&
        MAX_CONFIG_BYTES === 65_536 && !({}).polluted && cfg_res.value.float.length === 1, 'proto guard');
    assert(s.enable_shortcuts() && s.stacking_with_mouse() && typeof s.focus_follows_mouse() === 'boolean' &&
        s.gap_inner() === 6 && s.gap_outer() === 6 && s.active_hint_border_radius() === 2 && s.active_hint_size() === 2 &&
        !s.ext.get_strv('focus-right').includes('<Super>l') &&
            !s.ext.get_default_value('focus-right').deepUnpack().includes('<Super>l'), 'settings');
    assert(DEFAULT_FLOAT_RULES.length >= 5 && new Config().window_shall_float('steam', 'Steam') &&
        new Config().window_shall_float('com.rastersoft.ding', 'Desktop Icons 1'), 'float rules');
    for (const p of [dst_xml.get_path(),
        GLib.build_filenamev([tmp_dir, 'gschemas.compiled']), tmp_dir]) Gio.File.new_for_path(p).delete(null);
}
function verify_fork_suite(w) {
    const e_old = w.create_entity();
    w.delete_entity(e_old); w.delete_entity(e_old); assert(w.free === 1, 'ECS double-free guard');
    const e_reused = w.create_entity(); assert(e_old !== e_reused &&
        e_old[1] === 0 && e_reused[1] === 1, 'entity tuple immutability');
    const ar = new Arena(), a0 = ar.insert('x'), a1 = ar.insert('y'); ar.remove(a1); ar.truncate(1);
    assert(ar.unused.length === 0 && ar.get(a0) === 'x', 'arena truncate'); const fk = new Fork(e_reused,
        Node.window(e_reused), Node.window(e_old), new Rectangle([100, 200, 800, 600]), 0, 0, Orientation.HORIZONTAL);
    const r_right = fk.area_of_right({ gap_inner_half: 2, gap_inner: 4 });
    assert(r_right.x === 502 && r_right.width === 398 && r_right.y === 200, 'fork area_of_right math');
    const e_other = w.create_entity();
    assert(fk.replace_window({}, { entity: e_other }, { entity: e_reused }) === null, 'replace_window guards right');
    const fk_small = new Fork(e_reused,
        Node.window(e_reused), Node.window(e_old), new Rectangle([15, 0, 128, 128]), 0, 0, Orientation.HORIZONTAL);
    fk_small.set_ratio(96); const recs = []; fk_small.measure({ forks: new Map() },
        { grab_op: null, tiler: { resizing_window: false }, gap_inner_half: 0 }, fk_small.area, (_e, _p, r) => recs.push(r));
    assert(recs[1].width >= 32, 'fork snap right sibling degenerate');
}
// The fake windows, the fake extension, and the focus bookkeeping that the
// Seahorse, Otter, and Octopus assertions share.
function make_tiler_env(w) {
    const env = { w, sh: new SeahorseTiler(w.register_storage()), f: null, cur_x: 100, active_ws: 0,
        tags: new Set(), blocked_moves: 0, last_peeks: null };
    env.e = [w.create_entity(), w.create_entity(), w.create_entity(), w.create_entity(), w.create_entity()];
    env.mk = (ent) => ({ entity: ent, ws: [0, 0], rects: [], shown: true, actor_ok: true, dying: false,
        actor_exists() { return this.actor_ok && !this.dying; },
        rect() { return this.rects[this.rects.length - 1] ?? new Rectangle([0, 0, 500, 500]); },
        meta: { minimized: false, in_destruction() { return w.windows.get(ent).dying; }, get_monitor: () => 0,
            get_compositor_private: () => ({ show: () => { w.windows.get(ent).shown = true; },
                hide: () => { w.windows.get(ent).shown = false; } }) },
        workspace_id: () => w.windows.get(ent).ws[1], is_tilable: () => true,
        move: (_x, r, cb) => { w.windows.get(ent).rects.push(r); if (cb) cb(); },
        activate: () => { env.f = w.windows.get(ent); },
    }); w.windows = w.register_storage(); w.monitors = w.register_storage();
    env.fake_ext = { windows: w.windows, monitors: w.monitors, grab_op: null, tiler: { window: null, resizing_window: false },
        gap_outer: 2, gap_inner: 2, gap_inner_half: 1, settings: { smart_gaps: () => false },
        conf: { window_shall_float: (c) => c === 'steam' }, cursor_status: () => [{ x: env.cur_x, y: 100 }, 0],
        active_workspace: () => env.active_ws, should_ignore_workspace: () => false,
        workspace_id: (win) => win?.ws ?? [0, env.active_ws],
        monitor_work_area: () => new Rectangle([0, 0, 1000, 500]), focus_window: () => env.f,
        on_focused: (nw) => { env.f = nw; },
        show_border_on_focused: () => {}, size_signals_block: () => { env.blocked_moves += 1; },
        size_signals_unblock: () => {},
        sync_seahorse_peeks: (_id, p) => { env.last_peeks = p; }, clear_seahorse_peeks: () => { env.last_peeks = null; },
        register_fn: (cb) => cb(), contains_tag: (e, t) => env.tags.has(`${e[0]}:${t}`),
        add_tag: (e, t) => env.tags.add(`${e[0]}:${t}`), delete_tag: (e, t) => env.tags.delete(`${e[0]}:${t}`),
    }; env.g = (ent) => w.windows.get(ent); return env;
}
function verify_seahorse_suite(env) {
    const { w, sh, fake_ext, g } = env; const [e1, e2, e3, e4, e5] = env.e, st = sh._strip([0, 0]);
    for (const ent of env.e) { w.windows.insert(ent, env.mk(ent)); w.monitors.insert(ent, [0, 0]); } env.f = g(e1);
    sh.auto_tile(fake_ext, g(e1), false); assert(g(e1).rect().width === 996, 'seahorse 1/1 full width');
    sh.auto_tile(fake_ext, g(e2), false);
    assert(g(e1).rect().width === 497 && g(e2).rect().width === 497, 'seahorse 1/2 width');
    sh.auto_tile(fake_ext, g(e3), false); assert(g(e1).shown && g(e2).shown && g(e3).shown && g(e1).rect().width === 330
        && !env.last_peeks?.left && !env.last_peeks?.right, 'seahorse 1/3 width'); sh.auto_tile(fake_ext, g(e4), false);
    assert(!g(e1).shown && g(e2).shown && g(e3).shown && g(e4).shown && env.blocked_moves > 0
        && env.last_peeks?.left && !env.last_peeks?.right, 'seahorse 4th window');
    env.f = g(e4); sh.focus_step(fake_ext, -1, true); assert(env.f === g(e1) && st.scroll === 0, 'seahorse left peek jump');
    env.f = g(e1); sh.focus_step(fake_ext, 1, true); assert(env.f === g(e4) && st.scroll === 1, 'seahorse right peek jump');
    sh.auto_tile(fake_ext, g(e5), false); env.f = g(e5); g(e3).dying = true; sh.on_focused(fake_ext, g(e5));
    assert(st.scroll === 1 && g(e2).shown && g(e4).shown && g(e5).shown && env.f === g(e5)
        && st.active === 3, 'seahorse non-active close');
    sh.detach_window(fake_ext, e5, true); g(e3).dying = false; sh.auto_tile(fake_ext, g(e3), true);
    env.f = g(e2); sh.focus_step(fake_ext, -1); sh.detach_window(fake_ext, e1, true);
    assert(st.cols[0] === e2 && g(e2).shown && g(e4).shown && g(e3).shown && env.f === g(e2),
        'seahorse close left active slides right windows left');
    sh.destroy(fake_ext);
}
function verify_seahorse_delegators(env) {
    const { w, sh, fake_ext, g } = env; const [e1, e2, e3, e4, e5] = env.e;
    // The Seahorse delegators must forward ignore_focus and target_win to the
    // engine. A delegator that assigns in argument position silently forces
    // them to false/null: the window lands in the wrong column and the wrong
    // window is resized.
    const e6 = w.create_entity(), e7 = w.create_entity(), e8 = w.create_entity();
    for (const ent of [e6, e7, e8]) { w.windows.insert(ent, env.mk(ent)); w.windows.get(ent).ws = [0, 5]; }
    const sh2 = new SeahorseTiler(w.register_storage()), s2 = sh2._strip([0, 5]);
    sh2.auto_tile(fake_ext, g(e6), false); sh2.auto_tile(fake_ext, g(e7), false); s2.active = 0;
    sh2.auto_tile(fake_ext, g(e8), false);
    assert(s2.cols[1] === e8 && s2.cols[2] === e7, 'seahorse ignore_focus=false inserts after the active column');
    const sh3 = new SeahorseTiler(w.register_storage()), s3 = sh3._strip([0, 5]);
    sh3.auto_tile(fake_ext, g(e6), false); sh3.auto_tile(fake_ext, g(e7), false); s3.active = 0;
    sh3.auto_tile(fake_ext, g(e8), true);
    assert(s3.cols[1] === e7 && s3.cols[2] === e8, 'seahorse ignore_focus=true is forwarded to the engine');
    env.f = g(e6); assert(sh2.resize_column(fake_ext, 1, g(e8)) === true && sh2.ratios.get(sh2._entity_key(e8)) === 1.25 &&
        !sh2.ratios.has(sh2._entity_key(e6)), 'seahorse resize_column resizes the given window, not the focused one');
    for (const ent of [e6, e7, e8]) g(ent).meta.minimized = true; env.f = g(e2);
    g(e1).floating_rect = new Rectangle([0, 0, 1000, 500]); g(e2).floating_rect = new Rectangle([2, 2, 996, 496]);
    w.delete_entity(e5); g(e4).meta.minimized = true; g(e3).ws = [0, 2];
    sh.auto_tile(fake_ext, g(e3), false); sh.destroy(fake_ext);
    assert(!g(e3).shown, 'seahorse destroy does not show off-workspace actors');
    g(e3).ws = [0, 0]; cascade_otter_windows(fake_ext, env.f);
    assert(is_full_work_area_rect(new Rectangle([2, 2, 996, 496]), new Rectangle([0, 0, 1000, 500]), 2)
        && env.f.rect().x > g(e1).rect().x, 'otter cascade focused on top'); snap_otter_window(fake_ext, 0);
}
function verify_octopus_suite(env) {
    const { w, fake_ext, g } = env; const [e1, e2, e3, e4] = env.e;
    const att = w.register_storage(),
        forest = new Forest().connect_on_attach((p, c) => att.insert(c, p)).connect_on_detach((c) => att.remove(c));
    const ord = [g(e1), g(e2), g(e3), g(e4)].filter((win) => !win.meta.minimized);
    ord.splice(ord.indexOf(env.f), 1); ord.unshift(env.f);
    const [tl_e, tl_fk] = forest.create_toplevel(ord[0].entity, new Rectangle([2, 2, 996, 496]), [0, 0]);
    assert(!('string_reps' in forest) && forest.toplevel.has('0:0') &&
        Ecs.entity_eq(forest.find_toplevel([0, 0]), tl_e), 'forest O(1) toplevel key');
    forest.on_attach(tl_e, ord[0].entity); forest.tile(fake_ext, tl_fk, tl_fk.area); for (const win of ord.slice(1, 2)) {
        const onto = forest.largest_window_on(fake_ext, tl_e);
        const [, pfk] = forest.attach_window(fake_ext, onto.entity, win.entity, { auto: 0 }, true);
        forest.tile(fake_ext, pfk, pfk.area.clone());
    }
    assert(env.f.rect().x === fake_ext.gap_outer && env.f.rect().height === 496 &&
        g(e1).rect().x > fake_ext.gap_outer && fake_ext.focus_window() === env.f, 'octopus focused main left window');
    fake_ext.auto_tiler = { forest, detach_window: (x, we) => att.take_with(we, (pf) => forest.detach(x, pf, we)),
        attach_to_workspace: (x, win, id) => {
            const [, pfk] = forest.attach_window(x,
                forest.largest_window_on(x, forest.find_toplevel(id)).entity, win.entity, { auto: 0 }, true);
            forest.tile(x, pfk, pfk.area.clone());
        }, update_toplevel: (x, fk) => forest.tile(x, fk, fk.area), update_stack: () => {},
    }; const [tl_ws_e, tl_ws_fk] = forest.create_toplevel(ord[2].entity, new Rectangle([0, 0, 500, 500]), [1, 3]);
    const st_idx = forest.stacks.insert({ monitor: 1, workspace: 3, destroyed: false, destroy() { this.destroyed = true; } });
    forest.on_attach(tl_ws_e, ord[2].entity); tl_ws_fk.left = Node.stacked(ord[2].entity, st_idx); ord[2].stack = st_idx;
    forest.remap_toplevels(fake_ext, 2, 2, true);
    assert(tl_ws_fk.workspace === 1 && forest.stacks.get(st_idx).workspace === 1 &&
        Ecs.entity_eq(forest.find_toplevel([1, 1]), tl_ws_e), 'workareas_only clamps workspace');
    forest.remap_toplevels(fake_ext, 1, 1, false); assert(!forest.forks.get(tl_ws_e) && !forest.stacks.get(st_idx) &&
        Ecs.entity_eq(forest.find_toplevel([0, 0]), tl_e) && att.get(ord[2].entity) !== null, 'unplug merges stack');
}
function verify_events_suite() {
    const loop = GLib.MainLoop.new(null, false), exec = new GLibExecutor(), total = MAX_EVENTS_PER_TICK + 44; let count = 0;
    for (let i = 0; i < total; i += 1) exec.send({ idx: i }, () => { count += 1; if (count === total) loop.quit(); });
    loop.run(); exec.stop(); exec.send({ idx: 999 }, () => { count += 1; }); new WakeupExecutor().stop();
    assert(count === total, `GLibExecutor multi-tick drain & terminal stop expected ${total}, got ${count}`);
}
function verify_seahorse_regressions() {
    const w = new Ecs.World(), env = make_tiler_env(w), { sh, fake_ext, g } = env;
    for (const ent of env.e) { w.windows.insert(ent, env.mk(ent)); w.monitors.insert(ent, [0, 0]); }
    const [e1, e2, e3] = env.e, strip = sh._strip([0, 0]);
    sh.auto_tile(fake_ext, g(e1), false); sh.auto_tile(fake_ext, g(e2), false); sh.auto_tile(fake_ext, g(e3), false);
    fake_ext.auto_tiler = sh; env.f = g(e2);
    assert(ordered_tilable_windows(fake_ext)[1] === g(e2), 'S4 a mode switch does not hoist the focus');
    assert(resolve_target(fake_ext, g(e1)) === g(e2), 'S1 the live focus beats the captured entity');
    sh.move_step(fake_ext, -1, resolve_target(fake_ext, g(e1)));
    assert(strip.cols[0] === e2 && strip.cols[1] === e1 && strip.active === 0 && env.f === g(e2),
        'S2 the moved window keeps the selection');
    assert(sh.move_step(fake_ext, -1, g(e2)) === false && strip.active === 0, 'S2 a move past the edge is refused');
    assert(!focus_in_strip(fake_ext, 'up') && !focus_in_strip(fake_ext, 'down') && strip.active === 0, 'S3 up/down inert');
    focus_in_strip(fake_ext, 'right'); assert(env.f === g(e1) && strip.active === 1, 'S3 right moves the selection');
    focus_in_strip(fake_ext, 'left'); assert(env.f === g(e2) && strip.active === 0, 'S3 left moves the selection');
    sh.toggle_orientation(fake_ext, g(e3));
    assert(sh.full_width.has(sh._entity_key(e3)), 'toggle_orientation marks the column full width');
    const e4 = w.create_entity(); w.windows.insert(e4, env.mk(e4)); w.monitors.insert(e4, [0, 0]);
    const one = new SeahorseTiler(w.register_storage()); one.auto_tile(fake_ext, g(e4));
    one.toggle_orientation(fake_ext, g(e4));
    assert(one.full_width.has(one._entity_key(e4)) && g(e4).rect().width === 996, 'a lone column takes the whole work area');
    const cw = read('shell/window/controller_workspace.js'), mt = read('shell/engine/modal/modal_tiler.js');
    assert(!cw.includes('focus_step(') && mt.includes('resolve_target('), 'the Seahorse focus and move go through the core');
}
function verify_wm_overrides() {
    const kb = read('shell/window/keybindings.js');
    assert(kb.includes("'maximize': ['<Super>Up']") && kb.includes("'unmaximize': ['<Super>Down']") &&
        kb.includes("'minimize': ['<Super>h']") && kb.includes("'move-to-monitor-left': ['<Super><Shift>Left']"),
        'the stock accelerators kelp claims are the ones listed');
    assert(kb.includes("'toggle-tiled-left': ['<Super>Left']") &&
        kb.includes("'toggle-tiled-right': ['<Super>Right']") &&
        kb.includes("'org.gnome.mutter.keybindings'") && kb.includes("'org.gnome.shell.keybindings'"),
        'the GNOME 51 tiled split and the shell chord are claimed too');
    assert(kb.includes('Object.entries(snapshot)') && kb.includes('ours ?? live'),
        'the accelerator snapshot keeps what the last session took away');
    assert(kb.indexOf('const prior =') < kb.indexOf('if (same_accels(live, next)) continue;'),
        'the snapshot entry is decided before a key is skipped');
}
function verify_seahorse_scroll() {
    const w = new Ecs.World(), env = make_tiler_env(w), { sh, fake_ext, g } = env, [e1, e2, e3, e4] = env.e;
    fake_ext.monitor_work_area = () => new Rectangle([0, 0, 1001, 500]);
    for (const ent of env.e) { w.windows.insert(ent, env.mk(ent)); w.monitors.insert(ent, [0, 0]); }
    for (const ent of env.e.slice(0, 4)) sh.auto_tile(fake_ext, g(ent), false);
    const strip = sh._strip([0, 0]), bw = g(e2).rect().width, bx2 = g(e2).rect().x, bx3 = g(e3).rect().x;
    env.f = g(e4); sh.focus_step(fake_ext, -1); sh.focus_step(fake_ext, -1); sh.focus_step(fake_ext, -1);
    assert(strip.scroll === 0 && strip.active === 0 && g(e2).rect().width === bw && g(e3).rect().width === bw,
        'a scroll keeps the column widths');
    assert(g(e2).rect().x === bx2 + bw + 2 && g(e3).rect().x === bx3 + bw + 2, 'the band slides by one column pitch');
}
function verify_behavioral_suite() {
    verify_settings_suite(); const w = new Ecs.World();
    verify_fork_suite(w); const env = make_tiler_env(w);
    verify_seahorse_suite(env); verify_seahorse_delegators(env);
    verify_seahorse_regressions(); verify_seahorse_scroll();
    verify_wm_overrides(); verify_octopus_suite(env); verify_events_suite();
    const prev_g = globalThis.global; globalThis.global = { get_pointer: () => [42, 84] };
    try { const cr = cursor_rect(); assert(cr.x === 42 && cr.y === 84, 'cursor_rect'); } finally { globalThis.global = prev_g; }
    const xml = read('shell/schemas/org.gnome.shell.extensions.kelp.gschema.xml');
    assert(DEFAULT_RGBA.red === 255 && clamp_byte(300) === 255 && !xml.includes("'<Super><Ctrl>Up'") &&
        !xml.includes("'<Super><Ctrl>Down'") && typeof resize_fork_in_forest === 'function', 'kelp regressions');
}
await verify_behavioral_suite();
print('OK: the headless behavioural suite passed.');