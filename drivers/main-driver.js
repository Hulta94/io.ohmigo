'use strict';

const Homey = require('homey');
const OhmOnWifiAPI = require('../lib/ohmonwifi');

module.exports = class mainDriver extends Homey.Driver {

  onInit() {
    this.log('Driver init', this.id);
    this.setFlowListeners();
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

  async onPair(session) {
    let deviceArray = {};

    session.setHandler('list_devices', async () => {
      try {
        this.log('mDNS discovery');

        const discoveryStrategy = this.getDiscoveryStrategy();
        const discoveryResults = discoveryStrategy.getDiscoveryResults();
        const numResults = Object.keys(discoveryResults).length;
        this.log(`mDNS ${numResults} results.`);

        if (numResults > 0) {
          this.log(`mDNS discovered: ${JSON.stringify(discoveryResults)}`);
          const devices = Object.values(discoveryResults).map((discoveryResult) => {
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
      const api = new OhmOnWifiAPI();
      api.protocol = 'http';
      api.host = data.address;
      const initialInfo = await api.getInfo();
      this.log('manual_pairing', data.address, initialInfo);
      if (initialInfo instanceof Error || !initialInfo || !initialInfo.deviceID) {
        throw new Error(`No Ohmigo found at ${data.address}: ${initialInfo && initialInfo.message ? initialInfo.message : 'no device info'}`);
      }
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
