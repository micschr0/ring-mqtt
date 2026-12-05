import { readFileSync } from 'node:fs'
import { createSecureContext } from 'node:tls'
import parseArgs from 'minimist'

export function mqttOptions(url, raw = '') {
    const protocol = new URL(url).protocol
    if (!['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(protocol) || typeof raw !== 'string') {
        throw new Error('Invalid MQTT transport or advanced options.')
    }

    const options = raw ? parseArgs(raw.split(',')) : { _: [] }
    if (options._.length) throw new Error('Invalid MQTT advanced options.')
    delete options._

    for (const [key, value] of Object.entries(options)) {
        if (['protocol', 'servers', 'host', 'hostname', 'port', 'path', 'socketPath',
            'wsOptions', 'checkServerIdentity', 'lookup', 'agent'].includes(key) ||
            typeof value === 'object') {
            throw new Error('Invalid MQTT advanced option.')
        }
        if (['key', 'cert', 'ca', 'pfx'].includes(key)) {
            if (typeof value !== 'string' || !value) throw new Error('Invalid MQTT TLS file option.')
            options[key] = readFileSync(value)
        } else if (value === 'true' || value === 'false') {
            options[key] = value === 'true'
        }
    }

    if (['mqtts:', 'wss:'].includes(protocol)) {
        if (options.rejectUnauthorized !== undefined && options.rejectUnauthorized !== true) {
            throw new Error('MQTT TLS certificate verification must remain enabled.')
        }
        options.rejectUnauthorized = true
        createSecureContext(options)
    } else if (['key', 'cert', 'ca', 'pfx', 'passphrase'].some(key => key in options)) {
        throw new Error('MQTT TLS options require a TLS URL.')
    }
    return options
}
