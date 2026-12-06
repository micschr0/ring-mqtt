import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { promisify } from 'node:util'
import { go2rtcConfig } from '../lib/go2rtc.js'

const run = promisify(execFile)
const host = Object.values(networkInterfaces()).flat().find(item => !item.internal && item.family === 'IPv4')?.address
const binary = process.env.GO2RTC_BIN

test('RTSP viewers can play live and recorded media but cannot publish', {
    skip: !binary || !host, timeout: 20_000
}, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ring-rtsp-test-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const script = join(directory, 'source.sh')
    await writeFile(script, `#!/bin/sh
exec ffmpeg -hide_banner -loglevel error -re -f lavfi -i color=size=160x96:rate=5 \
-f lavfi -i sine=sample_rate=48000 -t 10 -c:v libx264 -preset ultrafast -tune zerolatency \
-c:a aac -f rtsp -rtsp_transport tcp "$4"
`, { mode: 0o700 })
    const listener = createServer().listen(0)
    await once(listener, 'listening')
    const { port } = listener.address()
    await new Promise(resolve => listener.close(resolve))

    const username = 'viewer@site/path'
    const password = '${RING_TEST_CREDENTIAL:default}:?/@%2F'
    const configFile = join(directory, 'go2rtc.yaml')
    const config = go2rtcConfig([{ deviceId: '123', deviceTopic: 'ring/site/camera/123' }], {
        livestream_user: username, livestream_pass: password
    }, script, true)
    await writeFile(configFile, config.replace('":8554"', `":${port}"`), { mode: 0o600 })
    const child = spawn(binary, ['-config', configFile, '-config', 'log.level=info'], {
        env: { ...process.env, RING_TEST_CREDENTIAL: 'synthetic-env-value' },
        stdio: ['ignore', 'pipe', 'pipe']
    })
    const closed = once(child, 'close')
    t.after(async () => {
        child.kill()
        await closed
    })
    await new Promise((resolve, reject) => {
        createInterface({ input: child.stdout }).on('line', line => {
            if (line.includes('[rtsp] listen')) resolve()
        })
        closed.then(() => reject(new Error('go2rtc exited before starting RTSP')), reject)
    })

    async function requestStatus(method, path, authorization = '') {
        const socket = connect({ host, port })
        try {
            await once(socket, 'connect')
            socket.write(`${method} rtsp://${host}:${port}/${path} RTSP/1.0\r\nCSeq: 1\r\n${authorization}\r\n`)
            const [response] = await once(socket, 'data', { signal: AbortSignal.timeout(2000) })
            return response.toString().split('\r\n')[0]
        } finally {
            socket.destroy()
        }
    }
    const auth = `Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}\r\n`
    assert.equal(await requestStatus('RECORD', 'role-check'), 'RTSP/1.0 401 Unauthorized')
    assert.equal(await requestStatus('RECORD', 'role-check', auth), 'RTSP/1.0 403 Forbidden')
    assert.equal(await requestStatus('ANNOUNCE', 'role-check', auth), 'RTSP/1.0 403 Forbidden')

    const userInfo = `${encodeURIComponent(username)}:${encodeURIComponent(password)}`
    for (const stream of ['live', 'event']) {
        assert.equal(await requestStatus('DESCRIBE', `123_${stream}`), 'RTSP/1.0 401 Unauthorized')
        const source = `rtsp://${userInfo}@${host}:${port}/123_${stream}`
        const { stdout } = await run('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp',
            '-analyzeduration', '1000000', '-probesize', '65536', '-i', source,
            '-map', '0:v:0', '-map', '0:a:0', '-t', '0.5', '-progress', 'pipe:1', '-f', 'null', '-'
        ], { timeout: 7000 })
        assert.match(stdout, /^progress=end$/m)
    }
})
