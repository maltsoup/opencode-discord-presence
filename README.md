# OpenCode Discord Presence

Discord Rich Presence for **OpenCode V2**. It shows the session you are working in, the model and agent, and what OpenCode is currently doing — thinking, writing, running a tool, waiting for permission, compacting context, or retrying.

Presence is intentionally privacy-first: prompts, messages, tool inputs, and file paths are never sent to Discord.

```
Thinking · my-project
Claude Sonnet 4.5 · Build
```

**Quick install:** [Windows](#windows-powershell-51) · [macOS / Linux](#macos--linux) · [OpenCode CLI](#opencode-cli-any-platform)

## Features

- Live activity state: thinking, responding, using tools, waiting for permission, compacting, retrying, failed, and idle.
- Friendly tool labels (`bash` → “Running a command”, `edit` → “Editing files”), with per-tool overrides.
- Active session tracking across multiple sessions and projects. Subagent/child sessions are ignored.
- Session timer or per-activity timer.
- Optional token and cost display.
- Up to two Discord buttons.
- Custom details/state templates.
- Reconnects automatically when Discord starts after OpenCode.
- No runtime dependencies, no native modules, and no Discord bot. It speaks the local Discord IPC protocol directly.
- Works with the Discord desktop app on Linux, macOS, and Windows.

## Requirements

- OpenCode V2.
- The **Discord desktop app** running on the same machine. Rich Presence does not work through the Discord web client.
- No Discord bot token, native modules, or runtime npm dependencies.

## Install

Pick one option. The install scripts download the plugin into OpenCode's global plugin folder and do not require the `opencode` CLI.

### Windows (PowerShell 5.1+)

```powershell
irm https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.ps1 | iex
```

### macOS / Linux

```sh
curl -fsSL https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.sh | sh
```

### OpenCode CLI (any platform)

```sh
opencode plugin add github:maltsoup/opencode-discord-presence#main
```

The installers are also available as [`install.ps1`](install.ps1) and [`install.sh`](install.sh).

The scripts install to `~/.config/opencode/plugins/opencode-discord-presence` (`%USERPROFILE%\.config\opencode\plugins\opencode-discord-presence` on Windows), which OpenCode discovers automatically. The CLI option adds the plugin to your global config (`~/.config/opencode/opencode.jsonc`) and follows the `main` branch, so OpenCode keeps it updated automatically.

Start the Discord desktop app. OpenCode reloads plugins without a restart; restart it if the presence does not appear.

### Update and uninstall

**Windows**

```powershell
# Update
irm https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.ps1 | iex

# Uninstall
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.ps1))) -Uninstall
```

**macOS / Linux**

```sh
# Update
curl -fsSL https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.sh | sh

# Uninstall
curl -fsSL https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.sh | sh -s -- --uninstall
```

**OpenCode CLI**

```sh
opencode plugin update
opencode plugin remove github:maltsoup/opencode-discord-presence#main
```

### Installer options

To set options with a script install, add a `plugins` entry that points at the installed folder. OpenCode still loads the plugin once:

```jsonc
{
  "plugins": [
    {
      "package": "/home/you/.config/opencode/plugins/opencode-discord-presence",
      "options": {
        "showSessionTitle": false
      }
    }
  ]
}
```

Use the absolute path printed by the installer; `~` is not expanded inside JSON. On Windows, use the forward-slash path printed by the installer, for example `C:/Users/you/.config/opencode/plugins/opencode-discord-presence`.

### Manual configuration

Add the plugin directly to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["github:maltsoup/opencode-discord-presence#main"]
}
```

To pass options, use the object form:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:maltsoup/opencode-discord-presence#main",
      "options": {
        "showSessionTitle": false
      }
    }
  ]
}
```

Global config lives at `~/.config/opencode/opencode.jsonc`. A project config can live in `opencode.jsonc` or `.opencode/opencode.jsonc`.

For local development, replace `package` with the absolute path to this repository, or copy it to `.opencode/plugins/opencode-discord-presence`.

