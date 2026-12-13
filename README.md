# Study with Claude

A study chat with Claude in the Obsidian sidebar that turns your conversations into notes.

As you ask questions, the plugin builds a draft note alongside the chat. Once you have a solid grasp of the topic, save the draft as a permanent note in your vault.

This is an unofficial plugin, not affiliated with or endorsed by Anthropic or Obsidian.

## Requirements

Obsidian 1.8.7 or later, and one of:

* **Desktop:** [Claude Code](https://claude.com/claude-code), installed and signed in, with a paid Claude plan that includes it.
* **Phone or tablet:** your own [Anthropic API key](https://platform.claude.com/), billed per use and separately from a Claude subscription.

## Features

* Chat with Claude and attach images, PDFs, text files or code.
* Collect a draft during the conversation and save it as a final note.
* Resume earlier conversations from the history.
* Get link suggestions and build maps of content.
* Check your understanding: explain a topic in your own words and see what is missing.
* Create flashcards (requires Spaced Repetition) and study plans (the board requires Kanban).
* Switch models under the message box and track your subscription usage (desktop).
* Use the interface in English, Russian, Polish, German or Belarusian.

## Privacy and data access

**Network.** On desktop the plugin makes no network requests of its own: it runs Claude Code. On phones and tablets it calls the Anthropic API directly (`api.anthropic.com`). Either way, Anthropic receives the data needed to answer: your questions, the conversation, attached files and the note you are working on. Link suggestions and maps of content also send the titles and tags of your notes. The plugin collects no telemetry.

**API key.** Used only on phones and tablets. It is kept in the app's local storage on that device, is not written to the vault and is not synced. The storage is not encrypted.

**External program (desktop only).** The plugin runs the `claude` command (`~/.local/bin/claude` by default, configurable in settings) with tools, MCP servers, hooks and plugins disabled. Claude can only return text, and the plugin writes all files. `ANTHROPIC_API_KEY` is removed from this process, so requests use your subscription and not API billing.

**Files outside the vault (desktop only).**

* Claude Code runs in a `study-with-claude` folder in the system temporary directory.
* Claude Code stores chat history in `~/.claude` so that conversations can be resumed.
* Files you attach from elsewhere are read and copied into your attachments folder.

The plugin stores its own session history in `sessions/` inside its folder.

## Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Copy them to `<vault>/.obsidian/plugins/study-with-claude/`.
3. Enable the plugin in Obsidian settings.

## Roadmap

**Next: platforms and reliability**

- [ ] Windows and Linux support (desktop is tested on macOS only)
- [ ] Testing on iOS and Android devices
- [ ] Limit reset times in the interface language

**Then: larger vaults and more control**

- [ ] Link suggestions and maps of content beyond the first 1,000 notes
- [ ] Custom model IDs in settings
- [ ] Word documents as attachments

**Later: studying**

- [ ] Quiz mode based on your notes
- [ ] Reminders to review topics you have not revisited

## Development

```
npm install
npm run build
npm test
```

## License

[MIT](LICENSE)
