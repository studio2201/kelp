// SPDX-License-Identifier: GPL-3.0-or-later
// Libadwaita preferences row builders, shortcuts and about pages, border presets, and the suite accent sync.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { parse_rgba, format_rgba } from './gsettings.js';
import Gtk from 'gi://Gtk';

export const BORDER_PRESETS = Object.freeze([
    ['Gruvbox Amber', 'rgb(251,184,108)'],
    ['Kelp Emerald', 'rgb(46,194,126)'],
    ['Ocean Cyan', 'rgb(106,215,225)'],
    ['Coral Red', 'rgb(255,0,0)'],
]);

export function make_switch_row(title, subtitle, active, on_toggle) {
    const row = new Adw.ActionRow({ title, subtitle });
    const sw = new Gtk.Switch({ active: Boolean(active), valign: Gtk.Align.CENTER });
    sw.connect('notify::active', () => on_toggle(sw.active));
    row.add_suffix(sw);
    row.activatable_widget = sw;
    return [row, sw];
}

export function make_spin_row(title, subtitle, value, min, max, step, on_change) {
    const row = new Adw.ActionRow({ title, subtitle });
    const spin = Gtk.SpinButton.new_with_range(min, max, step);
    spin.set_value(value);
    spin.set_valign(Gtk.Align.CENTER);
    spin.connect('value-changed', () => on_change(spin.get_value_as_int()));
    row.add_suffix(spin);
    row.activatable_widget = spin;
    return [row, spin];
}

export function make_combo_row(title, subtitle, items, active_idx, on_change) {
    const row = new Adw.ActionRow({ title, subtitle });
    const combo = new Gtk.ComboBoxText({ valign: Gtk.Align.CENTER });
    for (const item of items) combo.append_text(item);
    combo.set_active(Math.max(0, active_idx));
    combo.connect('changed', () => on_change(combo.get_active()));
    row.add_suffix(combo);
    row.activatable_widget = combo;
    return [row, combo];
}

const SHORTCUT_GROUPS = Object.freeze([
    [
        'Tiling Mode &amp; Window Control',
        'Switch between Kelp layout engines and control tiled or floating windows',
        [
            ['Cycle Tiling Mode (Octopus → Seahorse → Otter)', 'Super + Y'],
            ['Focus Window (Left / Down / Up / Right)', 'Super + Arrows / H J K'],
            ['Move Window / Swap Column / Snap Otter Edge', 'Ctrl/Shift + Super + Arrows / H J K L'],
            ['Toggle Floating Exception on Window', 'Super + G'],
            ['Interactive Adjustment Mode (Move / Resize)', 'Super + Enter'],
            ['Toggle Maximize / Close Focused Window', 'Super + M  /  Super + Q'],
        ],
    ],
    [
        'Seahorse Strip &amp; Octopus Stack',
        'Column width cycling in Seahorse and tabbed window stacking in Octopus',
        [
            ['Toggle Split Orientation (Octopus) / Full-Width Column (Seahorse)', 'Super + O'],
            ['Toggle Tabbed Stack (Octopus) / Full-Width Column (Seahorse)', 'Super + S'],
            ['Resize Column / Split Ratio (Inside Adjustment Mode)', 'Shift + Arrows / H J K L'],
            ['Scroll Seahorse Strip or Jump to Off-Screen Column', 'Top-Bar Scroll / 8px Edge Peek'],
        ],
    ],
    [
        'Workspaces &amp; Monitors',
        'Navigate and migrate windows across workspaces and multi-monitor setups',
        [
            ['Switch Workspace (Left / Down / Up / Right)', 'Super + Alt + Arrows / H J K L'],
            ['Move Window to Workspace', 'Super + Alt + Shift + Arrows / H J K L'],
            ['Move Window to Another Monitor', 'Ctrl + Super + Shift + Arrows / H J K L'],
        ],
    ],
]);

function add_link_row(group, title, subtitle, button_label, url, fallback_url = null) {
    const row = new Adw.ActionRow({ title, subtitle });
    const btn = new Gtk.Button({
        label: button_label,
        valign: Gtk.Align.CENTER,
        css_classes: ['pill'],
    });
    btn.connect('clicked', () => {
        let ok = false;
        try {
            ok = Boolean(Gio.AppInfo.launch_default_for_uri(url, null));
        } catch (_e) {
            ok = false;
        }
        if (!ok && fallback_url) {
            try { Gio.AppInfo.launch_default_for_uri(fallback_url, null); } catch (_e2) { /* ignore */ }
        }
    });
    row.add_suffix(btn);
    row.activatable_widget = btn;
    group.add(row);
}

export function build_shortcuts_page() {
    const page = new Adw.PreferencesPage({
        title: 'Shortcuts',
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
    });

    for (const [group_title, group_desc, rows] of SHORTCUT_GROUPS) {
        const group = new Adw.PreferencesGroup({
            title: group_title,
            description: group_desc,
        });
        for (const [action_label, accel_text] of rows) {
            const row = new Adw.ActionRow({ title: action_label });
            const badge = new Gtk.Label({
                label: accel_text,
                valign: Gtk.Align.CENTER,
                css_classes: ['dim-label', 'monospace'],
            });
            row.add_suffix(badge);
            group.add(row);
        }
        page.add(group);
    }
    return page;
}

