import * as Secrets from '@eld/sdk/Secrets/Secrets'
import * as ConsumerInbox from '@hermes-webhook-relay/consumer/Inbox'
import * as SourceRecord from '@hermes-webhook-relay/consumer/SourceRecord'
import { layerInbox } from '@hermes-webhook-relay/consumer/testing'
import { EventEnvelope } from '@hermes-webhook-relay/envelope'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Result, Schema } from 'effect'
import * as Eld from '../src/Eld.ts'
import extension from '../src/extension.ts'
import * as Tools from '../src/Tools.ts'

const sampleEvent = (overrides: Partial<typeof EventEnvelope.EventEnvelope.Encoded> = {}) =>
  Schema.decodeSync(EventEnvelope.EventEnvelope)({
    version: 1,
    provider: 'granola',
    eventId: 'evt_1',
    eventType: 'note.generated',
    sourceRecordId: 'not_1d3tmYTlCICgjy',
    sourceTimestamp: '2026-09-16T12:00:00Z',
    ...overrides,
  })

const fakeReader = (
  impl: (
    provider: EventEnvelope.Provider,
    sourceRecordId: EventEnvelope.SourceRecordId,
    options: SourceRecord.Options,
  ) => Effect.Effect<Schema.Json, SourceRecord.ReadFailed | SourceRecord.Unavailable | Eld.MissingProviderKey>,
) => Layer.succeed(Tools.ProviderReader, Tools.ProviderReader.of({ read: impl }))

