# The HighLevel kit, for Claude

You're adding Superforge's HighLevel kit to a copy of Foundation: tables
for a business's contacts and everything said and done with them, an
import that brings their HighLevel sub-account into those tables, and a
read every five minutes that keeps them current while the business still
works in HighLevel. It only reads HighLevel: nothing here writes to it.

**Read this whole file before you start**, then work through it in order.
Each step ends with a check, and you go on only once it passes.

`reference/` is a working implementation, laid out at the paths its files
go to in a copy, and checked on the Foundation release `kit.json` names:
copy it, then adapt it where the owner wants something different. The
schema is a recommendation, from Skylevel, Superforge's CRM template, where
the hard decisions are already made: change it with the owner if their
business needs something else, and change the import's writers with it.
The rest (the client, its pacing, the record schemas, the message types,
the change lists) is what was learned from reading real sub-accounts, and
is best kept as it is. `reference/source/backend/highlevel/README.md`,
which you copy in, says what comes in where; read it before step 1.

Everything below runs in the copy's own folder, on a branch, as its
`CLAUDE.md` says to work there. Where a step talks to the owner, talk to
them as `CLAUDE.md`'s "Who you're working with" says, or, while it still
says "Not said yet", in plain words, and ask whether they've worked with
code before.

**Never ask for the token in the chat, and never print it, write it into
a tracked file or commit it.** The owner pastes it into `.env`, which git
ignores, and into Railway's dashboard for production.

## 1. Check the copy

- `.superforge/superforge.json` says `"template": "foundation"`. A copy
  of Skylevel (`premium-template`) already has most of these tables:
  stop, tell the owner, and don't add this kit.
- Its `version` is `kit.json`'s `foundation` or later. Later is fine: the
  kit uses only what Foundation's `app.ts` files are there for. Earlier:
  tell the owner the copy needs an update first (`workbench/updating.md`),
  and stop.
- The copy runs on this computer: `pnpm install` has been run, and
  `pnpm dev` starts. The kit can go in at any point of the copy's own
  setup: if `START-HERE.md` is still there, the owner asked for this kit,
  so add it now, say the setup carries on after, and start the setup only
  if they want to. Until the setup's third step puts the app online, the
  import runs into this computer's database.
- None of the tables the kit adds is there already
  (`source/database/schema/`): `contacts`, `email_addresses`,
  `phone_numbers`, `social_profiles`, `email_messages`,
  `email_participants`, `phone_messages`, `phone_calls`,
  `social_messages`, `calendars`, `appointments`, `tasks`, `notes`,
  `external_ids`, `fields` and `record_fields`. If one is, the copy has
  its own: map the import's writers onto it with the owner, rather than
  adding a second.

**Check**: the template, the release and the tables are as above, and
`git status` is clean. Make the branch: `git checkout -b highlevel`.

## 2. Tell the owner what's coming, and what you need from them

In a few plain sentences: their HighLevel contacts, with their texts,
calls, emails, Facebook, Instagram and TikTok messages, notes, tasks,
appointments and custom fields, come into the app's own database, and
stay current every five minutes while they still use HighLevel. Files
and call recordings stay in HighLevel for now, as links. Nothing is sent
or changed in HighLevel.

Then ask for two things, and say why each is safe:

1. **The sub-account's location ID.** It's in the address bar when
   they're in the sub-account: `app.gohighlevel.com/v2/location/<ID>/…`
   (or their own white-label domain). It isn't a secret: it goes in the
   code.
