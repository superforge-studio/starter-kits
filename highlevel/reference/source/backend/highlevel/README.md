# HighLevel

Bringing a business's HighLevel sub-account into the app: its contacts,
each with everything said and done with them there, into the app's own
tables, so the business owns its history and can leave HighLevel without
losing it, and keeping that copy current while the business still works
there. It only reads HighLevel: nothing here writes to it.

From Superforge's HighLevel kit
([superforge-studio/starter-kits](https://github.com/superforge-studio/starter-kits),
`highlevel/`), which distills superforge.studio's own sync. The kit's
version this came from is in the line under "This app's own" in
`CLAUDE.md`.

| File               | What it is                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `app.ts`           | Which sub-account, by its location ID, when keeping it current began, and the phone country   |
| `index.ts`         | The wrapper's shape, `HighLevel`, and `appHighLevel()`, with the token from the environment   |
| `client.ts`        | The calls: the token, each endpoint's version, the pacing, the retries, each answer checked   |
| `pacing.ts`        | How fast it calls: a share of the burst limit, in two lanes, and a reserve of the day's calls |
| `records.ts`       | HighLevel's records as zod schemas, lenient, each keeping every field it sent                 |
| `message-types.ts` | Which table each of HighLevel's message types comes in as, and which aren't kept              |
| `lock.ts`          | One contact written by one thing at a time: the import or a read                              |
| `jobs.ts`          | The import, as the job `import-highlevel` (`backend/jobs/`)                                   |
| `import/`          | What the job does, a file per kind of record, its dry run (`plan.ts`) and the merge rule      |
| `sync/`            | Keeping it current: the scheduled read every five minutes, on a runner                        |
| `tests/support/`   | A sub-account in memory (`fake.ts`), made up, for a test to hand the import                   |

Its tables are in `database/schema/contacts.ts`, and where the scheduled
read got to is in the bucket (`database/storage/highlevel.ts`).

## Setting it up

Which sub-account the import reads is in the code, and only its token is a
secret:

| What                          | Where                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| The sub-account's ID          | `HIGHLEVEL_LOCATION_ID` in `app.ts`, from the address HighLevel opens it at (`…/location/<ID>/…`) |
| Its Private Integration Token | `HIGHLEVEL_PIT`: the checkout's `.env` for a dev server, the app's service in Railway for a build |

The ID is in the code, not a variable, so whoever reads the code, an agent
among them, sees which sub-account it is, since HighLevel can't be asked
which one a token is for. The token is made in the sub-account's
**Settings → Private Integrations**, with these scopes, each read-only
(`SCOPES` in `import/plan.ts`):

| Scope                             | What it reads                             |
| --------------------------------- | ----------------------------------------- |
| `locations.readonly`              | The sub-account itself                    |
| `users.readonly`                  | The team                                  |
| `locations/customFields.readonly` | The custom fields                         |
| `contacts.readonly`               | The contacts, their notes and tasks       |
| `conversations.readonly`          | The conversations                         |
| `conversations/message.readonly`  | The messages, emails and call transcripts |
| `calendars.readonly`              | The calendars                             |
| `calendars/events.readonly`       | The appointments                          |

The job's dry run reads once from each list and names any scope the token
is missing. The token never goes in a chat or a commit: the owner pastes
it into `.env`, which git ignores, and into Railway's dashboard, where
`.railway/app.ts` keeps it (`preserve()`).

## The import

`POST /api/jobs/import-highlevel`, as every job is started
(`backend/jobs/README.md`): a dry run first, then `dry_run: false`. It
takes `{ contacts: [<HighLevel contact IDs>] }`, up to 100, to try it on a
few, or `{}` for every contact the sub-account has.

- **The dry run** reads, never writes: which sub-account, the scopes the
  token is missing, how many contacts it would bring (and, for the
  contacts it's given, how many are here already by an email address or
  a phone number), the latest few to try it on, who on HighLevel's team
  isn't on the team here (`backend/auth/app.ts`), whose messages would
  come in without a sender, and how the custom fields come in.
- **The run** reads the team, the calendars and the custom fields once
  (`import/setup.ts`), then each contact with their fields and their whole
  history, a step each (`import/contact.ts`). DBOS picks it up where it
  stopped. It's six calls a contact, and one more for each email.
- **It's safe to run again**, a step or the whole job: every row it makes
  keeps HighLevel's ID beside it (`external_ids`), and is found by it the
  next time rather than made twice.
- **It never writes over a change made here**: `external_ids.data` keeps
  each record as HighLevel last sent it, and a value, a column's or a
  field's, is written only when the row hasn't got it or still holds what
  HighLevel gave it last time (`fieldsToWrite`, `import/external.ts`). A
  run again brings what changed in HighLevel and keeps what changed here.

## What comes in where

| HighLevel                                                   | Here                                                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Users                                                       | The team in `auth/app.ts`, by email; nobody is added, so what someone who isn't on it sent has no sender            |
| Contacts                                                    | `contacts`, with their name, tags, who they're with (`assigned_to`) and when HighLevel added them                   |
| Their emails and phones                                     | `email_addresses` and `phone_numbers`, each address one contact's, in E.164 for a number                            |
| Someone already here                                        | The same contact, by an email address first, then a phone number; HighLevel's duplicates become one contact         |
| Do not disturb                                              | Email's as `contacts.unsubscribed_at`, texts' as `phone_numbers.texts_opted_out_at`; one comes in and stays         |
| Date of birth, time zone, source, company, website, type    | `record_fields`, as the fields `birthday`, `time-zone`, `source`, `company`, `website` and `type`                   |
| Custom fields                                               | A field each in `fields`, named for its key (`contact.lead_source` is `lead-source`), its values in `record_fields` |
| A custom field that holds a file or a signature             | Nowhere but the kept record                                                                                         |
| Address, attribution, photo, everything else on a contact   | `external_ids.data`, the contact's whole record, but a Social Security number (`ssn`), which is never kept          |
| Texts (SMS, MMS, RCS, WhatsApp, review requests, campaigns) | `phone_messages`, on the contact's number, their pictures as links                                                  |
| Instagram, Facebook and TikTok messages                     | `social_messages`, on a profile per platform, with no handle when HighLevel gives only the sender's name            |
| Calls, voicemails, a workflow's calls                       | `phone_calls`, with the transcript as lines and where the recording is (`recording_url`)                            |
| Email threads                                               | `email_messages` and `email_participants`, each email its own row, as a reply chain (below)                         |
| Internal comments, notes                                    | `notes`, mentions as the names they show                                                                            |
| Tasks                                                       | `tasks`; one that's done is done when HighLevel last changed it                                                     |
| Calendars, appointments                                     | `calendars` and `appointments`, what was written on one as a note on it                                             |
| Activity lines, live chat, Google Business, post comments   | Nothing                                                                                                             |
| Form submissions, opportunities, payments                   | Nothing yet ("What's left", below)                                                                                  |

### Fields

A field is a plain value that differs from business to business and that
most contacts lack. Each is a row of `fields`, with its name, label, kind
and a choice's options, and each value a row of `record_fields`, in the
one column its kind keeps it in, so plain SQL reads it:

| HighLevel's type                | Kind        | Column                   |
| ------------------------------- | ----------- | ------------------------ |
| TEXT, PHONE, EMAIL              | `text`      | `text_value`             |
| LARGE_TEXT, TEXTBOX_LIST        | `long-text` | `text_value`             |
| NUMERICAL                       | `number`    | `number_value`           |
| MONETORY (HighLevel's spelling) | `money`     | `number_value`, in cents |
| DATE                            | `date`      | `date_value`             |
| RADIO, SINGLE_OPTIONS           | `choice`    | `text_value`             |
| CHECKBOX, MULTIPLE_OPTIONS      | `choices`   | `choices`                |
| FILE_UPLOAD, SIGNATURE          | none        |                          |

A value that doesn't fit its kind is skipped, counted (`fields_skipped`)
and logged with why, never the value. A field's name never changes once
it's made, since its values are kept by it; its label, kind and options
follow HighLevel's.

### Emails, as threads

HighLevel keeps every email's Message-ID to itself, and says only which of
its threads an email is in, the thread's emails oldest first, and, on a
reply the team sent from HighLevel, the email it answers. So each email is
given a Message-ID made from its HighLevel ID, `<{id}@highlevel.invalid>`,
the same on every run and never anyone's real one, and the thread becomes
a reply chain: `in_reply_to` is the email HighLevel names, or else the one
before it in its thread; `reference_ids` is the chain above it; and
`thread_root` is the thread's first email's, for every email in it. Its
text is `body`, without the history a reply quotes, and its HTML is in the
kept record.

### Calls

HighLevel never lists a call's recording on the call: it serves it at an
address of its own, read with the token, a WAV, and answers a call
without one with a 422. A call someone spoke on keeps that address as
`recording_url`. Its transcript, when HighLevel's own transcription was on
for it, comes in as `transcript_lines`, a line each, channel 2 the team
and 1 the contact, the recognizer's marks taken out.

## The day's calls

HighLevel caps a token's calls each few seconds (100 every 10 seconds,
shared with every other app on the sub-account) and each day (200,000 on
a typical sub-account), and says on every answer how many are left
(`x-ratelimit-daily-remaining`) and when the day starts again
(`x-ratelimit-daily-reset`). The pacer (`pacing.ts`) takes 60% of the
burst, and keeps a reserve of the day:

| Who holds          | Once this many are left | Which leaves them to |
| ------------------ | ----------------------- | -------------------- |
| The import         | 20,000                  | Keeping it current   |
| Keeping it current | 5,000                   | Anything else        |

The import waits rather than fails: a contact's step that finds the day
held makes no call, and the run waits for the day to start again, in
steps of at most nine minutes (`import/held.ts`). At six calls a contact
and one more for each email, about 20,000 contacts fit in a day: 22,500
took about seven hours on superforge.studio's own sub-account.

## Keeping it current

A Private Integration Token gets no webhooks, so the copy is kept current
by reading: every five minutes, the scheduled read (`sync/read.ts`) lists
what changed since the last read, from the three lists that say so
(`sync/changes.ts`), and reads each contact something changed for again
whole, the latest change first, through the import's own code:

- **Contacts**, the last changed first, by `dateUpdated`, which a new one
  has too, and which changing a custom field moves.
- **Conversations**, the latest message first, by `lastMessageDate`: a new
  text, call, email or comment, whoever sent it.
- **Each calendar's appointments**, from a week ago to a year ahead, by
  when each last changed.

**It's off until it's switched on**, in the code: `KEEP_CURRENT_SINCE` in
`app.ts`, null as it ships. Once the full import has finished, it's set
to the moment that import began, from its run's start
(`GET /api/workflows/runs`), so the first read brings everything that
changed in HighLevel while the import ran. Null again switches it off.

**Where it got to is one value, in the bucket**:
`highlevel-reads/<location id>.json`, with `through`, everything HighLevel
changed before which is in. Each read asks from five minutes before
`through`, since HighLevel can list a change a little late, and passes
over a contact read since their change (`external_ids.synced_at`). A read
has ten minutes for contacts, then stops and leaves the rest to the next,
which starts at once; `through` moves only once a read has every contact
it found. HighLevel down throws, and the next read tries again. The read
calls through the pacer's background lane, a third of its share, so an
import run beside it always has room.

**What it doesn't follow**: a contact, a message or an appointment deleted
in HighLevel stays here; a message's later status only when its contact
is read again; and a note or a task added to someone nothing else changed
for, since HighLevel lists neither across the sub-account, until the
contact is read for something else.

## What's left

- **Copying files**: a message's pictures and files are kept as HighLevel's
  links, which work only while the business has its account there, and an
  email's newer attachments read only with the token (`/files/d/<slug>`).
  So are call recordings. Copying them into the bucket is a step of its
  own, before the business leaves HighLevel.
- **Form submissions**, which need the app's forms; their answers mostly
  land in custom fields already.
- **Opportunities and payments**, once the app has deals and orders.
- **Following deletions** in HighLevel.
- **Sending** through HighLevel, which superforge.studio's own sync does.
