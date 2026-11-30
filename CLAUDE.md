# CLAUDE.md

This repository is Superforge's starter kits: small add-ons for
Foundation (`superforge-studio/foundation`), each a folder that Claude
follows to add one feature to a business's copy of Foundation. It isn't
an app and runs nothing itself. This file is for working on the kits.
**If you were sent here to add a kit to a copy**, you're in the wrong
file: read that kit's `KIT.md`, and work in the copy.

## What a kit is

- **One topic, one folder** at the top: `highlevel/` now, and links,
  funnels and email campaigns to come. Each is a free giveaway, offered
  in one of Superforge's videos through a page on superforge.studio, so a
  kit can be retired without breaking a video's link.
- **Mostly Markdown for an agent**, plus reference files it copies or
  reads, not a finished package: nothing here is installed, published or
  updated in a copy by itself. Once a kit's in a copy, its code is the
  copy's own.
- **Added to a copy of the latest Foundation**, never to a fork of a kit.
  Each kit is checked against the Foundation release its `kit.json`
  names, and checked again on each new release that changes what it
  touches.

Every kit's folder has the same files:

| File           | What it is                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `README.md`    | For the person: what it does, what they need, the one line they paste into Claude Code, what it leaves out               |
| `KIT.md`       | For Claude: the steps in order, each ending with a check, every change to the copy's own files written out               |
| `kit.json`     | `name`, `version`, and `foundation`, the release it was last checked on                                                  |
| `CHANGELOG.md` | Its versions, newest first                                                                                               |
| `reference/`   | Working code at the paths it goes to in a copy (`reference/source/backend/…`), new files only, with its README and tests |

## Rules

- **`reference/` holds new files only.** A change to one of Foundation's
  files is written out in `KIT.md`, and only to the files Foundation keeps
  for a copy's own entries (the `app.ts` beside each list, `.railway/app.ts`,
  `.env.example`, `CLAUDE.md`'s "This app's own"), so a copy's later
  updates from Foundation never meet the kit.
- **No migrations in `reference/`.** The copy generates its own
  (`pnpm database:generate`), after its own.
- **Nothing of any business's.** A kit is public: no customer's data, no
  sub-account's IDs, no token, nothing from a client build. Tests use
  records made up in them.
- **Never a secret in a step.** A kit that needs a credential has the owner
  paste it into the copy's `.env` and Railway's dashboard, and its
  `KIT.md` says so: Claude never asks for one in the chat.
- **Written as Foundation is**: American English, whole words for names,
  "log in", and Foundation's code conventions (`workbench/writing-code.md`
  in Foundation), since the code lands in a copy of it.
- **A snippet in `KIT.md` is in the copy's style**, four spaces and no
  semicolons, as biome formats it there. A Markdown formatter that rewrites
  code blocks (Prettier, by default) breaks them: run one with
  `--embedded-language-formatting=off`, or not at all.

## Checking a kit

A kit is checked the way a viewer would add it, before each release:

1. A fresh copy of the latest Foundation, outside this folder (a scratch
   directory): `git clone https://github.com/superforge-studio/foundation`,
   then `pnpm install`.
2. A new Claude session in that copy, told only the line the kit's
   `README.md` gives, following `KIT.md` as it says.
3. `pnpm check` passes in the copy with the kit in, and the kit's
   feature works against the real service (for HighLevel, a few real
   contacts imported and a change read back), with the owner's own
   credential.

Then `kit.json`'s `foundation` is that release.

## Releasing

Every change to a kit bumps its version in `kit.json`, with its line in
the kit's `CHANGELOG.md`, and its row in the top `README.md`: a patch for
a fix, a minor for something it does that it didn't, a major for a
change a copy that has the kit would need to redo. Work on a branch, and
merge through a pull request. Nothing is published: a kit's latest is
`main`.

## Where the kits come from

Each kit distills code Superforge runs: the HighLevel kit is
superforge.studio's own sync (its `source/backend/highlevel/`), cut to
what a fresh Foundation copy needs, and its schema is Skylevel's,
Superforge's CRM template. Both are private. When the source learns
something about the service (a quirk, a limit, a field), bring it here in
a release of the kit.
