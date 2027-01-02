/* eslint-disable import/no-dynamic-require, global-require, max-classes-per-file, node/no-unsupported-features/node-builtins, no-process-exit */

'use strict';

// Tests io.ohmigo on a stub Homey SDK against a fake Ohmigo HTTP server.
// Usage: npm test  /  node test/run.js <ip>  (also a read-only poll of a real Ohmigo)
const path = require('path');
const http = require('http');
const Module = require('module');
const assert = require('assert');

const appDir = path.resolve(__dirname, '..');
const realHost = process.argv[2]; // optional: read-only poll of a real Ohmigo
const triggers = [];
// Values of the sensor type dropdown, Homey only stores one of these.
const findSetting = (node, id) => {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id && node.values) return node;
  return Object.values(node).reduce((found, child) => found || findSetting(child, id), null);
};
const sensorTypes = findSetting(require(path.join(appDir, '.homeycompose/drivers/settings/type-g2.json')), 'type')
  .values.map((v) => v.id);

class Base {

  constructor() {
    this.homey = homey; this._listeners = {};
  }

  log(...a) {
    if (process.env.VERBOSE) console.log('   [log]', ...a);
  }

  error(...a) {
    this.log(...a);
  }

}
class Device extends Base {

  init({ settings, caps, driver }) {
    this._settings = { ...settings }; this._caps = {}; caps.forEach((c) => {
      this._caps[c] = null;
    });
    this._opts = {}; this._available = true; this.driver = driver; return this;
  }

  getName() {
    return 'Ohmigo';
  }

  getData() {
    return { id: 'x' };
  }

  getSettings() {
    return { ...this._settings };
  }

  async setSettings(s) {
    if (s.type !== undefined && typeof s.type !== 'string') throw new Error(`bad type ${s.type}`);
    if (s.type !== undefined && !sensorTypes.includes(s.type)) throw new Error(`type ${s.type} is not in the list`);
    Object.assign(this._settings, s);
  }

  getCapabilities() {
    return Object.keys(this._caps);
  }

  hasCapability(c) {
    return c in this._caps;
  }

  async addCapability(c) {
    this._caps[c] = null;
  }

  async removeCapability(c) {
    delete this._caps[c];
  }

  getCapabilityValue(c) {
    return this._caps[c];
  }

  async setCapabilityValue(c, v) {
    // Homey itself fires <capability>_changed for a custom capability with such a device trigger card.
    if (c === 'output_temperature' && this._caps[c] !== null && this._caps[c] !== v) {
      triggers.push({ id: 'output_temperature_changed', tokens: { output_temperature: v } });
    }
    if (!(c in this._caps)) throw new Error(`no ${c}`); this._caps[c] = v;
  }

  getCapabilityOptions(c) {
    return this._opts[c] || {};
  }

  async setCapabilityOptions(c, o) {
    this._opts[c] = { ...o }; // replaces the earlier options, like Homey
  }

  registerCapabilityListener(c, fn) {
    this._listeners[c] = fn;
  }

  async setUnavailable(m) {
    this._available = false; this._reason = m;
  }

  async setAvailable() {
    this._available = true;
  }

  getAvailable() {
    return this._available;
  }

}
const actionCards = {};
const allDrivers = {};
let discovered = {};
const homey = {
  manifest: { id: 'io.ohmigo', version: 'test' },
  __: (key, tokens = {}) => require(path.join(appDir, 'locales/en.json'))[key].replace(/__(\w+?)__/g, (m, tag) => tokens[tag]),
  drivers: { getDrivers: () => allDrivers },
  clock: { getTimezone: () => 'Europe/Stockholm' },
  flow: {
    getActionCard: (id) => ({
      registerRunListener: (fn) => {
        actionCards[id] = fn;
      },
    }),
    getDeviceTriggerCard: (id) => ({ trigger: async (dev, tokens) => triggers.push({ id, tokens }) }),
    getTriggerCard: (id) => ({ trigger: async (tokens) => triggers.push({ id, tokens }) }),
  },
};
class Driver extends Base {

  getDevices() {
    return this.devices || [];
  }

  getDiscoveryStrategy() {
    return { getDiscoveryResults: () => discovered };
  }

}
const fakeHomey = { Device, Driver, App: Base };
const origResolve = Module._resolveFilename;
Module._resolveFilename = function(req, ...rest) {
  return req === 'homey' ? 'homey-stub' : origResolve.call(this, req, ...rest);
};
require.cache['homey-stub'] = {
  id: 'homey-stub', filename: 'homey-stub', loaded: true, exports: fakeHomey,
};

