import { Extension } from '@eld/sdk'
import { Home } from '@eld/sdk/Home'
import { Directory } from '@eld/sdk/Paths'
import { NodeServices } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Redacted, Result } from 'effect'
import * as Eld from '../src/Eld.ts'
import sensor from '../src/sensor.ts'

const withHome = (home: string, env: Record<string, string> = {}) =>
  Home.layer.pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ ELD_HOME: home, ...env }))),
  )

describe('sensor contract', () => {
  it('matches @eld/sdk Extension.isSensor', () => {
    expect(Extension.isSensor(sensor)).toBe(true)
    expect(sensor.name).toBe('skyhook')
  })

  it.effect('redacts literal secrets in config while preserving non-secret fields', () => Effect.gen(function* () {
    const redacted = yield* sensor.redact(Extension.ExtensionConfig.make({
      accountId: 'acc_123',
      queueId: 'queue_456',
      token: 'cf_secret_value',
      every: 5,
    }))

    expect(redacted).toEqual({
      accountId: 'acc_123',
      queueId: 'queue_456',
      token: '<redacted>',
      every: 5,
    })
  }))

  it.effect('fails cleanly on invalid sensor config', () => Effect.gen(function* () {
    const result = yield* sensor.redact(
      Extension.ExtensionConfig.make({ accountId: 'acc_123', queueId: 'q', token: 't', every: 0 }),
    ).pipe(Effect.result)

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain('skyhook stopped: its config is invalid')
    }
  }))
})

describe('Eld.resolveInboxPath', () => {
  it.effect('defaults to <ELD_HOME>/sensors/skyhook/inbox.sqlite', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()

    const resolved = yield* Eld.resolveInboxPath().pipe(Effect.provide(withHome(home)))
    expect(resolved).toBe(path.join(home, 'sensors', 'skyhook', 'inbox.sqlite'))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('prefers RELAY_INBOX over eld.json and default', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const custom = path.join(home, 'env-inbox.sqlite')

    const resolved = yield* Eld.resolveInboxPath().pipe(
      Effect.provide(withHome(home, { RELAY_INBOX: custom })),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ RELAY_INBOX: custom }))),
    )
    expect(resolved).toBe(custom)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('reads custom inbox from skyhook sensor config in eld.json', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const pkgRoot = Directory.make(path.join(home, 'skyhook-pkg'))

    yield* fs.writeFileString(
      path.join(home, 'eld.json'),
      JSON.stringify({
        sensors: [
          { module: '/other/sensor.ts', config: { inbox: 'wrong.sqlite' } },
          { module: path.join(pkgRoot, 'src', 'sensor.ts'), config: { inbox: 'state/custom.sqlite' } },
        ],
      }),
    )

    const resolved = yield* Eld.resolveInboxPath(pkgRoot).pipe(
      Effect.provide(withHome(home)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
    )
    expect(resolved).toBe(path.join(home, 'state', 'custom.sqlite'))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
})

describe('Eld.resolveProviderApiKey', () => {
  it.effect('prefers eld secrets.json over environment variables', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()

    yield* fs.writeFileString(
      path.join(home, 'secrets.json'),
      JSON.stringify({ 'skyhook-granola-api-key': 'from-eld-secrets' }),
    )

    const key = yield* Eld.resolveProviderApiKey('granola').pipe(
      Effect.provide(withHome(home)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ GRANOLA_API_KEY: 'from-env' }))),
    )
    expect(Redacted.value(key)).toBe('from-eld-secrets')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('falls back to environment variable and then dotenv file', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const envFile = path.join(home, 'relay.env')

    yield* fs.writeFileString(envFile, 'GRANOLA_API_KEY=from-dotenv\nPOCKET_API_KEY=pk_dotenv\n')

    const fromEnv = yield* Eld.resolveProviderApiKey('granola').pipe(
      Effect.provide(withHome(home)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({
        RELAY_ENV_FILE: envFile,
        GRANOLA_API_KEY: 'from-env',
      }))),
    )
    expect(Redacted.value(fromEnv)).toBe('from-env')

    const fromFile = yield* Eld.resolveProviderApiKey('pocket').pipe(
      Effect.provide(withHome(home)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ RELAY_ENV_FILE: envFile }))),
    )
    expect(Redacted.value(fromFile)).toBe('pk_dotenv')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect('ignores empty values and reports both eld secret and env variable when missing', () => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped()

    const result = yield* Eld.resolveProviderApiKey('granola').pipe(
      Effect.provide(withHome(home)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ GRANOLA_API_KEY: '   ' }))),
      Effect.result,
    )

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) {
      expect(result.failure._tag).toBe('MissingProviderKey')
      expect(result.failure.message).toContain('eld secret set skyhook-granola-api-key')
      expect(result.failure.message).toContain('GRANOLA_API_KEY')
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
})
