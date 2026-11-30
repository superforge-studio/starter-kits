# HighLevel kit

Pull your HighLevel sub-account into your own app's database, and keep it
current while you still work in HighLevel.

Your contacts come over with their whole history: texts, calls with their
transcripts, emails as threads, Facebook, Instagram and TikTok messages,
notes, tasks, appointments and custom fields. Every five minutes after
that, whatever changed in HighLevel comes over too. Your data ends up in
a Postgres database you own, in tables you can read, and nothing is
written back to HighLevel.

It's a kit for [Foundation](https://github.com/superforge-studio/foundation),
Superforge's free app template: instructions and working code that
Claude Code adds to your copy, not a package you install.

## What you need

- **A copy of Foundation** running on your computer. If you don't have
  one yet, start at [Foundation](https://github.com/superforge-studio/foundation).
- **Claude Code**, open in that copy.
- **Admin access to the HighLevel sub-account**, to make a token that can
  read it.

## Add it

In Claude Code, in your copy of Foundation, paste:

```text
Add the HighLevel kit from https://github.com/superforge-studio/starter-kits/tree/main/highlevel
```

Claude reads the kit, adds it on a branch, and asks you for two things:

1. **Your sub-account's location ID**, from the address bar when you're
   in it: `app.gohighlevel.com/v2/location/<this part>/…`.
2. **A Private Integration Token**, which you make in the sub-account's
   **Settings → Private Integrations**, with read-only scopes Claude
   lists. You paste it into your copy's `.env` file yourself. It never
   goes in the chat.

Then it runs a dry run that changes nothing, tries a few of your contacts
so you can check them, brings in the rest, and switches on the
five-minute sync. It works on your computer first, so your copy doesn't
need to be online yet.

## How long it takes

Six HighLevel API calls a contact, and one more for each email, which
comes to roughly 1,000 contacts every 20 to 30 minutes: 22,500 contacts
took about seven hours. HighLevel allows a token 200,000 calls a day, so
above about 20,000 contacts the import may pause until the next day, then
carries on by itself.

## What it leaves out, for now

- **Files and call recordings** stay in HighLevel, kept as links. They
  work while you have your HighLevel account, so copy them out before you
  leave.
- **Form submissions, opportunities and payments.**
- **Sending** through HighLevel: the kit only reads.
- **Deletions**: a contact or message deleted in HighLevel stays in your
  copy.

## What's in this folder

| File         | What it is                                                           |
| ------------ | -------------------------------------------------------------------- |
| `KIT.md`     | The steps Claude follows, in order, each with a check                |
| `reference/` | The working code, at the paths it goes to in your copy               |
| `kit.json`   | The kit's version, and the Foundation release it was last checked on |

`reference/source/backend/highlevel/README.md` has the details: what
comes in where, how emails become threads, the API's daily limit, and
how the sync works.

The code comes from superforge.studio's own HighLevel sync, which has
kept a real sub-account current in production since November 2026.
