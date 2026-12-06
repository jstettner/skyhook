import * as ConsumerInbox from '@hermes-webhook-relay/consumer/Inbox'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Effect, FileSystem, Layer, Path } from 'effect'

export const layerAt = (filename: string) =>
  Layer.unwrap(Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(filename), { recursive: true, mode: 0o700 })
    return ConsumerInbox.layer.pipe(Layer.provide(SqliteClient.layer({ filename })))
  }))
