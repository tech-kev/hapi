# Agents

This fork runs **Claude Code only**. `hapi` (or `hapi claude`) starts a Claude
Code session; the runner launches Claude for remote sessions. Claude options go
after `hapi` / `hapi claude` and are passed through.

Other agents from upstream HAPI (Codex, Cursor, OpenCode, Grok, Kimi, Copilot,
Antigravity, Pi, DSH, Gemini) were removed. Their commands (`hapi codex`, …)
exit with a short notice. Sessions they created stay listed and readable in
the web UI and app, but cannot be resumed, reopened, forked, rewound or
branched (the hub answers `409 flavor_removed`).