2. **A Private Integration Token**, made in that sub-account (not the
   agency): **Settings → Private Integrations → Create new integration**,
   named something like "My app", with these scopes ticked, all
   read-only, and nothing else:

   ```text
   locations.readonly
   users.readonly
   locations/customFields.readonly
   contacts.readonly
   conversations.readonly
   conversations/message.readonly
   calendars.readonly
   calendars/events.readonly
   ```

   HighLevel shows the token once. They paste it into the copy's `.env`
   themselves, on a line of its own (copy `.env.example` to `.env` first
   if there's none):

   ```bash
   HIGHLEVEL_PIT=pit-…
   ```

   It reads only, and they can delete it in HighLevel at any time. If
   their account doesn't show Private Integrations, their agency has
   turned it off for them: the agency's admin can turn it on, or make the
   token in the sub-account for them.

Ask too whether the team in `source/backend/auth/app.ts` is everyone who
sends messages in HighLevel, by the email they use there: a HighLevel user
who isn't on it comes in as no one, so their messages have no sender. If
the copy's setup hasn't reached its team yet, that's fine: the import can
be run again once it has, and fills in who sent what.

Carry on with steps 3 to 5 while they make the token.

**Check**: you have the location ID. Whether `.env` has the token,
without printing it: `grep -c '^HIGHLEVEL_PIT=.' .env` answers `1`.

## 3. Add the kit's files

Copy everything in `reference/` into the copy at the same paths. Every
file is new, none replaces one of the template's:

```text
source/backend/highlevel/          the client, the import, the read, its README and tests
source/database/schema/contacts.ts the tables
source/database/storage/highlevel.ts  where the scheduled read got to, in the bucket
source/utilities/contacts.ts       the fixed lists the tables' checks are made from
source/utilities/schemas/messages.ts  a call's transcript and a message's files, as JSON
```

Then make these changes to the copy's own files, each one Foundation keeps
for a copy's own entries. If a file has entries of the copy's already, add
to them. The snippets are in the copy's style: four spaces, no semicolons.

- **`source/database/schema/app.ts`**, at its end, in place of its
  `export {}` if it's still there:

    ```ts
    // The contacts, their messages, calendar and fields, from the HighLevel kit
    export * from "./contacts"
    ```

- **`source/database/storage/app.ts`**: the read's place in the bucket, on
  the `Storage` class, listed in `kinds`:

    ```ts
    import { FoundationStorage } from "./files"
    import { highLevelReads } from "./highlevel"
    import type { Files } from "./kind"

    export class Storage extends FoundationStorage {
        override get kinds(): Files<unknown, unknown>[] {
            return [...super.kinds, this.highlevel_reads]
        }

        /** How far the scheduled read of HighLevel has got (./highlevel.ts). */
        get highlevel_reads() {
            return highLevelReads(this.store)
        }
    }
    ```

- **`source/backend/jobs/app.ts`**: the import, in `APP_JOBS`:

    ```ts
    import { importHighLevel } from "@/backend/highlevel/jobs"

    export const APP_JOBS: Job[] = [importHighLevel]
    ```

- **`source/backend/workflows/app.ts`**: the read, in `APP_RUNNERS`:

    ```ts
    import { highLevelReadsRunner } from "@/backend/highlevel/sync/runner"

    export const APP_RUNNERS: Runner[] = [highLevelReadsRunner()]
    ```

- **`source/database/seed/app.ts`**: each table in `APP_UNSEEDED`, with
  why, since a seeder replaces its table's rows and would delete an
  import's:

    ```ts
    // Every table the HighLevel kit added: an import's, which a seeder would
    // clear, and which a dev server fills from HighLevel itself
    const IMPORTED =
        "Brought from HighLevel by the import-highlevel job (backend/highlevel/), never made up: a seeder replaces its table's rows, which would delete an import's"

    export const APP_UNSEEDED: Record<string, string> = {
        contacts: IMPORTED,
        email_addresses: IMPORTED,
        phone_numbers: IMPORTED,
        social_profiles: IMPORTED,
        email_messages: IMPORTED,
        email_participants: IMPORTED,
        phone_messages: IMPORTED,
        phone_calls: IMPORTED,
        social_messages: IMPORTED,
        calendars: IMPORTED,
        appointments: IMPORTED,
        tasks: IMPORTED,
        notes: IMPORTED,
        external_ids: IMPORTED,
        fields: IMPORTED,
        record_fields: IMPORTED
    }
    ```

- **`.railway/app.ts`**: the token as a secret the owner sets in Railway's
  dashboard: `preserve` imported at the top, and the variable in `APP`'s
  `env`:

    ```ts
    import { preserve } from "railway/iac"
    ```

    ```ts
        env: {
            // The HighLevel sub-account's Private Integration Token, which the
            // owner sets in Railway's dashboard (source/backend/highlevel/)
            HIGHLEVEL_PIT: preserve()
        }
    ```

- **`.env.example`**, at its end:

    ```bash
    # The HighLevel sub-account's Private Integration Token, for the import on a
    # dev server (source/backend/highlevel/README.md, "Setting it up"). The
    # owner pastes it here, and into Railway for production; it never goes in
    # a chat or a commit.
    HIGHLEVEL_PIT=
    ```

- **`CLAUDE.md`**, under "This app's own", in place of "None, as the
  template ships" if it's still there, with `kit.json`'s version:

    ```markdown
    - **`source/backend/highlevel/`** — the business's HighLevel sub-account, brought in and kept current, read-only, from Superforge's HighLevel kit 1.0.1 (github.com/superforge-studio/starter-kits): `app.ts`, which sub-account by its location ID, when keeping it current began (`KEEP_CURRENT_SINCE`) and the phone country, `index.ts`'s `appHighLevel()`, with its token from `HIGHLEVEL_PIT`, `client.ts`, its calls, paced (`pacing.ts`), tried again and checked with zod (`records.ts`), `jobs.ts`, the job `import-highlevel`, listed in `jobs/app.ts`, a dry run, then each contact with their whole history a step each (`import/`), never writing over a change made here, and `sync/`, the scheduled read every five minutes of what changed since the last, on a runner listed in `workflows/app.ts`; its README has what comes in where.
    - **`source/database/schema/contacts.ts`** — the HighLevel kit's tables, which `schema/app.ts` exports: `contacts`, their `email_addresses`, `phone_numbers` and `social_profiles`, every message through them (`email_messages` with `email_participants`, `phone_messages`, `phone_calls`, `social_messages`), `calendars`, `appointments`, `tasks`, `notes`, `external_ids`, what a row is called in HighLevel with the record as it last sent it, and `fields` with `record_fields`, a contact's fields; their fixed lists in `utilities/contacts.ts`, and where the scheduled read got to in the bucket (`storage/highlevel.ts`).
    ```

Then:

```bash
pnpm add libphonenumber-js
```

```bash
pnpm database:generate --name=highlevel
```

**Check**: `pnpm format && pnpm check` passes. The kit brings its own
tests (`source/backend/highlevel/**/tests/`), against a sub-account made
up in memory. A copy that isn't on GitHub yet has no `origin/main` for
the upgrade test to start from, which fails it with "Not a valid object
name origin/main": run `pnpm format && UPGRADE_FROM=main pnpm check`
there, which upgrades from the copy's own `main`, before the kit.

## 4. Point it at the sub-account

- Put the location ID in `HIGHLEVEL_LOCATION_ID`, in
  `source/backend/highlevel/app.ts`.
- `PHONE_COUNTRY` there is `US`: the country a number written without its
  country code is read in. The dry run says if the sub-account's is
  another.

**Check**: `HIGHLEVEL_LOCATION_ID` is the ID the owner gave, and `.env`
has the token (step 2's check).

## 5. The dry run

Start the dev server (`pnpm dev`, or the preview Claude starts from
`.claude/launch.json`). It serves on port 3000, as the calls below are
written; if another program already has 3000, Vite takes the next free
port and prints it beside `Local:`, so use that port in every call. Then
call the job's dry run as the owner. A dev
server's login shows its code rather than emailing it, so you can log in
with curl, keeping its cookie in your scratchpad, never in the copy:

```bash
curl -s -c <scratchpad>/cookies.txt -X POST http://localhost:3000/api/auth/start -H 'content-type: application/json' -d '{"email":"<the owner'"'"'s email, from source/backend/auth/app.ts>"}'
```

It answers `development.code`. Then:

```bash
curl -s -b <scratchpad>/cookies.txt -c <scratchpad>/cookies.txt -X POST http://localhost:3000/api/auth/verify -H 'content-type: application/json' -d '{"email":"<the same email>","code":"<the code>"}'
```

```bash
curl -s -b <scratchpad>/cookies.txt -X POST http://localhost:3000/api/jobs/import-highlevel -H 'content-type: application/json' -d '{"input":{}}'
```

The dry run reads HighLevel and changes nothing. Its `plan.summary` says:

- **Scopes the token is missing**, if HighLevel refused it any. The owner
  edits the integration in HighLevel to add them (the token stays the
  same), or makes a new one into `.env`.
- **How many contacts** it would bring, and **the latest few, by ID and
  name**, to try it on first.
- **Whether `PHONE_COUNTRY`** needs to change.
- **Who on HighLevel's team isn't on the team here.** Tell the owner who;
  adding them is a change to `source/backend/auth/app.ts` (the copy's
  `CLAUDE.md` and `source/backend/auth/README.md` have how).
- **How the custom fields come in**, and which hold files, which stay in
  the kept record.

**Check**: the summary names the sub-account, by the name the owner
knows, and no scope is missing.

## 6. Try a few contacts

Run it on the latest few the dry run named:

```bash
curl -s -b <scratchpad>/cookies.txt -X POST http://localhost:3000/api/jobs/import-highlevel -H 'content-type: application/json' -d '{"input":{"contacts":["<ID>","<ID>","<ID>"]},"dry_run":false}'
```

It answers the run's ID (`run_id`). Follow it at
`GET /api/workflows/runs/<run_id>`, which answers `{ run }`, until
`run.status` is `succeeded`; `run.output` is what it brought, by kind, as
JSON text. Then show the owner what came in, with
`pnpm database:sql` (each contact's name, their latest messages, their
fields), and have them check it against HighLevel.

**Check**: the run succeeded, its counts have no `failed` the logs don't
explain, and the owner recognizes their contacts and what was said.

## 7. The full import

Say how long it'll take before you start it: six calls a contact, and one
more for each email, at about six calls a second, so roughly 1,000
contacts every 20 to 30 minutes (22,500 took about seven hours on
superforge.studio's own). HighLevel allows a token 200,000 calls a day, of
which the import leaves the last 20,000, so above about 20,000 contacts it
may wait for the next day, by itself. It runs in the dev server: if the
server stops, the run picks up where it was once it starts again.

```bash
curl -s -b <scratchpad>/cookies.txt -X POST http://localhost:3000/api/jobs/import-highlevel -H 'content-type: application/json' -d '{"input":{},"dry_run":false}'
```

Keep the run's ID and the moment it started
(`GET /api/workflows/runs/<run_id>`'s `run.created_at`): step 8 needs it.

**Check**: the run has `succeeded`, and the number of contacts here
(`select count(*) from contacts`) is the dry run's, less any HighLevel had
twice under one address, which became one contact.

## 8. Keep it current

Set `KEEP_CURRENT_SINCE` in `source/backend/highlevel/app.ts` to the
moment the full import started, as an ISO time
(`"2026-11-27T15:04:00.000Z"`). From then on, while the server runs, it
reads what changed in HighLevel every five minutes, beginning with
everything that changed while the import ran.

A dev server reads the setting once, as its workflows start, which is at
its first request, not as it starts listening. So restart it after the
change, then call it once (`curl -s http://localhost:3000/api/health`),
and the first read starts within a few seconds: its log line is "HighLevel
was read for what changed", with what it found, and where it got to is in
`.storage/highlevel-reads/<location ID>.json`.

**Check**: the owner sends a text or adds a note in HighLevel to one of
their contacts, and within about six minutes it's in the database here.

## 9. Ship it

First put `KEEP_CURRENT_SINCE` back to `null`: step 8's moment is this
computer's import, and production's database gets an import of its own
once it's live (below), which a moment from here would read ahead of. To
keep this computer's copy current after the PR, set it again here without
committing it.

Commit on the branch and open the PR as the copy's
`workbench/commit-and-deploy.md` says. **It has a migration, so it waits
for the owner's go before it merges.** Say in the PR what the owner does
around the merge:

- **Before it deploys**: set `HIGHLEVEL_PIT` on the app's service in
  Railway's dashboard, the same token.
- **Once it's live**: the import runs again in production, as in steps 5
  to 7, against production's database, which a dev server's import never
  touched. Claude runs it through the app's MCP (`call_api`), as the
  owner, or the owner starts it from the API with a token of theirs.
  Then `KEEP_CURRENT_SINCE` is set to that run's start, in a PR of its
  own.

If the copy isn't live yet (its setup hasn't reached
`workbench/setup/3-ship.md`), the import stays local until it is, and
these happen then.

**Check**: the PR is open with the owner's steps in it, `check` is green,
and `KEEP_CURRENT_SINCE` is `null` in it. A copy that isn't on GitHub yet
has no PR: commit on the branch, and the PR comes once it's there.

## 10. What's next

Tell the owner what they have now, and offer what usually comes next,
each a prompt they can give you:

- **"Build me a Contacts screen in the admin"**: their contacts in a list,
  and one person's whole history on a page, in
  `source/frontend/components/dashboard/`, on routes under
  `/api/contacts`.
- **"Copy my files and call recordings out of HighLevel"**, before they
  leave it: each `attachments` link and `recording_url` read with the
  token and kept in the bucket.
- **"Ask me anything about my customers"**: with their history in their
  own database, Claude can answer from it straight away.

`reference/source/backend/highlevel/README.md`, "What's left", has what
the kit doesn't bring yet.
