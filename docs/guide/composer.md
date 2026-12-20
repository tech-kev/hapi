---
description: "Send, queue, steer and schedule messages to your agent; pick model and effort; attach files; use slash commands, mentions and keyboard shortcuts."
---

# Composer

The composer is the input box at the bottom of a chat. Besides sending text, it lets you queue or steer messages while the agent is busy, schedule a message for later, switch model and effort, attach files, and reference other sessions.


## Sending while the agent is working

The hub owner picks what happens to such a message under **Settings → Chat → Input → Follow-up default**: **Steer** (the default) or **Queue**. The setting applies to every session on the hub.

### Queue

A **queued** message is not lost or dropped — it waits in a small bar above the composer and is delivered when the current turn ends.

Each queued row has:

- **Edit** — cancels the queued message and puts its text (and schedule, if any) back in the composer.
- **Cancel** — removes it.
- **Steer** — shown only when the agent supports it (see below).

To push a queued message into the running turn, press its **Steer** button.

### Steer

**Steer** delivers a queued message into the turn that is already running, instead of waiting for it to finish. The agent picks it up at its next safe point. A delivered message is marked **↳ Steered** in the conversation.

| Agent | Steer support |
|-------|---------------|
| Claude | Yes, remote mode only. Claude folds the message in at the next tool boundary. Steering denies any permission request that is still waiting. |
| Codex | Yes |
| OpenCode | Yes |
| Cursor | Yes for ACP sessions. Older stream-json Cursor sessions cannot steer. |
| Antigravity | Yes when running over `agy acp`. The steer is folded in after any running tool call finishes. |
| Pi | Yes |
| Gemini, Kimi, Copilot, Grok Build, DeepSeek Harness | No — messages always queue |

Steer appears only while the session is active, a turn is running, and the session is controlled remotely (not from the local terminal). Scheduled messages cannot be steered.

If HAPI cannot confirm whether a steer reached the agent, the row says so and offers **Retry** or **Cancel**. A failed steer leaves the message in the queue.

With **Steer** as the follow-up default, the web app does this for you: the message is queued, then steered as if you had pressed the button. It stays queued, and is delivered when the turn ends, if the agent cannot steer, the turn cannot take it, an approval or question is waiting for your answer, an earlier message is still waiting, or a Claude session runs a CLI older than the hub. Scheduled messages, slash commands and messages with attachments always queue.

To choose for one message, right-click **Send** (long-press on a touchscreen, or Shift+F10 / the context-menu key) while a turn is running and pick **Steer into current turn** or **Queue until turn ends**. A normal send keeps following the follow-up default. An explicit Steer follows the same rules as above: if the turn cannot take it, the message stays queued. The menu closes by itself when the turn ends.

### On iOS and Android

The queued-message bar works the same way, with **Steer**, **Edit**, and **Cancel** per row. The native apps also let you steer at send time: while a steerable turn is running, **long-press Send** and choose **Send & steer into current turn**. A normal tap queues, except on iOS connected to a hub that has the follow-up default: there a tap follows that default, long-press also offers **Send & queue until the turn ends**, and the owner can change the default in iOS Settings.

## Stopping the turn

**Stop** in the composer's toolbar (or Esc) asks the agent to stop the turn it is on. A notice comes up at once and says **Stopping**; it then says what became of it. **Stopped** is said once the agent has stopped, which usually takes about a second. Meanwhile the Stop button spins and does nothing.

A turn that has not stopped five seconds later is stopped for good: the hub has the session's process ended by the Runner. The conversation is kept, and the next message you send picks it up again; the notice says **Stopped for good**. To not wait for the five seconds, press **Force stop** on the notice. The same happens at once when the abort could not reach the agent (its CLI is no longer connected, or it did not acknowledge within 8 s).

A process is ended only for a session that can be resumed afterwards; one that cannot is only marked as stopped. If the agent's machine cannot be reached either, the session is marked as stopped on the hub's side (**Marked as stopped here**) and the turn is stopped again once the machine is back.

The Android app sends the abort only: it has no notice and no forced stop.

### Scheduled stop

**Schedule stop…** in the session menu (⋮ in the session header) has the hub stop the session later by itself, also while no browser is open:

- **Time**: +5m, +30m, +1h, +4h, a custom delay, or a date and time (at most 7 days ahead).
- **Limit**: once the 5h window or the weekly window has at least X % **used**, or only X % **left**. The dialog shows the current usage. The hub checks the limit about every 90 seconds while the session is connected (one quota probe per machine).

