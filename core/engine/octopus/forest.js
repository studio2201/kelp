// SPDX-License-Identifier: GPL-3.0-or-later
// Multi-monitor and multi-workspace BSP forest (Forest) owning fork, parent, and stack storages.

import { Arena } from '../ecs/world.js';
import * as Ecs from '../ecs/world.js';
import * as Rect from '../geom/rectangle.js';
import { Movement } from '../geom/focus.js';
import * as log from '../../engine/ecs/events.js';
import * as Node from './node.js';
import * as Fork from './fork.js';
import { detach_from_forest, reassign_to_parent, resize_sibling } from './forest_resize.js';

const MAX_TREE_NODES = 512;

export class Forest extends Ecs.World {
    constructor() {
        super();
        Object.assign(this, {
            toplevel: new Map(), requested: new Map(), stack_updates: [],
            forks: this.register_storage(), parents: this.register_storage(), stacks: new Arena(),
            on_attach: () => {}, on_detach: () => {},
        });
    }

    measure(ext, fork, area) { fork.measure(this, ext, area, this.on_record()); }
    connect_on_attach(callback) {
        this.on_attach = callback;
        return this;
    }
    connect_on_detach(callback) {
        this.on_detach = callback;
        return this;
    }
    on_record() { return (e, p, a) => this.record(e, p, a); }
    record(entity, parent, rect) { this.requested.set(entity, { parent, rect }); }
    detach(ext, fork_entity, window) { return detach_from_forest(this, ext, fork_entity, window); }
    reassign_to_parent(child, reassign) { reassign_to_parent(this, child, reassign); }

    tile(ext, fork, area, ignore_reset = true) {
        this.measure(ext, fork, area);
        this.arrange(ext, fork.workspace, ignore_reset);
    }

    arrange(ext, _workspace, _ignore_reset = false) {
        for (const [entity, r] of this.requested) {
            const window = ext.windows.get(entity);
            if (!window) continue;
            window.planned_rect = r.rect;
            const is_tiler = ext.tiler.window && Ecs.entity_eq(ext.tiler.window, entity);
            move_window(ext, window, r.rect, () => {
                if (is_tiler) ext.set_overlay(window.rect());
            });
        }
        this.requested.clear();
        for (const [stack] of this.stack_updates.splice(0)) ext.auto_tiler?.update_stack(ext, stack);
    }

    attach_stack(ext, stack, fork, new_entity, stack_from_left) {
        const container = this.stacks.get(stack.idx), window = ext.windows.get(new_entity);
        if (!container || !window) {
            log.warn('attempted to attach window to stack that does not exist');
            return null;
        }
        window.stack = stack.idx;
        if (stack_from_left) stack.entities.push(new_entity);
        else stack.entities.unshift(new_entity);
        this.on_attach(fork.entity, new_entity);
        ext.auto_tiler?.update_stack(ext, stack);
        if (window.meta.has_focus()) container.activate(new_entity);
        return [fork.entity, fork];
    }

    attach_window(ext, onto_entity, new_entity, place_by, stack_from_left) {
        const right_node = Node.Node.window(new_entity);
        for (const [entity, fork] of this.forks.iter()) {
            for (const side of ['left', 'right']) {
                const branch = fork[side];
                if (!branch) continue;
                if (branch.is_window(onto_entity)) {
                    if (fork.right) {
                        const area = side === 'left' ? fork.area_of_left(ext) : fork.area_of_right(ext);
                        const [fe, nfk] = this.create_fork(branch, right_node, area, fork.workspace, fork.monitor);
                        fork[side] = Node.Node.fork(fe);
                        this.parents.insert(fe, entity);
                        Fork.place_new_fork(place_by, nfk);
                        return this._attach(onto_entity, new_entity, this.on_attach, entity, fork, [fe, nfk]);
                    }
                    fork.right = right_node;
                    fork.set_ratio(fork.length() / 2);
                    if ('src' in place_by) Fork.place_new_fork(place_by, fork);
                    return this._attach(onto_entity, new_entity, this.on_attach, entity, fork, null);
                }
                if (branch.is_in_stack(onto_entity)) {
                    return this.attach_stack(ext, branch.inner, fork, new_entity, stack_from_left);
                }
            }
        }
        return null;
    }

    create_fork(left, right, area, workspace, monitor) {
        const entity = this.create_entity();
        const orient = area.width > area.height ? Rect.Orientation.HORIZONTAL : Rect.Orientation.VERTICAL;
        const fork = new Fork.Fork(entity, left, right, area, workspace, monitor, orient);
        this.forks.insert(entity, fork);
        return [entity, fork];
    }

    create_toplevel(window, area, id) {
        const key = `${id[0]}:${id[1]}`, prev = this.find_toplevel(id);
        if (prev) this.delete_entity(prev);
        const [entity, fork] = this.create_fork(Node.Node.window(window), null, area, id[1], id[0]);
        fork.set_toplevel(this, entity, key, id);
        return [entity, fork];
    }

    delete_entity(entity) {
        const fork = this.forks.remove(entity);
        if (fork && fork.is_toplevel) {
            const key = fork.toplevel_key ?? `${fork.monitor}:${fork.workspace}`, cur = this.toplevel.get(key);
            if (cur && Ecs.entity_eq(cur[0], entity)) this.toplevel.delete(key);
        }
        super.delete_entity(entity);
    }

