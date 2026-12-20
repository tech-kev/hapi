import { CREATABLE_AGENT_FLAVORS, getFlavorLabel } from '@hapi/protocol'

export function printCliHelp(): void {
    const agents = [...CREATABLE_AGENT_FLAVORS].sort().map((agent) => (
        `  ${`hapi ${agent}`.padEnd(26)} ${getFlavorLabel(agent)}`
    )).join('\n')

    console.log(`HAPI - Claude Code with remote control

Usage:
  hapi [options]             Start a Claude Code session
  hapi claude [options]      Same, explicit
  hapi <command> [options]   Run a HAPI command

Agents:
${agents}

Commands:
  hapi auth                  Manage authentication
  hapi resume [id]           Choose or resume an existing HAPI session
  hapi hub                   Start the API + web hub
  hapi server                Alias for hapi hub
  hapi runner                Manage the background runner
  hapi setup                 Create or change the hub admin account
  hapi doctor                Run diagnostics and troubleshooting
  hapi job                   Attach long-running work to a session
  hapi task                  Durable reminders and scheduled prompts on a session
  hapi link-pr               Link a GitHub pull request to a session
  hapi usage [--json]        When agents were working, across machines

Options:
  -h, --help                 Show HAPI help
  -v, --version              Show HAPI version

Examples:
  hapi                       Start Claude Code
  hapi claude --resume       Resume a Claude session
  hapi auth login            Configure authentication

Claude options go after \`hapi\` or \`hapi claude\`.`)
}
