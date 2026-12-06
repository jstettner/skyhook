import { Home } from '@eld/sdk/Home'
import * as ConsumerInbox from '@hermes-webhook-relay/consumer/Inbox'
import * as SourceRecord from '@hermes-webhook-relay/consumer/SourceRecord'
import * as SourceRecordProviders from '@hermes-webhook-relay/consumer/SourceRecordProviders'
import type { EventEnvelope } from '@hermes-webhook-relay/envelope'
import { Context, Effect, type FileSystem, Layer, type Path, Schema } from 'effect'
import { HttpClient } from 'effect/http'
import * as Eld from './Eld.ts'
import * as Watch from './Watch.ts'

export class ProviderReader extends Context.Service<ProviderReader, {
  readonly read: (
    provider: EventEnvelope.Provider,
    sourceRecordId: EventEnvelope.SourceRecordId,
    options: SourceRecord.Options,
  ) => Effect.Effect<Schema.Json, SourceRecord.ReadFailed | SourceRecord.Unavailable | Eld.MissingProviderKey>
}>()('skyhook-eld/ProviderReader') {
  static readonly layer: Layer.Layer<
    ProviderReader,
    never,
    HttpClient.HttpClient | FileSystem.FileSystem | Path.Path | Home
  > = Layer.effect(
    ProviderReader,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | Home>()

      return ProviderReader.of({
        read: Effect.fn('ProviderReader.read')(function* (provider, sourceRecordId, options) {
          const apiKey = yield* Eld.resolveProviderApiKey(provider).pipe(Effect.provide(context))
          const reader = yield* SourceRecordProviders.providers[provider].reader(apiKey).pipe(
            Effect.provideService(HttpClient.HttpClient, client),
          )
          return yield* reader.read(sourceRecordId, options)
        }),
      })
    }),
  )
}

const Limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))

const PendingCall = Schema.Struct({
  limit: Schema.optionalKey(Limit),
}).annotate({ identifier: 'SkyhookPendingCall' })

const ShowCall = Schema.Struct({
  ref: ConsumerInbox.RefFromString,
  transcript: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: 'SkyhookShowCall' })

const CompleteCall = Schema.Struct({
  ref: ConsumerInbox.RefFromString,
}).annotate({ identifier: 'SkyhookCompleteCall' })

const PendingOutput = Schema.Struct({
  pending: Schema.Array(Schema.Struct({
    ref: ConsumerInbox.RefFromString,
    subject: Schema.String,
    ...ConsumerInbox.Entry.fields,
  })),
  more: Schema.Number,
  quarantined: Schema.Number,
})

const ShowOutput = Schema.Struct({
  ref: ConsumerInbox.RefFromString,
  subject: Schema.String,
  ...ConsumerInbox.Entry.fields,
  record: Schema.Json,
})

const CompleteOutput = Schema.Struct({
  ref: ConsumerInbox.RefFromString,
  subject: Schema.String,
  result: Schema.Literals(['completed', 'already_completed']),
})

const encodeJson = <S extends Schema.Constraint>(schema: S) => (value: S['Type']) =>
  Schema.encodeEffect(schema)(value).pipe(
    Effect.orDie,
    Effect.map((encoded) => JSON.stringify(encoded, null, 2)),
  )

export const pending = Effect.fn('Tools.pending')(function* (input: unknown) {
  const { limit = 20 } = yield* Schema.decodeUnknownEffect(PendingCall)(input)
  const inbox = yield* ConsumerInbox.Inbox
  const { entries, total } = yield* inbox.pending(limit)
  const quarantined = yield* inbox.quarantinedCount
  return yield* encodeJson(PendingOutput)({
    pending: entries.map((entry) => ({
      ref: entry.event,
      subject: Watch.subjectOf(entry.event),
      ...entry,
    })),
    more: total - entries.length,
    quarantined,
  })
})

export const show = Effect.fn('Tools.show')(function* (input: unknown) {
  const { ref, transcript = false } = yield* Schema.decodeUnknownEffect(ShowCall)(input)
  const inbox = yield* ConsumerInbox.Inbox
  const reader = yield* ProviderReader
  const entry = yield* inbox.get(ref)
  const record = yield* reader.read(entry.event.provider, entry.event.sourceRecordId, { transcript })
  return yield* encodeJson(ShowOutput)({
    ref,
    subject: Watch.subjectOf(entry.event),
    ...entry,
    record,
  })
})

export const complete = Effect.fn('Tools.complete')(function* (input: unknown) {
  const { ref } = yield* Schema.decodeUnknownEffect(CompleteCall)(input)
  const inbox = yield* ConsumerInbox.Inbox
  const entry = yield* inbox.get(ref)
  const outcome = yield* inbox.complete(ref)
  return yield* encodeJson(CompleteOutput)({
    ref,
    subject: Watch.subjectOf(entry.event),
    result: outcome === 'Completed' ? 'completed' : 'already_completed',
  })
})

export const quarantine = Effect.fn('Tools.quarantine')(function* () {
  const inbox = yield* ConsumerInbox.Inbox
  return yield* encodeJson(Schema.Array(ConsumerInbox.Quarantined))(yield* inbox.quarantined)
})
