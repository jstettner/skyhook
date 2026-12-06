import { NodeServices } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { ConfigProvider, Console, Effect, Layer } from 'effect'
import { Command } from 'effect/cli'
import * as Base64 from 'effect/encoding/Base64'
import { HttpClient } from 'effect/http'
import * as Cli from '../src/Cli.ts'
import { layerInbox, makeQueueApi, type QueueApi } from '../src/testing/index.ts'

const event = {
  version: 1, provider: 'granola', eventId: 'event-1', eventType: 'note.generated',
  sourceRecordId: 'not_1d3tmYTlCICgjy', sourceTimestamp: '2026-09-16T12:00:00Z',
} as const

const base64 = (value: unknown) => Base64.encode(new TextEncoder().encode(JSON.stringify(value)))

const runPull = (api: QueueApi, args: ReadonlyArray<string>) => Effect.gen(function* () {
  const lines: Array<string> = []
  const capture = Layer.succeed(Console.Console, {
    ...console,
    log: (...parts: ReadonlyArray<unknown>) => lines.push(parts.map(String).join(' ')),
  })
  const env = Layer.mergeAll(
    layerInbox,
    Layer.succeed(HttpClient.HttpClient, api.client),
    ConfigProvider.layer(ConfigProvider.fromUnknown({
      CLOUDFLARE_ACCOUNT_ID: 'account',
      CLOUDFLARE_QUEUE_ID: 'queue',
      CLOUDFLARE_QUEUES_TOKEN: 'token',
    })),
    NodeServices.layer,
    capture,
  )

  yield* Command.runWith(Cli.cli, { version: '0.1.0', renderErrors: false })(args).pipe(Effect.provide(env))
  return lines.join('\n')
})

describe('Cli pull', () => {
  it.effect('prints summary text by default', () => Effect.gen(function* () {
    const api = makeQueueApi()
    api.publish({ body: base64(event) })

    const output = yield* runPull(api, ['pull'])
    expect(output).toBe('received 1, duplicates 0, quarantined 0, held 0')
  }))

  it.effect('prints JSON summary with --json', () => Effect.gen(function* () {
    const api = makeQueueApi()
    api.publish({ body: base64(event) })

    const output = yield* runPull(api, ['pull', '--json'])
    expect(JSON.parse(output)).toEqual({
      received: 1,
      duplicates: 0,
      quarantined: 0,
      held: 0,
    })
  }))
})
