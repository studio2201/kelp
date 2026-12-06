// SPDX-License-Identifier: GPL-3.0-or-later
// Generational ECS world with its O(1) slot arena (Storage, World, Arena) and entity state tags.



export const Tiled = 0;
export const Floating = 1;
export const Blocked = 2;
export const ForceTile = 3;

export function entity_eq(a, b) {
    return Boolean(a && b && a[0] === b[0] && a[1] === b[1]);
}

export function entity_new(pos, gen) {
    return [pos, gen];
}

function swap_remove(array, index) {
    array[index] = array[array.length - 1];
    return array.pop();
}

export class Storage {
    constructor() {
        this.store = [];
    }

    *_iter() {
        let idx = 0;
        for (const slot of this.store) {
            if (slot)
                yield [idx, slot];
            idx += 1;
        }
    }

    *iter() {
        for (const [idx, [gen, value]] of this._iter()) {
            yield [entity_new(idx, gen), value];
        }
    }

    *find(func) {
        for (const [idx, [gen, value]] of this._iter()) {
            if (func(value))
                yield entity_new(idx, gen);
        }
    }

    *values() {
        for (const [, [, value]] of this._iter()) {
            yield value;
        }
    }

    contains(entity) {
        return this.get(entity) !== null;
    }

    get(entity) {
        if (!entity)
            return null;
        const [id, gen] = entity;
        const val = this.store[id];
        return val && val[0] === gen ? val[1] : null;
    }

    get_or(entity, init) {
        let value = this.get(entity);
        if (value === null) {
            value = init();
            this.insert(entity, value);
        }
        return value;
    }

    insert(entity, component) {
        const [id, gen] = entity;
        while (this.store.length < id) {
            this.store.push(null);
        }
        this.store[id] = [gen, component];
    }

    remove(entity) {
        const comp = this.get(entity);
        if (comp !== null) {
            this.store[entity[0]] = null;
        }
        return comp;
    }

    clear() {
        this.store.splice(0);
    }

    take_with(entity, func) {
        const component = this.remove(entity);
        return component !== null ? func(component) : null;
    }

    with(entity, func) {
        const component = this.get(entity);
        return component !== null ? func(component) : null;
    }
}

export class World {
    constructor() {
        this.entities_ = [];
        this.storages = [];
        this.tags_ = [];
        this.free_slots = [];
    }

    get capacity() {
        return this.entities_.length;
    }

    get free() {
        return this.free_slots.length;
    }

    get length() {
        return this.capacity - this.free;
    }

    tags(entity) {
        return this.tags_[entity[0]];
    }

    create_entity() {
        const slot = this.free_slots.pop();
        if (slot !== undefined) {
            const prev = this.entities_[slot];
            const entity = entity_new(slot, prev[1] + 1);
            this.entities_[slot] = entity;
            return entity;
        }
        const entity = entity_new(this.capacity, 0);
        this.entities_.push(entity);
        this.tags_.push(new Set());
        return entity;
    }

    delete_entity(entity) {
        if (!entity || !entity_eq(this.entities_[entity[0]], entity) || this.free_slots.includes(entity[0])) return;
        this.tags(entity)?.clear();
        for (const storage of this.storages) {
            storage.remove(entity);
        }
        this.free_slots.push(entity[0]);
    }

    add_tag(entity, tag) {
        this.tags(entity)?.add(tag);
    }

    contains_tag(entity, tag) {
        return Boolean(this.tags(entity)?.has(tag));
    }

    delete_tag(entity, tag) {
        this.tags(entity)?.delete(tag);
    }

    register_storage() {
        const storage = new Storage();
        this.storages.push(storage);
        return storage;
    }

    unregister_storage(storage) {
        const matched = this.storages.indexOf(storage);
        if (matched !== -1) {
            swap_remove(this.storages, matched);
        }
    }
}

export class Arena {
    constructor() {
        this.slots = [];
        this.unused = [];
    }

    truncate(n) {
        this.slots.length = n;
        this.unused = this.unused.filter((s) => s < n);
    }

    get(n) {
        return this.slots[n] ?? null;
    }

    insert(v) {
        const slot = this.unused.pop();
        if (slot !== undefined) {
            this.slots[slot] = v;
            return slot;
        }
        const n = this.slots.length;
        this.slots.push(v);
        return n;
    }

    remove(n) {
        if (this.slots[n] === null || this.slots[n] === undefined)
            return null;
        const v = this.slots[n];
        this.slots[n] = null;
        this.unused.push(n);
        return v;
    }

    *values() {
        for (const v of this.slots) {
            if (v !== null && v !== undefined)
                yield v;
        }
    }
}
