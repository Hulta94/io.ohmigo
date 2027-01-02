'use strict';

const http = require('http.min');

module.exports = class ohmOnWifi {

  /**
   * @description GET a path on the device. Throws on connection errors and non-200 answers.
   *
   * @param {String} path Path with query, e.g. "/AT/?T=21"
   * @param {Boolean} json Parse the body as JSON (http.min rejects non-JSON bodies)
   * @returns {Object} Parsed JSON body (or raw body when not JSON)
   */
  async request(path, json = true) {
    const result = await http({
      uri: `${this.protocol}://${this.host}${path}`,
      json,
    });
    const status = result.response && result.response.statusCode;
    if (status !== 200) {
      throw new Error(`${path.split('?')[0]} failed (HTTP ${status})`);
    }
    return result.data;
  }

  /**
   * @description Throw unless the device answered {"ack":"ok"}.
   *
   * @param {Object} data Response body
   * @returns {Object} data with ack trimmed
   */
  static checkAck(data) {
    const ack = String(data && typeof data === 'object' ? data.ack : data).replace(/[\r\n]/g, '').trim();
    if (ack !== 'ok') throw new Error(`Device answered: ${ack}`);
    data.ack = ack;
    return data;
  }

  /**
   * @description Model from the /info answer. Generation 1 has no "product", G2 has "ohmonwifiG2".
   * What a Plus reports is not known yet: any other product, or a name with "plus", counts as one.
   *
   * @param {Object} info /info answer
   * @returns {String} 'gen1', 'plus' or 'g2'
   */
  static modelOf(info) {
    const product = String(info.product || '');
    if (/^ohmonwifiG2/i.test(product)) return 'g2';
    if (product || /plus/i.test(info.deviceName || '')) return 'plus';
    return 'gen1';
  }

  /**
   * @description Plus only: does it have the generation 1 commands (/getconfig, /copydefault)
   * or the G2 ones? Read-only. Throws when the device can't be reached, it is then asked again.
   *
   * @returns {Boolean} true for the generation 1 commands
   */
  async hasGetConfig() {
    const result = await http({ uri: `${this.protocol}://${this.host}/getconfig` });
    if (!result.response || result.response.statusCode !== 200) return false;
    try {
      const data = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
      return Boolean(data && typeof data === 'object' && 'min_temp' in data);
    } catch (error) {
      return false;
    }
  }

  /**
   * @description Get device info. Returns (does not throw) an Error when the device can't be read.
   *
   * @returns {Object|Error} Device info: deviceName, deviceID, deviceIP, firmware, uptime, temp, rout, type, type_name
   */
  async getInfo() {
    try {
      const result = await http({
        uri: `${this.protocol}://${this.host}/info`,
        json: true,
      });

      if (!result.data || typeof result.data !== 'object') {
        throw new Error(`Unexpected /info response (HTTP ${result.response && result.response.statusCode})`);
      }
      // G2 firmware (product "ohmonwifiG2") has no /getconfig or /copydefault;
      // /info holds temperature, resistance, min_temp, max_temp and type.
      this.model = ohmOnWifi.modelOf(result.data);
      if (this.model === 'plus') {
        if (this.g2 === undefined) this.g2 = !(await this.hasGetConfig());
      } else this.g2 = this.model === 'g2';

      // Define the expected properties
      const expectedProperties = [
        'deviceName',
        'deviceID',
        'deviceIP',
        'firmware',
        'uptime',
        'temp',
        'rout',
        'type',
        'type_name',
      ];

      // Iterate over expected properties and set them to null if missing
      expectedProperties.forEach((property) => {
        if (!(property in result.data)) {
          result.data[property] = null;
        }
      });

      return result.data;
    } catch (error) {
      return error;
    }
  }

  /**
   * @description Get device configuration. Returns (does not throw) an Error when the device can't be read.
   *
   * @returns {Object|Error} Device config: device_name, min_temp, max_temp
   */
  async getConfig() {
    try {
      if (this.g2) return await this.getInfo();
      const data = await this.request('/getconfig');
      if (!data || typeof data !== 'object') throw new Error('Unexpected /getconfig response');
      return data;
    } catch (error) {
      return error;
    }
  }

  /**
   * @description Set device name
   *
   * @param {String} device_name Device name
   * @returns {Object} result
   */
  async setConfigName(device_name) {
    return this.request(`/setconfig/?device_name=${encodeURIComponent(device_name)}`);
  }

  /**
   * @description Configure minimum temperature
   *
   * @param {String} min_temp Minimum temperature
   * @returns {Object} result
   */
  async setConfigMinTemp(min_temp) {
    return this.request(`/setconfig/?min_temp=${encodeURIComponent(min_temp)}`);
  }

  /**
   * @description Configure maximum temperature
   *
   * @param {String} max_temp Maximum temperature
   * @returns {Object} result
   */
  async setConfigMaxTemp(max_temp) {
    return this.request(`/setconfig/?max_temp=${encodeURIComponent(max_temp)}`);
  }

  /**
   * @description G2 only: set the sensor type, either a built-in TYPE (1-33)
   * or a custom table string "t=r&t=r&..." (see parseCustomTable).
   *
   * @param {String} type TYPE number or custom table
   * @returns {Object} Device info after the change
   */
  async setType(type) {
    const custom = String(type).includes('=');
    const query = custom ? type : `TYPE=${type}`;
    const result = await http({
      uri: `${this.protocol}://${this.host}/type/?${query}`,
      json: true,
    });
    const status = result.response && result.response.statusCode;
    if (status !== 200 || !result.data || typeof result.data !== 'object') {
      throw new Error(`Setting sensor type failed (HTTP ${status})`);
    }
    if (custom ? !String(result.data.type).includes('=') : String(result.data.type) !== String(type)) {
      throw new Error(`Device kept sensor type ${result.data.type}`);
    }
    return result.data;
  }

  /**
   * @description Parse a custom temperature -> resistance table, same rules as the
   * G2 setup page: exactly 21 pairs "temp=ohm", temp an integer -100..100 (unique),
   * resistance 68..9000000 ohm with at most 2 decimals. Pairs may be separated by
   * &, comma, semicolon, spaces or new lines.
   *
   * @param {String} text Table text
   * @returns {String} Table in device format "t=r&t=r&..."
   */
  static parseCustomTable(text) {
    const pairs = String(text || '').trim().split(/[\s,;&]+/).filter(Boolean);
    if (pairs.length !== 21) {
      throw new Error(`Custom table needs exactly 21 pairs (temp=ohm), got ${pairs.length}`);
    }
    const seen = new Set();
    for (const pair of pairs) {
      const match = pair.match(/^(-?\d+)=(\d+(?:\.\d{1,2})?)$/);
      if (!match) throw new Error(`Invalid pair "${pair}", use temp=ohm, e.g. -10=25800`);
      const t = Number(match[1]);
      const r = Number(match[2]);
      if (t < -100 || t > 100) throw new Error(`Temperature ${t} outside -100..100`);
      if (r < 68 || r > 9000000) throw new Error(`Resistance ${r} outside 68..9000000 ohm`);
      if (seen.has(t)) throw new Error(`Temperature ${t} appears twice`);
      seen.add(t);
    }
    return pairs.join('&');
  }

  /**
   * @description G2 only: set relay. ON = ACTIVE (Ohmigo drives the output),
   * OFF = BYPASS (the physical sensor is connected straight to the heat pump).
   * Newer firmware (seen in 1.1.1) has /relay/?state=ON|OFF. Older firmware answers 404
   * there and only has /toggle, which is used when the state differs.
   * The result is read back from /info.
   *
   * @param {Boolean} on Desired relay state
   * @returns {String} New relay state, "ON" or "OFF"
   */
  async setRelay(on) {
    const state = on ? 'ON' : 'OFF';
    const readRelay = async () => {
      const info = await this.getInfo();
      if (info instanceof Error) throw info;
      return info.relay;
    };
    const result = await http({ uri: `${this.protocol}://${this.host}/relay/?state=${state}` });
    const status = result.response && result.response.statusCode;
    if (status === 404) {
      if (await readRelay() !== state) await this.request('/toggle', false);
    } else if (status !== 200) {
      throw new Error(`/relay/ failed (HTTP ${status})`);
    }
    const relay = await readRelay();
    if (relay !== state) throw new Error(`Relay did not switch, still ${relay}`);
    return relay;
  }

  /**
   * @description Set Rout to resistance in ohms. Throws unless the device acks.
   *
   * @param {Number} r Resistance in ohms
   * @returns {Object} result
   */
  async setRoutResistance(r) {
    const data = await this.request(this.g2 ? `/AT/?R=${r}` : `/setconfig/?rout=${r}`);
    return ohmOnWifi.checkAck(data);
  }

  /**
   * @description Set the temperature in °C using default Temperature - resistance table.
   * Throws unless the device acks.
   *
   * @param {Number} t Temperature in °C using default Temperature - resistance table
   * @param {Number} type Sensor type as Ohmigo TTL (see ohmOnWifi.sensorTypes)
   * @returns {Object} result
   */
  async setTemperature(t, type = null) {
    let path = `/AT/?T=${t}`;
    if (type !== null && this.g2) {
      await this.request(`/type/?TYPE=${type}`, false);
    } else if (type !== null) {
      path += `&TYPE=${type}`;
      await this.request(`/copydefault/?TYPE=${type}`, false);
    }
    const data = await this.request(path);
    return ohmOnWifi.checkAck(data);
  }

};
