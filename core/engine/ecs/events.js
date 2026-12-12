// SPDX-License-Identifier: GPL-3.0-or-later
// Typed ECS event tags, Result constructors, severity-filtered logging, and the GLib event scheduler.

import GLib from 'gi://GLib';

const OK = 1;
export const ERR = 2;

export function Ok(value) {
    return { kind: OK, value };
}

export function Err(value) {
    return { kind: ERR, value };
}

export const GlobalEvent = Object.freeze({
    Callback: 5,
    WindowCreate: 6,
});

export const ExtEvent = Object.freeze({
    Callback: (callback) => ({ kind: GlobalEvent.Callback, callback }),
    WindowCreate: (window) => ({ kind: GlobalEvent.WindowCreate, window }),
});

export const LOG_LEVELS = Object.freeze({
    OFF: 0,
    ERROR: 1,
    WARN: 2,
    DEBUG: 4,
});

// Mutable module-scoped severity threshold updated by `ExtensionSettings` or `KelpExtension`.
// Defaults to `ERROR` until configured by GSettings.
let current_log_level = LOG_LEVELS.ERROR;

export function set_log_level(level) {
    if (typeof level === 'number' && level >= LOG_LEVELS.OFF && level <= LOG_LEVELS.DEBUG) {
        current_log_level = level;
    }
}

export function error(text) {
    if (current_log_level >= LOG_LEVELS.ERROR) {
        console.error(`[Kelp] [ERROR] ${text}`);
    }
}

export function warn(text) {
    if (current_log_level >= LOG_LEVELS.WARN) {
        console.warn(`[Kelp] [WARN] ${text}`);
    }
}

export function debug(text) {
    if (current_log_level >= LOG_LEVELS.DEBUG) {
        console.log(`[Kelp] [DEBUG] ${text}`);
    }
}

export const MAX_EVENTS_PER_TICK = 256;

export class GLibExecutor {
    #event_loop = null;
    #events = [];
    #head = 0;
    #stopped = false;

    wake(system, event) {
        if (this.#stopped) return;
        this.#events.push([system, event]);
        if (this.#event_loop !== null) return;
        this.#event_loop = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            let processed = 0;
            while (this.#head < this.#events.length && processed < MAX_EVENTS_PER_TICK) {
                const pair = this.#events[this.#head];
                this.#events[this.#head] = null;
                this.#head += 1;
                processed += 1;
                try {
                    if (pair && pair[1]) pair[0].run(pair[1]);
                } catch (e) {
                    error(`GLibExecutor task failed: ${e}`);
                }
            }
            if (this.#head >= this.#events.length) {
                this.#events.length = 0;
                this.#head = 0;
            } else if (this.#head >= MAX_EVENTS_PER_TICK) {
                this.#events.splice(0, this.#head);
                this.#head = 0;
            }
            if (this.#event_loop !== null && this.#head < this.#events.length) return GLib.SOURCE_CONTINUE;
            this.#event_loop = null;
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this.#event_loop, '[kelp] wakeup-executor');
    }

    send(event, run_fn) {
        this.wake({ run: run_fn }, event);
    }

    stop() {
        this.#stopped = true;
        this.#events.length = 0;
        this.#head = 0;
        if (this.#event_loop !== null) {
            const id = this.#event_loop;
            this.#event_loop = null;
            GLib.source_remove(id);
        }
    }
}
