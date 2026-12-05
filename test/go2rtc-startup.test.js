import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { load } from 'js-yaml'
import go2rtc from '../lib/go2rtc.js'
import utils from '../lib/utils.js'

for (const [label, writable, hardened, listen] of [
    ['recreates its private config', true, true, ':8554'],
    ['stops if it cannot write config', false, true, ':8554'],
    ['keeps stock go2rtc on loopback', true, false, '127.0.0.1:8554']
]) {
    test(`go2rtc restart ${label}`, { timeout: 5000 }, async t => {
        const directory = await mkdtemp(join(tmpdir(), 'ring-go2rtc-test-'))
        const configFile = join(directory, 'go2rtc.yaml')
        const marker = hardened ? 'Ring-MQTT RTSP publisher: loopback only' : 'go2rtc version 1.10.0'
        await writeFile(join(directory, 'go2rtc'), `#!/bin/sh
if [ "$1" = "-version" ]; then
    echo '${marker}'
    exit 0
fi
exec sleep 60
`, { mode: 0o700 })
        t.mock.method(utils, 'sleep', async () => {})
        t.mock.method(utils, 'config', () => ({ livestream_user: 'viewer', livestream_pass: 'synthetic' }))
        t.mock.method(console, 'error', () => {})
        t.mock.method(console, 'warn', () => {})
        const path = process.env.PATH
        process.env.PATH = `${directory}:${path}`
        const service = new go2rtc.constructor(configFile)
        t.after(async () => {
            const child = service.go2rtcProcess
            const closed = child && child.exitCode === null && child.signalCode === null && once(child, 'close')
            service.shutdown()
            await closed
            process.env.PATH = path
            await rm(directory, { recursive: true, force: true })
        })

        const restarted = Promise.withResolvers()
        const init = service.init.bind(service)
        t.mock.method(service, 'init', async (...args) => {
            await init(...args)
            if (!args.length) restarted.resolve()
        })
        await service.init([{ deviceId: '123', deviceTopic: 'ring/site/camera/123' }])
        const initialConfig = await readFile(configFile, 'utf8')
        assert.equal(load(initialConfig).rtsp.listen, listen)
        const child = service.go2rtcProcess
        await unlink(configFile)
        if (!writable) await mkdir(configFile)

        child.kill()
        await restarted.promise
        if (writable) {
            assert.equal(await readFile(configFile, 'utf8'), initialConfig)
            assert.equal((await stat(configFile)).mode & 0o777, 0o600)
            const [, flag, inline, fileFlag, file] = service.go2rtcProcess.spawnargs
            assert.deepEqual([flag, fileFlag, file], ['-config', '-config', configFile])
            const fallback = load(inline)
            assert.deepEqual(fallback.app.modules, ['rtsp', 'exec'])
            for (const module of ['api', 'rtsp', 'srtp', 'webrtc']) assert.equal(fallback[module].listen, '')
        } else {
            assert.equal(service.go2rtcProcess, false)
            assert.equal(service.started, false)
        }
    })
}
