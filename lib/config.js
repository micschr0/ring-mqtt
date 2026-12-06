import chalk from 'chalk'
import fs from 'fs'
import { readFile } from 'fs/promises'
import { dirname } from 'path'
import { fileURLToPath } from 'url'
import { mqttOptions } from './mqtt-options.js'
import debugModule from 'debug'
const debug = debugModule('ring-mqtt')

export default new class Config {
    constructor() {
        this.data = new Object()
        process.env.RUNMODE = process.env.hasOwnProperty('RUNMODE') ? process.env.RUNMODE : 'standard'
        debug(`Detected runmode: ${process.env.RUNMODE}`)
        this.ready = this.init().catch(() => {
            console.error('Ring-MQTT could not read valid options or MQTT TLS settings.')
            process.exit(1)
        })
    }

    async init() {
        switch (process.env.RUNMODE) {
            case 'docker':
                this.file = '/data/config.json'
                if (fs.existsSync(this.file)) {
                    await this.loadConfigFile()
                } else {
                    debug(chalk.red(`No configuration file found at ${this.file}`))
                    debug(chalk.red('Please map a persistent volume to this location and place a configuration file there.'))
                    process.exit(1)
                }
                break;
            case 'addon':
                this.file = '/data/options.json'
                await this.loadConfigFile()
                break;
            default: {
                const configPath = dirname(fileURLToPath(new URL('.', import.meta.url)))+'/'
                this.file = (process.env.RINGMQTT_CONFIG) ? configPath+process.env.RINGMQTT_CONFIG : configPath+'config.json'
                await this.loadConfigFile()
            }
        }

        // If there's still no configured settings, force some defaults.
        this.data.ring_topic = this.data.hasOwnProperty('ring_topic') ? this.data.ring_topic : 'ring'
        this.data.hass_topic = this.data.hasOwnProperty('hass_topic') ? this.data.hass_topic : 'homeassistant/status'
        this.data.enable_cameras = this.data.hasOwnProperty('enable_cameras') ? this.data.enable_cameras : true
        this.data.enable_modes = this.data.hasOwnProperty('enable_modes') ? this.data.enable_modes : false
        this.data.enable_panic = this.data.hasOwnProperty('enable_panic') ? this.data.enable_panic : false
        this.data.disarm_code = this.data.hasOwnProperty('disarm_code') ? this.data.disarm_code : ''

        this.configureMqtt(process.env.RUNMODE === 'addon')
    }

    // Create CONFIG object from file or envrionment variables
    async loadConfigFile() {
        debug('Configuration file: '+this.file)
        try {
            this.data = JSON.parse(await readFile(this.file))
        } catch {
            debug(chalk.red('Configuration file could not be read, check that it exist and is valid.'))
            process.exit(1)
        }
    }

    configureMqtt(discover) {
        if (discover) this.doMqttDiscovery()
        const url = new URL(this.data.mqtt_url)
        const { username, password } = url

        // MQTT.js splits combined URL auth at the first colon after decoding it.
        url.username = ''
        url.password = ''
        const options = mqttOptions(url.href, this.data.mqtt_options)
        if (!options.auth) {
            if (username || password) options.username = decodeURIComponent(username)
            if (password) options.password = decodeURIComponent(password)
        }
        this.data.mqtt_url = url.href
        this.data.brokerOptions = options
    }

    doMqttDiscovery() {
        const { HAMQTTUSER = '', HAMQTTPASS = '' } = process.env
        delete process.env.HAMQTTUSER
        delete process.env.HAMQTTPASS
        try {
            const mqttURL = new URL(this.data.mqtt_url)
            if (mqttURL.hostname === "auto_hostname") {
                if (mqttURL.protocol === 'mqtt:') {
                    if (process.env.HAMQTTHOST) {
                        mqttURL.hostname = process.env.HAMQTTHOST
                        if (mqttURL.hostname === 'localhost' || mqttURL.hostname === '127.0.0.1') {
                            debug(`Discovered invalid value for MQTT host: ${mqttURL.hostname}`)
                            debug('Overriding with default alias for the Mosquitto addon')
                            mqttURL.hostname = 'core-mosquitto'
                        }
                    } else {
                        debug('No Home Assistant MQTT service found, using the default alias for the Mosquitto addon')
                        mqttURL.hostname = 'core-mosquitto'
                    }
                } else if (mqttURL.protocol === 'mqtts:') {
                    mqttURL.hostname = process.env.HAHOSTNAME
                }
                debug(`Discovered MQTT Host: ${mqttURL.hostname}`)
            } else {
                debug(`Configured MQTT Host: ${mqttURL.hostname}`)
            }

            if (!mqttURL.port) {
                mqttURL.port = mqttURL.protocol === 'mqtts:' ? '8883' : '1883'
                debug(`Discovered MQTT Port: ${mqttURL.port}`)
            } else {
                debug(`Configured MQTT Port: ${mqttURL.port}`)
            }

            if (mqttURL.username === 'auto_username') {
                mqttURL.username = encodeURIComponent(HAMQTTUSER)
                if (HAMQTTUSER) {
                    debug('Using discovered MQTT user')
                } else {
                    if (mqttURL.password === 'auto_password') mqttURL.password = ''
                    debug('Using anonymous MQTT connection')
                }
            } else if (mqttURL.username) {
                debug('Using configured MQTT user')
            }

            if (mqttURL.username) {
                if (mqttURL.password === "auto_password") {
                    mqttURL.password = encodeURIComponent(HAMQTTPASS)
                    if (mqttURL.password) {
                        debug('Discovered MQTT password: <hidden>')
                    }
                } else {
                    debug('Configured MQTT password: <hidden>')
                }
            }

            this.data.mqtt_url = mqttURL.href
        } catch {
            debug(chalk.red('MQTT URL could not be parsed, please verify that it is in a valid format.'))
            process.exit(1)
        }
    }
}
