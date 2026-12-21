#!/usr/bin/env bash
# Blocks shell commands that the agent prompt forbids. Usage: bash-guard.sh write|readonly
# shortcut: pattern scan, guards against accidents only (bash -c, eval and base64 pass), upgrade to a sandbox if an agent abuses it.
mode=${1:-write}
c=$(jq -r '.tool_input.command // empty')
[ -z "$c" ] && exit 0
block() { echo "bash-guard ($mode): $1. Use Write/Edit, or report it to the main session. Blocked: $c" >&2; exit 2; }
# Drop harmless redirects and arrows before the scan.
s=$(printf '%s' "$c" | sed -E 's/[0-9&]?>>?[[:space:]]*\/dev\/null//g; s/[0-9]?>&[0-9]//g; s/=>//g')
[ "$mode" = readonly ] && s=$(printf '%s' "$s" | sed -E 's#[0-9]?>>?[[:space:]]*/tmp/[^[:space:];|&]+##g')
grep -qE '>' <<<"$s" && block "shell redirect writes a file"
grep -qE '(^|[^[:alnum:]_-])tee([[:space:]]|$)' <<<"$s" && block "tee writes a file"
grep -qE '(sed|perl)[^|;&]*[[:space:]]-[a-zA-Z]*i' <<<"$s" && block "in-place edit"
grep -qE 'writeFile|appendFile|createWriteStream' <<<"$s" && block "script writes a file"
grep -qE 'git[[:space:]]+(commit|push|restore|stash|rebase|merge|cherry-pick|clean|reset[[:space:]]+--hard|branch[[:space:]]+-D)' <<<"$s" && block "git write command"
grep -qE 'gh[[:space:]]+(pr|issue)[[:space:]]+(create|edit|close|merge|comment|review|ready|reopen|delete|lock)' <<<"$s" && block "gh write command"
grep -qE 'gh[[:space:]]+api' <<<"$s" && block "gh api"
if [ "$mode" = readonly ]; then
  grep -qE '(^|[;&|(`[:space:]])(rm|mv|cp|mkdir|touch|chmod|ln|truncate|dd)[[:space:]]' <<<"$s" && block "file change"
  grep -qE 'git[[:space:]]+(add|switch|checkout|reset|rm|mv|tag|branch|apply)' <<<"$s" && block "git state change"
  grep -qE 'pnpm[[:space:]]+(install|i|add|remove|update|up)([[:space:]]|$)' <<<"$s" && block "dependency change"
fi
exit 0
