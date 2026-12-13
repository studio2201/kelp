// SPDX-License-Identifier: GPL-3.0-or-later
// Headless behavioural test suite: the extension logic must keep working.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { BORDER_PRESETS } from '../shell/ui/settings/prefs_pages.js';
import { SUITE_COLOR_TARGETS, SUITE_GEOMETRY_TARGETS, is_dark_rgba, parse_rgba,
    sync_color_across_suite, sync_geometry_across_suite } from '../shell/ui/settings/color.js';
import { ExtensionSettings, TILING_MODES } from '../shell/ui/settings/gsettings.js';
import { Config, DEFAULT_RULES, MAX_CONFIG_BYTES } from '../core/ui/settings/float_rules.js';
import { FocusSelector, Movement, cursor_rect } from '../core/engine/geom/focus.js';
import { GLibExecutor, MAX_EVENTS_PER_TICK } from '../core/engine/ecs/events.js';
import * as Ecs from '../core/engine/ecs/world.js';
import { Orientation, Rectangle, SEAHORSE_WIDTH_PRESETS, next_width_preset,
    normalize_column_weights } from '../core/engine/geom/rectangle.js';
import { Fork } from '../core/engine/octopus/fork.js';
import { Forest } from '../core/engine/octopus/forest.js';
import { OctopusTiler } from '../core/engine/octopus/octopus_tiler.js';
import { drag_overlay_rect } from '../core/engine/octopus/octopus_drop.js';
import { Node } from '../core/engine/octopus/node.js';
import * as Tilers from '../core/engine/tilers.js';
import { SeahorseTiler, focus_in_strip, resolve_target } from '../core/engine/seahorse/seahorse_tiler.js';
import { promote_to_master, resize_fork_in_forest } from '../core/engine/octopus/forest_resize.js';
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
function assert(cond, msg) { if (!cond) throw new Error(`Verification failed: ${msg}`); }
function verify_settings_suite() {
    const [tmp, xml, k] = [GLib.dir_make_tmp('kelp-verify-XXXXXX'), 'org.gnome.shell.extensions.kelp.gschema.xml',
        'kelp@studio2201.github.io'], p = (...a) => GLib.build_filenamev([tmp, ...a]),
        gf = (x) => Gio.File.new_for_path(x), cp = (a, b) => gf(a).copy(gf(b), Gio.FileCopyFlags.OVERWRITE, null, null),
        [sdir, scomp] = [p(k, 'schemas'), p(k, 'schemas', 'gschemas.compiled')];
    try {
        [cp(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', xml]), p(xml)), assert(Gio.Subprocess
            .new(['glib-compile-schemas', tmp], Gio.SubprocessFlags.NONE).wait_check(null), 'compile')];
        const mem = Gio.memory_settings_backend_new(), gs = new Gio.Settings({ settings_schema: Gio.SettingsSchemaSource
            .new_from_directory(tmp, Gio.SettingsSchemaSource.get_default(), false)
            .lookup('org.gnome.shell.extensions.kelp', true), backend: mem }),
            s = (gs.set_strv('focus-right', ['<Super>Right', '<Super>KP_Right', '<Super>l']),
                GLib.mkdir_with_parents(sdir, 0o755), cp(p('gschemas.compiled'), scomp), new ExtensionSettings(gs)),
            c2 = new Config(s), g0 = c2.gen, dc = new Config(), fl = (a, b = '') => dc.window_shall_float(a, b);
        [assert(SUITE_COLOR_TARGETS.length === 5 && SUITE_GEOMETRY_TARGETS.length === 4 &&
            sync_color_across_suite('#6ad7e1', tmp, mem) === 1 && s.hint_color_rgba() === 'rgba(106, 215, 225, 1)' &&
            sync_geometry_across_suite(99, 99, tmp, mem) === 1 && s.active_hint_size() === 16 &&
            s.active_hint_border_radius() === 32 && sync_geometry_across_suite(4, 10, tmp, mem) === 1 &&
            s.active_hint_size() === 4 && s.active_hint_border_radius() === 10 && s.tiling_mode() === 'octopus' &&
            TILING_MODES.length === 3 && BORDER_PRESETS.length === 4 && !s.smart_border() &&
            (s.set_smart_border(true), s.smart_border()), 'suite sync'), s.set_hint_color_rgba('rgb(255,0,0)'),
            assert([['seahorse', true], ['otter', false]].every(([m, d]) =>
                (s.set_tiling_mode(m), s.tiling_mode() === m && s.tile_by_default() === d)), 'mode sync')];
        const restored = (s.set_tile_by_default(true), s.set_active_hint_size(5), s.tiling_mode() === 'octopus' &&
            s.active_hint_size() === 5), cfg = (s.reset_defaults(),
            Config.from_json('{"__proto__":{"polluted":true},"float":[{"class":"test","__proto__":{"x":1}}]}'));
        [c2.toggle_system_exception('steam', undefined, true), assert(restored && cfg.kind === 1 &&
            Config.from_json('x'.repeat(MAX_CONFIG_BYTES + 1)).kind === 2 && MAX_CONFIG_BYTES === 65_536 &&
            !({}).polluted && cfg.value.float.length === 1 && s.enable_shortcuts() && s.stacking_with_mouse() &&
            !gs.settings_schema.has_key('show-title') && !('show_title' in s) && s.gap_inner() === 6 && !s.smart_border() &&
            s.gap_outer() === 6 && s.active_hint_border_radius() === 2 && s.active_hint_size() === 2 &&
            DEFAULT_RULES.length >= 5 && typeof s.focus_follows_mouse() === 'boolean' && fl('steam', 'Steam') &&
            !s.ext.get_strv('focus-right').includes('<Super>l') && fl('ibus-kde') && fl('pinentry-gnome3') &&
            fl('steamwebhelper') && !c2.window_shall_float('steam', 'Steam') && c2.gen > g0 &&
            !s.ext.get_default_value('focus-right').deepUnpack().includes('<Super>l') &&
            fl('com.rastersoft.ding', 'Desktop Icons 1'), 'settings & float rules'), s.destroy()];
    } finally { for (const q of [scomp, sdir, p(k), p(xml), p('gschemas.compiled'), tmp])
        if (gf(q).query_exists(null)) gf(q).delete(null); } }