// ---- fake Ohmigo (firmware 2.1.0 style, like the real unit) ----
const state = {
  temperature: '21.3', resistance: '25774.0', ack: 'ok', setconfig404: false, type: '18', calls: [],
};
const server = http.createServer((req, res) => {
  state.calls.push(req.url);
  const json = (o, code = 200) => {
    res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o));
  };
  if (req.url === '/info') {
    return json({
      deviceName: 'ohmonwifi',
      deviceID: '12345678',
      deviceIP: '127.0.0.1',
      rssi: -65,
      hardware: 1,
      firmware: '2.1.0',
      boottime: '2026-10-10 10:06:10',
      temperature: state.temperature,
      resistance: state.resistance,
      type: state.type,
      type_name: 'NTC22K',
      ain: 'nan',
      ...state.extra,
    });
  }
  if (req.url === '/getconfig') {
    return json({
      device_name: 'ohmonwifi', min_temp: '15', max_temp: '30', type: state.type, type_name: 'NTC22K',
    });
  }
  if (req.url.startsWith('/relay/') && state.relayApi) {
    if (!state.relayStuck) state.extra.relay = new URL(req.url, 'http://x').searchParams.get('state');
    res.writeHead(200); return res.end('ok');
  }
  if (req.url === '/toggle') {
    state.extra.relay = state.extra.relay === 'ON' ? 'OFF' : 'ON';
    return json({ relay: state.extra.relay });
  }
  if (req.url.startsWith('/AT/')) {
    if (state.ack === 'ok') state.temperature = new URL(req.url, 'http://x').searchParams.get('T');
    return json({ ack: `${state.ack}\r\n` });
  }
  if (req.url.startsWith('/setconfig/?rout=')) return json({ ack: `${state.ack}\r\n` });
  if (req.url.startsWith('/setconfig/')) return state.setconfig404 ? json({}, 404) : json({ ack: 'ok' });
  if (req.url.startsWith('/copydefault/')) {
    res.writeHead(200); return res.end('done');
  }
  json({}, 404);
});

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function makeDevice(host) {
  const MainDevice = require(path.join(appDir, 'drivers/main-device.js'));
  const driver = { manifest: { id: 'ohm-on-wifi', capabilities: ['target_temperature', 'output_temperature', 'output_resistance', 'measure_type', 'measure_uptime'] } };
  const d = new MainDevice().init({
    settings: {
      address: host, interval: 3600, type: '18', min_temp: 15, max_temp: 30, firmware: '',
    },
    caps: ['target_temperature', 'output_temperature', 'output_resistance', 'measure_type', 'measure_uptime'],
    driver,
  });
  return d;
}

