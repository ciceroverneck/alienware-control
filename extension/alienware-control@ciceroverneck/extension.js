// Alienware Control: thermal profile switcher and sensor panel for the
// Alienware 16 Aurora.
//
// The panel button shows the current profile and the CPU package
// temperature. The menu switches between four profiles (through the root
// helper, via pkexec + polkit) and shows temperatures, usage and fan speeds.

import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Sensors from './sensors.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const HELPER = '/usr/local/libexec/alienware-profile';
const PANEL_SECONDS = 5; // panel button: package temp + profile
const MENU_SECONDS = 2; // open menu: every sensor
const BAR_WIDTH = 140; // keep in sync with .awc-bar in stylesheet.css

const PROFILES = [
    {id: 'quiet', name: 'Quiet', icon: 'power-profile-power-saver-symbolic'},
    {id: 'balanced', name: 'Balanced', icon: 'power-profile-balanced-symbolic'},
    {id: 'performance', name: 'Performance', icon: 'power-profile-performance-symbolic'},
    {id: 'full-speed', name: 'Full speed', icon: 'awc-fan-symbolic'},
];

const PROFILE_DESCRIPTIONS = {
    'quiet': 'platform_profile=quiet · ventoinhas automáticas',
    'balanced': 'platform_profile=balanced · ventoinhas automáticas',
    'performance': 'platform_profile=performance · ventoinhas automáticas',
    'full-speed': 'platform_profile=performance · fan boost 255 (máximo)',
};

// Temperature ranges: [upper bound, css suffix].
const TEMP_RANGES = [[60, 'cool'], [75, 'warm'], [90, 'hot'], [Infinity, 'critical']];
const RANGE_SUFFIXES = ['cool', 'warm', 'hot', 'critical', 'neutral', 'fan'];

function tempRange(celsius) {
    if (celsius === null || celsius === undefined)
        return 'neutral';
    return TEMP_RANGES.find(([max]) => celsius < max)[1];
}

function setRangeClass(actor, prefix, suffix) {
    for (const s of RANGE_SUFFIXES)
        actor.remove_style_class_name(`${prefix}${s}`);
    actor.add_style_class_name(`${prefix}${suffix}`);
}

function fmtTemp(celsius) {
    return celsius === null || celsius === undefined ? '—' : `${Math.round(celsius)} °C`;
}