The stop works like pressing Stop: the turn is aborted, and stopped for good when it goes on; an idle session is aborted too, so Claude's process and its background tasks end. Unlike the Stop button it always holds the queue, whatever "Continue queue after stop" says: queued messages wait for your next message. The session's repeat and queue tasks are paused (resume them in the task bar). A message in the chat says when and why it stopped, e.g. *Automatisch gestoppt (5h-Limit: nur noch 38 % übrig, Grenze 40 %)*.

While a stop is armed, a chip under the session header says what it waits for; tap it to change the stop, × cancels it. The Android app has the same entry in the chat ⋮ menu, the same dialog (the Limit tab shows the usage the chat already polls) and the chip. A stop fires once and is then gone. It survives a hub restart (a time that passed meanwhile fires shortly after the start) and is deleted with its session. A message scheduled with **Schedule send** still goes out at its time.

## Scheduled send

Use the **clock** button in the composer toolbar to send a message later.

- **Relative** presets: +5m, +30m, +1h, +4h. The delay is counted from when you press Send, not from when you pick the preset.
- **Specific** time: any time up to 7 days ahead.

Scheduled messages appear in the queued-message bar as **Scheduled for …**, sorted by fire time after any immediate queued messages. You can edit or cancel them until they fire.

Limits:

- Maximum 7 days ahead; the time must be in the future.
- Scheduled messages cannot carry attachments. The attach button is disabled while a schedule is set.
- The hub must be running at the scheduled time. If the session is not running then, the hub resumes it (like a job-end wake) so the message goes out. A message that came due more than 15 minutes ago (for example, while the hub or the machine was down) is not woken for; it goes out the next time the session runs.

Scheduled send is available on web, iOS (clock menu with the same presets plus **Pick a Time…**), and Android (clock button with Relative and Specific tabs).

### Repeat and queue (session tasks)

On the web, the clock panel also offers **Repeat** and **Queue**. Both create a *task* that the hub runs by itself, also while no browser is open:

- **Repeat** sends the same message every interval (1 minute to 30 days), optionally starting at a given time and stopping after a number of runs. The message box starts with the composer's text, which is cleared once it became a task.
- **Queue** sends a list of prompts one after another. The next prompt goes out when the agent took the previous one, its turn has finished and the gap (0 = right away) has passed.

Rules the hub follows:

