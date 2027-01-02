# Ohmigo - Ohmonwifi

OHMIGO® Ohm On WiFi can send resistance as an output signal and can replace your current temperature sensor. It is available in three models, each with its own entry when you add a device: Ohmonwifi (generation 1), Ohmonwifi Plus and Ohmonwifi G2.

In almost all types of control systems there are sensors that detect and control the current temperature.

What if one could easily replace such a temperature sensor with a new type of component that can simulate any temperature and that can be connected to the internet?

## Ohm On WiFi G2

Choose Ohmonwifi G2 when you add the device. A G2 that was added before the models were split keeps working and does not need to be added again. Besides temperature control the app supports:

- Relay on/off (on = ACTIVE, off = BYPASS), with a setting that locks it in Homey
- The measured outdoor temperature, shown as the device's actual temperature or only as an extra sensor value
- The optional AUX temperature sensor, with a flow trigger
- Custom temperature to resistance tables

The outdoor reading is only accurate for some sensor types, see `/deviceinfo` on the device.

## Tests

`npm test` runs the app on a stub Homey SDK against a fake Ohmigo. `node test/run.js <ip>` also reads (never writes) a real device.