### Use your own Discord application (optional)

The plugin bundles a public community Discord application ID named **OpenCode**, so it works out of the box. That application is not operated by the OpenCode project.

For your own name, icon, and artwork:

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create a new application.
2. Copy its **Application ID** (a 17–20 digit number).
3. Optionally open **Rich Presence → Art Assets** and upload images. Use the asset keys in `largeImageKey` / `smallImageKey`.
4. Set `clientId` in the plugin options, or set `OPENCODE_DISCORD_CLIENT_ID`.

No bot user or token is required.

```jsonc
{
  "plugins": [
    {
      "package": "github:maltsoup/opencode-discord-presence#main",
      "options": {
        "clientId": "123456789012345678",
        "largeImageKey": "opencode",
        "largeImageText": "OpenCode"
      }
    }
  ]
}
```

## Default behavior

| Setting | Default |
| --- | --- |
| Details | `{activity} · {project}` |
| State | `{model} · {agent}` |
| Activity type | Playing |
| Timer | Session age |
| Idle presence | Shown, cleared after 5 minutes |
| Project name | Shown as the folder basename |
| Session title | Hidden |
| Button | “OpenCode” → `https://opencode.ai` |
| Update interval | At most once every 5 seconds |

## Configuration

All options are optional.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Turn the plugin off without removing it. |
| `clientId` | string \| false | community app | Discord Application ID. `false` or `""` disables Discord entirely. |
| `debug` | boolean | `false` | Log connection and event details to the OpenCode server output. |
| `showProject` | boolean | `true` | Show a project label in presences. |
| `projectLabel` | string | — | Fixed project name. Overrides the folder basename. |
| `hiddenProjectLabel` | string | `"a project"` | Text used for `{project}` when `showProject` is false but a template still references it. |
| `showSessionTitle` | boolean | `false` | Expose the session title to `{session}`. Titles can contain prompt text, so this is opt-in. |
| `detailsTemplate` | string | `"{activity} · {project}"` | First presence line. |
| `stateTemplate` | string | `"{model} · {agent}"` | Second presence line. |
| `idleActivity` | string | `"Idle"` | Text for `{activity}` while idle. |
| `showIdle` | boolean | `true` | Show presence while idle. When false, presence clears when work finishes. |
| `idleTimeoutMs` | number | `300000` | Clear idle presence after this many milliseconds. `0` keeps it until the next activity. |
| `minUpdateIntervalMs` | number | `5000` | Minimum time between Discord updates (clamped to 1000–60000). |
| `timer` | `"session"` \| `"activity"` \| `"off"` | `"session"` | Elapsed timer source. |
| `activityType` | `"playing"` \| `"listening"` \| `"watching"` \| `"competing"` | `"playing"` | Discord activity verb. |
| `largeImageKey` | string | — | Rich Presence asset key for the large image. |
| `largeImageText` | string | `OpenCode <version>` | Large image hover text. |
| `smallImageKey` | string | — | Asset key for the small image. |
| `smallImageText` | string | `"OpenCode"` | Small image hover text. |
| `buttons` | array \| false | OpenCode button | Up to two `{ "label", "url" }` buttons. `false` removes buttons. |
| `toolLabels` | object | built-in labels | Map tool names to labels, e.g. `{ "bash": "Compiling" }`. |
| `socketPath` | string | auto-detected | Explicit Discord IPC socket path. |

### Environment variables

| Variable | Description |
| --- | --- |
| `OPENCODE_DISCORD_CLIENT_ID` | Discord Application ID. Options take precedence. |
| `OPENCODE_DISCORD_ENABLED` | Set to `false`, `0`, or `no` to disable. |
| `OPENCODE_DISCORD_DEBUG` | Set to `true`, `1`, or `yes` to enable debug logging. |
| `OPENCODE_DISCORD_SOCKET` | Explicit Discord IPC socket path. |

### Template variables

