import chalk from 'chalk'
import utils from './utils.js'
import { execFile, spawn } from 'child_process'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import readline from 'readline'
import { fileURLToPath } from 'url'
import { promisify } from 'node:util'
import writeFileAtomic from 'write-file-atomic'
import debugModule from 'debug'
const debug = debugModule('ring-rtsp')
const run = promisify(execFile)
const closedConfig = {
    app: { modules: ['rtsp', 'exec'] },
    api: { listen: '' },
    srtp: { listen: '' },
    rtsp: { listen: '' },
    webrtc: { listen: '' }
}

function hasReaderCredentials({ livestream_user, livestream_pass }) {
    return typeof livestream_user === 'string' && livestream_user.length > 0 &&
        typeof livestream_pass === 'string' && livestream_pass.length > 0
}

export function go2rtcConfig(cameras, settings, script, networkAccess = false) {
    const allowNetwork = networkAccess && hasReaderCredentials(settings)
    const config = {
        ...closedConfig,
        log: { level: 'warn' },
        rtsp: {
            listen: allowNetwork ? ':8554' : '127.0.0.1:8554',
            ...(allowNetwork ? {
                username: settings.livestream_user,
                password: settings.livestream_pass
            } : {}),
            default_query: 'video&audio=aac&audio=opus'
        },
        streams: {}
    }

    for (const camera of cameras) {
        if (!/^[\w.-]+$/.test(camera.deviceId) ||
            !/^[\w./-]+$/.test(camera.deviceTopic) || !/^[\w./-]+$/.test(script)) {
            debug('Skipping a camera with an unsupported stream identifier, topic or script path.')
            continue
        }
        config.streams[`${camera.deviceId}_live`] =
            `exec:${script} ${camera.deviceId} live ${camera.deviceTopic} {output}#killsignal=15`
        config.streams[`${camera.deviceId}_event`] =
            `exec:${script} ${camera.deviceId} event ${camera.deviceTopic} {output}#killsignal=15`
    }
    // go2rtc expands ${...} before parsing files. JSON escapes are decoded afterwards.
    return JSON.stringify(config, null, 2).replaceAll('$', '\\u0024')
}

export default new class Go2RTC {
    constructor(configFile) {
        this.configFile = configFile ?? (process.env.RUNMODE === 'standard'
            ? fileURLToPath(new URL('../config/go2rtc.yaml', import.meta.url))
            : '/data/go2rtc.yaml')
        this.started = false
        this.go2rtcProcess = false
    }

    async init(cameras) {
        if (this.started) return
        this.cameras = cameras ?? this.cameras
        if (!this.cameras) return
        this.started = true
        debug(chalk.green('-'.repeat(90)))
        debug('Creating go2rtc configuration and starting go2rtc process...')

        const { configFile } = this
        const script = fileURLToPath(new URL('../scripts/start-stream.sh', import.meta.url))
        const settings = utils.config()
        const env = utils.mediaEnvironment()
        let networkAccess = false
        if (hasReaderCredentials(settings)) {
            try {
                const { stdout } = await run('go2rtc', ['-version'], { env, timeout: 2000, maxBuffer: 4096 })
                networkAccess = stdout.split(/\r?\n/).includes('Ring-MQTT RTSP publisher: loopback only')
            } catch {
                // A missing or unrecognised go2rtc must never open the network listener.
            }
            if (!networkAccess) console.warn('RTSP is loopback-only. Network playback requires the Ring-MQTT go2rtc build.')
        }

        try {
            if (process.env.RUNMODE === 'standard') await mkdir(dirname(configFile), { recursive: true, mode: 0o700 })
            await writeFileAtomic(configFile, go2rtcConfig(this.cameras, settings, script, networkAccess), { mode: 0o600 })
        } catch {
            console.error('Could not write private go2rtc configuration. Camera streaming is stopped.')
            if (this.started !== 'shutdown') this.started = false
            return
        }
        if (this.started === 'shutdown') return

        // go2rtc skips unreadable files. Keep every listener closed if that happens.
        const args = ['-config', JSON.stringify(closedConfig), '-config', configFile]
        this.go2rtcProcess = spawn('go2rtc', args, {
            env,
            stdio: ['ignore', 'pipe', 'pipe']
        })

        this.go2rtcProcess.once('error', () => console.error('Could not start go2rtc. Check its installation.'))
        this.go2rtcProcess.once('spawn', () => {
            debug('The go2rtc process was started successfully')
        })

        this.go2rtcProcess.once('close', async () => {
            this.go2rtcProcess = false
            if (this.started === 'shutdown') return
            debug('The go2rtc process exited unexpectedly, will restart in 5 seconds...')
            await utils.sleep(5)
            if (this.started === 'shutdown') return
            this.started = false
            await this.init()
        })

        const stdoutLine = readline.createInterface({ input: this.go2rtcProcess.stdout })
        stdoutLine.on('line', (line) => {
            // Replace time in go2rtc log messages with tag
            debug(line.replace(/^.*\d{2}:\d{2}:\d{2}\.\d{3} /, chalk.green('[go2rtc] ')))
        })

        const stderrLine = readline.createInterface({ input: this.go2rtcProcess.stderr })
        stderrLine.on('line', (line) => {
            // Replace time in go2rtc log messages with tag
            debug(line.replace(/^.*\d{2}:\d{2}:\d{2}\.\d{3} /, chalk.green('[go2rtc] ')))
        })
    }

    shutdown() {
        this.started = 'shutdown'
        if (this.go2rtcProcess) {
            this.go2rtcProcess.kill()
            this.go2rtcProcess = false
        }
        return
    }
}
