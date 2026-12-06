# @hermes-webhook-relay/eld

An [eld](https://github.com/jstettner/eld) extension for Skyhook (built on `@eld/sdk`) that turns relayed Granola and
Pocket webhook events into eld signals and gives sessions direct pi tools to read and complete them:

- **Sensor** (`src/sensor.ts`): runs inside the eld daemon on a schedule, pulls new events from Cloudflare Queues into
  a local SQLite inbox (using Node's built-in `node:sqlite` via `@effect/sql-sqlite-node`), and emits `skyhook/event`
  signals with subject `<provider>:<sourceRecordId>`.
- **Pi extension** (`src/extension.ts`): registers `skyhook_pending`, `skyhook_show`, `skyhook_complete`, and
  `skyhook_quarantine` directly in sessions (no `bash` required).
- **Signal guide** (`signals/event.md`): declared in `package.json` under `eld.signals.event`, so eld automatically
  attaches it to "What woke you" when a job wakes on `skyhook/event`.
- **Skill** (`skills/skyhook`): runtime guide (`SKILL.md`) and full setup instructions (`references/setup.md`).

## Secrets

```sh
eld secret set skyhook-cloudflare-token
eld secret set skyhook-granola-api-key   # if using Granola
eld secret set skyhook-pocket-api-key    # if using Pocket
```

## Quick configuration (`eld.json`)

```json
{
  "sessions": {
    "main": {
      "extensions": ["/path/to/skyhook/packages/eld/src/extension.ts"],
      "skills": ["/path/to/skyhook/packages/eld/skills/skyhook"]
    },
    "proactive": {
      "extensions": ["/path/to/skyhook/packages/eld/src/extension.ts"],
      "skills": ["/path/to/skyhook/packages/eld/skills/skyhook"]
    }
  },
  "sensors": [
    {
      "module": "/path/to/skyhook/packages/eld/src/sensor.ts",
      "config": {
        "accountId": "your-cloudflare-account-id",
        "queueId": "your-cloudflare-queue-id",
        "token": { "secret": "skyhook-cloudflare-token" },
        "every": 2
      }
    }
  ]
}
```

See [`skills/skyhook/references/setup.md`](skills/skyhook/references/setup.md) for full setup and job examples.