function verify_core_utils(w, eq = (a, b) => Math.abs(a - b) < 1e-6) {
    const e_old = w.create_entity();
    for (let i = 0; i < 2; i += 1) w.delete_entity(e_old);
    const [free1, e_reused, ar, loop, exec, total] = [w.free === 1, w.create_entity(), new Ecs.Arena(),
        GLib.MainLoop.new(null, false), new GLibExecutor(), MAX_EVENTS_PER_TICK + 44], a0 = ar.insert('x'),
        mk = (area) => new Fork(e_reused, Node.window(e_reused), Node.window(e_old), area, 0, 0, Orientation.HORIZONTAL),
        fk = ([ar.remove(ar.insert('y')), ar.truncate(1)], mk(new Rectangle([100, 200, 800, 600]))),
        rr = fk.area_of_right({ gap_inner_half: 2, gap_inner: 4 }), recs = [];
    let count = 0, fifo_ok = true;
    for (let i = 0; i < total; i += 1) exec.send({ idx: i }, (ev) =>
        ((ev.idx !== count && (fifo_ok = false)), (++count === total ? loop.quit() : null)));
    [mk(new Rectangle([15, 0, 128, 128])).set_ratio(96).measure({ forks: new Map() }, { grab_op: null,
        tiler: { resizing_window: false }, gap_inner_half: 0 }, new Rectangle([15, 0, 128, 128]), (_e, _p, r) => recs.push(r)),
        loop.run(), exec.stop(), exec.send({ idx: 999 }, () => (count += 1))];
    const calls = [0, 0, 0], mk_w = (i, r) => ({ meta: { minimized: false, get_compositor_private: () => ({ visible: true }),
        get_frame_rect: () => ((calls[i] += 1), r) } }), [f_win, c1, c2] = [[0, 0], [200, 0], [400, 0]].map(([x, y], i) =>
            mk_w(i, new Rectangle([x, y, 100, 100]))), prev_g = globalThis.global, picked = new FocusSelector().right(
                { focus_window: () => f_win, active_window_list: () => [f_win, c2, c1] }, f_win);
    try { assert((globalThis.global = { get_pointer: () => [42, 84] }, free1 && e_old !== e_reused && e_old[1] === 0 &&
        e_reused[1] === 1 && ar.unused.length === 0 && ar.get(a0) === 'x' && rr.x === 502 && rr.width === 398 &&
        rr.y === 200 && recs[1].width >= 32 && fk.replace_window({}, { entity: w.create_entity() },
            { entity: e_reused }) === null && count === total && fifo_ok && picked === c1 && calls.every((n) => n === 1) &&
        parse_rgba(null).red === 255 && parse_rgba('rgb(300,0,0)').red === 255 && cursor_rect().x === 42 &&
        is_dark_rgba({ red: 0, green: 0, blue: 0, alpha: 1 }) && typeof resize_fork_in_forest === 'function' &&
        !is_dark_rgba({ red: 255, green: 255, blue: 255, alpha: 1 }) && SEAHORSE_WIDTH_PRESETS.length === 4 &&
        [[1 / 3, 0.5], [0.35, 0.5], [0.5, 2 / 3], [0.67, 1.0], [1.0, 1 / 3], [0.42, 0.5], [NaN, 1 / 3]]
            .every(([a, b]) => eq(next_width_preset(a), b))), 'core, exec'); }
    finally { globalThis.global = prev_g; }
}
function make_tiler_env(w) {
    const env = { w, sh: new SeahorseTiler(w.register_storage()), f: null, cur_x: 100, active_ws: 0, tags: new Set(),
        blocked_moves: 0, last_peeks: null, windows: w.register_storage(), monitors: w.register_storage() };
    [Object.assign(w, { windows: env.windows, monitors: env.monitors }),
        env.e = [0, 1, 2, 3, 4].map(() => w.create_entity()), env.g = (ent) => w.windows.get(ent)];
    env.mk = (ent) => ({ entity: ent, ws: [0, 0], rects: [], shown: true, actor_ok: true, dying: false, stack: null,
        is_tilable: () => true, actor_exists() { return this.actor_ok && !this.dying; }, workspace_id: () => env.g(ent).ws[1],
        activate: () => (env.f = env.g(ent)), move: (_x, r, cb) => env.g(ent).rects.push(r) && cb?.(),
        rect() { return this.rects[this.rects.length - 1] ?? new Rectangle([0, 0, 500, 500]); },
        meta: { minimized: false, get_monitor: () => env.g(ent).ws[0], get_wm_class: () => null, get_title: () => null,
            get_frame_rect: () => env.g(ent).rect(), get_compositor_private: () => ({ show: () => (env.g(ent).shown = true),
                hide: () => (env.g(ent).shown = false), is_destroyed: () => env.g(ent).dying }) } });
    env.fake_ext = { windows: w.windows, monitors: w.monitors, grab_op: null, gap_outer: 2, gap_inner: 2, gap_inner_half: 1,
        tiler: { window: null, resizing_window: false }, settings: { smart_gaps: () => false, stacking_with_mouse: () => true },
        should_ignore_workspace: () => false, conf: { window_shall_float: (c) => c === 'steam' },
        active_workspace: () => env.active_ws, cursor_status: () => [{ x: env.cur_x, y: 100 }, 0],
        workspace_id: (win) => win?.ws ?? [0, env.active_ws], focus_window: () => env.f, on_focused: (nw) => (env.f = nw),
        monitor_work_area: () => new Rectangle([0, 0, 1000, 500]), register_fn: (cb) => cb(), windows_at_pointer: () => [],
        show_border_on_focused: () => {}, size_signals_unblock: () => {}, clear_seahorse_peeks: () => (env.last_peeks = null),
        size_signals_block: () => (env.blocked_moves += 1), sync_seahorse_peeks: (_id, p) => (env.last_peeks = p),
        contains_tag: (e, t) => env.tags.has(`${e[0]}:${t}`), add_tag: (e, t) => env.tags.add(`${e[0]}:${t}`),
        delete_tag: (e, t) => env.tags.delete(`${e[0]}:${t}`) };
    env.e.forEach((ent) => (w.windows.insert(ent, env.mk(ent)), w.monitors.insert(ent, [0, 0])));
    return env; }
