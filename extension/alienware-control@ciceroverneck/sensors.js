// Sensor discovery and reading for the Alienware 16 Aurora.
//
// Everything comes straight from sysfs/procfs, with no external process.
// Reads are asynchronous (Gio) because the WMI-backed hwmon devices
// (alienware_wmi, dell_ddv) call into ACPI and can take milliseconds,
// which must never block the Shell's main loop. dell_smm is deliberately
// not read: its SMM calls can stall every CPU for a moment.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

Gio._promisify(Gio.File.prototype, 'load_contents_async');

export const PROFILE_FILE = '/sys/firmware/acpi/platform_profile';
export const BOOST_MAX = 255;

const decoder = new TextDecoder();

// Reads a small sysfs/procfs file without blocking; null when missing.
export async function readText(path, cancellable = null) {
    try {
        const [bytes] = await Gio.File.new_for_path(path).load_contents_async(cancellable);
        return decoder.decode(bytes).trim();
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw e;
        return null;
    }
}

async function readNumber(path, cancellable) {
    const text = await readText(path, cancellable);
    if (text === null)
        return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
}

// Synchronous read, only used once at discovery time for tiny static
// attributes (names and labels).
function readSync(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes).trim() : null;
    } catch {
        return null;
    }
}

function listDir(path) {
    const names = [];
    try {
        const dir = Gio.File.new_for_path(path);
        const children = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            names.push(info.get_name());
        children.close(null);
    } catch {
        // missing directory: nothing to list
    }
    return names.sort();
}

function findHwmon(name) {
    for (const entry of listDir('/sys/class/hwmon')) {
        const dir = `/sys/class/hwmon/${entry}`;
        if (readSync(`${dir}/name`) === name)
            return dir;
    }
    return null;
}

function labelledInputs(dir, kind) {
    const inputs = [];
    if (!dir)
        return inputs;
    for (const file of listDir(dir)) {
        const m = file.match(new RegExp(`^${kind}(\\d+)_input$`));
        if (!m)
            continue;
        inputs.push({
            index: Number(m[1]),
            path: `${dir}/${file}`,
            label: readSync(`${dir}/${kind}${m[1]}_label`),
            dir,
        });
    }
    return inputs.sort((a, b) => a.index - b.index);
}

function findPciDevice(vendor, classPrefix) {
    for (const entry of listDir('/sys/bus/pci/devices')) {
        const dir = `/sys/bus/pci/devices/${entry}`;
        if (readSync(`${dir}/vendor`) === vendor && (readSync(`${dir}/class`) ?? '').startsWith(classPrefix))
            return dir;
    }
    return null;
}

function findIntelGpuCard() {
    for (const entry of listDir('/sys/class/drm')) {
        if (!/^card\d+$/.test(entry))
            continue;
        const dir = `/sys/class/drm/${entry}`;
        if (GLib.file_test(`${dir}/gt_act_freq_mhz`, GLib.FileTest.EXISTS))
            return dir;
    }
    return null;
}

// Finds every source once; hwmon indexes change between boots, so paths
// are resolved by driver name and label.
export function discover() {
    const alienware = findHwmon('alienware_wmi');
    const coretemp = findHwmon('coretemp');
    const ddv = findHwmon('dell_ddv');
    const nvme = findHwmon('nvme');

    const awTemps = labelledInputs(alienware, 'temp');
    const awFans = labelledInputs(alienware, 'fan').map(fan => ({
        ...fan,
        max: Number(readSync(`${alienware}/fan${fan.index}_max`)) || 6000,
        boost: `${alienware}/fan${fan.index}_boost`,
    }));
    const coreTemps = labelledInputs(coretemp, 'temp');
    const ddvTemps = labelledInputs(ddv, 'temp');

    const nvidia = findPciDevice('0x10de', '0x03');
    const intelCard = findIntelGpuCard();
    const battery = GLib.file_test('/sys/class/power_supply/BAT0/power_now', GLib.FileTest.EXISTS)
        ? '/sys/class/power_supply/BAT0' : null;

    const cpus = listDir('/sys/devices/system/cpu')
        .filter(n => /^cpu\d+$/.test(n))
        .map(n => `/sys/devices/system/cpu/${n}/cpufreq/scaling_cur_freq`)
        .filter(p => GLib.file_test(p, GLib.FileTest.EXISTS));

    return {
        alienware,
        package: coreTemps.find(t => t.label?.startsWith('Package')) ?? null,
        cores: coreTemps.filter(t => t.label?.startsWith('Core')),
        cpuEc: awTemps.find(t => t.label === 'CPU') ?? null,
        gpuEc: awTemps.find(t => t.label === 'GPU') ?? null,
        memory: ddvTemps.find(t => t.label === 'Memory') ?? null,
        nvme: labelledInputs(nvme, 'temp').find(t => t.label === 'Composite') ?? null,
        fans: awFans,
        nvidia,
        nvidiaName: nvidia ? 'GeForce RTX 3050' : null,
        intelCard,
        battery,
        cpuFreqs: cpus,
    };
}