| Variable | Value |
| --- | --- |
| `{activity}` | Current activity, such as “Thinking”, “Editing files”, or “Idle”. |
| `{project}` | Project basename (or the configured hidden label). |
| `{model}` | Human-readable model name. |
| `{agent}` | Human-readable agent name. |
| `{session}` | Session title. Empty unless `showSessionTitle` is true. |
| `{tokens}` | Total tokens used in the session, compacted (for example `12.4k tokens`). |
| `{cost}` | Session cost in USD when available (for example `$0.42`). |
| `{usage}` | `{tokens} · {cost}` with empty parts removed. |
| `{opencode}` | Always `OpenCode`. |
| `{version}` | OpenCode version. |

Unknown variables become empty. Template segments separated by `·` with empty values are removed, and each line is capped at Discord's 128-character limit.

### Example

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:maltsoup/opencode-discord-presence#main",
      "options": {
        "detailsTemplate": "{activity} · {project}",
        "stateTemplate": "{model} · {usage}",
        "idleActivity": "Waiting for instructions",
        "idleTimeoutMs": 600000,
        "timer": "activity",
        "activityType": "watching",
        "toolLabels": {
          "bash": "Compiling",
          "edit": "Refactoring",
          "my_custom_tool": "Running my tool"
        },
        "buttons": [
          { "label": "OpenCode", "url": "https://opencode.ai" },
          { "label": "GitHub", "url": "https://github.com/sst/opencode" }
        ]
      }
    }
  ]
}
```

## Privacy

The plugin only gathers coarse session metadata and event types. It never sends any of the following to Discord:

- prompt or message text;
- tool inputs or outputs;
- absolute file paths;
- shell commands;
- model responses.

Only the project folder basename is used for `{project}`. Absolute paths stay local. The session title is hidden by default because OpenCode may derive it from your first prompt. Set `showProject` to `false` and `showSessionTitle` to `false` if you want the most private configuration.

Discord receives presence through the local desktop client, not through a third-party server. Your Discord privacy settings still control who can see your activity.

## How it works

The plugin subscribes to OpenCode's V2 event stream (`session.execution.*`, `session.tool.*`, `permission.*`, status, usage, and lifecycle events), keeps a small in-memory state machine, and sends SET_ACTIVITY frames over Discord's local IPC socket. Child sessions created by subagents do not replace the parent session's presence.

IPC sockets are auto-detected from `XDG_RUNTIME_DIR`, `/run/user/<uid>`, Flatpak/Snap directories, the system temporary directory, macOS application support, and Windows named pipes. Set `socketPath` if your Discord client uses a non-standard location.

## Troubleshooting

**Presence does not appear**

- Make sure the Discord **desktop app** is running and you are logged in.
- The Discord web client cannot serve Rich Presence.
- Enable `debug` and check the OpenCode server output for `[discord-presence]` messages. When using the desktop app, run `opencode` from a terminal if you need to see plugin console output.
- Try restarting Discord after OpenCode.
- On Linux, confirm a socket exists: `ls /run/user/$(id -u)/discord-ipc-*`. For Flatpak Discord, try setting `socketPath` to `$XDG_RUNTIME_DIR/app/com.discordapp.Discord/discord-ipc-0`.

**“Invalid Discord application ID” or a fatal connection error**

Use a 17–20 digit Application ID from the Discord Developer Portal, or remove `clientId` to use the bundled community app. Never use a bot token or client secret here.

**Presence disappears after a while**

That is the idle timeout. Increase `idleTimeoutMs`, set it to `0`, or set `showIdle` to `false` to clear immediately when work finishes.

**The timer shows the wrong duration**

`timer: "session"` counts from session creation, `timer: "activity"` counts from the current execution, and `"off"` hides it.

**A subagent's work does not change presence**

Child sessions are ignored by design so the parent session stays visible.

**Updates feel delayed**

Updates are throttled to 5 seconds by default. Lower `minUpdateIntervalMs` if needed (minimum 1000).

## Development

```sh
bun install
bun test
bun run typecheck
```

The test suite uses a fake Discord IPC server and a fake clock; it does not need Discord or OpenCode running.

## License

MIT
