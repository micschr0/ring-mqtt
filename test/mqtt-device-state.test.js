import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import mqttApi from 'mqtt'
import RingDevice from '../devices/base-ring-device.js'
import mqtt from '../lib/mqtt.js'
import state from '../lib/state.js'
import utils from '../lib/utils.js'

test('alarm discovery replaces a retained code and only dispatches valid disarm commands', async t => {
    const config = { ring_topic: 'ring', disarm_code: '0042' }
    t.mock.method(utils, 'config', () => config)
    t.mock.method(state, 'scheduleSave', () => {})
    const configTopic = 'homeassistant/alarm_control_panel/site/panel_mode/config'
    const retained = new Map([[configTopic, '{"code":"0042"}']])
    const logs = []
    const client = {
        publish(topic, payload, { retain }) {
            if (retain) retained.set(topic, payload)
        },
        subscribe() {}
    }
    t.mock.property(mqtt, 'client', client)
    const makePanel = id => {
        const panel = new RingDevice({ device: { id, location: { locationId: 'site' } } }, 'alarm', 'disable', 'socket')
        panel.deviceData = { name: 'Synthetic alarm' }
        panel.entity.mode = { component: 'alarm_control_panel', isMainEntity: true }
        panel.debug = message => logs.push(JSON.stringify(message))
        panel.processCommand = t.mock.fn()
        t.after(() => utils.event.removeAllListeners(`ring/site/alarm/${id}/mode/command`))
        return panel
    }
    const panel = makePanel('panel')
    const commandTopic = 'ring/site/alarm/panel/mode/command'

    await panel.publishDiscovery()
    const discovery = JSON.parse(retained.get(configTopic))
    assert.equal(discovery.code, 'REMOTE_CODE')
    assert.equal(discovery.code_disarm_required, true)
    assert.equal(discovery.code_arm_required, false)
    assert.equal(discovery.retain, false)
    assert.equal(discovery.command_topic, commandTopic)
    assert.equal(discovery.unique_id, 'panel')
    // Home Assistant passes `action` and `code`; arm actions stay plain MQTT commands.
    const expectedTemplate = "{% if action == 'DISARM' %}{{ {'action': action, 'code': code} | to_json }}{% else %}{{ action }}{% endif %}"
    assert.equal(discovery.command_template, expectedTemplate)
    assert.ok(!retained.get(configTopic).includes(config.disarm_code))

    for (const payload of ['DISARM', 'null', '{"action":', '{"action":"DISARM","code":42}',
        '{"action":"DISARM","code":"wrong"}', '{"action":"DISARM","code":"0042"}', 'ARM_HOME']) {
        utils.event.emit(discovery.command_topic, 'mode/command', payload)
    }
    assert.deepEqual(panel.processCommand.mock.calls.map(call => call.arguments.slice(0, 2)), [
        ['mode/command', 'DISARM'], ['mode/command', 'ARM_HOME']
    ])
    assert.ok(logs.every(message => !message.includes(config.disarm_code)))

    config.disarm_code = 'synthetic "text"'
    const textPanel = makePanel('text')
    await textPanel.publishDiscovery()
    const textConfig = JSON.parse(retained.get('homeassistant/alarm_control_panel/site/text_mode/config'))
    assert.equal(textConfig.code, 'REMOTE_CODE_TEXT')
    assert.equal(textConfig.command_template, expectedTemplate)
    utils.event.emit(textConfig.command_topic, 'mode/command', JSON.stringify({ action: 'DISARM', code: config.disarm_code }))
    assert.deepEqual(textPanel.processCommand.mock.calls[0].arguments.slice(0, 2), ['mode/command', 'DISARM'])
    assert.ok(logs.every(message => !message.includes('synthetic')))

    config.disarm_code = ''
    const unprotectedPanel = makePanel('unprotected')
    await unprotectedPanel.publishDiscovery()
    const unprotected = JSON.parse(retained.get('homeassistant/alarm_control_panel/site/unprotected_mode/config'))
    assert.equal(unprotected.code, undefined)
    assert.equal(unprotected.command_template, undefined)
    assert.equal(unprotected.code_disarm_required, false)
    utils.event.emit(unprotected.command_topic, 'mode/command', 'DISARM')
    assert.deepEqual(unprotectedPanel.processCommand.mock.calls[0].arguments.slice(0, 2), ['mode/command', 'DISARM'])
})

