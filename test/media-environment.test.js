import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import workerThreads from 'node:worker_threads'
import { Aedes } from 'aedes'
import debug from 'debug'
import { connect } from 'mqtt'
import config from '../lib/config.js'
import go2rtc from '../lib/go2rtc.js'
import utils from '../lib/utils.js'

const username = 'synthetic-user:%2F@/'
const password = 'synthetic-password%2F@:/'
const mediaSecrets = {
    HAMQTTUSER: username,
    HAMQTTPASS: password,
    MQTTJS_SOCKS_PROXY: 'socks5://synthetic-user:synthetic-proxy@example.invalid:1080',
    HASSIO_TOKEN: 'synthetic-legacy-supervisor',
    SUPERVISOR_TOKEN: 'synthetic-supervisor'
}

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

async function mediaFixture(t) {
    const directory = await mkdtemp(join(tmpdir(), 'ring-media-env-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    setEnvironment(t, { ...mediaSecrets, PATH: `${directory}:${process.env.PATH}` })
    const guard = Object.keys(mediaSecrets).map(key => '${' + key + '+x}').join('')
    await writeFile(join(directory, 'ffmpeg'), `#!/bin/sh\n[ -z "${guard}" ]\n`, { mode: 0o700 })
    await writeFile(join(directory, 'go2rtc'), `#!/bin/sh
if [ "\${1-}" = "-version" ]; then
    [ -z "${guard}" ] || exit 1
    echo 'Ring-MQTT RTSP publisher: loopback only'
    exit 0
fi
ffmpeg
`, { mode: 0o700 })
    return directory
}

test('the camera worker, live FFmpeg and recorded playback do not inherit service credentials', { timeout: 25_000 }, async t => {
    await mediaFixture(t)
    const ffmpegModule = new URL('../vendor/camera-utils/dist/ffmpeg-process.js', import.meta.url)
    const probe = `
        import { parentPort, workerData } from 'node:worker_threads';
        import { FfmpegProcess } from ${JSON.stringify(ffmpegModule.href)};
        const keys = ${JSON.stringify(Object.keys(mediaSecrets))};
        const inherited = keys.some(key => Object.hasOwn(process.env, key));
        new FfmpegProcess({
            ffmpegArgs: [],
            exitCallback: code => parentPort.postMessage({ inherited, code, camera: workerData.doorbotId })
        });
    `
    const { Worker } = workerThreads
    const workerMock = t.mock.method(workerThreads, 'Worker', function (file, options) {
        return new Worker(file, {
            ...options,
            execArgv: ['--import', `data:text/javascript,${encodeURIComponent(probe)}`]
        })
    })
    syncBuiltinESMExports()
    t.after(() => {
        workerMock.mock.restore()
        syncBuiltinESMExports()
    })
    const { default: Camera } = await import('../devices/camera.js')
    for (const method of ['initAttributeEntities', 'schedulePublishAttributes', 'monitorHeartbeat',
        'scheduleSnapshotRefresh', 'updateDeviceState', 'publishStreamState']) {
        t.mock.method(Camera.prototype, method, () => {})
    }
    const observable = { subscribe() {} }
    const camera = new Camera({
        device: { id: 123, name: 'Test Camera', data: {}, onData: observable, onNewNotification: observable }
    }, [])
    const worker = camera.data.stream.live.worker
    t.after(() => worker.terminate())
    const [observation] = await once(worker, 'message', { signal: t.signal })
    assert.deepEqual(observation, { inherited: false, code: 0, camera: 123 })

    camera.data.event_select.recordingUrl = 'https://recording.example.invalid/fixture.mp4'
    await camera.startEventStream(`rtsp://127.0.0.1:8554/${'a'.repeat(32)}`)
    const [code] = await once(camera.data.stream.event.session, 'close', { signal: t.signal })
    assert.equal(code, 0)
})

test('go2rtc and its media children do not inherit service credentials', { timeout: 8000 }, async t => {
    const directory = await mediaFixture(t)
    const service = new go2rtc.constructor(join(directory, 'go2rtc.yaml'))
    t.after(() => service.shutdown())
    t.mock.method(utils, 'config', () => ({ livestream_user: 'viewer', livestream_pass: 'synthetic' }))
    const warn = t.mock.method(console, 'warn', () => {})
    await service.init([])
    const [code] = await once(service.go2rtcProcess, 'close', { signal: t.signal })
    assert.equal(code, 0)
    assert.equal(warn.mock.calls.length, 0, 'go2rtc capability probe should also receive a clean environment')
})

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
