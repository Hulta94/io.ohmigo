'use strict';

const self = module.exports;

/**
 * @description Wait for a number of milliseconds
 * @param {number} ms - Number of milliseconds to wait
 * @returns {Promise} Promise
 */
exports.sleep = async function(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

/**
 * @description Check if Capabilities has changed and update them
 * @param {Object} ctx - Homey context
 * @returns {Object} deviceCapabilities - Device Capabilities
 */
exports.checkCapabilities = async function(ctx) {
  try {
    const driverManifest = ctx.driver.manifest;
    const driverCapabilities = driverManifest.capabilities;
    const deviceCapabilities = ctx.getCapabilities();

    ctx.log(`${ctx.getName()} - checkCapabilities for`, driverManifest.id);
    ctx.log(`${ctx.getName()} - Found capabilities =>`, deviceCapabilities);

    await self.updateCapabilities(ctx, driverCapabilities, deviceCapabilities);

    return deviceCapabilities;
  } catch (error) {
    ctx.log(error);
  }
};

/**
 * @description Update the Capabilities discovered with checkCapabilities()
 * @param {Object} ctx - Homey context
 * @param {Array} driverCapabilities - Capabilities from the driver
 * @param {Array} deviceCapabilities - Capabilities from the device
 */
exports.updateCapabilities = async function(ctx, driverCapabilities, deviceCapabilities) {
  try {
    const newC = driverCapabilities.filter((d) => !deviceCapabilities.includes(d));
    // These are added at runtime for G2 devices only, keep them.
    const optional = ['measure_temperature', 'measure_temperature.outdoor', 'measure_temperature.aux', 'measure_temperature.chip', 'measure_signal_strength', 'onoff'];
    const oldC = deviceCapabilities.filter((d) => !driverCapabilities.includes(d) && !optional.includes(d));

    ctx.log(`${ctx.getName()} - Got old capabilities =>`, oldC);
    ctx.log(`${ctx.getName()} - Got new capabilities =>`, newC);

    for (const c of oldC) {
      ctx.log(`${ctx.getName()} - updateCapabilities => Remove `, c);
      await ctx.removeCapability(c).catch((error) => ctx.log(`Remove ${c} failed: ${error}`));
    }
    for (const c of newC) {
      ctx.log(`${ctx.getName()} - updateCapabilities => Add `, c);
      await ctx.addCapability(c).catch((error) => ctx.log(`Add ${c} failed: ${error}`));
    }
  } catch (error) {
    ctx.log(error);
  }
};

/**
 * @description Uptime text from a boot time. Firmware 2.x reports "boottime"
 * ("YYYY-MM-DD HH:MM:SS", device local time) instead of "uptime".
 * @param {string} boottime - Boot time from the device
 * @param {string} timeZone - IANA time zone the device clock runs in (Homey's)
 * @param {number} now - Current time in ms
 * @returns {string|null} e.g. "47d 11h 5m", null when boottime is missing or not plausible
 */
exports.formatUptime = function(boottime, timeZone, now = Date.now()) {
  const m = String(boottime || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m || Number(m[1]) < 2020) return null; // clock not set (no NTP yet)
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  const seconds = Math.floor((now - (asUtc - self.timeZoneOffset(asUtc, timeZone))) / 1000);
  if (!(seconds >= 0)) return null;
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const min = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h ${min}m` : `${h}h ${min}m`;
};

/**
 * @description Offset in ms of a time zone from UTC at a given time.
 * @param {number} ts - Time in ms
 * @param {string} timeZone - IANA time zone
 * @returns {number} Offset in ms, 0 when the zone is unknown
 */
exports.timeZoneOffset = function(ts, timeZone) {
  try {
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ts)).forEach((part) => {
      parts[part.type] = part.value;
    });
    const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
    return local - Math.floor(ts / 1000) * 1000;
  } catch (error) {
    return 0;
  }
};

/**
 * @description Polling interval to update the device capability values
 * @param {Object} ctx - Homey context
 * @param {number} ms - Number of milliseconds for interval
 */
exports.setCapabilityValuesInterval = async function(ctx, ms) {
  try {
    ctx.log(`${ctx.getName()} - onPollInterval =>`, ms);
    ctx.onPollInterval = setInterval(ctx.setCapabilityValues.bind(ctx), ms);
  } catch (error) {
    ctx.setUnavailable(error).catch(() => {});
    ctx.log(error);
  }
};

/**
 * @description Clear all intervals
 * @param {Object} ctx - Homey context
 */
exports.clearIntervals = async function(ctx) {
  try {
    ctx.log(`${ctx.getName()} - clearIntervals`);
    clearInterval(ctx.onPollInterval);
  } catch (error) {
    ctx.log(error);
  }
};
