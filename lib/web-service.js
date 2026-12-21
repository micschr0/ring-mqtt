import { RingRestClient } from './ring-client/rest-client.js'
import { randomUUID } from 'node:crypto'
import utils from './utils.js'
import { StateWriteError } from './state.js'
import express from 'express'
import bodyParser from 'body-parser'
import debugModule from 'debug'
import { webTemplate } from './web-template.js'

const debug = debugModule('ring-mqtt')

export function ingressAdmin(address, user, groups) {
    return ['172.30.32.2', '::ffff:172.30.32.2'].includes(address) &&
        typeof user === 'string' && /^[a-f0-9]{32}$/i.test(user) &&
        typeof groups === 'string' && groups.split(',').includes('system-admin')
}

export class WebService {
    constructor(createClient = options => new RingRestClient(options), acceptToken) {
        this.createClient = createClient
        this.acceptToken = acceptToken
        this.app = express()
        this.listener = null
        this.ringConnected = false
        this.loginLimits = new Map()
        this.attempts = new Map()
        this.setupRoutes()
        this.initializeEventListeners()
    }

    initializeEventListeners() {
        utils.event.on('ring_api_state', async (state) => {
            this.ringConnected = state === 'connected'

            if (this.ringConnected && process.env.RUNMODE !== 'addon') {
                await this.stop()
            }
        })
    }

    allowLogin(req) {
        const owner = req.ingressUser || req.socket.remoteAddress
        const now = Date.now()
        for (const [key, limit] of this.loginLimits) {
            if (limit.expires <= now) this.loginLimits.delete(key)
        }
        const existing = this.loginLimits.get(owner)
        if (existing ? existing.count >= 10 : this.loginLimits.size >= 256) return false
        const limit = existing ?? { count: 0, expires: now + 5 * 60_000 }
        limit.count++
        this.loginLimits.set(owner, limit)
        return true
    }

    async handleAccountSubmission(req, res) {
        const { email, password } = req.body ?? {}
        if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
            return res.status(400).json({ error: 'Email and password are required.' })
        }
        if (this.attempts.size >= 16 || !this.allowLogin(req)) {
            return res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' })
        }
        const restClient = this.createClient({
            email, password, controlCenterDisplayName: this.displayName, systemId: this.systemId
        })
        const id = randomUUID()
        const timer = setTimeout(() => this.finishAttempt(id), 5 * 60_000).unref()
        const attempt = { restClient, owner: req.ingressUser, timer, awaitingCode: false }
        this.attempts.set(id, attempt)
        try {
            const token = await restClient.getCurrentAuth()
            if (!token?.refresh_token || !this.attempts.has(id)) throw new Error()
            await this.completeSignIn(res, token.refresh_token)
        } catch {
            if (restClient.using2fa && this.attempts.has(id)) {
                attempt.awaitingCode = true
                const prompt = typeof restClient.promptFor2fa === 'string'
                    ? restClient.promptFor2fa.trim().slice(0, 120)
                    : ''
                res.json({
                    requires2fa: true, attempt: id,
                    prompt: prompt || 'Enter the verification code Ring sent you.'
                })
            } else {
                res.status(400).json({ error: 'Ring sign-in failed. Check your credentials and try again.' })
            }
        } finally {
            if (!attempt.awaitingCode) {
                if (this.attempts.has(id)) this.finishAttempt(id)
                else restClient.clearTimeouts()
            }
        }
    }

    async completeSignIn(res, token) {
        try {
            if (!await this.acceptToken(token)) {
                return res.status(409).json({
                    error: 'Ring connection could not be verified. Start sign-in again with the same account.'
                })
            }
        } catch (error) {
            if (!(error instanceof StateWriteError)) throw error
            return res.status(503).json({ error: error.message })
        }
        res.json({ success: true })
    }

    finishAttempt(id) {
        const attempt = this.attempts.get(id)
        if (attempt) {
            this.attempts.delete(id)
            clearTimeout(attempt.timer)
            attempt.restClient.clearTimeouts()
        }
    }

    async handleCodeSubmission(req, res) {
        const { attempt: id, code } = req.body ?? {}
        const attempt = this.attempts.get(id)
        if (!attempt?.awaitingCode || attempt.owner !== req.ingressUser ||
            typeof code !== 'string' || !/^\d{6}$/.test(code)) {
            return res.status(400).json({ error: 'No matching sign-in attempt or invalid code.' })
        }
        if (!this.allowLogin(req)) return res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' })
        attempt.awaitingCode = false
        try {
            const token = await attempt.restClient.getAuth(code)
            if (!token?.refresh_token || !this.attempts.has(id)) throw new Error()
            this.finishAttempt(id)
            await this.completeSignIn(res, token.refresh_token)
        } catch {
            if (this.attempts.has(id)) attempt.awaitingCode = true
            else attempt.restClient.clearTimeouts()
            res.status(400).json({ error: 'Ring did not accept the code. Try again.' })
        }
    }

    setupRoutes() {
        this.app.use((req, res, next) => {
            if (process.env.RUNMODE === 'addon') {
                req.ingressUser = req.get('X-Remote-User-Id')
                if (!ingressAdmin(req.socket.remoteAddress, req.ingressUser, req.get('X-Remote-User-Groups'))) {
                    return res.sendStatus(403)
                }
            }
            res.set('Cache-Control', 'no-store')
            if (req.method === 'POST' && req.get('X-Ring-Mqtt-Login') !== '1') {
                return res.sendStatus(403)
            }
            next()
        })
        this.app.use(bodyParser.urlencoded({ extended: false, limit: '8kb' }))
        this.app.use(bodyParser.json({ limit: '8kb' }))

        const router = express.Router()

        router.get('/get-state', (req, res) => {
            res.json({
                connected: this.ringConnected,
                displayName: this.displayName
            })
        })

        router.post('/submit-account', (req, res) => this.handleAccountSubmission(req, res))
        router.post('/submit-code', (req, res) => this.handleCodeSubmission(req, res))

        // Mount router at base URL
        this.app.use('/', router)

        // Serve the static HTML
        this.app.get(/.*/, (req, res) => {
            res.send(webTemplate)
        })

        this.app.use((error, req, res, next) => {
            if (res.headersSent) return next(error)
            res.status(error.status === 413 ? 413 : 400).json({ error: 'Invalid login request.' })
        })
    }

    async start(systemId) {
        if (this.listener) {
            return
        }

        this.systemId = systemId
        this.displayName = `${process.env.RUNMODE === 'addon' ? 'ring-mqtt-addon' : 'ring-mqtt'}-${systemId.slice(-5)}`

        this.listener = this.app.listen(55123, () => {
            debug('Successfully started the ring-mqtt web UI')
        })
    }

    async stop() {
        if (this.listener) {
            for (const id of this.attempts.keys()) this.finishAttempt(id)
            await this.listener.close()
            this.listener = null
        }
    }
}

export default new WebService()