function verify_seahorse_strip(env) {
    const { w, sh, fake_ext, g } = env, [e1, e2, e3, e4, e5] = env.e, st = sh._strip([0, 0]),
        vis = (...es) => es.every((e) => g(e).shown),
        peek = (s0, d, tg, sc) => (env.f = g(s0), sh.focus_step(fake_ext, d, true), env.f === g(tg) && st.scroll === sc);
    for (const ent of (env.f = g(e1), [e1, e2, e3, e4])) sh.auto_tile(fake_ext, g(ent), false);
    [assert(!g(e1).shown && vis(e2, e3, e4) && env.blocked_moves > 0 && env.last_peeks?.left &&
        !env.last_peeks?.right && peek(e4, -1, e1, 0) && peek(e1, 1, e4, 1), '4th & peek jumps'),
        sh.auto_tile(fake_ext, g(e5), false), env.f = g(e5), g(e3).dying = true, sh.on_focused(fake_ext, g(e5)),
        assert(st.scroll === 1 && vis(e2, e4, e5) && env.f === g(e5) && st.active === 3, 'non-active'),
        sh.detach_window(fake_ext, e5, true), g(e3).dying = false, sh.auto_tile(fake_ext, g(e3), true),
        env.f = g(e2), sh.focus_step(fake_ext, -1), sh.detach_window(fake_ext, e1, true),
        assert(st.cols[0] === e2 && vis(e2, e4, e3) && env.f === g(e2), 'close left'),
        sh.destroy(fake_ext), sh.auto_tile(fake_ext, Object.assign(g(e3), { ws: [0, 2] }), false), sh.destroy(fake_ext),
        assert(!g(e3).shown, 'destroy ws'), g(e3).ws = [0, 0], g(e4).meta.minimized = true, w.delete_entity(e5),
        g(e1).floating_rect = new Rectangle([0, 0, 1000, 500]), g(e2).floating_rect = new Rectangle([2, 2, 996, 496]),
        Tilers.cascade_otter_windows(fake_ext, (env.f = g(e2))), assert(Tilers.is_full_work_area_rect(
            new Rectangle([2, 2, 996, 496]), new Rectangle([0, 0, 1000, 500]), 2) &&
            env.f.rect().x > g(e1).rect().x, 'otter cascade'), Tilers.snap_otter_window(fake_ext, 0)]; }
