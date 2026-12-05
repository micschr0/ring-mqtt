import mqttApi from 'mqtt'
import chalk from 'chalk'
import utils from './utils.js'
import { mqttOptions } from './mqtt-options.js'
import { Aedes } from 'aedes'
import net from 'net'
import debugModule from 'debug'
const debug = debugModule('ring-mqtt')

export default new class Mqtt {
    constructor() {
        this.client = false
        this.ipcClient = false
        this.connected = false

        this.initBroker()

        // Configure event listeners
        utils.event.on('ring_api_state', async (state) => {
            if (!this.client && state === 'connected') {
                // Ring API connected, short wait before starting MQTT client
                await utils.sleep(2)
                if (!this.client) this.init()
            }
        })

        // Handle client MQTT broker events
        utils.event.on('mqtt_publish', (topic, message) => {
            this.client.publish(topic, (typeof message === 'number') ? message.toString() : message, { qos: 1 })
        })

        utils.event.on('mqtt_subscribe', (topic) => {
            this.client.subscribe(topic)
        })

        // Handle IPC broker events
        utils.event.on('mqtt_ipc_publish', (topic, message) => {
            this.ipcClient.publish(topic, (typeof message === 'number') ? message.toString() : message, { qos: 1 })
        })

        utils.event.on('mqtt_ipc_subscribe', (topic) => {
            this.ipcClient.subscribe(topic)
        })

    }

    async initBroker() {
        // Start internal broker, used only for inter-process communication (IPC)
        const mqttServer = await Aedes.createBroker()
        const netServer = net.createServer(mqttServer.handle)
        netServer.listen(51883, '127.0.0.1')
    }

    async init() {
        try {
            debug('Attempting connection to MQTT broker...')

            // Connect to client facing MQTT broker
            this.client = mqttApi.connect(utils.config().mqtt_url, utils.config().brokerOptions);

            // Connect to internal IPC broker
            this.ipcClient = await mqttApi.connect('mqtt://127.0.0.1:51883', { socksProxy: '' })

            this.start()

            // Subscribe to configured/default/legacay Home Assistant status topics
            this.client.subscribe(utils.config().hass_topic)
            this.client.subscribe('hass/status')
            this.client.subscribe('hassio/status')
        } catch {
            debug(chalk.red(`Could not authenticate to MQTT broker. Please check the broker and configuration settings.`))
            process.exit(1)
        }
    }

    start() {
        // On MQTT connect/reconnect send config/state information after delay
        this.client.on('connect', () => {
            if (!this.connected) {
                this.connected = true
                utils.event.emit('mqtt_state', 'connected')
            }
        })

        this.client.on('reconnect', () => {
            if (this.connected) {
                debug('Connection to MQTT broker lost. Attempting to reconnect...')
            } else {
                debug('Attempting to reconnect to MQTT broker...')
            }
            this.connected = false
            utils.event.emit('mqtt_state', 'disconnected')
        })

        this.client.on('error', () => {
            debug('Unable to connect to MQTT broker')
            this.connected = false
            utils.event.emit('mqtt_state', 'disconnected')
        })

        // Process subscribed MQTT messages from subscribed command topics
        this.client.on('message', (topic, message) => {
            message = message.toString()
            if (topic === utils.config().hass_topic || topic === 'hass/status' || topic === 'hassio/status') {
                utils.event.emit('ha_status', topic, message)
            } else {
                utils.event.emit(topic, topic.split("/").slice(-2).join("/"), message)
            }
        })

        // Process MQTT messages from the IPC broker
        this.ipcClient.on('message', (topic, message) => {
            utils.event.emit(topic, topic.split("/").slice(-2).join("/"), message.toString(), 'ipc')
        })
    }
}
