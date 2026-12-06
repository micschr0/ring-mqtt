import chalk from 'chalk'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname } from 'path'
import { fileURLToPath } from 'url'
import utils from './utils.js'
import { createHash, randomBytes } from 'crypto'
import writeFileAtomic from 'write-file-atomic'
import debugModule from 'debug'
const debug = debugModule('ring-mqtt')

export class StateWriteError extends Error {
    constructor() {
        super('Ring credentials could not be saved. Check storage and start sign-in again.')
    }
}

export default new class State {
    constructor() {
        this.valid = false
        this.writeScheduled = false
        this.pendingWrite = Promise.resolve()
        this.data = {
            ring_token: '',
            systemId: '',
            devices: {},
            discoveryTopics: {}
        }
    }

    async init() {
        this.file = (process.env.RUNMODE === 'standard')
            ? dirname(fileURLToPath(new URL('.', import.meta.url)))+'/ring-state.json'
            : '/data/ring-state.json'
        await this.loadStateData()

        // Only temporary to remove any legacy values from state file
        if (this.data.hasOwnProperty('push_credentials')) {
            delete this.data.push_credentials
            await this.saveStateFile()
        }
    }

    async loadStateData() {
        let file
        try {
            file = await open(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        } catch (error) {
            if (error.code !== 'ENOENT') throw new Error('Could not open private Ring state.', { cause: error })
            await this.initStateData()
            return
        }
        try {
            if (!(await file.stat()).isFile()) throw new Error()
            await file.chmod(0o600)
            debug('Reading latest data from state file: '+this.file)
            this.data = JSON.parse(await file.readFile('utf8'))
            if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data)) throw new Error()
            if (!Object.hasOwn(this.data, 'systemId')) {
                this.data.systemId = createHash('sha256').update(randomBytes(32)).digest('hex')
            }
            // Convert legacy state file with empty device array.
            if (!this.data.devices || typeof this.data.devices !== 'object' || Array.isArray(this.data.devices)) {
                this.data.devices = {}
            }
            if (!this.data.discoveryTopics || typeof this.data.discoveryTopics !== 'object' || Array.isArray(this.data.discoveryTopics)) {
                this.data.discoveryTopics = {}
            }
            this.valid = true
        } catch {
            throw new Error('Could not read private Ring state; the saved file was preserved.')
        } finally {
            await file.close()
        }
    }

    async initStateData() {
        this.data.systemId = (createHash('sha256').update(randomBytes(32)).digest('hex'))
        debug(chalk.yellow('State file '+this.file+' not found. No saved state data available.'))
    }

    saveStateFile(token) {
        // Take the snapshot after earlier writes finish so device updates cannot
        // write a previously saved refresh token back to disk.
        const write = this.pendingWrite.then(async () => {
            const data = token === undefined ? this.data : { ...this.data, ring_token: token }
            try {
                await writeFileAtomic(this.file, JSON.stringify(data), { mode: 0o600 })
            } catch {
                throw new StateWriteError()
            }
            if (token !== undefined) this.data.ring_token = token
        })
        this.pendingWrite = write.catch(() => {})
        return write
    }

    updateToken(newRefreshToken) {
        return this.saveStateFile(newRefreshToken)
    }

    setDeviceSavedState(deviceId, stateData) {
        this.data.devices[deviceId] = stateData
        this.scheduleSave()
    }

    scheduleSave() {
        if (this.writeScheduled) return
        this.writeScheduled = true
        utils.sleep(1).then(() => {
            this.writeScheduled = false
            return this.saveStateFile()
        }).catch(() => debug(chalk.red('Could not save Ring device state.')))
    }

    getDeviceSavedState(deviceId) {
        return this.data.devices.hasOwnProperty(deviceId) ? this.data.devices[deviceId] : false
    }

    getAllSavedStates() {
        return this.data.devices
    }
    getDeviceDiscoveryTopics(deviceId) {
        return Array.isArray(this.data.discoveryTopics?.[deviceId]) ? this.data.discoveryTopics[deviceId] : []
    }

    setDeviceDiscoveryTopics(deviceId, topics) {
        const previous = this.getDeviceDiscoveryTopics(deviceId)
        if (previous.length !== topics.length || previous.some((t, i) => t !== topics[i])) {
            this.data.discoveryTopics[deviceId] = topics
            this.scheduleSave()
        }
    }

    getAllDiscoveryTopics() {
        return this.data.discoveryTopics || {}
    }

    removeDevice(deviceId) {
        delete this.data.discoveryTopics[deviceId]
        delete this.data.devices[deviceId]
        this.scheduleSave()
    }
}