function verify_seahorse_rest(env) {
    const { w, sh, fake_ext, g } = env, [e1, e2, e3, e4] = env.e, strip = sh._strip([0, 0]);
    for (const ent of [e1, e2, e3]) sh.auto_tile(fake_ext, g(ent), false);
    [fake_ext.auto_tiler = sh, env.f = g(e2), sh.move_step(fake_ext, -1, resolve_target(fake_ext, g(e1))),
        assert(Tilers.ordered_tilable_windows(fake_ext)[0] === g(e2) && strip.cols[0] === e2 && strip.cols[1] === e1 &&
            !sh.move_step(fake_ext, -1, g(e2)) && !focus_in_strip(fake_ext, 'up') && !focus_in_strip(fake_ext, 'down') &&
            focus_in_strip(fake_ext, 'right') && env.f === g(e1) && strip.active === 1, 'S1/S2/S3/S4')];
    const [e6, e7, e8] = (focus_in_strip(fake_ext, 'left'), sh.toggle_orientation(fake_ext, g(e3)),
        [0, 1, 2].map(() => w.create_entity())), [sh2, sh3, one] = [0, 1, 2].map(() => new SeahorseTiler(w.register_storage()));
    for (const ent of [e6, e7, e8]) w.windows.insert(ent, { ...env.mk(ent), ws: [0, 5] });
    [[sh2, false], [sh3, true]].forEach(([t, ign]) => (t.auto_tile(fake_ext, g(e6), false),
        t.auto_tile(fake_ext, g(e7), false), t._strip([0, 5]).active = 0, t.auto_tile(fake_ext, g(e8), ign)));
    const [c2, c3] = [sh2, sh3].map((t) => t._strip([0, 5]).cols), env2 = make_tiler_env(new Ecs.World()),
        sc = (env.f = g(e6), one.auto_tile(fake_ext, g(e4)), one.toggle_orientation(fake_ext, g(e4)),
            env2.fake_ext.monitor_work_area = () => new Rectangle([0, 0, 1001, 500]), env2.sh._strip([0, 0]));
    for (const ent of env2.e.slice(0, 4)) env2.sh.auto_tile(env2.fake_ext, env2.g(ent), false);
    const [a1, a2] = [env2.g(env2.e[1]), env2.g(env2.e[2])], [bw, bx2, bx3] = [a1.rect().width, a1.rect().x, a2.rect().x];
    for (let i = (env2.f = env2.g(env2.e[3]), 0); i < 3; i += 1) env2.sh.focus_step(env2.fake_ext, -1);
    assert(c2[1] === e8 && c2[2] === e7 && c3[1] === e7 && c3[2] === e8 && sh2.resize_column(fake_ext, 1, g(e8)) &&
        sh2.ratios.get(sh2._entity_key(e8)) === 1.25 && !sh2.ratios.has(sh2._entity_key(e6)) &&
        sh.full_width.has(sh._entity_key(e3)) && one.full_width.has(one._entity_key(e4)) && g(e4).rect().width === 996 &&
        sc.scroll === 0 && sc.active === 0 && a1.rect().width === bw && a2.rect().width === bw &&
        a1.rect().x === bx2 + bw + 2 && a2.rect().x === bx3 + bw + 2, 'ignore_focus, resize & scroll pitch');
    const cyc = new SeahorseTiler(w.register_storage()), [ca, cb, cc] = [e1, e2, e3], step_w = (ent) => {
        const st = cyc._strip([0, 0]), ek = cyc._entity_key(ent), full = cyc.full_width.has(ek);
        const vp = ((st.active = st.cols.indexOf(ent)), full && cyc.full_width.delete(ek), cyc._sync_scroll(st),
            Tilers.strip_viewport(cyc, fake_ext, st)), vis = st.cols.slice(vp.vis0, vp.vis_end + 1);
        const fi = vis.indexOf(ent), ws = vis.map((e) => Math.max(0.1, Math.min(12, cyc._weight(e))));
        const nr = next_width_preset(full ? 1.0 : ws[fi] / ws.reduce((a, b) => a + b, 0));
        if (nr >= 0.99) cyc.full_width.add(ek);
        else normalize_column_weights(ws, fi, nr).forEach((wt, i) => cyc.ratios.set(cyc._entity_key(vis[i]), wt));
        return (cyc.arrange_strip(fake_ext, st), cyc.full_width.has(ek) ? 1.0 : g(ent).rect().width / vp.avail_w);
    };
    assert(([ca, cb, cc].forEach((e) => cyc.auto_tile(fake_ext, g(e), false)), [[ca, [0.5, 2 / 3, 1.0, 1 / 3]],
        [cb, [0.5, 2 / 3]], [cc, [1 / 3, 0.5, 2 / 3, 1.0, 1 / 3]]].every(([ent, exp]) => exp.every((r) =>
        Math.abs(step_w(ent) - r) < 0.02)) && Math.abs((cyc.resize_column(fake_ext, 1, g(ca)), cyc._weight(ca)) -
        0.65) < 1e-6 && (cyc.ratios.set(cyc._entity_key(cc), 3.0), cyc.resize_column(fake_ext, 1, g(cc))) &&
        cyc._weight(cc) === 3.25), '3-col preset cycle & resize'); }
