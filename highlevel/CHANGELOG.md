# Changelog

The HighLevel kit's versions, newest first. `kit.json` has the current one,
and the Foundation release it was last checked on.

## 1.0.3 (Dec 17, 2026)

The copy's guide is its `AGENTS.md`, as Foundation is moving it there:
`KIT.md` has Claude add the kit's lines under `AGENTS.md`'s "This app's
own" and read the copy's `AGENTS.md`, and the reference README says the
kit's version is there. A copy whose `AGENTS.md` only points to
`CLAUDE.md` reads `CLAUDE.md` instead, so the kit still goes into one on
Foundation 1.1.1 as before. Nothing else changes.

## 1.0.2 (Nov 30, 2026)

Checked on Foundation 1.1.1, whose `pnpm check` passes in a copy that
isn't on GitHub yet: `KIT.md`'s step 3 no longer has Claude run
`UPGRADE_FROM=main pnpm check` there, and a copy on 1.1.0 is asked to
update first (step 1). Checked by adding the kit to a fresh 1.1.1 copy
with no `origin`, where `pnpm check` passed with the upgrade test over
the copy's `main`. 1.1.1 changes nothing else the kit touches, so the
import against a real sub-account is as 1.0.1 checked it.

## 1.0.1 (Nov 30, 2026)

From adding the kit to a fresh copy against a real sub-account: `KIT.md`'s
code snippets in the copy's style and valid (`.railway/app.ts`'s was
not), the check in a copy that isn't on GitHub yet
(`UPGRADE_FROM=main pnpm check`), a dev server restarted and called once
after `KEEP_CURRENT_SINCE` is set, that setting shipped as `null` since
production gets its own import, the dev server's port when 3000 is taken,
a run's answer as the API gives it, and the import's calls and time
corrected: six a contact and one more for each email.

## 1.0.0 (Nov 30, 2026)

The first release, checked on Foundation 1.1.0: a HighLevel sub-account's
contacts, with their email addresses, phone numbers, tags, do-not-disturb
and custom fields, their texts, calls with transcripts, email threads,
Facebook, Instagram and TikTok messages, notes, tasks, calendars and
appointments, brought in by a job with a dry run, and kept current by a
read every five minutes. Read-only; files and call recordings stay in
HighLevel as links.