// Cheap reading for the panel button: main temperature and profile.
export async function readPanel(src, cancellable) {
    const [temp, platform, boosts] = await Promise.all([
        src.package ? readNumber(src.package.path, cancellable) : null,
        readText(PROFILE_FILE, cancellable),
        Promise.all(src.fans.map(f => readNumber(f.boost, cancellable))),
    ]);
    return {
        temp: temp === null ? null : temp / 1000,
        platform,
        profile: profileOf(platform, boosts),
    };
}

// Maps the hardware state back to one of the four profiles of the menu
// (or the raw platform_profile name when something else set it).
export function profileOf(platform, boosts) {
    if (!platform)
        return null;
    const boost = Math.max(0, ...boosts.filter(b => b !== null));
    if (platform === 'performance' && boost >= BOOST_MAX)
        return 'full-speed';
    return platform;
}

function parseCpuStat(text) {
    const fields = text.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    const idle = fields[3] + (fields[4] ?? 0);
    const total = fields.slice(0, 8).reduce((a, b) => a + b, 0);
    return {idle, total};
}

function parseMeminfo(text) {
    const values = {};
    for (const line of text.split('\n')) {
        const m = line.match(/^(\w+):\s+(\d+)/);
        if (m)
            values[m[1]] = Number(m[2]);
    }
    return values;
}

// Full reading for the open menu. prev carries the previous /proc/stat
// sample so CPU usage is the delta between two refreshes.
export async function readAll(src, prev, cancellable) {
    const temp = t => t ? readNumber(t.path, cancellable).then(v => v === null ? null : v / 1000) : null;
    const [
        panel, cpuEc, gpuEc, memory, nvme, cores, fans,
        stat, meminfo, freqs, igpuAct, igpuMax, dgpuState, batStatus, batPower,
    ] = await Promise.all([
        readPanel(src, cancellable),
        temp(src.cpuEc),
        temp(src.gpuEc),
        temp(src.memory),
        temp(src.nvme),
        Promise.all(src.cores.map(temp)),
        Promise.all(src.fans.map(f => readNumber(f.path, cancellable))),
        readText('/proc/stat', cancellable),
        readText('/proc/meminfo', cancellable),
        Promise.all(src.cpuFreqs.map(p => readNumber(p, cancellable))),
        src.intelCard ? readNumber(`${src.intelCard}/gt_act_freq_mhz`, cancellable) : null,
        src.intelCard ? readNumber(`${src.intelCard}/gt_RP0_freq_mhz`, cancellable) : null,
        // runtime_status only: reading the dGPU's own sensors would wake it up.
        src.nvidia ? readText(`${src.nvidia}/power/runtime_status`, cancellable) : null,
        src.battery ? readText(`${src.battery}/status`, cancellable) : null,
        src.battery ? readNumber(`${src.battery}/power_now`, cancellable) : null,
    ]);

    let cpuUsage = null;
    const cpuSample = stat ? parseCpuStat(stat) : null;
    if (cpuSample && prev?.cpuSample) {
        const total = cpuSample.total - prev.cpuSample.total;
        const idle = cpuSample.idle - prev.cpuSample.idle;
        if (total > 0)
            cpuUsage = Math.min(100, Math.max(0, 100 * (1 - idle / total)));
    }

    let mem = null;
    if (meminfo) {
        const m = parseMeminfo(meminfo);
        if (m.MemTotal && m.MemAvailable !== undefined) {
            mem = {
                total: m.MemTotal / 1048576,
                used: (m.MemTotal - m.MemAvailable) / 1048576,
            };
        }
    }

    const validFreqs = freqs.filter(f => f !== null);
    const coreValues = cores.filter(c => c !== null);

    return {
        ...panel,
        cpuEc,
        gpuEc,
        memory,
        nvme,
        hottestCore: coreValues.length ? Math.max(...coreValues) : null,
        fans: src.fans.map((f, i) => ({label: f.label ?? `Fan ${f.index}`, rpm: fans[i], max: f.max})),
        cpuUsage,
        cpuSample,
        cpuFreq: validFreqs.length ? validFreqs.reduce((a, b) => a + b, 0) / validFreqs.length / 1e6 : null,
        mem,
        igpu: igpuAct !== null && igpuMax ? {act: igpuAct, max: igpuMax} : null,
        dgpu: dgpuState,
        battery: batStatus === 'Discharging' && batPower ? batPower / 1e6 : null,
    };
}