// The support links of the about page: the extension portal, the source
// repository, the sponsor page, the website, and the issue tracker.
function add_support_links(group) {
    add_link_row(
        group,
        'GNOME Extensions Page (extensions.gnome.org)',
        'Install, rate, or review Kelp on the official GNOME Extensions portal',
        'GNOME Extensions',
        'https://extensions.gnome.org/extension/11479/kelp/',
    );
    add_link_row(
        group,
        'Star Kelp on GitHub',
        'Star studio2201/kelp to help other GNOME &amp; Linux users discover Kelp',
        'Star on GitHub',
        'https://github.com/studio2201/kelp',
    );
    add_link_row(
        group,
        'Tuition, Not Coffee — Help send my daughter to college',
        "Skip the coffee — 100% of sponsorships go toward my daughter's college &amp; future fund",
        'Tuition, Not Coffee',
        'https://ubermetroid.github.io/tuition-not-coffee',
        'https://github.com/studio2201/kelp',
    );
    add_link_row(
        group,
        'Project Website &amp; Documentation',
        'Explore the interactive mode guide, architecture overview, and shortcut reference',
        'Open Website',
        'https://studio2201.github.io/kelp/',
    );
    add_link_row(
        group,
        'Report an Issue or Request a Feature',
        'Found a bug or window exception rule to add? Open an issue on GitHub',
        'Report Issue',
        'https://github.com/studio2201/kelp/issues',
    );
}

export function build_about_page(version_name = 'v2.8.4') {
    const page = new Adw.PreferencesPage({
        title: 'About & Support',
        icon_name: 'help-about-symbolic',
    });

    const header_group = new Adw.PreferencesGroup({
        title: 'Kelp — Wayland Auto-Tiling for GNOME 45–50',
        description: 'Three instant layout modes: Octopus (2D Binary Space Partition), ' +
            'Seahorse (Niri/PaperWM Scrolling Column Strip), and Otter (Manual Floating &amp; Snap).',
    });

    const ver_row = new Adw.ActionRow({
        title: 'Kelp Release Version',
        subtitle: 'Zero-subprocess, zero-telemetry Wayland tiling extension for GNOME Shell',
    });
    const clean_ver = String(version_name || '2.3.1').replace(/^v/, '');
    ver_row.add_suffix(new Gtk.Label({
        label: `v${clean_ver}`, valign: Gtk.Align.CENTER, css_classes: ['monospace'],
    }));
    header_group.add(ver_row);

    const lic_row = new Adw.ActionRow({
        title: 'Open-Source License',
        subtitle: 'Derived from System76 Pop Shell — free software forever',
    });
    lic_row.add_suffix(new Gtk.Label({
        label: 'GPL-3.0-or-later', valign: Gtk.Align.CENTER, css_classes: ['monospace'],
    }));
    header_group.add(lic_row);
    page.add(header_group);

    const support_group = new Adw.PreferencesGroup({
        title: 'Support &amp; Community',
        description: 'If Kelp improves your daily workflow, starring the repository or sponsoring ' +
            'development helps keep GNOME 45–50 support fast and rock-solid.',
    });

    add_support_links(support_group);
    page.add(support_group);
    return page;
}

export const SUITE_COLOR_TARGETS = Object.freeze([
    Object.freeze(['coral@studio2201.github.io', 'org.gnome.shell.extensions.coral', 'border-color-rgba']),
    Object.freeze(['kelp@studio2201.github.io', 'org.gnome.shell.extensions.kelp', 'hint-color-rgba']),
    Object.freeze(['reef@studio2201.github.io', 'org.gnome.shell.extensions.reef', 'border-color-rgba']),
    Object.freeze(['seabed@studio2201.github.io', 'org.gnome.shell.extensions.seabed', 'border-color-rgba']),
    Object.freeze(['shoal@studio2201.github.io', 'org.gnome.shell.extensions.shoal', 'attention-color-rgba']),
]);

export function sync_color_across_suite(css_color, ext_base_dir = null, backend = null) {
    const normalized = format_rgba(parse_rgba(css_color));
    const base_dir = ext_base_dir || GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions']);
    const default_src = Gio.SettingsSchemaSource.get_default();
    let updated = 0;
    for (let i = 0; i < SUITE_COLOR_TARGETS.length; i += 1) {
        const [uuid, schema_id, key] = SUITE_COLOR_TARGETS[i];
        const schema_dir = GLib.build_filenamev([base_dir, uuid, 'schemas']);
        const compiled = GLib.build_filenamev([schema_dir, 'gschemas.compiled']);
        if (!GLib.file_test(compiled, GLib.FileTest.IS_REGULAR)) continue;
        try {
            const src = Gio.SettingsSchemaSource.new_from_directory(schema_dir, default_src, false);
            const schema = src.lookup(schema_id, true);
            if (!schema || !schema.has_key(key)) continue;
            const gs = backend
                ? new Gio.Settings({ settings_schema: schema, backend })
                : new Gio.Settings({ settings_schema: schema });
            if (gs.is_writable(key)) {
                gs.set_string(key, normalized);
                updated += 1;
            }
        } catch (_e) { /* skip unavailable extension schema */ }
    }
    Gio.Settings.sync();
    return updated;
}
