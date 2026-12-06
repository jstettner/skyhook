# Setting up Skyhook with eld

`@hermes-webhook-relay/eld` connects eld to a deployed Skyhook webhook relay (Cloudflare Worker + Queue) through
four parts:

- **A sensor** (`packages/eld/src/sensor.ts`) that runs inside the eld daemon, pulls events from the Cloudflare Queue
  into a local SQLite inbox (`~/.eld/sensors/skyhook/inbox.sqlite` by default), and emits `skyhook/event` signals.
- **A pi extension** (`packages/eld/src/extension.ts`) that registers `skyhook_pending`, `skyhook_show`,
  `skyhook_complete`, and `skyhook_quarantine` directly in sessions (no `bash` or compiled binary needed).
- **The `skyhook` skill** (`packages/eld/skills/skyhook`).
- **The `skyhook/event` signal guide** (`packages/eld/signals/event.md`), discovered automatically by eld from
  `packages/eld/package.json`.

Unlike packages shipped inside eld's own `packages/` directory, Skyhook lives in its own checkout. Ask the person for
the path to their Skyhook checkout rather than guessing.

## 1. Relay setup and secrets (the person)

Deploying the Worker, enabling queue pull, creating API keys, and saving secrets belong to the person — give them these
exact steps and wait for them to confirm rather than trying them yourself:

1. Deploy the Skyhook Cloudflare Worker with `WEBHOOK_PROVIDERS` (such as `granola,pocket`) and each enabled provider's
   signing secret, and enable HTTP pull on the queue:
   ```sh
   wrangler queues consumer http add hermes-webhook-events --message-retries 100
   ```
2. Create a Cloudflare API token with **Account -> Queues -> Edit**, plus API keys for whichever providers are enabled
   (Granola: Settings -> API; Pocket: `pk_…` key).
3. Save the secrets in eld:
   ```sh
   eld secret set skyhook-cloudflare-token
   eld secret set skyhook-granola-api-key   # if using Granola
   eld secret set skyhook-pocket-api-key    # if using Pocket
   ```
4. Share the non-secret details you need for `eld.json`:
   - Path to the Skyhook checkout (for example `/path/to/skyhook`)
   - Cloudflare `accountId` and `queueId`
   - Which sessions should be able to read meetings (typically `main`, `proactive`, and `imessage` if configured)
   - Whether `skyhook/event` should wake an existing `proactive` job or its own dedicated job

The pi extension looks up `skyhook-<provider>-api-key` in `~/.eld/secrets.json` first, and falls back to
`GRANOLA_API_KEY` / `POCKET_API_KEY` from the environment or `RELAY_ENV_FILE` (`~/.config/hermes-webhook-relay/env`).

## 2. Check the Skyhook checkout

Confirm dependencies are installed in the Skyhook checkout (`node_modules` present; run `bun install` inside the
checkout if not). No build step is needed for eld: Node >= 22.19 loads the `.ts` files directly.

## 3. Configure `eld.json`

Add the pi extension and skill to each session that should inspect or act on meetings (typically `main`, `proactive`, and
`imessage`, leaving narrow or shared group sessions without them), and add the sensor under `sensors`:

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
    },
    "imessage": {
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

### Sensor config keys

| Key         |                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `accountId` | Cloudflare account ID hosting the queue                                                                 |
| `queueId`   | Cloudflare Queue ID for relayed webhook events                                                          |
| `token`     | Cloudflare API token (Account -> Queues -> Edit), referenced as `{ "secret": "skyhook-cloudflare-token" }` |
| `every`     | Polling interval in minutes (integer >= 1), default `2`                                                 |
| `inbox`     | Optional SQLite inbox path (relative paths resolve under `ELD_HOME`), default `~/.eld/sensors/skyhook/inbox.sqlite` |

## 4. Wake a job on `skyhook/event`

Add `skyhook/event` to the existing signal triage job (`~/.eld/jobs/proactive.md`) so meetings get cross-source context
alongside mail, calendar, and reminders — or create a dedicated job (for example `~/.eld/jobs/meetings.md`):

```markdown
---
on: [skyhook/event]
session: proactive
fresh: true
---

New meeting events arrived via Skyhook. Read each event with `skyhook_show` (summary first; add `transcript: true` only
when needed), follow it into notes, tasks, calendar and recent mail for context, record anything durable where it
belongs, mark handled events done with `skyhook_complete`, and decide following the eld skill's proactive reference
whether to text the person. Record a decision for each subject with `decide`.
```

## 5. Optional: `relay-consumer` CLI alongside eld

If the person also wants to inspect or complete events manually from the shell, build `relay-consumer` (`bun run build`
in the Skyhook checkout) and point it at eld's inbox:

```sh
RELAY_INBOX=~/.eld/sensors/skyhook/inbox.sqlite relay-consumer pending
```

## 6. Verify

1. Run `eld check` to confirm `eld.json`, the extension, skill, and job files check out.
2. Run `eld inspect` to confirm the expected sessions list `@hermes-webhook-relay/eld`.
3. Run `eld restart` (or have the person run `eld install` from their macOS login session if the daemon isn't installed
   yet), then check `~/.eld/eld.log` for `sensor started` with `sensor: skyhook`.
4. Call `skyhook_pending` in a session with the extension loaded to confirm the inbox opens cleanly.
