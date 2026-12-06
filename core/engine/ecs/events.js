// SPDX-License-Identifier: GPL-3.0-or-later
// Typed ECS event tags, Result constructors, severity-filtered logging, and the GLib event scheduler.

import GLib from 'gi://GLib';

export const OK = 1;
export const ERR = 2;
const MAX_ERROR_CHAIN_DEPTH = 32;

export function Ok(value) {
    return { kind: OK, value };
}

export function Err(value) {
    return { kind: ERR, value };
}

export class Error {
    constructor(reason) {
        this.cause = null;
        this.reason = reason;
    }

    context(why) {
        const error = new Error(why);
        error.cause = this;
        return error;
    }

    *chain() {
        let current = this;
        let depth = 0;
        while (current !== null && depth < MAX_ERROR_CHAIN_DEPTH) {
            yield current;
            current = current.cause;
            depth += 1;
        }
    }

    format() {
        const causes = this.chain();
        let buffer = causes.next().value.reason;
        for (const error of causes) {
            buffer += `\n    caused by: ${error.reason}`;
        }
        return `${buffer}\n`;
    }
}

export const GlobalEvent = Object.freeze({
    GtkShellChanged: 0,
    GtkThemeChanged: 1,
    MonitorsChanged: 2,
    OverviewShown: 3,
    OverviewHidden: 4,
    Callback: 5,
    WindowCreate: 6,
});

export const WindowEvent = Object.freeze({
    Size: 0,
    Workspace: 1,
    Minimize: 2,
    Maximize: 3,
    Fullscreen: 4,
});

export const ExtEvent = Object.freeze({
    Callback: (callback, name) => ({ tag: 1, kind: GlobalEvent.Callback, callback, name }),
    WindowCreate: (window) => ({ tag: 3, kind: GlobalEvent.WindowCreate, window }),
    Global: (event) => ({ tag: 4, kind: event, event }),
});

export function global(event) {
    return ExtEvent.Global(event);
}

export function window_event(window, event) {
    return { tag: 2, window, kind: { tag: 2, event } };
}

export const LOG_LEVELS = Object.freeze({
    OFF: 0,
    ERROR: 1,
    WARN: 2,
    INFO: 3,
    DEBUG: 4,
});

// Mutable module-scoped severity threshold updated by `ExtensionSettings` or `KelpExtension`.
// Defaults to `ERROR` until configured by GSettings.
let current_log_level = LOG_LEVELS.ERROR;

/**
 * Sets the active runtime log severity threshold (`LOG_LEVELS.OFF` .. `LOG_LEVELS.DEBUG`).
 */
export function set_log_level(level) {
    if (typeof level === 'number' && level >= LOG_LEVELS.OFF && level <= LOG_LEVELS.DEBUG) {
        current_log_level = level;
    }
}

/**
 * Returns the active runtime log severity threshold.
 */
export function get_log_level() {
    return current_log_level;
}

export function error(text) {
    console.error(`[Kelp] [ERROR] ${text}`);
}

export function warn(text) {
    if (current_log_level >= LOG_LEVELS.WARN) {
        console.warn(`[Kelp] [WARN] ${text}`);
    }
}

export function info(text) {
    if (current_log_level >= LOG_LEVELS.INFO) {
        console.log(`[Kelp] [INFO] ${text}`);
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
    #stopped = false;

    wake(system, event) {
        if (this.#stopped) return;
        this.#events.push([system, event]);
        if (this.#event_loop !== null)
            return;
        this.#event_loop = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            let processed = 0;
            while (this.#events.length > 0 && processed < MAX_EVENTS_PER_TICK) {
                const pair = this.#events.shift();
                processed += 1;
                try {
                    if (pair && pair[1])
                        pair[0].run(pair[1]);
                } catch (e) {
                    error(`GLibExecutor task failed: ${e}`);
                }
            }
            if (this.#event_loop !== null && this.#events.length > 0)
                return GLib.SOURCE_CONTINUE;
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
        this.#events.splice(0);
        if (this.#event_loop !== null) {
            const id = this.#event_loop;
            this.#event_loop = null;
            GLib.source_remove(id);
        }
    }
}

export { GLibExecutor as WakeupExecutor };
