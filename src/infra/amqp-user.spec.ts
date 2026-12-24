import { describe, expect, it } from 'vitest'
import { connectionUser } from './amqp-user.ts'

describe('the user of the connection', () => {
  it('is the user of the URL, decoded', () => {
    expect(connectionUser('amqp://grist-side-service:secret@rabbit:5672/')).toBe('grist-side-service')
    expect(connectionUser('amqps://grist%40side:p%2Fw@rabbit/vhost')).toBe('grist@side')
  })

  it('is guest when the URL names nobody', () => {
    expect(connectionUser('amqp://rabbit')).toBe('guest')
  })
})
