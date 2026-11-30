# Superforge starter kits

Small add-ons for [Foundation](https://github.com/superforge-studio/foundation),
Superforge's free app template. Each kit is a folder of instructions and
working code that Claude Code adds to your copy of Foundation, one topic
each.

| Kit                     | What it does                                                               | Version | Checked on       |
| ----------------------- | -------------------------------------------------------------------------- | ------- | ---------------- |
| [HighLevel](highlevel/) | Pulls a HighLevel sub-account into your own database, and keeps it current | 1.0.0   | Foundation 1.1.0 |

## Adding a kit

Open Claude Code in your copy of Foundation and paste the kit's line from
its README, like:

```text
Add the HighLevel kit from https://github.com/superforge-studio/starter-kits/tree/main/highlevel
```

Claude reads the kit's `KIT.md` and follows it on a branch of your copy,
asking you for what only you can give it. Once it's in, the code is your
copy's own, to change like any other.

A kit isn't a package: nothing is installed from here, and nothing updates
by itself. A kit is added to a copy of the latest Foundation, and each is
checked against the release its `kit.json` names.

## License

MIT, in [LICENSE](LICENSE). Foundation itself has its own license, in its
repository.
