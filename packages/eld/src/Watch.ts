import type * as Extension from '@eld/sdk/Extension'
import { Home } from '@eld/sdk/Home'
import * as SignalKind from '@eld/sdk/Signal/Kind'
import * as Signal from '@eld/sdk/Signal/Signal'
import * as Time from '@eld/sdk/Time'
import * as ConsumerInbox from '@hermes-webhook-relay/consumer/Inbox'
import * as Pull from '@hermes-webhook-relay/consumer/Pull'
import * as QueueClient from '@hermes-webhook-relay/consumer/QueueClient'
import type { EventEnvelope } from '@hermes-webhook-relay/envelope'
import { Clock, Config as EffectConfig, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import type * as SensorConfig from './Config.ts'
import * as Inbox from './Inbox.ts'

export const SIGNAL_KIND = SignalKind.Kind.make('skyhook/event')

const WATCH_FILE = 'watch.json'
const PENDING_LIMIT = 500

export const subjectOf = (event: Pick<EventEnvelope.EventEnvelope, 'provider' | 'sourceRecordId'>): Signal.Subject =>
  Signal.Subject.make(`${event.provider}:${event.sourceRecordId}`)

const WatchState = Schema.Struct({
  emitted: Schema.Array(Schema.String),
}).annotate({ identifier: 'SkyhookWatchState' })

type WatchState = typeof WatchState.Type

const WatchStateJson = Schema.fromJsonString(WatchState)

const readState = Effect.fn('Watch.readState')(function* (storage: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(storage, WATCH_FILE)
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) {
    return { emitted: [] } satisfies WatchState
  }
  const text = yield* fs.readFileString(file)
  return yield* Schema.decodeUnknownEffect(WatchStateJson)(text).pipe(
    Effect.orElseSucceed(() => ({ emitted: [] }) satisfies WatchState),
  )
})

const writeState = Effect.fn('Watch.writeState')(function* (storage: string, state: WatchState) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(storage, WATCH_FILE)
  const staged = `${file}.tmp`
  const encoded = yield* Schema.encodeEffect(WatchStateJson)(state).pipe(Effect.orDie)
  yield* fs.writeFileString(staged, encoded)
  yield* fs.rename(staged, file)
})

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

export const tick = Effect.fn('Watch.tick')(function* (sensing: Extension.Sensing) {
  const summary = yield* Pull.run().pipe(
    Effect.tapError((error) =>
      Effect.logWarning('skyhook pull failed').pipe(
        Effect.annotateLogs({ reason: error instanceof Error ? error.message : String(error) }),
      ),
    ),
    Effect.option,
  )

  if (Option.isSome(summary)) {
    if (summary.value.quarantined > 0) {
      yield* Effect.logWarning('skyhook quarantined messages').pipe(
        Effect.annotateLogs({ count: summary.value.quarantined }),
      )
    }
    if (summary.value.held > 0) {
      yield* Effect.logWarning('skyhook held messages for a newer consumer').pipe(
        Effect.annotateLogs({ count: summary.value.held }),
      )
    }
  }

  const inbox = yield* ConsumerInbox.Inbox
  const { entries, total } = yield* inbox.pending(PENDING_LIMIT)
  if (total > entries.length) {
    yield* Effect.logWarning('skyhook has more pending events than one tick emits').pipe(
      Effect.annotateLogs({ total, limit: PENDING_LIMIT }),
    )
  }

  const state = yield* readState(sensing.storage)
  const emitted = new Set(state.emitted)
  const pendingRefs = new Set(entries.map((entry) => ConsumerInbox.formatRef(entry.event)))
  const fresh = entries.filter((entry) => !emitted.has(ConsumerInbox.formatRef(entry.event)))

  let emittedCount = 0
  for (const entry of fresh) {
    const ref = ConsumerInbox.formatRef(entry.event)
    const at = Time.EpochMillis.make(yield* Clock.currentTimeMillis)
    yield* sensing.emit({
      kind: SIGNAL_KIND,
      key: Signal.Key.make(ref),
      subject: subjectOf(entry.event),
      at,
      data: {
        ref,
        provider: entry.event.provider,
        eventType: entry.event.eventType,
        sourceRecordId: entry.event.sourceRecordId,
        sourceTimestamp: entry.event.sourceTimestamp,
      },
    })
    emitted.add(ref)
    emittedCount++
  }

  // Prune refs that are no longer pending once every pending event is in view.
  const nextEmitted = total === entries.length
    ? [...emitted].filter((ref) => pendingRefs.has(ref))
    : [...emitted]

  if (!sameList(state.emitted, nextEmitted)) {
    yield* writeState(sensing.storage, { emitted: nextEmitted })
  }

  if (emittedCount > 0) {
    yield* Effect.logInfo('skyhook events emitted').pipe(Effect.annotateLogs({ count: emittedCount }))
  }
})

const sensorInboxFile = Effect.fn('Watch.sensorInboxFile')(function* (
  config: SensorConfig.Config,
  storage: string,
) {
  const path = yield* Path.Path
  if (config.inbox !== undefined) {
    const home = yield* Home
    return path.resolve(home.root, config.inbox)
  }
  const fromEnv = yield* EffectConfig.option(EffectConfig.String('RELAY_INBOX')).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  )
  if (Option.isSome(fromEnv) && fromEnv.value.trim() !== '') {
    return path.resolve(fromEnv.value)
  }
  return path.join(storage, 'inbox.sqlite')
})

export const run = Effect.fn('Watch.run')(function* (config: SensorConfig.Config, sensing: Extension.Sensing) {
  const inboxFile = yield* sensorInboxFile(config, sensing.storage)
  const services = Layer.merge(
    QueueClient.layer({ accountId: config.accountId, queueId: config.queueId, token: config.token }),
    Inbox.layerAt(inboxFile),
  )

  yield* tick(sensing).pipe(
    Effect.catch((error) =>
      Effect.logWarning('skyhook watch failed').pipe(
        Effect.annotateLogs({ reason: error instanceof Error ? error.message : String(error) }),
      ),
    ),
    Effect.andThen(Effect.sleep(`${config.every} minutes`)),
    Effect.forever,
    Effect.provide(services),
  )
})
