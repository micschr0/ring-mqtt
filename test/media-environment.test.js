import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import test from 'node:test'
import { Aedes } from 'aedes'
import debug from 'debug'
import { connect } from 'mqtt'
import config from '../lib/config.js'

const username = 'synthetic-user:%2F@/'
const password = 'synthetic-password%2F@:/'
function setEnvironment(t, values) {
    const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
    Object.assign(process.env, values)
    t.after(() => {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    })
}

test('discovered MQTT credentials authenticate an initial connection and reconnect', { timeout: 8000 }, async t => {
    setEnvironment(t, { HAMQTTUSER: username, HAMQTTPASS: password })
    await config.ready
    const previous = config.data
    t.after(() => { config.data = previous })
    const namespaces = debug.disable()
    debug.enable('ring-mqtt')
    t.after(() => debug.enable(namespaces))
    const logs = t.mock.method(debug, 'log', () => {})
    const broker = await Aedes.createBroker()
    const authentications = []
    broker.authenticate = (client, user, pass, done) => {
        const correct = user === username && pass?.toString() === password
        authentications.push(correct)
        done(null, correct)
    }
    let brokerSocket
    const server = createServer(socket => {
        brokerSocket = socket
        broker.handle(socket)
    }).listen(0, '127.0.0.1')
    let mqtt
    t.after(async () => {
        await mqtt?.endAsync()
        await new Promise(resolve => server.close(resolve))
        await new Promise(resolve => broker.close(resolve))
    })
    await once(server, 'listening', { signal: t.signal })
    const url = `mqtt://127.0.0.1:${server.address().port}`
    config.data = {
        mqtt_url: url.replace('://', '://auto_username:auto_password@'),
        mqtt_options: '--reconnectPeriod=50,--connectTimeout=1000'
    }
    config.configureMqtt(true)
    assert.equal(config.data.mqtt_url, url)
    mqtt = connect(config.data.mqtt_url, { ...config.data.brokerOptions, socksProxy: '' })
    await once(mqtt, 'connect', { signal: t.signal })
    const connected = once(mqtt, 'connect', { signal: t.signal })
    brokerSocket.destroy()
    await connected
    assert.deepEqual(authentications, [true, true])
    assert.ok(!Object.hasOwn(process.env, 'HAMQTTPASS'))
    assert.ok(!Object.hasOwn(process.env, 'HAMQTTUSER'))
    const diagnostics = logs.mock.calls.flatMap(call => call.arguments).join(' ')
    assert.ok(!diagnostics.includes('synthetic-user'))
    assert.ok(!diagnostics.includes('synthetic-password'))
})
