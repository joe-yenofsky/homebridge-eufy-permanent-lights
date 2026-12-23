'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { EufyCloudLightAccessory } = require('../src/cloud/light');
const { EufyCloudLightsPlatform } = require('../src/cloud/platform');

const Characteristic = {
  Manufacturer: 'Manufacturer', Model: 'Model', SerialNumber: 'SerialNumber',
  On: 'On', Brightness: 'Brightness', Hue: 'Hue', Saturation: 'Saturation',
};
const Service = { AccessoryInformation: 'AccessoryInformation', Lightbulb: 'Lightbulb' };

class MockService {
  constructor() {
    this.characteristics = new Map();
    this.values = new Map();
  }

  setCharacteristic() { return this; }

  getCharacteristic(name) {
    if (!this.characteristics.has(name)) {
      const characteristic = {
        onGet(fn) { this.get = fn; return this; },
        onSet(fn) { this.set = fn; return this; },
      };
      this.characteristics.set(name, characteristic);
    }
    return this.characteristics.get(name);
  }

  updateCharacteristic(name, value) { this.values.set(name, value); }
}

class MockAccessory {
  constructor(name, uuid) {
    this.displayName = name;
    this.UUID = uuid;
    this.context = {};
    this.service = new MockService();
  }

  getService() { return this.service; }
}

function fixture() {
  const api = new EventEmitter();
  api.hap = { Service, Characteristic, uuid: { generate: (value) => value } };
  api.user = { storagePath: () => '.' };
  api.platformAccessory = MockAccessory;
  api.registerPlatformAccessories = () => {};
  api.updatePlatformAccessories = () => {};
  api.unregisterPlatformAccessories = () => {};
  const log = { info() {}, warn() {}, error() {} };
  const calls = [];
  const light = {
    power: true, brightness: 42,
    async on() { calls.push('on'); },
    async off() { calls.push('off'); },
    async setBrightness(value) { calls.push(value); },
  };
  const ctx = { sn: 'light-1', device: { smartLight: () => light } };
  const accessory = new MockAccessory('Outdoor lights', 'uuid');
  return { api, log, light, ctx, accessory, calls };
}

test('initial reported state populates HomeKit getters and characteristics', () => {
  const f = fixture();
  const handler = new EufyCloudLightAccessory(f, f.accessory, f.ctx);
  assert.equal(handler.service.getCharacteristic(Characteristic.On).get(), true);
  assert.equal(handler.service.getCharacteristic(Characteristic.Brightness).get(), 42);
  assert.equal(handler.service.values.get(Characteristic.On), true);
  assert.equal(handler.service.values.get(Characteristic.Brightness), 42);
});

test('partial reports preserve absent fields and brightness when switched off', () => {
  const f = fixture();
  const handler = new EufyCloudLightAccessory(f, f.accessory, f.ctx);
  handler.updateReportedState({ power: false });
  assert.equal(handler.state.on, false);
  assert.equal(handler.state.brightness, 42);
  handler.updateReportedState({ brightness: 0 });
  assert.equal(handler.state.on, false);
  assert.equal(handler.service.values.get(Characteristic.Brightness), 0);
  for (const brightness of [undefined, NaN, Infinity, -1, 101, '80']) {
    handler.updateReportedState({ brightness });
  }
  assert.equal(handler.state.brightness, 0);
  handler.updateReportedState({ power: true });
  assert.equal(handler.service.values.get(Characteristic.On), true);
});

test('unreported state does not publish invented device values', () => {
  const f = fixture();
  delete f.light.power;
  delete f.light.brightness;
  const handler = new EufyCloudLightAccessory(f, f.accessory, f.ctx);
  assert.equal(handler.service.values.size, 0);
  handler.updateReportedState({ effectId: 123 });
  assert.equal(handler.service.values.size, 0);
});

test('a report during debounce does not replace the requested command', async () => {
  const f = fixture();
  const handler = new EufyCloudLightAccessory(f, f.accessory, f.ctx);
  handler.service.getCharacteristic(Characteristic.Brightness).set(80);
  handler.updateReportedState({ power: false, brightness: 42 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(f.calls, ['on', 80]);
  await handler.shutdown();
});

test('platform routes realtime reports by serial number and removes listener at shutdown', async () => {
  const f = fixture();
  const platform = new EufyCloudLightsPlatform(f.log, { email: 'test', password: 'test' }, f.api);
  const eufy = new EventEmitter();
  let closed = false;
  platform.client = {
    eufy,
    async discoverLights() { return [f.ctx, { ...f.ctx, sn: 'light-2' }]; },
    async close() { closed = true; },
  };
  await platform.discoverDevices();
  eufy.emit('smartLightState', { deviceSn: 'light-1', power: false, brightness: 15 });
  assert.equal(platform.handlers[0].state.on, false);
  assert.equal(platform.handlers[0].service.values.get(Characteristic.Brightness), 15);
  assert.equal(platform.handlers[1].state.on, true);
  assert.equal(platform.handlers[1].state.brightness, 42);
  eufy.emit('smartLightState', { deviceSn: 'other', power: false });
  assert.equal(platform.handlers[1].state.on, true);
  f.api.emit('shutdown');
  assert.equal(eufy.listenerCount('smartLightState'), 0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, true);
});
