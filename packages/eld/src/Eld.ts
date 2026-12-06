import * as Extension from '@eld/sdk/Extension'
import { Home } from '@eld/sdk/Home'
import { Directory } from '@eld/sdk/Paths'
import * as Secrets from '@eld/sdk/Secrets/Secrets'
import * as SecretsFile from '@eld/sdk/Secrets/SecretsFile'
import * as ConsumerConfig from '@hermes-webhook-relay/consumer/Config'
import * as SourceRecordProviders from '@hermes-webhook-relay/consumer/SourceRecordProviders'
import type { EventEnvelope } from '@hermes-webhook-relay/envelope'
import { Config, Effect, Option, Path, Redacted, Result, Schema } from 'effect'
import { fileURLToPath } from 'node:url'

const SENSOR_NAME = Extension.Name.make('skyhook')
const PACKAGE_ROOT = Directory.make(fileURLToPath(new URL('..', import.meta.url)))
const InboxField = Schema.Struct({ inbox: Schema.NonEmptyString })

export const resolveInboxPath = Effect.fn('Eld.resolveInboxPath')(function* (
  packageRoot: Directory = PACKAGE_ROOT,
) {
  const home = yield* Home
  const path = yield* Path.Path
  const fromEnv = yield* Config.option(Config.String('RELAY_INBOX')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (Option.isSome(fromEnv) && fromEnv.value.trim() !== '') {
    return path.resolve(fromEnv.value)
  }

  const fromSensor = yield* Extension.sensorConfig(packageRoot, InboxField).pipe(
    Effect.orElseSucceed(() => Option.none<typeof InboxField.Type>()),
  )
  if (Option.isSome(fromSensor)) {
    return path.resolve(home.root, fromSensor.value.inbox)
  }

  return path.join(yield* Extension.sensorStorage(SENSOR_NAME), 'inbox.sqlite')
})

export const providerSecretName = (provider: EventEnvelope.Provider): Secrets.Name =>
  Secrets.Name.make(`skyhook-${provider}-api-key`)

export class MissingProviderKey extends Schema.TaggedError<MissingProviderKey>()('MissingProviderKey', {
  provider: Schema.String,
  secretName: Secrets.Name,
  apiKeyVariable: Schema.String,
}) {
  override get message(): string {
    return `set eld secret ${this.secretName} (\`eld secret set ${this.secretName}\`) or ${this.apiKeyVariable} to read ${this.provider} records`
  }
}

export const resolveProviderApiKey = Effect.fn('Eld.resolveProviderApiKey')(function* (
  provider: EventEnvelope.Provider,
) {
  const secretName = providerSecretName(provider)
  const { apiKeyVariable } = SourceRecordProviders.providers[provider]
  const secrets = yield* SecretsFile.read().pipe(Effect.orElseSucceed(() => Secrets.empty))
  const resolved = Secrets.resolve({ secret: secretName }, secrets)
  if (Result.isSuccess(resolved) && typeof resolved.success === 'string') {
    return Redacted.make(resolved.success)
  }

  const fromConfig = yield* Config.option(Config.Redacted(apiKeyVariable)).pipe(
    Effect.provide(ConsumerConfig.layerEnvFile),
    Effect.map(Option.filter((value) => Redacted.value(value).trim() !== '')),
    Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>()),
  )
  if (Option.isSome(fromConfig)) return fromConfig.value

  return yield* new MissingProviderKey({ provider, secretName, apiKeyVariable })
})