test('MQTT startup and reconnect discard saved commands but keep Home Assistant status', async t => {
    const config = {
        hass_topic: 'synthetic-ha/status',
        mqtt_url: 'mqtt://broker.example.invalid',
        brokerOptions: { clientId: 'synthetic-test', clean: false, resubscribe: false }
    }
    const topic = 'ring/site/test/device/example/command'
    const client = new EventEmitter()
    client.subscribe = () => {}
    const connect = t.mock.method(mqttApi.default, 'connect', () => client)
    const commands = t.mock.fn()
    const statuses = t.mock.fn()
    t.mock.method(utils, 'config', () => config)
    t.mock.property(mqtt, 'client', null)
    t.mock.property(mqtt, 'connected', false)
    utils.event.on(topic, commands)
    utils.event.on('ha_status', statuses)
    t.after(() => {
        utils.event.off(topic, commands)
        utils.event.off('ha_status', statuses)
    })

    await mqtt.init()
    for (const [connection, live] of [['connect', 'first'], ['reconnect', 'second']]) {
        if (connection === 'reconnect') client.emit(connection)
        client.emit('connect')
        client.emit('message', topic, Buffer.from('retained'), { retain: true })
        client.emit('message', config.hass_topic, Buffer.from('online'), { retain: true })
        client.emit('message', topic, Buffer.from(live), { retain: false })
    }
    client.emit('message', 'hass/status', Buffer.from('online'), { retain: true })
    client.emit('message', 'hassio/status', Buffer.from('offline'), { retain: true })
    assert.deepEqual(commands.mock.calls.map(call => call.arguments), [
        ['example/command', 'first'], ['example/command', 'second']
    ])
    assert.deepEqual(statuses.mock.calls.map(call => call.arguments), [
        [config.hass_topic, 'online'], [config.hass_topic, 'online'],
        ['hass/status', 'online'], ['hassio/status', 'offline']
    ])
    assert.deepEqual(connect.mock.calls[0].arguments, [
        config.mqtt_url, { clientId: 'synthetic-test', clean: true, resubscribe: true }
    ])
})

test('discovery cleans stale MQTT topics without losing saved settings for inactive devices', { timeout: 10000 }, async t => {
    const timer = t.mock.method(globalThis, 'setInterval', () => {})
    const { default: ring } = await import('../lib/ring.js')
    timer.mock.restore()
    t.mock.method(utils, 'config', () => ({ ring_topic: 'ring', enable_cameras: false, location_ids: ['site'] }))
    t.mock.method(utils, 'sleep', async () => {})
    const directory = await mkdtemp(join(tmpdir(), 'ring-mqtt-device-state-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    state.file = join(directory, 'ring-state.json')
    const devices = {
        101: { bypass_mode: 'Never' },
        102: { snapshot: { mode: 'Motion', autoInterval: false, interval: 90 }, event_select: { state: 'Ding 1' } },
        'other-site': { bypass_mode: 'Always' },
        absent: { bypass_mode: 'Faulted' },
        'legacy-only': { snapshot: { mode: 'Disabled' } }
    }
    const discoveryTopics = {
        101: ['homeassistant/binary_sensor/site/101/config'],
        102: ['homeassistant/camera/site/102/config', 'ring/site/camera/102/info/state'],
        'other-site': ['homeassistant/binary_sensor/excluded/other-site/config'],
        absent: ['homeassistant/binary_sensor/site/absent/config']
    }
    await writeFile(state.file, JSON.stringify({ devices, discoveryTopics }))
    await state.loadStateData()

    const active = { id: 101, data: {} }
    t.mock.property(ring, 'client', {
        async getLocations() {
            return [{
                id: 'site', locationId: 'site', name: 'Synthetic location',
                async getDevices() { return [active] },
                cameras: [{ data: { device_id: 102 } }],
                onConnected: { _value: true }
            }]
        }
    })
    const ready = Promise.withResolvers()
    t.mock.method(ring, 'getDevice', () => ({
        device: active, deviceId: 101, locationId: 'site', deviceData: { name: 'Synthetic sensor' },
        publish() { ready.resolve() }
    }))
    const publish = t.mock.fn()
    t.mock.property(mqtt, 'client', { publish })
    utils.event.emit('mqtt_state', 'connected')
    await ready.promise
    await state.pendingWrite
    await state.loadStateData()

    assert.deepEqual(state.getAllSavedStates(), devices)
    assert.deepEqual(state.getAllDiscoveryTopics(), { 101: discoveryTopics[101] })
    const stale = [...discoveryTopics[102], ...discoveryTopics['other-site'], ...discoveryTopics.absent]
    assert.deepEqual(publish.mock.calls.map(call => call.arguments),
        stale.map(topic => [topic, '', { retain: true, qos: 1 }]))
    const reenabled = new RingDevice({
        device: { data: { device_id: 102, location_id: 'site' } }
    }, 'camera', 'disable', 'polled')
    assert.deepEqual(reenabled.getSavedState(), devices[102])
})