function verify_octopus_suite(env) {
    const { w, fake_ext, g } = env, [e1, e2, e3, e4] = env.e, att = w.register_storage(),
        forest = new Forest().connect_on_attach((p, c) => att.insert(c, p)).connect_on_detach((c) => att.remove(c)),
        ord = (g(e4).meta.minimized = true, [(env.f = g(e2)), g(e1), g(e3)]),
        [tl_e, tl_fk] = forest.create_toplevel(ord[0].entity, new Rectangle([2, 2, 996, 496]), [0, 0]),
        attach_tl = (x, id, win) => forest.tile(x, forest.attach_window(x,
            forest.largest_window_on(x, id).entity, win.entity, { auto: 0 }, true)[1], tl_fk.area.clone());
    [forest.on_attach(tl_e, ord[0].entity), forest.tile(fake_ext, tl_fk, tl_fk.area), attach_tl(fake_ext, tl_e, ord[1]),
        fake_ext.auto_tiler = { forest, detach_window: (x, we) => att.take_with(we, (pf) => forest.detach(x, pf, we)),
            attach_to_workspace: (x, win, id) => attach_tl(x, forest.find_toplevel(id), win),
            update_toplevel: (x, fk) => forest.tile(x, fk, fk.area), update_stack: () => {} }];
    const [tl_ws_e, tl_ws_fk] = forest.create_toplevel(ord[2].entity, new Rectangle([0, 0, 500, 500]), [1, 3]),
        st_idx = (ord[2].stack = forest.stacks.insert({ monitor: 1, workspace: 3, destroyed: false, destroy: () => {} })),
        remap1 = (forest.on_attach(tl_ws_e, ord[2].entity), tl_ws_fk.left = Node.stacked(ord[2].entity, st_idx),
            forest.remap_toplevels(fake_ext, 2, 2, true), tl_ws_fk.workspace === 1 &&
            Ecs.entity_eq(forest.find_toplevel([1, 1]), tl_ws_e)), unplug1 = (forest.remap_toplevels(fake_ext, 1, 1, false),
            !forest.forks.get(tl_ws_e) && !forest.stacks.get(st_idx) && Ecs.entity_eq(forest.find_toplevel([0, 0]),
            tl_e) && att.get(ord[2].entity) !== null), ot = new OctopusTiler(forest, att), shown_sync = (
            fake_ext.make_stack = (_e, ws, mon) => ({ workspace: ws, monitor: mon, destroyed: false, destroy: () => {} }),
            ot.create_stack(fake_ext, ord[0]), g(e1).shown = false, ot.sync_workspace_visibility(fake_ext), g(e1).shown),
        [m_e, m_fk] = (g(e1).shown = false, ot.overview_show(fake_ext, true), assert(remap1 && unplug1 &&
            !('string_reps' in forest) && env.f.rect().x === fake_ext.gap_outer && g(e1).rect().x > fake_ext.gap_outer &&
            ord[0].stack !== null && shown_sync && g(e1).shown, 'octopus & C3'),
            forest.create_toplevel(e1, new Rectangle([0, 0, 1000, 500]), [0, 0])),
        [r_e] = forest.create_fork(Node.stacked(e2, forest.stacks.insert({ active: e2, destroy: () => {} })),
            Node.window(e3), new Rectangle([500, 0, 500, 500]), 0, 0),
        p1 = ([m_fk.right = Node.fork(r_e), forest.parents.insert(r_e, m_e), forest.on_attach(m_e, e1)],
            !promote_to_master(forest, e1)), p2 = promote_to_master(forest, e2),
        [t_e, t_fk] = forest.create_toplevel(e1, new Rectangle([0, 0, 1000, 500]), [0, 1]),
        [la, ra] = [forest.create_fork(Node.window(e1), Node.window(e2), new Rectangle([0, 0, 500, 500]), 1, 0),
            forest.create_fork(Node.window(e3), Node.window(e4), new Rectangle([500, 0, 500, 500]), 1, 0)];
    [t_fk.left = Node.fork(la[0]), t_fk.right = Node.fork(ra[0]), forest.parents.insert(la[0], t_e),
        forest.parents.insert(ra[0], t_e), assert(p1 && p2 && m_fk.left.is_window(e2) &&
            forest.forks.get(r_e).left.is_in_stack(e1) && promote_to_master(forest, e4) &&
            la[1].left.is_window(e4) && ra[1].right.is_window(e1), 'promote_to_master')]; }
