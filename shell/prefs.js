// SPDX-License-Identifier: GPL-3.0-or-later
// Multi-tab GTK4 / Libadwaita preferences UI for Kelp tiling modes, borders, and shortcuts.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { FocusPosition } from '../core/engine/geom/focus.js';
import { format_rgba, parse_rgba, sync_color_across_suite } from './ui/settings/color.js';
import { ExtensionSettings } from './ui/settings/gsettings.js';
import { LOG_LEVELS } from '../core/engine/ecs/events.js';
import {
    BORDER_PRESETS, add_smart_border_row, build_about_page, build_shortcuts_page,
    make_combo_row, make_geometry_sync_row, make_spin_row, make_switch_row,
} from './ui/settings/prefs_pages.js';

function bind_sync(ext_settings, keys, sync_fn, signals) {
    for (const k of keys) signals.push([ext_settings, ext_settings.connect(`changed::${k}`, sync_fn)]);
}

function add_rows(group, builder, defs) {
    const out = {};
    for (const [key, ...args] of defs) {
        const [row, widget] = builder(...args);
        group.add(row);
        out[key] = widget;
    }
    return out;
}

function build_mode_group(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Default Tiling Mode &amp; Behavior',
        description: 'Select your default layout mode and tiling behavior',
    });
    const mode_labels = ['Octopus (2D BSP)', 'Seahorse (Scrolling Columns)', 'Otter (Floating & Snap)'];
    const mode_ids = ['octopus', 'seahorse', 'otter'];
    const [mode_row, mode_combo] = make_combo_row(
        'Default Tiling Mode', 'Left-click the top-bar icon or press Super+Y to cycle modes anytime',
        mode_labels, Math.max(0, mode_ids.indexOf(settings.tiling_mode())),
        (idx) => { if (idx >= 0 && idx < mode_ids.length) settings.set_tiling_mode(mode_ids[idx]); },
    );
    group.add(mode_row);
    const sws = add_rows(group, make_switch_row, [
        ['tile_sw', 'Tile Windows by Default', 'Automatically tile newly launched normal windows',
            settings.tile_by_default(), (v) => settings.set_tile_by_default(v)],
        ['sc_sw', 'Enable Keyboard Shortcuts', 'Master toggle for all Kelp shortcuts',
            settings.enable_shortcuts(), (v) => settings.set_enable_shortcuts(v)],
        ['sg_sw', 'Smart Gaps', 'Hide outer workspace gaps when only 1 window is visible',
            settings.smart_gaps(), (v) => settings.set_smart_gaps(v)],
        ['sn_sw', 'Snap to Grid', 'Snap floating windows to grid in adjustment mode',
            settings.snap_to_grid(), (v) => settings.set_snap_to_grid(v)],
        ['st_sw', 'Mouse-Driven Stacking', 'Allow dropping a window onto a stack header with the mouse',
            settings.stacking_with_mouse(), (v) => settings.set_stacking_with_mouse(v)],
        ['sk_sw', 'Include Minimize-to-Tray Windows', 'Tile windows that set the skip-taskbar hint',
            settings.show_skip_taskbar(), (v) => settings.set_show_skip_taskbar(v)],
    ]);
    const [mw_row, mw_spin] = make_spin_row('Max Window Columns / Width (px)',
        'Maximum width of tiled windows (0 = unlimited)',
        settings.max_window_width(), 0, 7680, 64, (v) => settings.set_max_window_width(v));
    group.add(mw_row);
    return { group, mode_ids, mode_combo, ...sws, mw_spin };
}

function build_focus_group(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Pointer &amp; Focus Navigation',
        description: 'Configure mouse focus tracking and cursor warping on keyboard navigation',
    });
    const sws = add_rows(group, make_switch_row, [
        ['ffm_sw', 'Focus Follows Mouse', 'Focus windows automatically when the pointer enters them',
            settings.focus_follows_mouse(), (v) => settings.set_focus_follows_mouse(v)],
        ['mcf_sw', 'Pointer Follows Active Window', 'Warp cursor into the newly focused window on keyboard navigation',
            settings.mouse_cursor_follow(), (v) => settings.set_mouse_cursor_follow(v)],
    ]);
    const focus_positions = [FocusPosition.TopLeft, FocusPosition.TopRight,
        FocusPosition.BottomLeft, FocusPosition.BottomRight, FocusPosition.Center];
    const log_entries = Object.entries(LOG_LEVELS);
    const combos = add_rows(group, make_combo_row, [
        ['fl_combo', 'Focus Cursor Position', 'Target anchor when warping pointer to the active window',
            focus_positions, settings.mouse_cursor_focus_location(),
            (idx) => { if (idx >= 0) settings.set_mouse_cursor_focus_location(idx); }],
        ['ll_combo', 'Diagnostic Log Level', 'Verbosity for journalctl / GNOME Shell logs',
            log_entries.map(([k]) => k),
            Math.max(0, log_entries.findIndex(([, v]) => v === settings.log_level())),
            (idx) => { if (idx >= 0) settings.set_log_level(log_entries[idx][1]); }],
    ]);
    const reset_row = new Adw.ActionRow({
        title: 'Reset to Kelp Defaults (border=2, space=6)',
        subtitle: 'Restore v2.2.0 default tiling mode, 2px Coral Red border, 6px gaps, and behavior settings',
    });
    const reset_btn = new Gtk.Button({
        label: 'Reset Defaults', valign: Gtk.Align.CENTER, css_classes: ['destructive-action', 'pill'],
    });
    reset_btn.connect('clicked', () => settings.reset_defaults());
    reset_row.add_suffix(reset_btn);
    reset_row.activatable_widget = reset_btn;
    group.add(reset_row);
    return { group, ...sws, ...combos };
}

