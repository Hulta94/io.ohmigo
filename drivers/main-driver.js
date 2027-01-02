'use strict';

const Homey = require('homey');
const OhmOnWifiAPI = require('../lib/ohmonwifi');

// One driver per model. They share all code, so a G2 that was added with the first driver
// before the others existed keeps working there.
const MODELS = {
  gen1: { driver: 'ohm-on-wifi', name: 'Ohmonwifi (generation 1)' },
  plus: { driver: 'ohmonwifi-plus', name: 'Ohmonwifi Plus' },
  g2: { driver: 'ohmonwifi-g2', name: 'Ohmonwifi G2' },
};
const INFO_TIMEOUT = 5000;
let flowListenersSet = false;

module.exports = class mainDriver extends Homey.Driver {

  onInit() {
    this.log('Driver init', this.id);
    // The cards are shared by all drivers, a listener can only be registered once.
    if (!flowListenersSet) {
      flowListenersSet = true;
      this.setFlowListeners();
    }
  }

  /**
   * Flow action cards. Registered once here (not per device); each run uses args.device.
   */
  setFlowListeners() {
    const { flow } = this.homey;

    const setTarget = async (device, value) => {
      const { min, max } = device.getCapabilityOptions('target_temperature');
      if (value < min || value > max) {
        throw new Error(`Temperature must be between ${min} and ${max}`);
      }
      await device.setTargetTemperatureFromFlow(value);
    };

    // 2024-10-04 DEPRECATED action card - set_target_temperature
    flow.getActionCard('set_target_temperature').registerRunListener(async (args) => {
      await setTarget(args.device, args.temperature);
    });

    // 2024-10-04 NEW action card - target_temperature_set
    flow.getActionCard('target_temperature_set').registerRunListener(async (args) => {
      await setTarget(args.device, args.target_temperature);
    });

    flow.getActionCard('set_output_resistance').registerRunListener(async (args) => {
      await args.device.api.setRoutResistance(args.resistance);
    });

    flow.getActionCard('set_sensor_type').registerRunListener(async (args) => {
      await args.device.applySensorType(args.type);
      await args.device.setSettings({ type: args.type });
    });
  }

  /**
   * Read /info of a device that is being paired.
   * @param {string} address
   * @returns {Promise<object|Error>} Device info, or an Error (not thrown) when it can't be read
   */
  async readInfo(address) {
    const api = new OhmOnWifiAPI();
    api.protocol = 'http';
    api.host = address;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(new Error('timeout')), INFO_TIMEOUT);
    });
    const info = await Promise.race([api.getInfo(), timeout]);
    clearTimeout(timer);
    return info;
  }

  /**
   * The device with this id when it is already added with one of the app's other drivers.
   * (Homey itself handles a device that is already added with this driver.)
   * @param {string} id
   */
  findInOtherDriver(id) {
    return Object.values(this.homey.drivers.getDrivers())
      .filter((driver) => driver.id !== this.id)
      .flatMap((driver) => driver.getDevices())
      .find((device) => String(device.getData().id) === String(id));
  }

  /**
   * Keep the discovered devices that are this driver's model and not added with another driver.
   * A device that doesn't answer is kept: it may be the right one.
   * @param {object[]} results Discovery results
   */
  async filterDiscovered(results) {
    const keep = await Promise.all(results.map(async (result) => {
      if (this.findInOtherDriver(result.id)) return false;
      const info = await this.readInfo(result.address);
      if (info instanceof Error) {
        this.log(`mDNS ${result.address} - no device info: ${info.message}`);
        return true;
      }
      // Other Ohmigo products have no simulated resistance.
      if (!('resistance' in info)) return false;
      return MODELS[OhmOnWifiAPI.modelOf(info)].driver === this.id;
    }));
    return results.filter((result, i) => keep[i]);
  }

  async onPair(session) {
    let deviceArray = {};

    session.setHandler('list_devices', async () => {
      try {
        this.log('mDNS discovery');

        const discoveryStrategy = this.getDiscoveryStrategy();
        const discoveryResults = await this.filterDiscovered(Object.values(discoveryStrategy.getDiscoveryResults()));
        const numResults = discoveryResults.length;
        this.log(`mDNS ${numResults} results.`);

        if (numResults > 0) {
          this.log(`mDNS discovered: ${JSON.stringify(discoveryResults)}`);
          const devices = discoveryResults.map((discoveryResult) => {
            if (discoveryResult.txt.devicename === discoveryResult.txt.devicetype) {
              discoveryResult.txt.devicename = `${discoveryResult.txt.devicename} ${discoveryResult.txt.deviceid.slice(-4)}`;
            }
            return {
              name: discoveryResult.txt.devicename,
              data: {
                id: discoveryResult.id,
              },
              settings: {
                address: discoveryResult.address,
                serial: discoveryResult.txt.deviceid,
                firmware: discoveryResult.txt.firmware,
              },
              store: {},
            };
          });
          return devices;
        }
        session.showView('select_pairing');
        return [];
      } catch (error) {
        return Promise.reject(error);
      }
    });

    session.setHandler('manual_pairing', async (data) => {
      const initialInfo = await this.readInfo(data.address);
      this.log('manual_pairing', data.address, initialInfo);
      if (initialInfo instanceof Error || !initialInfo || !initialInfo.deviceID) {
        throw new Error(`No Ohmigo found at ${data.address}: ${initialInfo && initialInfo.message ? initialInfo.message : 'no device info'}`);
      }
      const model = MODELS[OhmOnWifiAPI.modelOf(initialInfo)];
      if (model.driver !== this.id) {
        throw new Error(this.homey.__('wrong_model', { model: model.name }));
      }
      const added = this.findInOtherDriver(initialInfo.deviceID);
      if (added) throw new Error(this.homey.__('already_added', { name: added.getName() }));
      try {
        deviceArray = {
          name: initialInfo.deviceName,
          data: {
            id: initialInfo.deviceID,
          },
          settings: {
            address: initialInfo.deviceIP || data.address,
            serial: initialInfo.deviceID,
            firmware: initialInfo.firmware,
          },
          store: {},
        };
        return Promise.resolve(deviceArray);
      } catch (error) {
        return Promise.reject(error);
      }
    });

    session.setHandler('add_device', async (data) => {
      try {
        return Promise.resolve(deviceArray);
      } catch (error) {
        return Promise.reject(error);
      }
    });
  }

};