- A run only goes out while the session is idle: no turn running, no approval or question waiting and no other queued message. Otherwise it waits. A repeat slot that passes while a run waits is skipped, not caught up, so a busy session, an offline machine or a hub restart never produces a burst of runs.
- A session that is not running (also an archived one) is resumed first. If that fails (machine offline, session cannot be resumed), the task shows why and tries again with a backoff.
- When Claude reported the usage limit, or the last quota check shows a used-up window, runs wait until the reset (plus 2 minutes).
- Tasks are stored in the hub's database: they survive a hub restart, follow a session that is resumed under a new id, and are deleted with their session.
- Turns started by a task notify like any other turn; muted sessions and folders stay quiet.
- The agent can set repeat tasks on its own session too, e.g. a reminder you asked for: CLI [`hapi task`](./cli-reference.md#hapi-task) or MCP tool `session_task`. They show up in the same task bar.

The **task bar** above the queued-message bar lists the session's tasks with schedule, progress, next prompt and status. Per task: **Pause/Resume** (pausing withdraws a prompt that is still waiting, a resumed queue sends it again), **Run now**, **Edit** and **Delete** (asks first). **History** in the clock panel shows what the tasks did: prompts sent and when the agent took them, skipped slots and runs that could not go out. A session holds at most 20 active tasks. The Android app has the same modes in its clock panel (with History), the same task bar above the composer (Edit opens a dialog there) and the same limits.

## Model and effort

Open the composer **Settings** button (or the model/effort buttons in the toolbar) to change the model, effort, and permission mode for the running session. Changes apply to the next turn.

| Agent | Model | Effort |
|-------|-------|--------|
| Claude | Yes | Yes — switched in place, without restarting Claude |
| Codex | Yes | Yes (reasoning effort, per model) |
| OpenCode | Yes | Yes, for models that advertise effort options |
| DeepSeek Harness | Yes | Yes |
| Cursor | Yes | Via model variants |
| Antigravity | Yes | Yes, when the model offers effort options |
| Copilot | Yes | Yes |
| Kimi | Yes | Yes (thinking level) |
| Grok Build | Yes | Yes, when the model offers effort options |
| Pi | Yes (provider-grouped picker) | Yes, hidden for models without reasoning |
| Gemini | Yes | No |

Most of these controls need an active session in remote mode; they are hidden or disabled while you are driving the session from the local terminal. The unset choice is shown as **Default** everywhere.

### Codex fast mode

When the current Codex model advertises a Fast service tier for your account, the composer shows a **Fast mode** toggle (Standard / Fast). It is hidden for models or accounts without a Fast tier, such as API-key sessions. The new-session form remembers your last Fast choice for Codex.

### On iOS and Android

Model and effort live in the session settings sheet (the gear in the chat). Codex Fast mode is available when creating a new session.

The hub owner can enable one automatic retry after a transient Cursor model error in iOS Settings or Android Settings → General. This is the same hub-wide preference as Web Settings → Chat; older hubs without the preference hide the switch.

## Keyboard shortcuts (web)

| Shortcut | Action |
|----------|--------|
| Enter | Send (or insert a newline, if **Settings → Chat → Enter Key** is set to *Insert newline*). In the expanded editor, Enter always inserts a newline. |
| Ctrl/Cmd+Enter | Send, when Enter inserts a newline (setting or expanded editor) |
| Shift+Enter | New line |
| Alt+S | Send, regardless of the Enter Key setting |
| Esc | Close the settings panel or suggestions; otherwise stop the running turn; otherwise collapse the expanded editor |
| Shift+Tab | Cycle permission mode |
| Ctrl/Cmd+M | Cycle model (not available for Pi) |
| Ctrl/Cmd+Shift+D | Start or stop dictation / voice assistant |
| Ctrl/Cmd+Shift+S | Toggle the Scratchlist |
| ↑ / ↓, Tab | Move through and pick suggestions |

## Suggestions: `/`, `@`, and `$`

Typing a trigger character opens a suggestion list.

- **`/` slash commands** — the agent's built-in commands plus user, project, and plugin commands the CLI discovers. Codex built-ins that HAPI cannot run remotely (for example `/review`, `/undo`, `/diff`) show a notice instead; use natural language or run them in the local Codex TUI.
- **`@` session mentions** — mention another HAPI session. In the web app it becomes a chip linking to that session. On desktop you can also drag a session from the sidebar into the composer; the chip appears at the drop point.
- **`@` file mentions** — Codex and Copilot sessions also list files from the session's working directory.
- **`$` skills** — skills available to the session.

The iOS and Android apps support slash-command suggestions and `@` session and file mentions (files for Codex and Copilot).

## Attachments

Attach files with the paperclip button, drag and drop, or paste (images and other files). Multiple attachments can be reordered before sending; a failed upload can be retried.

On narrow screens the web app shows a source picker with **Photos**, **Camera**, and **Files**. The iOS app offers **Photo library**, **Camera**, and **Files**.

### Size limits

- **Web:** files larger than 8 MB are uploaded in chunks, so large files do not have to fit in browser memory. The default limit is **512 MiB per file**. Change it with `HAPI_MAX_UPLOAD_BYTES` (bytes, capped at 10 GiB). The hub and the CLI each enforce this variable, so set it on both. If the CLI is too old for chunked uploads, the web app falls back to a single upload limited to 50 MB.
- **iOS and Android:** up to 50 MB per file. Images larger than 4 MB are downscaled to 2048 px on the longest edge and re-encoded as JPEG before upload.

Attachments cannot be combined with scheduled send.

## Context meter and plan quota

The status line above the composer shows how full the agent's context window is (for example `36% · 72k / 200k`, or `ctx 200k (64% left)` on narrow screens). It turns amber at 70% used and red at 90%. Click it for details: used, remaining, and cache tokens.

When the session's machine reports plan quotas for the agent, a compact readout appears next to it, such as `5h 42% (2h13m) · 7d 18%` — percent used and time until reset for the 5-hour and weekly windows. It turns amber at 20% remaining and red at 5%, and refreshes every two minutes. Click it for a per-window breakdown. Quotas are currently reported for Claude, Codex, and Antigravity; see [Usage and quotas](./usage-and-quotas.md).

On Android, context remaining is shown in the session settings sheet under **Context**.

## Generation rate (tok/s)

For Claude, Codex, OpenCode, and Antigravity, a reply's **Message details** (the info icon) include the round's duration, turn count, and generation rate in tokens per second. The rate is measured over generation time, excluding time spent running tools.

## Concise view (web)

Long tasks can bury the conversation under tool calls. **Concise view** shows only your messages and each round's final reply. Tool calls, reasoning, and progress updates are hidden; permission requests, questions, plan proposals, and errors stay visible.

Toggle it from the session header or **Settings → Chat → Concise view**. It is off by default and saved per device.

## Other composer features

- **Drafts** are saved per session and restored when you come back.
- **Scratchlist** parks notes and drafts without sending them. Send adds to the Scratchlist while it is open; from there you can copy an entry into the composer or send it to the queue. Entries sync across devices.
- **Toolbar layout** — reorder or hide toolbar buttons under **Settings → Chat → Customize composer toolbar layout**.