    find_toplevel([src_mon, src_work]) {
        const entry = this.toplevel.get(`${src_mon}:${src_work}`);
        return entry && this.forks.get(entry[0]) ? entry[0] : null;
    }

    _merge_toplevel(ext, fork_id, dst_fork, next_mon, ws, smart_gaps) {
        const wins = [];
        for (const n of this.iter(fork_id)) {
            if (n.inner.kind === Node.NodeKind.WINDOW) wins.push(n.inner.entity);
            else if (n.inner.kind === Node.NodeKind.STACK) wins.push(...n.inner.entities);
        }
        for (const we of wins) ext.auto_tiler.detach_window(ext, we);
        if (this.forks.get(fork_id)) this.delete_entity(fork_id);
        for (const we of wins) {
            const w = ext.windows.get(we);
            if (!w) continue;
            ext.monitors.insert(we, [next_mon, ws]);
            if (w.is_tilable(ext)) ext.auto_tiler.attach_to_workspace(ext, w, [next_mon, ws]);
            else w.floating_rect = w.rect();
        }
        ext.auto_tiler.update_toplevel(ext, dst_fork, next_mon, smart_gaps);
    }

    remap_toplevels(ext, n_monitors, n_ws, workareas_only = false) {
        const smart_gaps = ext.settings.smart_gaps();
        for (const [old_key, [fork_id]] of Array.from(this.toplevel.entries())) {
            const fork = this.forks.get(fork_id);
            if (!fork) {
                this.toplevel.delete(old_key);
                continue;
            }
            const mon = fork.monitor < n_monitors ? fork.monitor : 0;
            const ws = fork.workspace >= n_ws ? n_ws - 1 : fork.workspace;
            const next_mon = workareas_only ? fork.monitor : mon, new_key = `${next_mon}:${ws}`;
            if (new_key !== old_key) {
                this.toplevel.delete(old_key);
                const existing = this.toplevel.get(new_key), dst_fork = existing ? this.forks.get(existing[0]) : null;
                if (dst_fork && !Ecs.entity_eq(existing[0], fork_id)) {
                    this._merge_toplevel(ext, fork_id, dst_fork, next_mon, ws, smart_gaps);
                    continue;
                }
                Object.assign(fork, { monitor: next_mon, workspace: ws });
                fork.set_toplevel(this, fork_id, new_key, [next_mon, ws]);
                for (const n of this.iter(fork_id)) {
                    const cf = n.inner.kind === Node.NodeKind.FORK ? this.forks.get(n.inner.entity) : null;
                    const st = n.inner.kind === Node.NodeKind.STACK ? this.stacks.get(n.inner.idx) : null;
                    for (const obj of [cf, st]) {
                        if (obj) Object.assign(obj, { monitor: next_mon, workspace: ws });
                    }
                    if (n.inner.kind === Node.NodeKind.STACK) {
                        for (const we of n.inner.entities) ext.monitors.insert(we, [next_mon, ws]);
                    } else if (n.inner.kind === Node.NodeKind.WINDOW) ext.monitors.insert(n.inner.entity, [next_mon, ws]);
                }
            }
            ext.auto_tiler.update_toplevel(ext, fork, next_mon, smart_gaps);
        }
    }

    *iter(entity, kind = null) {
        let fork = this.forks.get(entity), visited = 0;
        const forks = [];
        while (fork && visited < MAX_TREE_NODES) {
            visited += 1;
            const lf = fork.left.inner.kind === Node.NodeKind.FORK ? this.forks.get(fork.left.inner.entity) : null;
            if (lf) forks.push(lf);
            if (kind === null || fork.left.inner.kind === kind) yield fork.left;
            if (fork.right) {
                const rf = fork.right.inner.kind === Node.NodeKind.FORK ? this.forks.get(fork.right.inner.entity) : null;
                if (rf) forks.push(rf);
                if (kind === null || fork.right.inner.kind === kind) yield fork.right;
            }
            fork = forks.pop();
        }
    }

    largest_window_on(ext, entity) {
        let largest_window = null, largest_size = 0;
        const compare = (e) => {
            const win = ext.windows.get(e);
            if (!win || !win.is_tilable(ext)) return;
            const r = this.requested.get(e)?.rect ?? win.planned_rect ?? win.rect(), size = r.width * r.height;
            if (size >= largest_size) {
                largest_size = size;
                largest_window = win;
            }
        };
        for (const node of this.iter(entity)) {
            if (node.inner.kind === Node.NodeKind.WINDOW) compare(node.inner.entity);
            else if (node.inner.kind === Node.NodeKind.STACK) for (const e of node.inner.entities) compare(e);
        }
        return largest_window;
    }

    resize(ext, fork_e, fork_c, win_e, movement, crect) {
        const is_left = fork_c.left.is_window(win_e) || fork_c.left.is_in_stack(win_e);
        resize_sibling(this, ext, fork_e, fork_c, is_left, movement, crect, (movement & Movement.SHRINK) !== 0);
    }

    _attach(onto_entity, new_entity, assoc, entity, fork, result) {
        if (result) for (const target of [onto_entity, new_entity]) assoc(result[0], target);
        else assoc(entity, new_entity);
        return [entity, fork];
    }
}

function move_window(ext, window, rect, on_complete) {
    if (!window?.actor_exists?.() || !window.meta?.get_compositor_private?.()) {
        if (window) window.planned_rect = null;
        return;
    }
    ext.size_signals_block(window);
    window.move(ext, rect, () => {
        window.planned_rect = null;
        on_complete();
    });
}
