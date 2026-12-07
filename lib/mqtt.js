import mqttApi from 'mqtt'
import chalk from 'chalk'
import utils from './utils.js'
import debugModule from 'debug'
const debug = debugModule('ring-mqtt')

export default new class Mqtt {
    constructor() {
        this.client = false
        this.connected = false


        // Configure event listeners
        utils.event.on('ring_api_state', async (state) => {
            if (!this.client && state === 'connected') {
                // Ring API connected, short wait before starting MQTT client
                await utils.sleep(2)
                if (!this.client) this.init()
            }
        })

        // Handle client MQTT broker events
        utils.event.on('mqtt_publish', (topic, message, retain = true) => {
            if (!this.isValidTopic(topic, 'publish to')) { return }
            this.client.publish(topic, (typeof message === 'number') ? message.toString() : message, { qos: 1, retain })
        })

        utils.event.on('mqtt_subscribe', (topic) => {
            if (!this.isValidTopic(topic, 'subscribe to')) { return }
            this.client.subscribe(topic)
        })

    }

    // The MQTT client throws on any topic which isn't a non-empty string.  As these events are
    // emitted from async device code, that error surfaces as an unhandled promise rejection
    // which can take down the process, so contain a bad topic here instead.
    isValidTopic(topic, action) {
        if (typeof topic === 'string' && topic.length > 0) { return true }
        debug(chalk.yellow(`Ignoring attempt to ${action} invalid MQTT topic: ${topic}`))
        return false
    }

    async init() {
        try {
            debug('Attempting connection to MQTT broker...')

            // Start a fresh session so the broker cannot resume queued commands.
            this.client = mqttApi.connect(utils.config().mqtt_url, {
                ...utils.config().brokerOptions,
                clean: true,
                resubscribe: true
            })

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
        this.client.on('message', (topic, message, packet) => {
            if (topic === utils.config().hass_topic || topic === 'hass/status' || topic === 'hassio/status') {
                utils.event.emit('ha_status', topic, message.toString())
            } else if (!packet.retain) {
                utils.event.emit(topic, topic.split("/").slice(-2).join("/"), message.toString())
            }
        })

    }
}