describe('Tools', () => {
  it.effect('skyhook_pending returns ref, subject, event metadata, more, and quarantined count', () => Effect.gen(function* () {
    const inbox = yield* ConsumerInbox.Inbox
    yield* inbox.receive(sampleEvent({ eventId: 'evt_1' }))
    yield* inbox.receive(sampleEvent({ eventId: 'evt_2', provider: 'pocket', sourceRecordId: 'rec_2' }))
    yield* inbox.quarantine({
      messageId: Schema.decodeSync(Schema.String)('msg_1') as never,
      reason: 'invalid_json',
      body: '{',
    })

    const output = JSON.parse(yield* Tools.pending({ limit: 1 }))

    expect(output.more).toBe(1)
    expect(output.quarantined).toBe(1)
    expect(output.pending).toHaveLength(1)
    expect(output.pending[0]).toMatchObject({
      ref: 'granola:evt_1',
      subject: 'granola:not_1d3tmYTlCICgjy',
      event: {
        provider: 'granola',
        eventId: 'evt_1',
        eventType: 'note.generated',
        sourceRecordId: 'not_1d3tmYTlCICgjy',
      },
      completedAt: null,
    })
  }).pipe(Effect.provide(layerInbox)))

  it.effect('skyhook_show fetches record without transcript by default and with transcript when requested', () => {
    const calls: Array<{ provider: string; id: string; transcript: boolean }> = []
    const reader = fakeReader((provider, sourceRecordId, options) => {
      calls.push({ provider, id: sourceRecordId, transcript: options.transcript })
      const record: Schema.Json = options.transcript
        ? { title: 'Weekly Sync', summary: 'Discussed roadmap', transcript: [{ text: 'Hello' }] }
        : { title: 'Weekly Sync', summary: 'Discussed roadmap' }
      return Effect.succeed(record)
    })

    return Effect.gen(function* () {
      const inbox = yield* ConsumerInbox.Inbox
      yield* inbox.receive(sampleEvent())

      const withoutTranscript = JSON.parse(yield* Tools.show({ ref: 'granola:evt_1' }))
      expect(withoutTranscript).toMatchObject({
        ref: 'granola:evt_1',
        subject: 'granola:not_1d3tmYTlCICgjy',
        record: { title: 'Weekly Sync', summary: 'Discussed roadmap' },
      })

      const withTranscript = JSON.parse(yield* Tools.show({ ref: 'granola:evt_1', transcript: true }))
      expect(withTranscript.record.transcript).toEqual([{ text: 'Hello' }])

      expect(calls).toEqual([
        { provider: 'granola', id: 'not_1d3tmYTlCICgjy', transcript: false },
        { provider: 'granola', id: 'not_1d3tmYTlCICgjy', transcript: true },
      ])
    }).pipe(Effect.provide(Layer.merge(layerInbox, reader)))
  })

  it.effect('skyhook_show surfaces missing event, missing key, and unavailable record errors', () => Effect.gen(function* () {
    const inbox = yield* ConsumerInbox.Inbox
    yield* inbox.receive(sampleEvent())

    const missingEvent = yield* Tools.show({ ref: 'granola:missing' }).pipe(
      Effect.provide(fakeReader(() => Effect.succeed({}))),
      Effect.result,
    )
    expect(Result.isFailure(missingEvent) && missingEvent.failure._tag).toBe('EventNotFound')

    const missingKey = yield* Tools.show({ ref: 'granola:evt_1' }).pipe(
      Effect.provide(fakeReader(() =>
        Effect.fail(new Eld.MissingProviderKey({
          provider: 'granola',
          secretName: Secrets.Name.make('skyhook-granola-api-key'),
          apiKeyVariable: 'GRANOLA_API_KEY',
        }))
      )),
      Effect.result,
    )
    expect(Result.isFailure(missingKey) && missingKey.failure._tag).toBe('MissingProviderKey')

    const unavailable = yield* Tools.show({ ref: 'granola:evt_1' }).pipe(
      Effect.provide(fakeReader(() =>
        Effect.fail(new SourceRecord.Unavailable({ what: 'Granola GET /v1/notes', status: 404 }))
      )),
      Effect.result,
    )
    expect(Result.isFailure(unavailable) && unavailable.failure._tag).toBe('SourceRecordUnavailable')
  }).pipe(Effect.provide(layerInbox)))

  it.effect('skyhook_complete marks an event handled idempotently and returns its subject', () => Effect.gen(function* () {
    const inbox = yield* ConsumerInbox.Inbox
    yield* inbox.receive(sampleEvent())

    const first = JSON.parse(yield* Tools.complete({ ref: 'granola:evt_1' }))
    expect(first).toEqual({
      ref: 'granola:evt_1',
      subject: 'granola:not_1d3tmYTlCICgjy',
      result: 'completed',
    })

    const second = JSON.parse(yield* Tools.complete({ ref: 'granola:evt_1' }))
    expect(second).toEqual({
      ref: 'granola:evt_1',
      subject: 'granola:not_1d3tmYTlCICgjy',
      result: 'already_completed',
    })
  }).pipe(Effect.provide(layerInbox)))

  it.effect('skyhook_quarantine lists quarantined messages as JSON', () => Effect.gen(function* () {
    const inbox = yield* ConsumerInbox.Inbox
    yield* inbox.quarantine({
      messageId: Schema.decodeSync(Schema.String)('msg_1') as never,
      reason: 'invalid_envelope',
      body: '{"bad":true}',
    })

    const output = JSON.parse(yield* Tools.quarantine())
    expect(output).toHaveLength(1)
    expect(output[0]).toMatchObject({
      messageId: 'msg_1',
      reason: 'invalid_envelope',
      body: '{"bad":true}',
    })
  }).pipe(Effect.provide(layerInbox)))
})

describe('pi extension registration', () => {
  it('registers all four skyhook tools and hooks session_shutdown', async () => {
    const registered: Array<string> = []
    const shutdowns: Array<() => Promise<void> | void> = []
    const fakePi = {
      registerTool: (tool: { readonly name: string }) => {
        registered.push(tool.name)
      },
      on: (event: string, handler: () => Promise<void> | void) => {
        if (event === 'session_shutdown') shutdowns.push(handler)
      },
    } as unknown as ExtensionAPI

    extension(fakePi)

    expect(registered).toEqual(['skyhook_pending', 'skyhook_show', 'skyhook_complete', 'skyhook_quarantine'])
    expect(shutdowns).toHaveLength(1)
    await shutdowns[0]?.()
  })
})
