// SPDX-License-Identifier: GPL-3.0-or-later
// Libadwaita preferences row builders, shortcuts and about pages, and border presets.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import { sync_geometry_across_suite } from './color.js';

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
    const row = new Adw.ComboRow({
        title, subtitle, model: Gtk.StringList.new(items),
        selected: Math.max(0, active_idx),
    });
    row.connect('notify::selected', () => on_change(row.selected));
    return [row, row];
}

export function add_smart_border_row(group, settings) {
    const [row, sw] = make_switch_row(
        'Smart Focus Border',
        'Hide the active focus border when only one visible tiled window is on the monitor',
        settings.smart_border(),
        (v) => settings.set_smart_border(v),
    );
    group.add(row);
    return sw;
}

export function make_geometry_sync_row(settings) {
    const row = new Adw.ActionRow({
        title: 'Sync Border Geometry',
        subtitle: 'Apply border width and corner radius across Studio 2201 extensions (Coral, Kelp, Reef, Seabed)',
    });
    const btn = new Gtk.Button({ label: 'Sync Border Geometry', valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    btn.connect('clicked', () => btn.set_label(
        `Synced (${sync_geometry_across_suite(settings.active_hint_size(), settings.active_hint_border_radius())})`,
    ));
    row.add_suffix(btn);
    row.activatable_widget = btn;
    return [row, btn];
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
            ['Cycle Seahorse Column Width (33% → 50% → 67% → 100%)', 'Super + R'],
            ['Promote Window to Master / First Column', 'Super + Shift + Enter'],
            ['Resize Column / Split Ratio (Inside Adjustment Mode)', 'Shift + Arrows / H J K L'],
            ['Scroll Seahorse Strip or Jump to Off-Screen Column', 'Top-Bar Scroll / 8px Edge Peek'],
        ],
    ],
    [
        'Workspaces &amp; Monitors',
        'Navigate and migrate windows across workspaces and multi-monitor setups',
        [
            ['Switch Workspace (Left / Down / Up / Right)', 'Super + Ctrl/Alt + Arrows / PageUp/Down'],
            ['Move Window to Workspace', 'Super + Shift + PageUp/Down  /  Super + Alt + Shift + Arrows'],
            ['Move Window to Another Monitor', 'Ctrl + Super + Shift + Arrows / H J K L'],
        ],
    ],
]);

const SUPPORT_LINKS = Object.freeze([
    [
        'GNOME Extensions Page (extensions.gnome.org)',
        'Install, rate, or review Kelp on the official GNOME Extensions portal',
        'GNOME Extensions',
        'https://extensions.gnome.org/extension/11479/kelp/',
        null,
    ],
    [
        'Star Kelp on GitHub',
        'Star studio2201/kelp to help other GNOME &amp; Linux users discover Kelp',
        'Star on GitHub',
        'https://github.com/studio2201/kelp',
        null,
    ],
    [
        'Tuition, Not Coffee — Help send my daughter to college',
        "Skip the coffee — 100% of sponsorships go toward my daughter's college &amp; future fund",
        'Tuition, Not Coffee',
        'https://ubermetroid.github.io/tuition-not-coffee',
        'https://github.com/studio2201/kelp',
    ],
    [
        'Project Website &amp; Documentation',
        'Explore the interactive mode guide, architecture overview, and shortcut reference',
        'Open Website',
        'https://studio2201.github.io/kelp/',
        null,
    ],
    [
        'Report an Issue or Request a Feature',
        'Found a bug or window exception rule to add? Open an issue on GitHub',
        'Report Issue',
        'https://github.com/studio2201/kelp/issues',
        null,
    ],
]);

function add_link_row(group, title, subtitle, button_label, url, fallback_url = null) {
    const row = new Adw.ActionRow({ title, subtitle });
    const btn = new Gtk.Button({ label: button_label, valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    btn.connect('clicked', () => {
        const win = btn.get_root();
        const launcher = new Gtk.UriLauncher({ uri: url });
        launcher.launch(win, null, (_l, res) => {
            try {
                launcher.launch_finish(res);
            } catch (_e) {
                // Primary URI launch failed; fall back to repository link if configured.
                if (fallback_url) new Gtk.UriLauncher({ uri: fallback_url }).launch(win, null, null);
            }
        });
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
                css_classes: ['dimmed', 'monospace'],
            });
            row.add_suffix(badge);
            group.add(row);
        }
        page.add(group);
    }
    return page;
}

export function build_about_page(version_name = 'v3.0.0') {
    const page = new Adw.PreferencesPage({
        title: 'About & Support',
        icon_name: 'help-about-symbolic',
    });

    const header_group = new Adw.PreferencesGroup({
        title: 'Kelp — Wayland Auto-Tiling for GNOME 51',
        description: 'Three instant layout modes: Octopus (2D Binary Space Partition), ' +
            'Seahorse (Niri/PaperWM Scrolling Column Strip), and Otter (Manual Floating &amp; Snap).',
    });

    const ver_row = new Adw.ActionRow({
        title: 'Kelp Release Version',
        subtitle: 'Zero-subprocess, zero-telemetry Wayland tiling extension for GNOME Shell',
    });
    const clean_ver = String(version_name || '3.0.0').replace(/^v/, '');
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
            'development helps keep GNOME 51 support fast and rock-solid.',
    });
    for (const [title, subtitle, label, url, fallback] of SUPPORT_LINKS) {
        add_link_row(support_group, title, subtitle, label, url, fallback);
    }
    page.add(support_group);
    return page;
}