// One line of the menu: name, a horizontal bar and the value.
const SensorRow = GObject.registerClass(
class SensorRow extends PopupMenu.PopupBaseMenuItem {
    _init(name) {
        super._init({reactive: false, can_focus: false});
        const box = new St.BoxLayout({style_class: 'awc-row', x_expand: true});
        this._name = new St.Label({text: name, style_class: 'awc-row-name', y_align: Clutter.ActorAlign.CENTER});
        this._bar = new St.Widget({style_class: 'awc-bar', y_align: Clutter.ActorAlign.CENTER});
        this._fill = new St.Widget({style_class: 'awc-bar-fill awc-fill-neutral'});
        this._bar.add_child(this._fill);
        this._value = new St.Label({
            text: '—',
            style_class: 'awc-row-value',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._name);
        box.add_child(this._bar);
        box.add_child(this._value);
        this.add_child(box);
    }

    // fraction in [0, 1] (null hides the fill), range is a css suffix.
    update(text, fraction, range) {
        this._value.text = text;
        const f = fraction === null || Number.isNaN(fraction) ? 0 : Math.min(1, Math.max(0, fraction));
        this._fill.set_style(`width: ${Math.round(f * BAR_WIDTH)}px;`);
        this._fill.visible = f > 0;
        setRangeClass(this._fill, 'awc-fill-', range);
        setRangeClass(this._value, 'awc-', range === 'fan' ? 'neutral' : range);
    }
});

// Row of four big toggle buttons, one per profile.
const ProfileSelector = GObject.registerClass(
class ProfileSelector extends PopupMenu.PopupBaseMenuItem {
    _init(extensionPath, onSelect) {
        super._init({reactive: false, can_focus: false});
        const row = new St.BoxLayout({style_class: 'awc-profiles', x_expand: true});
        this._buttons = new Map();
        for (const profile of PROFILES) {
            const button = new St.Button({
                style_class: `awc-profile-button awc-profile-${profile.id}`,
                x_expand: true,
                can_focus: true,
                accessible_name: profile.name,
            });
            const content = new St.BoxLayout({
                style_class: 'awc-profile-box',
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
            });
            content.add_child(new St.Icon({gicon: iconFor(profile.icon, extensionPath), style_class: 'awc-profile-icon', x_align: Clutter.ActorAlign.CENTER}));
            content.add_child(new St.Label({text: profile.name, style_class: 'awc-profile-label', x_align: Clutter.ActorAlign.CENTER}));
            button.set_child(content);
            button.connect('clicked', () => onSelect(profile.id));
            this._buttons.set(profile.id, button);
            row.add_child(button);
        }
        this.add_child(row);
    }

    setActive(profileId) {
        for (const [id, button] of this._buttons) {
            if (id === profileId)
                button.add_style_class_name('awc-profile-active');
            else
                button.remove_style_class_name('awc-profile-active');
        }
    }

    setSensitive(sensitive) {
        for (const button of this._buttons.values())
            button.reactive = button.can_focus = sensitive;
        for (const button of this._buttons.values()) {
            if (sensitive)
                button.remove_style_pseudo_class('insensitive');
            else
                button.add_style_pseudo_class('insensitive');
        }
    }
});

function iconFor(name, extensionPath) {
    if (name.startsWith('awc-'))
        return Gio.icon_new_for_string(`${extensionPath}/icons/${name}.svg`);
    return new Gio.ThemedIcon({name});
}

function profileInfo(id) {
    return PROFILES.find(p => p.id === id) ?? null;
}

const AlienwareIndicator = GObject.registerClass(
class AlienwareIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, 'Alienware Control');
        this._path = extension.path;
        this._src = Sensors.discover();
        this._cancellable = new Gio.Cancellable();
        this._prev = null;
        this._busy = false;
        this._switching = null;
        this._error = null;

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({style_class: 'system-status-icon', gicon: iconFor('power-profile-balanced-symbolic', this._path)});
        this._temp = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER, style_class: 'awc-panel-temp'});
        box.add_child(this._icon);
        box.add_child(this._temp);
        this.add_child(box);

        this._buildMenu();

        this.menu.connect('open-state-changed', (_menu, open) => {
            this._restartTimer(open ? MENU_SECONDS : PANEL_SECONDS);
            if (open)
                this._refresh();
        });
        this._restartTimer(PANEL_SECONDS);
        this._refresh();
    }

    _buildMenu() {
        this.menu.box.add_style_class_name('awc-menu');

        const header = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const headerBox = new St.BoxLayout({style_class: 'awc-header', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        headerBox.add_child(new St.Label({text: 'Alienware 16 Aurora', style_class: 'awc-title'}));
        this._subtitle = new St.Label({text: '', style_class: 'awc-subtitle'});
        headerBox.add_child(this._subtitle);
        header.add_child(headerBox);
        this.menu.addMenuItem(header);

        this._selector = new ProfileSelector(this._path, id => this._setProfile(id));
        this.menu.addMenuItem(this._selector);

        this._warning = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._warningLabel = new St.Label({text: '', style_class: 'awc-warning', x_expand: true});
        this._warningLabel.clutter_text.line_wrap = true;
        this._warning.add_child(this._warningLabel);
        this.menu.addMenuItem(this._warning);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Temperaturas'));
        this._rows = {};
        const add = (key, name) => {
            this._rows[key] = new SensorRow(name);
            this.menu.addMenuItem(this._rows[key]);
        };
        add('package', 'CPU (pacote)');
        add('hottestCore', 'Núcleo mais quente');
        add('cpuEc', 'CPU (EC)');
        add('gpuEc', 'GPU (EC)');
        add('memory', 'Memória');
        add('nvme', 'SSD NVMe');

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Uso'));
        add('cpuUsage', 'CPU');
        add('mem', 'Memória');
        add('igpu', 'iGPU Intel');
        add('dgpu', 'dGPU NVIDIA');

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Ventoinhas'));
        this._fanRows = this._src.fans.map(f => {
            const row = new SensorRow(f.label ?? `Fan ${f.index}`);
            this.menu.addMenuItem(row);
            return row;
        });

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const footer = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._footer = new St.Label({text: '', style_class: 'awc-footer', x_expand: true});
        footer.add_child(this._footer);
        this.menu.addMenuItem(footer);
    }

    _restartTimer(seconds) {
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, seconds, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _refresh() {
        if (this._busy)
            return; // previous reading still in flight
        this._busy = true;
        try {
            if (this.menu.isOpen) {
                const data = await Sensors.readAll(this._src, this._prev, this._cancellable);
                this._prev = data;
                this._renderPanel(data);
                this._renderMenu(data);
            } else {
                const data = await Sensors.readPanel(this._src, this._cancellable);
                this._prev = null; // CPU delta restarts when the menu opens
                this._renderPanel(data);
            }
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`alienware-control: reading sensors: ${e.message}`);
        } finally {
            this._busy = false;
        }
    }

    _renderPanel(data) {
        this._lastPanel = data;
        this._profile = data.profile;
        const info = profileInfo(data.profile);
        this._icon.gicon = iconFor(info?.icon ?? 'power-profile-balanced-symbolic', this._path);
        this._temp.text = data.temp === null ? '' : `${Math.round(data.temp)}°`;
        setRangeClass(this._temp, 'awc-', tempRange(data.temp));
        this._selector.setActive(this._switching ? null : data.profile);
        this._subtitle.text = this._switching
            ? `Aplicando ${profileInfo(this._switching)?.name ?? this._switching}…`
            : info
                ? `Perfil ${info.name} · ${PROFILE_DESCRIPTIONS[info.id]}`
                : `Perfil fora da lista: platform_profile=${data.platform ?? 'indisponível'}`;
        this._renderWarning();
    }

    _renderWarning() {
        let text = this._error;
        if (!text && !GLib.file_test(HELPER, GLib.FileTest.IS_EXECUTABLE))
            text = `Helper não instalado (${HELPER}).\nPara trocar de perfil rode no repositório: sudo make install-helper`;
        if (!text && !this._src.alienware)
            text = 'Driver alienware-wmi não encontrado: perfis e ventoinhas indisponíveis.';
        this._warning.visible = Boolean(text);
        this._warningLabel.text = text ?? '';
        this._selector.setSensitive(!this._switching && GLib.file_test(HELPER, GLib.FileTest.IS_EXECUTABLE));
    }

    _renderMenu(d) {
        const temp = (row, value, max = 100) => row.update(fmtTemp(value), value === null ? null : value / max, tempRange(value));
        temp(this._rows.package, d.temp);
        temp(this._rows.hottestCore, d.hottestCore);
        temp(this._rows.cpuEc, d.cpuEc);
        temp(this._rows.gpuEc, d.gpuEc);
        temp(this._rows.memory, d.memory, 85);
        temp(this._rows.nvme, d.nvme, 85);

        const freq = d.cpuFreq === null ? '' : ` · ${d.cpuFreq.toFixed(1)} GHz`;
        this._rows.cpuUsage.update(
            d.cpuUsage === null ? `…${freq}` : `${Math.round(d.cpuUsage)}%${freq}`,
            d.cpuUsage === null ? null : d.cpuUsage / 100, 'neutral');
        this._rows.mem.update(
            d.mem ? `${d.mem.used.toFixed(1)}/${Math.round(d.mem.total)} GB` : '—',
            d.mem ? d.mem.used / d.mem.total : null, 'neutral');
        this._rows.igpu.update(
            !d.igpu ? '—' : d.igpu.act === 0 ? 'ociosa' : `${d.igpu.act} MHz`,
            d.igpu ? d.igpu.act / d.igpu.max : null, 'neutral');
        const dgpuActive = d.dgpu === 'active';
        this._rows.dgpu.update(
            d.dgpu === null ? '—' : dgpuActive ? 'ativa' : 'suspensa',
            dgpuActive ? 1 : 0, dgpuActive ? 'warm' : 'cool');

        d.fans.forEach((fan, i) => {
            this._fanRows[i]?.update(
                fan.rpm === null ? '—' : `${fan.rpm} RPM`,
                fan.rpm === null ? null : fan.rpm / fan.max, 'fan');
        });

        const parts = [`Atualiza a cada ${MENU_SECONDS} s com o menu aberto, ${PANEL_SECONDS} s no painel`];
        if (d.battery !== null)
            parts.push(`bateria: ${d.battery.toFixed(1)} W`);
        this._footer.text = parts.join(' · ');
    }

    async _setProfile(id) {
        if (this._switching || id === this._profile)
            return;
        this._switching = id;
        this._error = null;
        if (this._lastPanel)
            this._renderPanel(this._lastPanel);
        try {
            const proc = Gio.Subprocess.new(['pkexec', HELPER, 'set', id],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            const [, , stderr] = await proc.communicate_utf8_async(null, this._cancellable);
            if (!proc.get_successful()) {
                const status = proc.get_exit_status();
                // 126: authorization dismissed, 127: not authorized.
                this._error = status === 126 || status === 127
                    ? 'Troca de perfil não autorizada pelo polkit.'
                    : (stderr?.trim() || `helper saiu com código ${status}`);
                Main.notifyError('Alienware Control', this._error);
            }
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            this._error = `Falha ao executar o helper: ${e.message}`;
            Main.notifyError('Alienware Control', this._error);
        } finally {
            this._switching = null;
        }
        await this._refresh();
    }

    destroy() {
        this._cancellable.cancel();
        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = null;
        }
        super.destroy();
    }
});

export default class AlienwareControlExtension extends Extension {
    enable() {
        this._indicator = new AlienwareIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