function build_tiling_page(ext_settings, settings, signals) {
    const page = new Adw.PreferencesPage({ title: 'Tiling & Modes', icon_name: 'view-grid-symbolic' });
    const mode = build_mode_group(settings), focus = build_focus_group(settings);
    page.add(mode.group);
    page.add(focus.group);
    const sync_tiling = () => {
        for (const [sw, get] of [
            [mode.tile_sw, () => settings.tile_by_default()], [mode.sc_sw, () => settings.enable_shortcuts()],
            [mode.sg_sw, () => settings.smart_gaps()], [mode.sn_sw, () => settings.snap_to_grid()],
            [mode.st_sw, () => settings.stacking_with_mouse()], [mode.sk_sw, () => settings.show_skip_taskbar()],
            [focus.ffm_sw, () => settings.focus_follows_mouse()], [focus.mcf_sw, () => settings.mouse_cursor_follow()],
        ]) if (sw.active !== get()) sw.active = get();
        const log_vals = Object.values(LOG_LEVELS);
        for (const [cb, get] of [
            [mode.mode_combo, () => Math.max(0, mode.mode_ids.indexOf(settings.tiling_mode()))],
            [focus.fl_combo, () => settings.mouse_cursor_focus_location()],
            [focus.ll_combo, () => Math.max(0, log_vals.indexOf(settings.log_level()))],
        ]) if (cb.selected !== get()) cb.selected = get();
        const mw = settings.max_window_width();
        if (mode.mw_spin.get_value_as_int() !== mw) mode.mw_spin.set_value(mw);
    };
    bind_sync(ext_settings, ['tiling-mode', 'tile-by-default', 'enable-shortcuts', 'smart-gaps',
        'snap-to-grid', 'stacking-with-mouse', 'show-skip-taskbar', 'max-window-width',
        'mouse-cursor-follow', 'mouse-cursor-focus-location', 'log-level'], sync_tiling, signals);
    if (settings.wm) signals.push([settings.wm, settings.wm.connect('changed::focus-mode', sync_tiling)]);
    return page;
}

// The index of the border preset that renders to the given CSS colour, or -1.
function match_preset(color) {
    return BORDER_PRESETS.findIndex(([, c]) => format_rgba(parse_rgba(c)) === color);
}

