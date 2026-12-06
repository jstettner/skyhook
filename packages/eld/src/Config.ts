import { Time } from '@eld/sdk'
import { Effect, Schema } from 'effect'

export const Config = Schema.Struct({
  accountId: Schema.NonEmptyString,
  queueId: Schema.NonEmptyString,
  token: Schema.RedactedFromValue(Schema.NonEmptyString),
  every: Time.Minutes.pipe(Schema.withDecodingDefaultKey(Effect.succeed(Time.Minutes.make(2)))),
  inbox: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: 'SkyhookSensorConfig' })

export type Config = typeof Config.Type
