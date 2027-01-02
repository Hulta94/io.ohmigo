'use strict';

const { Device } = require('homey');
const {
  sleep, checkCapabilities, setCapabilityValuesInterval, clearIntervals, formatUptime,
} = require('../lib/helpers');
const OhmOnWifiAPI = require('../lib/ohmonwifi');

// Failed polls in a row before a device that was available is shown as unavailable.
const MAX_FAILED_POLLS = 3;

module.exports = class mainDevice extends Device {

  /**
   * onInit is called when the device is initialized.
   */
  async onInit() {
    this.log(`${this.getName()} - onInit`);
    this.setUnavailable(`Initializing ${this.getName()}`).catch(() => {});

    const settings = this.getSettings();
    this.api = new OhmOnWifiAPI();
    this.api.protocol = 'http';
    this.api.host = settings.address;
    this.interval = settings.interval * 1000;
    this.uptimeUpdate = true; // Update uptime only every second interval

    await checkCapabilities(this);

    try {
      // Plus and G2 have no range settings: the first poll replaces the wide default with the device's range.
      const { min_temp: min = -50, max_temp: max = 70 } = settings;
      await this.setCapabilityOptions('target_temperature', { min, max });
      await this.setCapabilityListeners();
    } catch (error) {
      this.log(`${this.getName()} - onInit error: ${error}`);
      this.setUnavailable(`Init error - ${error}`).catch(() => {});
    }
    // Always start polling, also when the setup above failed or the device is offline:
    // a successful poll makes the device available again.
    await this.setCapabilityValues(true);
    setCapabilityValuesInterval(this, this.interval);

    this.log(`${this.getName()} - onInit done`);
  }

  /**
   * onAdded is called when the user adds the device, called just after pairing.
   */
  async onAdded() {
    // Sensor type and firmware are synced to settings by the first poll in onInit.
    this.log(`${this.getName()} - onAdded`);
  }

  /**
   * onSettings is called when the user updates the device's settings.
   * @param {object} event the onSettings event data
   * @param {object} event.oldSettings The old settings object
   * @param {object} event.newSettings The new settings object
   * @param {string[]} event.changedKeys An array of keys changed since the previous version
   * @returns {Promise<string|void>} return a custom message that will be displayed
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    this.log(`${this.getName()} - onSettings: ${JSON.stringify(changedKeys)}`);
    // The G2 has no command for its temperature range. Checked first, so nothing is applied when it is refused.
    if (this.api.g2 && (changedKeys.includes('min_temp') || changedKeys.includes('max_temp'))) {
      throw new Error(this.homey.__('g2_fixed_range'));
    }
    if (changedKeys.includes('address')) {
      this.api.host = newSettings.address;
    }
    if (changedKeys.includes('relay_title') && this.hasCapability('onoff')) {
      await this.setRelayOptions(newSettings.relay_title);
    }
    if (changedKeys.includes('outdoor_as_actual')) {
      await this.useOutdoorCapability(newSettings.outdoor_as_actual);
    }
    if (changedKeys.includes('interval')) {
      try {
        await clearIntervals(this);
        this.interval = newSettings.interval * 1000;
        setCapabilityValuesInterval(this, this.interval);
      } catch (error) {
        this.log(`${this.getName()} - onSettings - error clearing intervals => `, error);
      }
    }
    const typeChanged = changedKeys.includes('type')
      || (changedKeys.includes('custom_table') && newSettings.type === 'custom');
    if (typeChanged) {
      this.log(`${this.getName()} - onSettings - type: ${newSettings.type}`);
      // Throws on an invalid custom table, Homey then shows the error and keeps the old settings.
      await this.applySensorType(newSettings.type, newSettings.custom_table);
    }
    // A failed call throws: Homey shows the error and keeps the old settings.
    if (changedKeys.includes('min_temp')) {
      this.log(`${this.getName()} - onSettings - min_temp: ${newSettings.min_temp}`);
      await this.api.setConfigMinTemp(newSettings.min_temp);
    }
    if (changedKeys.includes('max_temp')) {
      this.log(`${this.getName()} - onSettings - max_temp: ${newSettings.max_temp}`);
      await this.api.setConfigMaxTemp(newSettings.max_temp);
    }
    if (changedKeys.includes('min_temp') || changedKeys.includes('max_temp')) {
      await this.setCapabilityOptions('target_temperature', { min: newSettings.min_temp, max: newSettings.max_temp })
        .catch((error) => this.log(`${this.getName()} - target_temperature options error: ${error}`));
    }
    this.log(`${this.getName()} - onSettings done`);
  }

  /**
   * onRenamed is called when the user updates the device's name.
   * This method can be used this to synchronise the name to the device.
   * @param {string} name The new name
   */
  async onRenamed(name) {
    this.log(`${this.getName()} - onRenamed`);
  }

  /**
   * onDeleted is called when the user deleted the device.
   */
  async onDeleted() {
    this.log(`${this.getName()} - onDeleted`);
    clearIntervals(this);
  }

  /**
   * onUninit is called when the app stops or restarts.
   */
  async onUninit() {
    clearIntervals(this);
  }

  /**
   * Return a truthy value here, if the discovery result matches your device.
   */
  onDiscoveryResult(discoveryResult) {
    this.log(`${this.getName()} - discovered - result: ${discoveryResult.id}.`);
    return discoveryResult.id === this.getData().id;
  }

  /**
   * Method is called once, when the device has been found (onDiscoveryResult returned true)
   */
  async onDiscoveryAvailable(discoveryResult) {
    this.log(`${this.getName()} - available - result: ${discoveryResult.address}.`);
    this.log(`${this.getName()} - type: ${discoveryResult.txt.devicetype}.`);
    try {
      await this.setAvailable();
    } catch (error) {
      this.log(`${this.getName()} - onDiscoveryAvailable - error: ${error}`);
    }
  }

  /**
   * Method is called on the IP address changes.
   * Store the new address in settings for.
   */
  onDiscoveryAddressChanged(discoveryResult) {
    this.log(`${this.getName()} - changed - result: ${discoveryResult.address}.`);
    this.log(`${this.getName()} - type: ${discoveryResult.txt.devicetype}.`);
    // Update your connection details here, reconnect when the device is offline
    this.api.host = discoveryResult.address;
    this.setSettings({ address: this.api.host })
      .catch((error) => this.log(`${this.getName()} - address setting error: ${error}`));
    this.setAvailable().catch(() => {});
  }

  /**
   * Method is called when the device has been found again, not when it is lost.
   * If the device is unavailable, poll it now instead of waiting for the next interval.
   */
  onDiscoveryLastSeenChanged(discoveryResult) {
    this.log(`${this.getName()} - seen again - result: ${discoveryResult.address}.`);
    if (this.onPollInterval && this.getAvailable() === false) this.setCapabilityValues();
  }

  /**
   * Capability Listeners for UI actions
   */
  async setCapabilityListeners() {
    this.registerCapabilityListener('target_temperature', this.onCapability_TARGET_TEMPERATURE.bind(this));
    if (this.hasCapability('onoff')) await this.registerRelayListener();
  }

  /**
   * Set a numeric value for a capability that only some models report (G2),
   * adding the capability the first time a number is seen.
   * @param {string} key
   * @param {string|number} raw Value from the device, skipped when not a number
   * @param {boolean} check
   * @param {object} options Capability options, all in one call: a new call replaces the earlier ones
   */
  async setOptionalValue(key, raw, check, options) {
    const value = parseFloat(raw);
    if (!Number.isFinite(value)) return;
    if (!this.hasCapability(key)) {
      await this.addCapability(key);
      await this.setCapabilityOptions(key, options);
    }
    await this.setValue(key, value, check);
  }

  /**
   * The measured outdoor temperature is either the device's actual temperature (measure_temperature,
   * also used for the zone temperature) or only an extra sensor value (measure_temperature.outdoor).
   * Adds the chosen capability, moves the value and removes the other one.
   * @param {boolean} asActual The outdoor_as_actual setting, on unless explicitly false
   * @param {boolean} add Add the capability also when the device has neither yet
   * @returns {string} The capability in use
   */
  async useOutdoorCapability(asActual, add = false) {
    const actual = 'measure_temperature';
    const sensor = 'measure_temperature.outdoor';
    const [key, other] = asActual === false ? [sensor, actual] : [actual, sensor];
    const move = this.hasCapability(other);
    if (!this.hasCapability(key) && (add || move)) {
      await this.addCapability(key);
      await this.setCapabilityOptions(key, {
        title: { en: 'Sensor input temperature', sv: 'Givarens temperatur' },
      });
      if (move) await this.setCapabilityValue(key, this.getCapabilityValue(other));
    }
    if (move) await this.removeCapability(other);
    return key;
  }

  /**
   * AUX sensor (G2 firmware 1.1.1+ with the AUX hardware option), measured in both ACTIVE and
   * BYPASS. The capability is added at the first valid reading and is emptied when the
   * sensor stops giving one, so a stale temperature is never shown.
   * @param {object} device Device info
   * @param {boolean} check
   */
  async updateAuxTemperature(device, check) {
    if (this.api.model === 'plus') return; // Plus has no AUX input
    const key = 'measure_temperature.aux';
    const raw = device.aux_available === false ? NaN : parseFloat(device.aux_temperature);
    const value = Number.isFinite(raw) ? raw : null;
    if (!this.hasCapability(key)) {
      if (value === null) return;
      await this.addCapability(key);
      await this.setCapabilityOptions(key, {
        title: { en: 'AUX temperature', sv: 'AUX-temperatur' },
      });
    }
    await this.setValue(key, value, check);
  }

  /**
   * Send a sensor type to the device.
   * @param {string} type TYPE 1-33, or 'custom' to use the custom table (G2 only)
   * @param {string} table Custom table text, used when type is 'custom'
   */
  async applySensorType(type, table = '') {
    if (type === 'custom') {
      if (!this.api.g2) throw new Error('A custom table is not supported on generation 1.');
      return this.api.setType(OhmOnWifiAPI.parseCustomTable(table));
    }
    if (this.api.g2) return this.api.setType(type);
    return this.api.setTemperature(this.getCapabilityValue('target_temperature'), type);
  }

  /**
   * Relay button name (from the relay_title setting) and Insights names.
   * @param {string} name
   */
  async setRelayOptions(name) {
    const title = (name || '').trim()
      ? name.trim()
      : { en: 'Active (off = bypass)', sv: 'Aktiv (av = bypass)' };
    await this.setCapabilityOptions('onoff', {
      title,
      insightsTitleTrue: { en: 'Active', sv: 'Aktiv' },
      insightsTitleFalse: { en: 'Bypass', sv: 'Bypass' },
    }).catch((error) => this.log(`${this.getName()} - onoff options error: ${error}`));
  }

  /**
   * Relay listener (G2 only), registered once the onoff capability exists.
   */
  async registerRelayListener() {
    if (this.relayListener) return;
    this.relayListener = true;
    // Set every start so devices that already have onoff get the names too.
    await this.setRelayOptions(this.getSettings().relay_title);
    this.registerCapabilityListener('onoff', async (value) => {
      this.log(`${this.getName()} - onCapability_ONOFF: ${value}`);
      // Applies to the app and to flows. The relay can still be switched on the device's own page.
      if (this.getSettings().relay_lock === true) throw new Error(this.homey.__('relay_locked'));
      await this.api.setRelay(value);
    });
  }

  /**
   * @description onCapability TARGET_TEMPERATURE
   * @param {number} value
   */
  async onCapability_TARGET_TEMPERATURE(value) {
    this.log(`${this.getName()} - onCapability_TARGET_TEMPERATURE: ${value}`);
    // Throws when the device does not ack: the app shows the error and the value reverts.
    await this.setTargetTemperature(value);
  }

  /**
   * Send a target temperature to the device and fire the changed trigger.
   * @param {number} value
   */
  async setTargetTemperature(value) {
    const settings = this.getSettings();
    let sensorType = settings.type;
    // G2 keeps its type, it is only sent when the type setting changes.
    // Nor is it sent when the device has a type we don't know, that would replace it.
    if (this.unlistedType || sensorType === 'custom' || this.api.g2) sensorType = null;
    const oldValue = this.getCapabilityValue('target_temperature');
    await this.api.setTemperature(value, sensorType);
    if (oldValue !== value) await this.triggerFlows('target_temperature', value);
  }

  /**
   * Flow action: set the device and show the new value right away.
   * @param {number} value
   */
  async setTargetTemperatureFromFlow(value) {
    await this.setTargetTemperature(value);
    await this.setCapabilityValue('target_temperature', value)
      .catch((error) => this.log(`${this.getName()} - setCapabilityValue error: ${error}`));
  }

  /**
   * Fire the app's "changed" trigger cards.
   * Not output_temperature: Homey fires output_temperature_changed itself when that custom
   * capability changes, so firing it here too would run flows twice.
   * @param {string} key Capability
   * @param {number} value New value
   */
  async triggerFlows(key, value) {
    try {
      if (key === 'measure_temperature.aux' && value !== null) {
        await this.homey.flow.getDeviceTriggerCard('aux_temperature_changed')
          .trigger(this, { aux_temperature: value });
      } else if (key === 'target_temperature') {
        await this.homey.flow.getTriggerCard('target_temperature_changed')
          .trigger({ target_temperature: value });
      }
    } catch (error) {
      this.log(`${this.getName()} - trigger ${key} error: ${error}`);
    }
  }

  /**
   * Main info and config update from device poll.
   */
  async setCapabilityValues(check = false) {
    try {
      const deviceInfo = await this.api.getInfo();
      // getInfo/getConfig return (not throw) an Error when the device can't be read.
      if (deviceInfo instanceof Error) {
        throw new Error(deviceInfo.errno !== undefined
          ? `${deviceInfo.code} ${deviceInfo.address}:${deviceInfo.port}`
          : deviceInfo.message);
      }
      // G2 has everything in /info, don't ask for it twice.
      const deviceConfig = this.api.g2 ? deviceInfo : await this.api.getConfig();
      if (deviceConfig instanceof Error) throw deviceConfig;
      this.log(`deviceInfo: ${typeof deviceInfo} ${JSON.stringify(deviceInfo)}`);
      this.log(`deviceConfig: ${typeof deviceConfig} ${JSON.stringify(deviceConfig)}`);
      if (deviceInfo && deviceConfig) {
        this.failedPolls = 0;
        if (this.getAvailable() === false) this.setAvailable();
        const device = { ...deviceInfo, ...deviceConfig };
        const settings = this.getSettings();
        // this.log(`${this.getName()} - setCapabilityValues - device => `, deviceInfo);

        // Update settable temperature range and current temperature setting
        this.updateCapabilityOptions('target_temperature', { min: Number(device.min_temp), max: Number(device.max_temp) });
        await this.setValue('target_temperature', Number(device.temperature), check);
        await this.setValue('output_temperature', Number(device.temperature), check);
        await this.setValue('output_resistance', Number(device.resistance), check);
        await this.setValue('measure_type', `${settings.type} - ${device.type_name}`, check);

        // G2 reads the real sensor it is connected to ("Sensor read value" on the device page).
        // In BYPASS mode or while the sensor is disconnected the G2 reports "nan": the value is
        // emptied so a stale temperature is never shown. setValue skips a missing capability.
        const outdoor = parseFloat(device.outdoor_temperature);
        const hasOutdoor = Number.isFinite(outdoor);
        const outdoorKey = await this.useOutdoorCapability(settings.outdoor_as_actual, hasOutdoor);
        await this.setValue(outdoorKey, hasOutdoor ? outdoor : null, check);

        await this.updateAuxTemperature(device, check);

        // G2 relay: ON = ACTIVE, OFF = BYPASS.
        if (device.relay === 'ON' || device.relay === 'OFF') {
          if (!this.hasCapability('onoff')) await this.addCapability('onoff');
          await this.registerRelayListener();
          await this.setValue('onoff', device.relay === 'ON', check);
        }

        // G2 diagnostics.
        await this.setOptionalValue('measure_signal_strength', device.rssi, check, {
          title: { en: 'WiFi signal', sv: 'WiFi-signal' },
          units: { en: 'dBm' },
          decimals: 0,
        });
        await this.setOptionalValue('measure_temperature.chip', device.chip_temp, check, {
          title: { en: 'Chip temperature', sv: 'Chiptemperatur' },
        });

        // Update uptime information
        if (this.uptimeUpdate) {
          // Firmware 2.x has "boottime" instead of "uptime".
          const uptime = device.uptime !== null && device.uptime !== undefined
            ? String(device.uptime)
            : formatUptime(device.boottime, this.homey.clock.getTimezone());
          if (uptime !== null) await this.setValue('measure_uptime', uptime, check);
          this.uptimeUpdate = false;
        } else {
          this.uptimeUpdate = true;
        }

        this.log(`deviceType: OLD ${typeof settings.type} ${settings.type} NEW ${typeof device.type} ${device.type}`);
        // Update firmware and sensortype to settings if needed
        if (String(device.type).includes('=')) {
          // G2 custom table, reported as "t=r&t=r&...".
          const current = String(settings.custom_table || '').trim().split(/[\s,;&]+/).join('&');
          if (settings.type !== 'custom' || current !== device.type) {
            // A G2 on the generation 1 driver has no custom table setting: must not make it unavailable.
            await this.setSettings({ type: 'custom', custom_table: device.type.split('&').join(' ') })
              .catch((error) => this.log(`${this.getName()} - custom table not stored: ${error}`));
          }
        } else if (device.type !== settings.type) {
          // Homey refuses a type that isn't in the dropdown. That must not make the device unavailable.
          try {
            await this.setSettings({ type: device.type });
            this.unlistedType = false;
          } catch (error) {
            this.unlistedType = true;
            this.log(`${this.getName()} - sensor type ${device.type} not stored: ${error}`);
          }
        } else this.unlistedType = false;
        if (device.firmware !== settings.firmware) await this.setSettings({ firmware: device.firmware });
      }
    } catch (error) {
      this.failedPolls = (this.failedPolls || 0) + 1;
      this.log(`${this.getName()} - setCapabilityValues - failed poll ${this.failedPolls}: ${error}`);
      // A weak WiFi loses a poll now and then: keep the last values until several in a row have failed.
      if (!check && this.failedPolls < MAX_FAILED_POLLS && this.getAvailable() !== false) return;
      this.setUnavailable(`Device offline - ${error}`).catch(() => {});
    }
  }

  /**
   * Set capability options when needed.
   * @param {string} key
   * @param {object} newOptions
   */
  async updateCapabilityOptions(key, newOptions) {
    if (this.hasCapability(key)) {
      try {
        const oldOptions = this.getCapabilityOptions(key);
        let update = false;
        Object.entries(newOptions).forEach((entry) => {
          const [opt, value] = entry;
          if (oldOptions[opt] !== value && oldOptions[opt] !== undefined) {
            this.log(`${this.getName()} - updateCapabilityOptions - ${key} - oldValue=${oldOptions[opt]}, newValue=${value}`);
            update = true;
          }
        });
        if (update) {
          this.log(`${this.getName()} - updateCapabilityOptions - ${key} - updateOpts => `, newOptions);
          this.setCapabilityOptions(key, newOptions);
        }
      } catch (error) {
        this.log(`${this.getName()} - updateCapabilityOptions - error: ${error}`);
      }
    }
  }

  /**
   * Set capability value and trigger flow cards if needed.
   */
  async setValue(key, value, firstRun = false, delay = 10) {
    if (this.hasCapability(key)) {
      let oldVal;
      try {
        oldVal = await this.getCapabilityValue(key);
      } catch (error) {
        this.log(`${this.getName()} - setValue - error getting old value: ${error}`);
        oldVal = undefined;
      }

      if (oldVal !== value) {
        this.log(`${this.getName()} - oldValue=${oldVal}, newValue=${value} => ${key}`);
      }

      if (delay) await sleep(delay);

      try {
        await this.setCapabilityValue(key, value);
        if (!firstRun && oldVal !== value && oldVal !== null && oldVal !== undefined) {
          await this.triggerFlows(key, value);
        }
      } catch (error) {
        this.log(`${this.getName()} - setValue - error: ${error}`);
      }

      //
      // Capability triggers
      //

      // Boolean capabilities where id starts with 'is_'.
      // if (typeof value === 'boolean' && key.startsWith('is_') && oldVal !== value && !firstRun) {
      //   const newKey = key.replace(/\./g, '_');
      //   const { triggers } = this.homey.manifest.flow;
      //   const triggerExists = triggers.find((trigger) => trigger.id === `${newKey}_changed`);

      //   if (triggerExists) {
      //     await this.homey.flow
      //       .getDeviceTriggerCard(`${newKey}_changed`)
      //       .trigger(this, { [`${key}`]: value })
      //       .catch(this.error)
      //       .then(this.log(`[Device] ${this.getName()} - setValue ${newKey}_changed - Triggered: "${newKey} | ${value}"`));
      //   }
      // }

      // Number capabilities.
      // if (typeof value === 'number' && key.startsWith('num_') && oldVal !== value && !firstRun) {
      //   const newKey = key.replace(/\./g, '_');
      //   const { triggers } = this.homey.manifest.flow;
      //   const triggerExists = triggers.find((trigger) => trigger.id === `${newKey}_changed`);

      //   if (triggerExists) {
      //     await this.homey.flow
      //       .getDeviceTriggerCard(`${newKey}_changed`)
      //       .trigger(this, { [`${key}`]: value })
      //       .catch(this.error)
      //       .then(this.log(`[Device] ${this.getName()} - setValue ${newKey}_changed - Triggered: "${newKey} | ${value}"`));
      //   }
      // }
    }
  }

};
