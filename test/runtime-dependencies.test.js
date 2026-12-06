import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createServer } from 'node:tls'
import { Aedes } from 'aedes'
import { connectAsync } from 'mqtt'
import config from '../lib/config.js'
import { mqttOptions } from '../lib/mqtt-options.js'

test('MQTT publishes and receives on a TLS broker with a verified certificate', { timeout: 8000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ring-mqtt-tls-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const keyFile = join(directory, 'key.pem')
    const certFile = join(directory, 'cert.pem')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-subj', '/CN=ring-mqtt-test', '-addext', 'subjectAltName=IP:127.0.0.1',
        '-keyout', keyFile, '-out', certFile, '-days', '1'], { stdio: 'ignore' })
    const broker = await Aedes.createBroker()
    const username = 'tls:user%2F'
    const password = 'tls:pass@/%2F'
    broker.authenticate = (_client, user, pass, done) => {
        done(null, user === username && pass?.toString() === password)
    }
    const server = createServer({ key: await readFile(keyFile), cert: await readFile(certFile) }, broker.handle)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `mqtts://127.0.0.1:${server.address().port}`
    let client
    try {
        await assert.rejects(connectAsync(url, mqttOptions(url, '--reconnectPeriod=0')),
            { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
        await config.ready
        const previous = config.data
        t.after(() => { config.data = previous })
        config.data = {
            mqtt_url: `mqtts://${encodeURIComponent(username)}:${encodeURIComponent(password)}@127.0.0.1:${server.address().port}`,
            mqtt_options: `--ca=${certFile},--reconnectPeriod=0`
        }
        config.configureMqtt(false)
        client = await connectAsync(config.data.mqtt_url, config.data.brokerOptions)
        await client.subscribeAsync('ring/test')
        const received = once(client, 'message', { signal: AbortSignal.timeout(2000) })
        await client.publishAsync('ring/test', 'synthetic-state', { qos: 1 })
        const [topic, value] = await received
        assert.equal(topic, 'ring/test')
        assert.equal(value.toString(), 'synthetic-state')
    } finally {
        await client?.endAsync()
        await new Promise(resolve => server.close(resolve))
        await new Promise(resolve => broker.close(resolve))
    }
})