function verify_regressions(env) {
    const { w, sh, fake_ext, g } = env, [e1, e2, e3, e4, e5] = env.e, att = w.register_storage(), ot = new OctopusTiler(
        new Forest().connect_on_attach((p, c) => att.insert(c, p)).connect_on_detach((c) => att.remove(c)), att), f = ot.forest,
        norm_ok = ([env.active_ws = 2, fake_ext.should_ignore_workspace = (m) => m === 1, fake_ext.workspace_id = (win) =>
            [win.meta.get_monitor(), fake_ext.should_ignore_workspace(win.meta.get_monitor()) ? 0 : win.ws[1]],
            ot.attach_to_monitor(fake_ext, Object.assign(g(e3), { ws: [1, 2] }), [1, 2], false),
            ot.attach_to_monitor(fake_ext, Object.assign(g(e1), { ws: [0, 2] }), [0, 2], false),
            fake_ext.cursor_status = () => [{ x: 10, y: 10 }, 1],
            fake_ext.windows_at_pointer = (_c, m) => (m === 1 ? [g(e3)] : [])],
            f.find_toplevel([1, 0]) !== null && !f.find_toplevel([1, 2]) && ot.largest_on_workspace(fake_ext, 1, 2) === g(e3)),
        drop_r = (ot.on_drop(fake_ext, g(e1), false), drag_overlay_rect(ot, fake_ext, g(e1), { x: 10, y: 10 }, 1, 2)),
        [top_e, top_fk] = f.create_toplevel(e1, new Rectangle([0, 0, 1000, 500]), [2, 0]),
        [ch_e] = f.create_fork(Node.window(e2), Node.window(e4), new Rectangle([0, 0, 500, 500]), 0, 2),
        orig_len = (Object.assign(top_fk, { left: Node.fork(ch_e), right: Node.window(e5) }),
            f.parents.insert(ch_e, top_e), top_fk.length_left),
        fv = (resize_fork_in_forest(f, fake_ext, ch_e, new Rectangle([0, 20, 500, 480]), Movement.GROW | Movement.UP, false),
            assert(norm_ok && drop_r !== null && Ecs.entity_eq(att.get(e1), f.find_toplevel([1, 0])) &&
                top_fk.length_left === orig_len, 'H8 unmatched & H9 norm'), resize_fork_in_forest(f, fake_ext, ch_e,
                new Rectangle([0, 0, 640, 500]), Movement.GROW | Movement.RIGHT, false), env.active_ws = 0,
            fake_ext.should_ignore_workspace = () => false, g(e2).ws = [0, 1], g(e4).meta.minimized = false,
            sh.auto_tile(fake_ext, g(e1), false), sh.sync_workspace_visibility(fake_ext), g(e2).shown),
        up = (sh.auto_tile(fake_ext, Object.assign(g(e4), { ws: [1, 0] }), false), g(e4).ws = [0, 0], sh.retile_all(fake_ext),
            sh.attached.contains(e4) && !sh.strips.has('1:0') && sh._strip([0, 0]).cols.some((e) => Ecs.entity_eq(e, e4)));
    for (const ent of [e2, e3, e5, e4]) sh.auto_tile(fake_ext, Object.assign(g(ent), { ws: [1, 0] }), false);
    [Object.assign(sh._strip([1, 0]), { active: 0, scroll: 0 }), sh.focus_step(fake_ext, 1, ((env.f = g(e1)), true), [1, 0]),
        g(e5).meta.get_wm_class = () => 'steam', env.f = g(e5), Tilers.toggle_floating_window(sh, fake_ext),
        assert(top_fk.length_left === 640 && fv && up && sh._strip([1, 0]).scroll === 1 &&
            fake_ext.contains_tag(e5, Ecs.ForceTile), 'H8/C3/M14/M12/float')]; }
