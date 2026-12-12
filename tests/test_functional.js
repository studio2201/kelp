// SPDX-License-Identifier: GPL-3.0-or-later
// Headless behavioural test suite: the extension logic must keep working.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { BORDER_PRESETS } from '../shell/ui/settings/prefs_pages.js';
import { SUITE_COLOR_TARGETS, is_dark_rgba, parse_rgba, sync_color_across_suite } from '../shell/ui/settings/color.js';
import { ExtensionSettings, TILING_MODES } from '../shell/ui/settings/gsettings.js';
import { Config, DEFAULT_FLOAT_RULES, MAX_CONFIG_BYTES } from '../core/ui/settings/float_rules.js';
import { cursor_rect } from '../core/engine/geom/focus.js';
import { GLibExecutor, MAX_EVENTS_PER_TICK, WakeupExecutor } from '../core/engine/ecs/events.js';
import * as Ecs from '../core/engine/ecs/world.js';
import { Orientation, Rectangle } from '../core/engine/geom/rectangle.js';
import { Fork } from '../core/engine/octopus/fork.js';
import { Forest } from '../core/engine/octopus/forest.js';
import { OctopusTiler } from '../core/engine/octopus/octopus_tiler.js';
import { Node } from '../core/engine/octopus/node.js';
import * as Tilers from '../core/engine/tilers.js';
import { SeahorseTiler, focus_in_strip, resolve_target } from '../core/engine/seahorse/seahorse_tiler.js';
import { resize_fork_in_forest } from '../core/engine/octopus/forest_resize.js';

const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function assert(cond, msg) { if (!cond) throw new Error(`Verification failed: ${msg}`); }

