import type * as Extension from '@eld/sdk/Extension'
import { Directory } from '@eld/sdk/Paths'
import * as Signal from '@eld/sdk/Signal/Signal'
import * as ConsumerInbox from '@hermes-webhook-relay/consumer/Inbox'
import * as QueueClient from '@hermes-webhook-relay/consumer/QueueClient'
import { layerInbox, layerQueue, makeQueueApi } from '@hermes-webhook-relay/consumer/testing'
import { EventEnvelope } from '@hermes-webhook-relay/envelope'
import { NodeServices } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import * as Base64 from 'effect/encoding/Base64'
import { TestClock } from 'effect/testing'
import * as Watch from '../src/Watch.ts'

const base64 = (value: unknown) => Base64.encode(new TextEncoder().encode(JSON.stringify(value)))

const granolaEvent = (overrides: Partial<typeof EventEnvelope.EventEnvelope.Encoded> = {}) => ({
  version: 1 as const,
  provider: 'granola' as const,
  eventId: 'evt_1',
  eventType: 'note.generated',
  sourceRecordId: 'not_1d3tmYTlCICgjy',
  sourceTimestamp: '2026-09-16T12:00:00Z',
  ...overrides,
})

const pocketEvent = (overrides: Partial<typeof EventEnvelope.EventEnvelope.Encoded> = {}) => ({
  version: 1 as const,
  provider: 'pocket' as const,
  eventId: 'pkt_1',
  eventType: 'summary.completed',
  sourceRecordId: 'rec_999',
  sourceTimestamp: '2026-09-16T13:00:00Z',
  ...overrides,
})

const makeSensing = (storage: string) => {
  const emitted: Array<Signal.Draft> = []
  const sensing: Extension.Sensing = {
    storage: Directory.make(storage),
    emit: (draft) => Effect.sync(() => {
      emitted.push(draft)
      return { ...draft, id: Signal.Id.make(`${draft.at}-0000`) }
    }),
    cancel: () => Effect.void,
  }
  return { sensing, emitted }
}

describe('Watch.tick', () => {
  it.effect('pulls new events and emits skyhook/event signals with subject and metadata', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const storage = yield* fs.makeTempDirectoryScoped()
    const api = makeQueueApi()
    api.publish({ body: base64(granolaEvent()) })
    api.publish({ body: base64(pocketEvent()) })
    const { sensing, emitted } = makeSensing(storage)

    yield* TestClock.setTime(1_700_000_000_000)
    yield* Watch.tick(sensing).pipe(Effect.provide(Layer.merge(layerQueue(api), layerInbox)))

    expect(emitted).toEqual([
      {
        kind: 'skyhook/event',
        key: 'granola:evt_1',
        subject: 'granola:not_1d3tmYTlCICgjy',
        at: 1_700_000_000_000,
        data: {
          ref: 'granola:evt_1',
          provider: 'granola',
          eventType: 'note.generated',
          sourceRecordId: 'not_1d3tmYTlCICgjy',
          sourceTimestamp: '2026-09-16T12:00:00Z',
        },
      },
      {
        kind: 'skyhook/event',
        key: 'pocket:pkt_1',
        subject: 'pocket:rec_999',
        at: 1_700_000_000_000,
        data: {
          ref: 'pocket:pkt_1',
          provider: 'pocket',
          eventType: 'summary.completed',
          sourceRecordId: 'rec_999',
          sourceTimestamp: '2026-09-16T13:00:00Z',
        },
      },
    ])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('does not re-emit pending events on subsequent ticks and prunes completed refs', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const storage = yield* fs.makeTempDirectoryScoped()
    const api = makeQueueApi()
    api.publish({ body: base64(granolaEvent({ eventId: 'evt_1' })) })
    const { sensing, emitted } = makeSensing(storage)

    yield* Effect.gen(function* () {
      const inbox = yield* ConsumerInbox.Inbox

      yield* Watch.tick(sensing)
      expect(emitted).toHaveLength(1)

      // Second tick with the same event still pending emits nothing new.
      yield* Watch.tick(sensing)
      expect(emitted).toHaveLength(1)

      // Complete the event; the next tick prunes it from watch.json.
      yield* inbox.complete(Schema.decodeSync(ConsumerInbox.Ref)({ provider: 'granola', eventId: 'evt_1' }))
      yield* Watch.tick(sensing)
    }).pipe(Effect.provide(Layer.merge(layerQueue(api), layerInbox)))

    const watchJson = JSON.parse(yield* fs.readFileString(path.join(storage, 'watch.json')))
    expect(watchJson).toEqual({ emitted: [] })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('emits distinct keyed signals sharing one subject when the same meeting updates', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const storage = yield* fs.makeTempDirectoryScoped()
    const api = makeQueueApi()
    const { sensing, emitted } = makeSensing(storage)

    yield* Effect.gen(function* () {
      yield* TestClock.setTime(1_700_000_000_000)
      api.publish({ body: base64(granolaEvent({ eventId: 'evt_1', eventType: 'note.generated' })) })
      yield* Watch.tick(sensing)

      yield* TestClock.setTime(1_700_000_060_000)
      api.publish({ body: base64(granolaEvent({ eventId: 'evt_2', eventType: 'note.edited' })) })
      yield* Watch.tick(sensing)
    }).pipe(Effect.provide(Layer.merge(layerQueue(api), layerInbox)))

    expect(emitted.map((signal) => ({ key: signal.key, subject: signal.subject, at: signal.at }))).toEqual([
      { key: 'granola:evt_1', subject: 'granola:not_1d3tmYTlCICgjy', at: 1_700_000_000_000 },
      { key: 'granola:evt_2', subject: 'granola:not_1d3tmYTlCICgjy', at: 1_700_000_060_000 },
    ])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('recovers unemitted events already stored in the inbox even when queue pull fails', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const storage = yield* fs.makeTempDirectoryScoped()
    const { sensing, emitted } = makeSensing(storage)

    const failingQueue = Layer.succeed(
      QueueClient.QueueClient,
      QueueClient.QueueClient.of({
        pull: () => Effect.fail(new QueueClient.QueueError({ message: 'queue unreachable' })),
        ack: () => Effect.void,
      }),
    )

    yield* Effect.gen(function* () {
      const inbox = yield* ConsumerInbox.Inbox
      yield* inbox.receive(Schema.decodeSync(EventEnvelope.EventEnvelope)(granolaEvent()))
      yield* Watch.tick(sensing)
    }).pipe(Effect.provide(Layer.merge(failingQueue, layerInbox)))

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.key).toBe('granola:evt_1')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('does not emit signals for quarantined or held messages', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const storage = yield* fs.makeTempDirectoryScoped()
    const api = makeQueueApi()
    api.publish({ body: '{"broken":' })
    api.publish({ body: base64({ ...granolaEvent(), provider: 'otter' }) })
    const { sensing, emitted } = makeSensing(storage)

    yield* Watch.tick(sensing).pipe(Effect.provide(Layer.merge(layerQueue(api), layerInbox)))

    expect(emitted).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
})