function build_color_rows(group, settings) {
    const color_row = new Adw.ActionRow({
        title: 'Active Border Color', subtitle: 'Pick a custom RGBA color or select a color preset below',
    });
    const rgba = new Gdk.RGBA();
    if (!rgba.parse(settings.hint_color_rgba())) rgba.parse('rgb(255,0,0)');
    const color_btn = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({ with_alpha: true }), rgba, valign: Gtk.Align.CENTER,
    });
    color_row.add_suffix(color_btn);
    color_row.activatable_widget = color_btn;
    group.add(color_row);
    const sync_row = new Adw.ActionRow({ title: 'Sync Color Across Suite',
        subtitle: 'Apply this accent color to all installed Studio 2201 extensions (Coral, Kelp, Reef, Seabed, Shoal)' });
    const sync_btn = new Gtk.Button({ label: 'Sync Suite Color', valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    color_btn.connect('notify::rgba', () => {
        const picked = color_btn.get_rgba();
        if (picked) settings.set_hint_color_rgba(picked.to_string());
        sync_btn.set_label('Sync Suite Color');
    });
    const preset_labels = [...BORDER_PRESETS.map(([label]) => label), 'Custom Color'];
    const init_idx = match_preset(settings.hint_color_rgba());
    const [preset_row, preset_combo] = make_combo_row(
        'Quick Color Presets', 'One-click color presets for your active window border',
        preset_labels, init_idx >= 0 ? init_idx : BORDER_PRESETS.length, (idx) => {
            if (idx < 0 || idx >= BORDER_PRESETS.length) return;
            const css_color = BORDER_PRESETS[idx][1], next_rgba = new Gdk.RGBA();
            settings.set_hint_color_rgba(css_color);
            if (next_rgba.parse(css_color)) color_btn.set_rgba(next_rgba);
            sync_btn.set_label('Sync Suite Color');
        });
    group.add(preset_row);
    sync_btn.connect('clicked', () => sync_btn.set_label(`Synced (${sync_color_across_suite(settings.hint_color_rgba())})`));
    sync_row.add_suffix(sync_btn);
    sync_row.activatable_widget = sync_btn;
    group.add(sync_row);
    const [geo_row, geo_btn] = make_geometry_sync_row(settings);
    group.add(geo_row);
    return { color_btn, preset_combo, geo_btn };
}

function build_border_group(settings) {
    const group = new Adw.PreferencesGroup({ title: 'Active Window Border &amp; Color Presets',
        description: 'Customize the focus border ring and 1-click color presets' });
    const [hint_row, hint_sw] = make_switch_row('Show Active Window Border',
        'Draw a high-contrast border around the focused window', settings.active_hint(), (v) => settings.set_active_hint(v));
    group.add(hint_row);
    const smart_sw = add_smart_border_row(group, settings);
    const { color_btn, preset_combo, geo_btn } = build_color_rows(group, settings);
    const spins = add_rows(group, make_spin_row, [
        ['size_spin', 'Border Width (px)', 'Thickness of the active focus border (1–16 px)',
            settings.active_hint_size(), 1, 16, 1, (v) => (settings.set_active_hint_size(v),
                geo_btn.set_label('Sync Border Geometry'))],
        ['rad_spin', 'Border Corner Radius (px)', 'Corner rounding of the active border (0–32 px)',
            settings.active_hint_border_radius(), 0, 32, 1, (v) => (settings.set_active_hint_border_radius(v),
                geo_btn.set_label('Sync Border Geometry'))],
    ]);
    return { group, hint_sw, smart_sw, ...spins, color_btn, preset_combo };
}

function build_appearance_page(ext_settings, settings, signals) {
    const page = new Adw.PreferencesPage({ title: 'Appearance & Borders', icon_name: 'applications-graphics-symbolic' });
    const border = build_border_group(settings), gap_group = new Adw.PreferencesGroup({
        title: 'Workspace Gaps', description: 'Configure inner and outer tiling gaps on each workspace' });
    const gaps = add_rows(gap_group, make_spin_row, [
        ['in_spin', 'Inner Gap (px)', 'Gap between adjacent tiled windows (0–64 px)',
            settings.gap_inner(), 0, 64, 2, (v) => settings.set_gap_inner(v)],
        ['out_spin', 'Outer Gap (px)', 'Gap around the monitor work-area edges (0–64 px)',
            settings.gap_outer(), 0, 64, 2, (v) => settings.set_gap_outer(v)],
    ]);
    page.add(border.group);
    page.add(gap_group);
    const sync_ui = () => {
        if (border.hint_sw.active !== settings.active_hint()) border.hint_sw.active = settings.active_hint();
        if (border.smart_sw.active !== settings.smart_border()) border.smart_sw.active = settings.smart_border();
        for (const [sp, get] of [[border.size_spin, () => settings.active_hint_size()],
            [border.rad_spin, () => settings.active_hint_border_radius()],
            [gaps.in_spin, () => settings.gap_inner()], [gaps.out_spin, () => settings.gap_outer()]]) {
            if (sp.get_value_as_int() !== get()) sp.set_value(get());
        }
        const next_color = settings.hint_color_rgba(), next_rgba = new Gdk.RGBA();
        if (next_rgba.parse(next_color) && !border.color_btn.get_rgba().equal(next_rgba)) border.color_btn.set_rgba(next_rgba);
        const next_idx = match_preset(next_color), target_idx = next_idx >= 0 ? next_idx : BORDER_PRESETS.length;
        if (border.preset_combo.selected !== target_idx) border.preset_combo.selected = target_idx;
    };
    bind_sync(ext_settings, ['active-hint', 'smart-border', 'active-hint-size', 'active-hint-border-radius',
        'gap-inner', 'gap-outer', 'hint-color-rgba'], sync_ui, signals);
    return page;
}

export default class KelpPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const ext_settings = this.getSettings(), settings = new ExtensionSettings(ext_settings), signals = [];
        window.set_default_size(760, 680);
        for (const page of [build_tiling_page(ext_settings, settings, signals),
            build_appearance_page(ext_settings, settings, signals),
            build_shortcuts_page(), build_about_page(this.metadata?.['version-name'])]) window.add(page);
        const cleanup = () => {
            for (const [obj, sig] of signals) obj.disconnect(sig);
            signals.length = 0;
            settings.destroy();
        };
        window.connect('close-request', () => {
            cleanup();
            return false;
        });
        window.connect('destroy', cleanup);
    }
}