let dev;
let host;
test('onInit polls, fills values, computes uptime from boottime', async () => {
  dev = makeDevice(host);
  await dev.onInit();
  assert.strictEqual(dev._available, true, dev._reason);
  assert.strictEqual(dev._caps.target_temperature, 21.3);
  assert.strictEqual(dev._caps.output_resistance, 25774);
  assert.match(String(dev._caps.measure_uptime), /^\d+d \d+h \d+m$/);
  assert.ok(dev.onPollInterval, 'interval started');
  assert.strictEqual(triggers.length, 0, 'no triggers on first run');
});
test('formatUptime handles Stockholm offset', async () => {
  const { formatUptime } = require(path.join(appDir, 'lib/helpers.js'));
  // boot 10:00 local (CEST, UTC+2) = 08:00Z; now 09:30Z -> 1h 30m
  assert.strictEqual(formatUptime('2026-07-01 10:00:00', 'Europe/Stockholm', Date.UTC(2026, 6, 1, 9, 30)), '1h 30m');
  assert.strictEqual(formatUptime('1970-01-01 00:00:10', 'Europe/Stockholm'), null);
  assert.strictEqual(formatUptime(null, 'Europe/Stockholm'), null);
});
test('UI set temperature: ok resolves and fires target trigger', async () => {
  triggers.length = 0;
  await dev._listeners.target_temperature(22.5);
  assert.strictEqual(state.temperature, '22.5');
  assert.deepStrictEqual(triggers, [{ id: 'target_temperature_changed', tokens: { target_temperature: 22.5 } }]);
});
test('UI set temperature: device error ack rejects', async () => {
  state.ack = 'error';
  await assert.rejects(dev._listeners.target_temperature(23), /Device answered: error/);
  state.ack = 'ok';
});
test('flow card: range check uses args.device and sets the value', async () => {
  const MainDriver = require(path.join(appDir, 'drivers/main-driver.js'));
  new MainDriver().onInit();
  await assert.rejects(actionCards.target_temperature_set({ device: dev, target_temperature: 40 }), /between 15 and 30/);
  await actionCards.target_temperature_set({ device: dev, target_temperature: 20 });
  assert.strictEqual(dev._caps.target_temperature, 20);
  assert.strictEqual(state.temperature, '20');
});
test('flow card: resistance error rejects', async () => {
  state.ack = 'out of range';
  await assert.rejects(actionCards.set_output_resistance({ device: dev, resistance: 1000 }), /out of range/);
  state.ack = 'ok';
});
test('poll sees output change -> output trigger fires', async () => {
  triggers.length = 0;
  state.temperature = '19';
  await dev.setCapabilityValues();
  const output = triggers.filter((t) => t.id === 'output_temperature_changed');
  assert.deepStrictEqual(output, [{ id: 'output_temperature_changed', tokens: { output_temperature: 19 } }], 'fires exactly once');
});
test('settings: min_temp failure rejects (Homey keeps old value)', async () => {
  state.setconfig404 = true;
  await assert.rejects(dev.onSettings({ oldSettings: {}, newSettings: { ...dev.getSettings(), min_temp: 10 }, changedKeys: ['min_temp'] }), /HTTP 404/);
  state.setconfig404 = false;
  await dev.onSettings({ oldSettings: {}, newSettings: { ...dev.getSettings(), min_temp: 10 }, changedKeys: ['min_temp'] });
  assert.strictEqual(dev.getCapabilityOptions('target_temperature').min, 10);
});
test('settings: min/max on G2 is refused with a clear message and nothing is sent', async () => {
  state.extra = { product: 'ohmonwifiG2' };
  const d = makeDevice(host);
  await d.onInit();
  state.calls.length = 0;
  for (const key of ['min_temp', 'max_temp']) {
    // The type is changed too: nothing may be applied when the save is refused.
    const newSettings = { ...d.getSettings(), [key]: 20, type: '7' };
    await assert.rejects(d.onSettings({ oldSettings: {}, newSettings, changedKeys: ['type', key] }), /fixed temperature range/);
  }
  assert.deepStrictEqual(state.calls, []);
  await d.onUninit();
  state.extra = {};
  for (const lang of ['en', 'sv']) assert.ok(require(path.join(appDir, `locales/${lang}.json`)).g2_fixed_range, lang);
});
test('sensor type not in the list: the device stays available and keeps its type', async () => {
  assert.ok(sensorTypes.includes('18') && sensorTypes.includes('custom') && !sensorTypes.includes('99'), 'DEFAULT is removed');
  const d = makeDevice(host);
  state.type = '99';
  await d.onInit();
  assert.strictEqual(d._available, true, d._reason);
  assert.strictEqual(d.getSettings().type, '18');
  state.calls.length = 0;
  await d._listeners.target_temperature(21);
  assert.deepStrictEqual(state.calls.filter((u) => /TYPE=/.test(u)), [], 'does not overwrite the type');
  state.type = '7';
  await d.setCapabilityValues();
  assert.strictEqual(d.getSettings().type, '7', 'a listed type is stored again');
  state.calls.length = 0;
  await d._listeners.target_temperature(22);
  assert.ok(state.calls.includes('/copydefault/?TYPE=7'));
  state.type = '18';
  await d.onUninit();
});
test('sensor type change on G1 sends copydefault (non-JSON body ok)', async () => {
  await dev.onSettings({ oldSettings: {}, newSettings: { ...dev.getSettings(), type: '7' }, changedKeys: ['type'] });
  assert.ok(state.calls.some((u) => u === '/copydefault/?TYPE=7'));
});
test('offline at start: unavailable but polling still starts', async () => {
  const d = makeDevice('127.0.0.1:1');
  await d.onInit();
  assert.strictEqual(d._available, false);
  assert.ok(d.onPollInterval, 'interval started');
  assert.match(d._reason, /ECONNREFUSED/);
  await d.onUninit();
});
test('weak WiFi: unavailable only after three failed polls in a row, G2 is asked once per poll', async () => {
  state.extra = { product: 'ohmonwifiG2', min_temp: '-30', max_temp: '30' };
  const d = makeDevice(host);
  await d.onInit();
  state.calls.length = 0;
  await d.setCapabilityValues();
  assert.deepStrictEqual(state.calls, ['/info']);
  const poll = async (address) => {
    d.api.host = address;
    await d.setCapabilityValues();
    return d._available;
  };
  const bad = '127.0.0.1:1';
  assert.deepStrictEqual([await poll(bad), await poll(bad)], [true, true]);
  assert.strictEqual(await poll(host), true);
  assert.deepStrictEqual([await poll(bad), await poll(bad), await poll(bad)], [true, true, false], 'a good poll resets the count');
  assert.match(d._reason, /ECONNREFUSED/);
  assert.strictEqual(await poll(host), true);
  state.extra = {};
  await d.onUninit();
});
test('discovery: seen again keeps the device available, and polls at once when it was unavailable', async () => {
  const d = makeDevice(host);
  await d.onInit();
  state.calls.length = 0;
  d.onDiscoveryLastSeenChanged({ address: host });
  assert.strictEqual(d._available, true, d._reason);
  assert.strictEqual(state.calls.length, 0, 'no extra poll when available');
  await d.setUnavailable('offline');
  d.onDiscoveryLastSeenChanged({ address: host });
  for (let i = 0; i < 50 && !d._available; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.strictEqual(d._available, true, d._reason);
  await d.onUninit();
});
test('set temperature while offline rejects', async () => {
  const d = makeDevice('127.0.0.1:1');
  d.api = new (require(path.join(appDir, 'lib/ohmonwifi.js')))();
  d.api.protocol = 'http'; d.api.host = '127.0.0.1:1';
  await assert.rejects(d.setTargetTemperature(21), /ECONNREFUSED/);
});
test('AUX sensor: added at first reading, trigger on change, emptied when unplugged', async () => {
  const key = 'measure_temperature.aux';
  const d = makeDevice(host);
  await d.onInit();
  assert.ok(!d.hasCapability(key), 'not added without AUX');
  state.extra = { product: 'ohmonwifiG2', aux_temperature: 'nan', aux_available: false };
  await d.setCapabilityValues();
  assert.ok(!d.hasCapability(key), 'not added without a reading');
  state.extra = { product: 'ohmonwifiG2', aux_temperature: '2.8', aux_available: true };
  triggers.length = 0;
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[key], 2.8);
  assert.strictEqual(triggers.length, 0, 'no trigger on the first reading');
  state.extra.aux_temperature = '-3.1';
  await d.setCapabilityValues();
  assert.deepStrictEqual(triggers, [{ id: 'aux_temperature_changed', tokens: { aux_temperature: -3.1 } }]);
  state.extra = { product: 'ohmonwifiG2', aux_temperature: 'nan', aux_available: false };
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[key], null);
  assert.strictEqual(triggers.length, 1, 'no trigger when unplugged');
  await require(path.join(appDir, 'lib/helpers.js')).checkCapabilities(d);
  assert.ok(d.hasCapability(key), 'kept after an app restart');
  state.extra = {};
  await d.onUninit();
});
test('WiFi signal and chip temperature: standard capabilities with options, old ones removed', async () => {
  const [signal, chip] = ['measure_signal_strength', 'measure_temperature.chip'];
  const d = makeDevice(host);
  await d.addCapability('measure_wifi_signal');
  await d.addCapability('measure_chip_temperature');
  await d.onInit();
  assert.ok(!d.hasCapability('measure_wifi_signal') && !d.hasCapability('measure_chip_temperature'), 'custom ones removed');
  assert.strictEqual(d._caps[signal], -65);
  assert.deepStrictEqual(d.getCapabilityOptions(signal), {
    title: { en: 'WiFi signal', sv: 'WiFi-signal' }, units: { en: 'dBm' }, decimals: 0,
  });
  assert.ok(!d.hasCapability(chip), 'not added without a reading');
  state.extra = { product: 'ohmonwifiG2', chip_temp: '48.5' };
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[chip], 48.5);
  assert.strictEqual(d.getCapabilityOptions(chip).title.en, 'Chip temperature');
  await require(path.join(appDir, 'lib/helpers.js')).checkCapabilities(d);
  assert.ok(d.hasCapability(signal) && d.hasCapability(chip), 'kept after an app restart');
  state.extra = {};
  await d.onUninit();
});
test('relay: direct ON/OFF, /toggle on older firmware, error when it does not switch', async () => {
  const d = makeDevice(host);
  state.extra = { product: 'ohmonwifiG2', relay: 'ON' };
  state.relayApi = true;
  await d.onInit();
  state.calls.length = 0;
  await d._listeners.onoff(false);
  assert.strictEqual(state.extra.relay, 'OFF');
  assert.ok(state.calls.includes('/relay/?state=OFF') && !state.calls.includes('/toggle'));
  state.relayStuck = true;
  await assert.rejects(d._listeners.onoff(true), /did not switch, still OFF/);
  state.relayStuck = false;
  state.relayApi = false;
  state.calls.length = 0;
  await d._listeners.onoff(true);
  await d._listeners.onoff(true);
  assert.strictEqual(state.extra.relay, 'ON');
  assert.strictEqual(state.calls.filter((u) => u === '/toggle').length, 1, 'toggled once only');
  state.extra = {};
  await d.onUninit();
});
test('relay lock: on/off is rejected and nothing is sent', async () => {
  const d = makeDevice(host);
  state.extra = { product: 'ohmonwifiG2', relay: 'ON' };
  state.relayApi = true;
  await d.onInit();
  await d.setSettings({ relay_lock: true });
  state.calls.length = 0;
  await assert.rejects(d._listeners.onoff(false), /locked/);
  assert.strictEqual(state.calls.length, 0);
  await d.setSettings({ relay_lock: false });
  await d._listeners.onoff(false);
  assert.strictEqual(state.extra.relay, 'OFF');
  state.extra = {};
  await d.onUninit();
});
test('outdoor temperature: actual temperature or only a sensor value', async () => {
  const [actual, sensor] = ['measure_temperature', 'measure_temperature.outdoor'];
  const d = makeDevice(host);
  const change = async (value) => {
    await d.onSettings({ oldSettings: {}, newSettings: { ...d.getSettings(), outdoor_as_actual: value }, changedKeys: ['outdoor_as_actual'] });
    await d.setSettings({ outdoor_as_actual: value });
  };
  await d.onInit();
  await change(false);
  assert.ok(!d.hasCapability(actual) && !d.hasCapability(sensor), 'nothing added without a sensor');
  await change(true);
  state.extra = { product: 'ohmonwifiG2', outdoor_temperature: '7.5' };
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[actual], 7.5);
  await change(false);
  assert.strictEqual(d._caps[sensor], 7.5, 'value moved at once');
  assert.ok(!d.hasCapability(actual));
  await require(path.join(appDir, 'lib/helpers.js')).checkCapabilities(d);
  state.extra.outdoor_temperature = '8';
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[sensor], 8);
  assert.ok(!d.hasCapability(actual));
  state.extra.outdoor_temperature = 'nan';
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[sensor], null, 'emptied in BYPASS');
  state.extra.outdoor_temperature = '8';
  await d.setCapabilityValues();
  await change(true);
  assert.strictEqual(d._caps[actual], 8);
  assert.ok(!d.hasCapability(sensor));
  state.extra.outdoor_temperature = 'nan';
  await d.setCapabilityValues();
  assert.strictEqual(d._caps[actual], null, 'actual temperature emptied in BYPASS');
  state.extra = {};
  await d.onUninit();
});
// Pairing: one driver per model, all on the same fake device.
const pair = async (id) => {
  const driver = allDrivers[id];
  const session = {
    handlers: {},
    views: [],
    setHandler: (name, fn) => {
      session.handlers[name] = fn;
    },
    showView: (view) => session.views.push(view),
  };
  await driver.onPair(session);
  return session;
};
test('models: every driver loads and the shared flow cards are registered once', async () => {
  const ids = ['ohm-on-wifi', 'ohmonwifi-plus', 'ohmonwifi-g2'];
  let registered = 0;
  const { getActionCard } = homey.flow;
  homey.flow.getActionCard = () => ({ registerRunListener: () => registered++ });
  for (const id of ids) {
    allDrivers[id] = new (require(path.join(appDir, 'drivers', id, 'driver.js')))();
    allDrivers[id].id = id;
    allDrivers[id].onInit();
    require(path.join(appDir, 'drivers', id, 'device.js'));
  }
  homey.flow.getActionCard = getActionCard;
  assert.strictEqual(registered, 0, 'already registered by the first driver');
});
test('settings: the generation 1 sensor type list is the G2 list without the custom table', async () => {
  const ids = require(path.join(appDir, '.homeycompose/drivers/settings/type.json')).values.map((v) => v.id);
  assert.deepStrictEqual(ids, sensorTypes.filter((id) => id !== 'custom'));
});
test('pairing: each model is only accepted by its own driver, search and manual', async () => {
  const cases = { 'ohm-on-wifi': {}, 'ohmonwifi-plus': { product: 'ohmonwifiplus' }, 'ohmonwifi-g2': { product: 'ohmonwifiG2' } };
  const txt = {
    devicename: 'ohmonwifi', devicetype: 'ohmonwifi', deviceid: '12345678', firmware: '1',
  };
  for (const [model, extra] of Object.entries(cases)) {
    state.extra = extra;
    for (const id of Object.keys(cases)) {
      discovered = { 12345678: { id: '12345678', address: host, txt: { ...txt } } };
      const session = await pair(id);
      const list = await session.handlers.list_devices();
      if (id === model) {
        assert.strictEqual(list.length, 1, `${model} found by ${id}`);
        assert.strictEqual((await session.handlers.manual_pairing({ address: host })).data.id, '12345678');
      } else {
        assert.deepStrictEqual([list.length, session.views], [0, ['select_pairing']], `${model} not found by ${id}`);
        await assert.rejects(session.handlers.manual_pairing({ address: host }), /This is an Ohmonwifi .*choose that model/);
      }
    }
  }
  state.extra = {};
});
test('pairing: a G2 added with the first driver is not offered again, an unreachable unit is kept', async () => {
  state.extra = { product: 'ohmonwifiG2' };
  allDrivers['ohm-on-wifi'].devices = [{ getData: () => ({ id: '12345678' }), getName: () => 'Heat pump' }];
  const session = await pair('ohmonwifi-g2');
  assert.strictEqual((await session.handlers.list_devices()).length, 0);
  await assert.rejects(session.handlers.manual_pairing({ address: host }), /already added in Homey as "Heat pump"/);
  allDrivers['ohm-on-wifi'].devices = [];
  discovered = { 1: { id: '1', address: '127.0.0.1:1', txt: { devicename: 'a', devicetype: 'b', deviceid: '1' } } };
  assert.strictEqual((await session.handlers.list_devices()).length, 1);
  state.extra = {};
});
test('Plus: same REST API as G2, also when it would answer /getconfig', async () => {
  state.extra = {
    product: 'ohmonwifiplus', min_temp: '-30', max_temp: '30', relay: 'ON', aux_temperature: '2.8', aux_available: true,
  };
  state.relayApi = true;
  const d = makeDevice(host);
  delete d._settings.min_temp;
  delete d._settings.max_temp;
  state.calls.length = 0;
  await d.onInit();
  assert.strictEqual(d._available, true, d._reason);
  assert.deepStrictEqual(state.calls, ['/info']);
  assert.ok(!d.hasCapability('measure_temperature.aux'), 'Plus has no AUX input');
  assert.strictEqual(d.getCapabilityOptions('target_temperature').min, -30, 'range from the device');
  await d._listeners.onoff(false);
  assert.strictEqual(state.extra.relay, 'OFF');
  await d.applySensorType('7').catch(() => {});
  assert.ok(state.calls.some((u) => u.startsWith('/type/')) && !state.calls.some((u) => u.startsWith('/copydefault/')));
  state.extra = {};
  await d.onUninit();
});
if (realHost) {
  test(`REAL device ${realHost}: read-only poll`, async () => {
    const d = makeDevice(realHost);
    d.api = new (require(path.join(appDir, 'lib/ohmonwifi.js')))();
    d.api.protocol = 'http'; d.api.host = realHost; d.interval = 3600000;
    await d.setCapabilityValues(true);
    console.log('   real:', JSON.stringify(d._caps), d._available ? 'available' : d._reason);
    assert.strictEqual(d._available, true, d._reason);
  });
}

server.listen(0, '127.0.0.1', async () => {
  host = `127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn(); console.log(`ok   ${t.name}`);
    } catch (e) {
      failed++; console.log(`FAIL ${t.name}\n     ${e.message}`);
    }
  }
  if (dev) await dev.onUninit();
  server.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
});
