import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { MalformedEventError, parseIncoming } from './envelope.ts'
import { bindings, DOCS, PLATFORM, QUEUE } from './topology.ts'

const env = { RABBITMQ_URL: 'amqp://x', GRIST_URL: 'http://grist', GRIST_TOKEN: 't', LDAP_REST_URL: 'http://ldap', LDAP_REST_HMAC_SERVICE_ID: 'grist-side-service', LDAP_REST_HMAC_SECRET: 's', API_TOKEN: 't' }

describe('the service of Grist', () => {
  it('has its own queue, bound to the events the extension of Grist publishes', () => {
    expect(QUEUE).toBe('twake-grist-side-service')
    const grist = bindings.filter((b) => b.routingKey.startsWith('com.twake.grist.'))
    expect(grist).toHaveLength(10)
    expect(grist.every((b) => b.exchange === 'activity')).toBe(true)
    expect(bindings.map((b) => b.exchange)).not.toContain('settings')
    expect(bindings.some((b) => b.routingKey.startsWith('com.twake.docs.'))).toBe(false)
  })

  it('is bound to the member changes of the directory', () => {
    expect(bindings).toContainEqual({ exchange: 'b2b', routingKey: PLATFORM.memberUpdated })
  })

  it('takes an event of Grist from the activity exchange only', () => {
    const event = { specversion: '1.0', id: 'e1', source: 'twake://grist', type: DOCS.documentCreated, data: {} }
    expect(parseIncoming(event, { exchange: 'activity', routingKey: DOCS.documentCreated })).toMatchObject({ type: DOCS.documentCreated })
    expect(() => parseIncoming(event, { exchange: 'b2b', routingKey: DOCS.documentCreated })).toThrow(MalformedEventError)
  })

  it('writes Grist pointers by default', () => {
    const config = loadConfig(env)
    expect([config.APP_SLUG, config.POINTER_SUFFIX, config.POINTER_MIME, config.POINTER_FOLDER]).toEqual(['grist-side-service', '.grist', 'application/vnd.twake.grist', 'Grist'])
  })
})
