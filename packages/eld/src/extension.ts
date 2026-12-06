import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { NodeServices } from '@effect/platform-node'
import { Extension } from '@eld/sdk'
import { Home } from '@eld/sdk/Home'
import { Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { Type } from 'typebox'
import * as Eld from './Eld.ts'
import * as Inbox from './Inbox.ts'
import * as Tools from './Tools.ts'

const inboxLayer = Layer.unwrap(Effect.gen(function* () {
  const filename = yield* Eld.resolveInboxPath()
  return Inbox.layerAt(filename)
}))

const services = Layer.merge(inboxLayer, Tools.ProviderReader.layer).pipe(
  Layer.provideMerge(Home.layer),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(FetchHttpClient.layer),
)

export default function (pi: ExtensionAPI) {
  const runtime = Extension.runtime(pi, services)

  pi.registerTool({
    name: 'skyhook_pending',
    label: 'List pending Skyhook events',
    description:
      'List webhook relay events not yet completed, oldest first. Returns each event with its `ref` (`provider:eventId`), `subject` (`provider:sourceRecordId`), metadata, and counts of remaining and quarantined items.',
    parameters: Type.Object({
      limit: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 200, description: 'List at most this many events; default 20' }),
      ),
    }),
    async execute(_id, params) {
      return { content: [{ type: 'text', text: await runtime.runPromise(Tools.pending(params)) }], details: undefined }
    },
  })

  pi.registerTool({
    name: 'skyhook_show',
    label: 'Show Skyhook event and record',
    description:
      'Read one Skyhook event and the current state of its provider record (Granola note, Pocket recording) as JSON. Transcripts are omitted by default; set `transcript: true` only when the summary is not enough, as transcripts can be very long.',
    parameters: Type.Object({
      ref: Type.String({ description: 'Event reference as `provider:eventId`, from `skyhook/event` or `skyhook_pending`' }),
      transcript: Type.Optional(
        Type.Boolean({ description: 'Include the full transcript (default false; use only when summary is not enough)' }),
      ),
    }),
    async execute(_id, params) {
      return { content: [{ type: 'text', text: await runtime.runPromise(Tools.show(params)) }], details: undefined }
    },
  })

  pi.registerTool({
    name: 'skyhook_complete',
    label: 'Complete Skyhook event',
    description:
      'Mark a Skyhook event handled so `skyhook_pending` stops listing it. Idempotent: completing an already completed event succeeds with `already_completed`.',
    parameters: Type.Object({
      ref: Type.String({ description: 'Event reference as `provider:eventId`' }),
    }),
    async execute(_id, params) {
      return { content: [{ type: 'text', text: await runtime.runPromise(Tools.complete(params)) }], details: undefined }
    },
  })

  pi.registerTool({
    name: 'skyhook_quarantine',
    label: 'List quarantined Skyhook messages',
    description: 'List queue messages kept because they could not be decoded or stored as valid Skyhook events, as JSON.',
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: 'text', text: await runtime.runPromise(Tools.quarantine()) }], details: undefined }
    },
  })
}
