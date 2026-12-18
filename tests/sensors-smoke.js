// Smoke test: runs the sensor reader outside the Shell and prints one sample.
//   gjs -m tests/sensors-smoke.js
import GLib from 'gi://GLib';
import * as Sensors from '../extension/alienware-control@ciceroverneck/sensors.js';

const loop = new GLib.MainLoop(null, false);
const src = Sensors.discover();
const missing = ['alienware', 'package', 'cpuEc', 'gpuEc'].filter(k => !src[k]);
if (src.fans.length === 0)
    missing.push('fans');

(async () => {
    try {
        const first = await Sensors.readAll(src, null, null);
        await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => r() ?? false));
        const second = await Sensors.readAll(src, first, null);
        delete second.cpuSample;
        print(JSON.stringify(second, null, 1));
        if (missing.length) {
            printerr(`missing sources: ${missing.join(', ')}`);
            imports.system.exit(1);
        }
        if (second.cpuUsage === null || second.temp === null || !second.profile)
            throw new Error('incomplete reading');
    } catch (e) {
        printerr(e.stack ?? e);
        imports.system.exit(1);
    } finally {
        loop.quit();
    }
})();
loop.run();