function verify_settings_suite() {
    const tmp = GLib.dir_make_tmp('kelp-verify-XXXXXX'), xml = 'org.gnome.shell.extensions.kelp.gschema.xml';
    const p = (...a) => GLib.build_filenamev([tmp, ...a]), gf = (x) => Gio.File.new_for_path(x);
    const cp = (a, b) => gf(a).copy(gf(b), Gio.FileCopyFlags.OVERWRITE, null, null);
    const sdir = p('kelp@studio2201.github.io', 'schemas'), scomp = GLib.build_filenamev([sdir, 'gschemas.compiled']);
    try {
        cp(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', xml]), p(xml));
        assert(Gio.Subprocess.new(['glib-compile-schemas', tmp], Gio.SubprocessFlags.NONE).wait_check(null), 'compile');
        const mem = Gio.memory_settings_backend_new(), gs = new Gio.Settings({ settings_schema: Gio.SettingsSchemaSource
            .new_from_directory(tmp, Gio.SettingsSchemaSource.get_default(), false)
            .lookup('org.gnome.shell.extensions.kelp', true), backend: mem });
        gs.set_strv('focus-right', ['<Super>Right', '<Super>KP_Right', '<Super>l']);
        const s = new ExtensionSettings(gs);
        GLib.mkdir_with_parents(sdir, 0o755);
        cp(p('gschemas.compiled'), scomp);
        assert(SUITE_COLOR_TARGETS.length === 5 && sync_color_across_suite('#6ad7e1', tmp, mem) === 1 &&
            s.hint_color_rgba() === 'rgba(106, 215, 225, 1)', 'suite sync');
        s.set_hint_color_rgba('rgb(255,0,0)');
        assert(s.tiling_mode() === 'octopus' && TILING_MODES.length === 3 && BORDER_PRESETS.length === 4, 'mode default');
        for (const [m, d] of [['seahorse', true], ['otter', false]]) {
            s.set_tiling_mode(m);
            assert(s.tiling_mode() === m && s.tile_by_default() === d, `${m} mode`);
        }
        s.set_tile_by_default(true);
        s.set_active_hint_size(5);
        assert(s.tiling_mode() === 'octopus' && s.active_hint_size() === 5, 'restore octopus & active_hint_size');
        s.set_active_hint_size(2);
        const cfg = Config.from_json('{"__proto__":{"polluted":true},"float":[{"class":"test","__proto__":{"x":1}}]}');
        assert(cfg.kind === 1 && Config.from_json('x'.repeat(MAX_CONFIG_BYTES + 1)).kind === 2 && MAX_CONFIG_BYTES === 65_536 &&
            !({}).polluted && cfg.value.float.length === 1 && s.enable_shortcuts() && s.stacking_with_mouse() &&
            typeof s.focus_follows_mouse() === 'boolean' && s.gap_inner() === 6 && s.gap_outer() === 6 &&
            s.active_hint_border_radius() === 2 && s.active_hint_size() === 2 && DEFAULT_FLOAT_RULES.length >= 5 &&
            !s.ext.get_strv('focus-right').includes('<Super>l') && new Config().window_shall_float('steam', 'Steam') &&
            !s.ext.get_default_value('focus-right').deepUnpack().includes('<Super>l') &&
            new Config().window_shall_float('com.rastersoft.ding', 'Desktop Icons 1'), 'settings & float rules');
    } finally {
        for (const q of [scomp, sdir, p('kelp@studio2201.github.io'), p(xml), p('gschemas.compiled'), tmp])
            if (gf(q).query_exists(null)) gf(q).delete(null);
    }
}

function verify_core_utils(w) {
    const e_old = w.create_entity();
    for (let i = 0; i < 2; i += 1) w.delete_entity(e_old);
    assert(w.free === 1, 'ECS double-free guard');
    const e_reused = w.create_entity(), ar = new Ecs.Arena(), a0 = ar.insert('x'), a1 = ar.insert('y');
    ar.remove(a1);
    ar.truncate(1);
    const mk = (area) => new Fork(e_reused, Node.window(e_reused), Node.window(e_old), area, 0, 0, Orientation.HORIZONTAL);
    const fk = mk(new Rectangle([100, 200, 800, 600])), rr = fk.area_of_right({ gap_inner_half: 2, gap_inner: 4 });
    assert(e_old !== e_reused && e_old[1] === 0 && e_reused[1] === 1 && ar.unused.length === 0 && ar.get(a0) === 'x' &&
        rr.x === 502 && rr.width === 398 && rr.y === 200 &&
        fk.replace_window({}, { entity: w.create_entity() }, { entity: e_reused }) === null, 'fork & arena');
    const fk_small = mk(new Rectangle([15, 0, 128, 128])).set_ratio(96), recs = [];
    fk_small.measure({ forks: new Map() }, { grab_op: null, tiler: { resizing_window: false }, gap_inner_half: 0 },
        fk_small.area, (_e, _p, r) => recs.push(r));
    assert(recs[1].width >= 32, 'fork snap right sibling degenerate');
    const loop = GLib.MainLoop.new(null, false), exec = new GLibExecutor(), total = MAX_EVENTS_PER_TICK + 44;
    let count = 0;
    for (let i = 0; i < total; i += 1) exec.send({ idx: i }, () => (++count === total ? loop.quit() : null));
    loop.run();
    exec.stop();
    exec.send({ idx: 999 }, () => (count += 1));
    new WakeupExecutor().stop();
    const prev_g = globalThis.global;
    globalThis.global = { get_pointer: () => [42, 84] };
    try {
        assert(count === total && cursor_rect().x === 42 && cursor_rect().y === 84, 'GLibExecutor & cursor_rect');
    } finally {
        globalThis.global = prev_g;
    }
    assert(parse_rgba(null).red === 255 && parse_rgba('rgb(300,0,0)').red === 255 &&
        is_dark_rgba({ red: 0, green: 0, blue: 0, alpha: 1 }) && typeof resize_fork_in_forest === 'function' &&
        !is_dark_rgba({ red: 255, green: 255, blue: 255, alpha: 1 }), 'kelp regressions');
}

function make_tiler_env(w) {
    const env = { w, sh: new SeahorseTiler(w.register_storage()), f: null, cur_x: 100, active_ws: 0, tags: new Set(),
        blocked_moves: 0, last_peeks: null, windows: w.register_storage(), monitors: w.register_storage() };
    Object.assign(w, { windows: env.windows, monitors: env.monitors });
    env.e = [0, 1, 2, 3, 4].map(() => w.create_entity());
    env.g = (ent) => w.windows.get(ent);
    env.mk = (ent) => ({ entity: ent, ws: [0, 0], rects: [], shown: true, actor_ok: true, dying: false, is_tilable: () => true,
        actor_exists() { return this.actor_ok && !this.dying; }, workspace_id: () => env.g(ent).ws[1],
        rect() { return this.rects[this.rects.length - 1] ?? new Rectangle([0, 0, 500, 500]); },
        activate: () => (env.f = env.g(ent)), move: (_x, r, cb) => env.g(ent).rects.push(r) && cb?.(),
        meta: { minimized: false, get_monitor: () => 0, in_destruction: () => env.g(ent).dying, get_compositor_private: () =>
            ({ show: () => (env.g(ent).shown = true), hide: () => (env.g(ent).shown = false) }) } });
    env.fake_ext = { windows: w.windows, monitors: w.monitors, grab_op: null, gap_outer: 2, gap_inner: 2, gap_inner_half: 1,
        tiler: { window: null, resizing_window: false }, settings: { smart_gaps: () => false }, should_ignore_workspace: () =>
        false, conf: { window_shall_float: (c) => c === 'steam' }, cursor_status: () => [{ x: env.cur_x, y: 100 }, 0],
        active_workspace: () => env.active_ws, workspace_id: (win) => win?.ws ?? [0, env.active_ws], focus_window: () => env.f,
        on_focused: (nw) => (env.f = nw), monitor_work_area: () => new Rectangle([0, 0, 1000, 500]), register_fn: (cb) => cb(),
        show_border_on_focused: () => {}, size_signals_unblock: () => {}, size_signals_block: () => (env.blocked_moves += 1),
        sync_seahorse_peeks: (_id, p) => (env.last_peeks = p), clear_seahorse_peeks: () => (env.last_peeks = null),
        contains_tag: (e, t) => env.tags.has(`${e[0]}:${t}`), add_tag: (e, t) => env.tags.add(`${e[0]}:${t}`),
        delete_tag: (e, t) => env.tags.delete(`${e[0]}:${t}`) };
    for (const ent of env.e) w.windows.insert(ent, env.mk(ent));
    for (const ent of env.e) w.monitors.insert(ent, [0, 0]);
    return env;
}

function verify_seahorse_strip(env) {
    const { w, sh, fake_ext, g } = env, [e1, e2, e3, e4, e5] = env.e, st = sh._strip([0, 0]);
    const vis = (...es) => es.every((e) => g(e).shown);
    env.f = g(e1);
    sh.auto_tile(fake_ext, g(e1), false);
    assert(g(e1).rect().width === 996, 'seahorse 1/1 full width');
    sh.auto_tile(fake_ext, g(e2), false);
    assert(g(e1).rect().width === 497 && g(e2).rect().width === 497, 'seahorse 1/2 width');
    sh.auto_tile(fake_ext, g(e3), false);
    assert(vis(e1, e2, e3) && g(e1).rect().width === 330 && !env.last_peeks?.left && !env.last_peeks?.right, '1/3');
    sh.auto_tile(fake_ext, g(e4), false);
    assert(!g(e1).shown && vis(e2, e3, e4) && env.blocked_moves > 0 && env.last_peeks?.left && !env.last_peeks?.right, '4th');
    for (const [start, step, target, scr, msg] of [[e4, -1, e1, 0, 'left'], [e1, 1, e4, 1, 'right']]) {
        env.f = g(start);
        sh.focus_step(fake_ext, step, true);
        assert(env.f === g(target) && st.scroll === scr, `seahorse ${msg} peek jump`);
    }
    sh.auto_tile(fake_ext, g(e5), false);
    env.f = g(e5);
    g(e3).dying = true;
    sh.on_focused(fake_ext, g(e5));
    assert(st.scroll === 1 && vis(e2, e4, e5) && env.f === g(e5) && st.active === 3, 'non-active');
    sh.detach_window(fake_ext, e5, true);
    g(e3).dying = false;
    sh.auto_tile(fake_ext, g(e3), true);
    env.f = g(e2);
    sh.focus_step(fake_ext, -1);
    sh.detach_window(fake_ext, e1, true);
    assert(st.cols[0] === e2 && vis(e2, e4, e3) && env.f === g(e2), 'close left active');
    sh.destroy(fake_ext);
    g(e3).ws = [0, 2];
    sh.auto_tile(fake_ext, g(e3), false);
    sh.destroy(fake_ext);
    assert(!g(e3).shown, 'seahorse destroy does not show off-workspace actors');
    g(e3).ws = [0, 0];
    w.delete_entity(e5);
    g(e4).meta.minimized = true;
    for (const [e, r] of [[e1, [0, 0, 1000, 500]], [e2, [2, 2, 996, 496]]]) g(e).floating_rect = new Rectangle(r);
    Tilers.cascade_otter_windows(fake_ext, (env.f = g(e2)));
    assert(Tilers.is_full_work_area_rect(new Rectangle([2, 2, 996, 496]), new Rectangle([0, 0, 1000, 500]), 2) &&
        env.f.rect().x > g(e1).rect().x, 'otter cascade focused on top');
    Tilers.snap_otter_window(fake_ext, 0);
}

function verify_seahorse_rest(env) {
    const { w, sh, fake_ext, g } = env, [e1, e2, e3, e4] = env.e, strip = sh._strip([0, 0]);
    for (const ent of [e1, e2, e3]) sh.auto_tile(fake_ext, g(ent), false);
    fake_ext.auto_tiler = sh;
    env.f = g(e2);
    assert(Tilers.ordered_tilable_windows(fake_ext)[1] === g(e2) && resolve_target(fake_ext, g(e1)) === g(e2), 'S4/S1');
    sh.move_step(fake_ext, -1, resolve_target(fake_ext, g(e1)));
    assert(strip.cols[0] === e2 && strip.cols[1] === e1 && env.f === g(e2) && sh.move_step(fake_ext, -1, g(e2)) === false &&
        !focus_in_strip(fake_ext, 'up') && !focus_in_strip(fake_ext, 'down') && strip.active === 0, 'S2/S3 inert');
    assert(focus_in_strip(fake_ext, 'right') && env.f === g(e1) && strip.active === 1, 'S3 right');
    focus_in_strip(fake_ext, 'left');
    sh.toggle_orientation(fake_ext, g(e3));
    assert(env.f === g(e2) && strip.active === 0 && sh.full_width.has(sh._entity_key(e3)), 'S3 left & full_width');
    const [e6, e7, e8] = [0, 1, 2].map(() => w.create_entity());
    for (const ent of [e6, e7, e8]) w.windows.insert(ent, { ...env.mk(ent), ws: [0, 5] });
    const [sh2, sh3] = [0, 1].map(() => new SeahorseTiler(w.register_storage()));
    for (const [t, ign] of [[sh2, false], [sh3, true]]) {
        for (const ent of [e6, e7]) t.auto_tile(fake_ext, g(ent), false);
        t._strip([0, 5]).active = 0;
        t.auto_tile(fake_ext, g(e8), ign);
    }
    env.f = g(e6);
    const [c2, c3] = [sh2, sh3].map((t) => t._strip([0, 5]).cols);
    assert(c2[1] === e8 && c2[2] === e7 && c3[1] === e7 && c3[2] === e8 && sh2.resize_column(fake_ext, 1, g(e8)) === true &&
        sh2.ratios.get(sh2._entity_key(e8)) === 1.25 && !sh2.ratios.has(sh2._entity_key(e6)), 'ignore_focus & resize_column');
    const one = new SeahorseTiler(w.register_storage());
    one.auto_tile(fake_ext, g(e4));
    one.toggle_orientation(fake_ext, g(e4));
    assert(one.full_width.has(one._entity_key(e4)) && g(e4).rect().width === 996, 'lone column full width');
    const env2 = make_tiler_env(new Ecs.World()), sc = env2.sh._strip([0, 0]);
    env2.fake_ext.monitor_work_area = () => new Rectangle([0, 0, 1001, 500]);
    for (const ent of env2.e.slice(0, 4)) env2.sh.auto_tile(env2.fake_ext, env2.g(ent), false);
    const [a1, a2] = [env2.g(env2.e[1]), env2.g(env2.e[2])], [bw, bx2, bx3] = [a1.rect().width, a1.rect().x, a2.rect().x];
    env2.f = env2.g(env2.e[3]);
    for (let i = 0; i < 3; i += 1) env2.sh.focus_step(env2.fake_ext, -1);
    assert(sc.scroll === 0 && sc.active === 0 && a1.rect().width === bw && a2.rect().width === bw &&
        a1.rect().x === bx2 + bw + 2 && a2.rect().x === bx3 + bw + 2, 'scroll keeps widths and slides by one pitch');
}

function verify_octopus_suite(env) {
    const { w, fake_ext, g } = env, [e1, e2, e3, e4] = env.e, att = w.register_storage();
    g(e4).meta.minimized = true;
    const forest = new Forest().connect_on_attach((p, c) => att.insert(c, p)).connect_on_detach((c) => att.remove(c));
    const ord = [(env.f = g(e2)), ...[g(e1), g(e2), g(e3), g(e4)].filter((win) => !win.meta.minimized && win !== env.f)];
    const [tl_e, tl_fk] = forest.create_toplevel(ord[0].entity, new Rectangle([2, 2, 996, 496]), [0, 0]);
    forest.on_attach(tl_e, ord[0].entity);
    forest.tile(fake_ext, tl_fk, tl_fk.area);
    const attach_tl = (x, id, win) => {
        const [, fk2] = forest.attach_window(x, forest.largest_window_on(x, id).entity, win.entity, { auto: 0 }, true);
        forest.tile(x, fk2, fk2.area.clone());
    };
    attach_tl(fake_ext, tl_e, ord[1]);
    assert(!('string_reps' in forest) && forest.toplevel.has('0:0') && Ecs.entity_eq(forest.find_toplevel([0, 0]), tl_e) &&
        env.f.rect().x === fake_ext.gap_outer && env.f.rect().height === 496 && g(e1).rect().x > fake_ext.gap_outer &&
        fake_ext.focus_window() === env.f, 'octopus toplevel & focus main');
    fake_ext.auto_tiler = { forest, detach_window: (x, we) => att.take_with(we, (pf) => forest.detach(x, pf, we)),
        attach_to_workspace: (x, win, id) => attach_tl(x, forest.find_toplevel(id), win),
        update_toplevel: (x, fk) => forest.tile(x, fk, fk.area), update_stack: () => {} };
    const [tl_ws_e, tl_ws_fk] = forest.create_toplevel(ord[2].entity, new Rectangle([0, 0, 500, 500]), [1, 3]);
    const st_idx = (ord[2].stack = forest.stacks.insert({ monitor: 1, workspace: 3, destroyed: false, destroy: () => {} }));
    forest.on_attach(tl_ws_e, ord[2].entity);
    tl_ws_fk.left = Node.stacked(ord[2].entity, st_idx);
    forest.remap_toplevels(fake_ext, 2, 2, true);
    assert(tl_ws_fk.workspace === 1 && forest.stacks.get(st_idx).workspace === 1 &&
        Ecs.entity_eq(forest.find_toplevel([1, 1]), tl_ws_e), 'workareas_only clamps workspace');
    forest.remap_toplevels(fake_ext, 1, 1, false);
    assert(!forest.forks.get(tl_ws_e) && !forest.stacks.get(st_idx) &&
        Ecs.entity_eq(forest.find_toplevel([0, 0]), tl_e) && att.get(ord[2].entity) !== null, 'unplug merges stack');
    const ot = new OctopusTiler(forest, att);
    fake_ext.make_stack = (_ent, ws, mon) => ({ workspace: ws, monitor: mon, destroyed: false, destroy: () => {} });
    ot.create_stack(fake_ext, ord[0]);
    assert(ord[0].stack !== null && forest.stacks.get(ord[0].stack).workspace === 0, 'octopus make_stack');
}

for (const fn of [verify_settings_suite, () => verify_core_utils(new Ecs.World())]) fn();
for (const fn of [verify_seahorse_strip, verify_seahorse_rest, verify_octopus_suite]) fn(make_tiler_env(new Ecs.World()));
print('OK: the headless behavioural suite passed.');