function verify_perf_and_leaks(env, r5 = new Rectangle([0, 0, 500, 500])) {
    const { w, sh, fake_ext, g } = env, [e1, e2, e3, e4] = env.e, att = w.register_storage(),
        ot = new OctopusTiler(new Forest().connect_on_attach((p, c) => att.insert(c, p))
            .connect_on_detach((c) => att.remove(c)), att), f = ot.forest, orig = sh.arrange_strip.bind(sh),
        mk_st = (s = { destroyed: false }) => Object.assign(s, { destroy: () => (s.destroyed = true) });
    let arranges = ([assert(!sh.focus_step(fake_ext, 1, false, [9, 9]) && !sh.strips.has('9:9'), 'no empty strip'),
        sh.auto_tile(fake_ext, g(e1), false), sh.auto_tile(fake_ext, g(e2), false)], 0);
    const st_obj = ([sh.arrange_strip = (...a) => ((arranges += 1), orig(...a)), sh.on_focused(fake_ext, g(e1)),
        sh.on_resize(fake_ext, { entity: e3, ws: [9, 9] }), sh.reflow(fake_ext, e3), g(e1).dying = true,
        assert(arranges === 0 && !sh.strips.has('9:9') && !sh._is_alive({ actor_exists: () => true, meta: g(e1).meta }),
            'on_focused skip')], mk_st()), st_idx = (fake_ext.make_stack = () => st_obj, ot.attach_to_monitor(fake_ext,
        g(e2), [0, 0], false), ot.create_stack(fake_ext, g(e2)), g(e2).stack), st2 = (ot.detach_window(fake_ext, e2),
        mk_st()), [top_e, top_fk] = f.create_toplevel(e3, r5, [2, 0]), [ch_e] = f.create_fork(Node.stacked(e4,
        f.stacks.insert(st2)), Node.window(e1), new Rectangle([0, 0, 250, 500]), 0, 2);
    assert(([top_fk.left = Node.fork(ch_e), f.parents.insert(ch_e, top_e), f.create_toplevel(e2, r5, [2, 0])],
        st_obj.destroyed && !f.stacks.get(st_idx) && g(e2).stack === null && st2.destroyed &&
        !f.forks.get(ch_e) && !f.forks.get(top_e)), 'cleanup'); }
[verify_settings_suite(), verify_core_utils(new Ecs.World()), [verify_seahorse_strip, verify_seahorse_rest,
    verify_octopus_suite, verify_regressions, verify_perf_and_leaks].forEach((fn) => fn(make_tiler_env(new Ecs.World())))];
print('OK: the headless behavioural suite passed.');
