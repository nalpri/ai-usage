#!/bin/sh
# Fixed protocol sequence for a synthetic Claude print client or Codex app-server.
set -e
mode=$(cat "$HOME/mode")
case "$1" in
  --version)
    if [ "$mode" = config-race ]; then
      mkdir -p "$HOME/repo/.codex"
      : > "$HOME/repo/.codex/config.toml"
    fi
    if [ -n "$CODEX_HOME" ]; then echo 'codex-cli 0.163.0'; else echo '2.1.306 (Claude Code)'; fi
    exit 0 ;;
  --help)
    echo '--print --output-format --verbose --session-id --setting-sources --tools --strict-mcp-config --permission-mode --allowedTools, --allowed-tools --disallowedTools --model --effort'
    if [ "$mode" = flags ]; then echo --safe-mode-extra; else echo --safe-mode; fi
    exit 0 ;;
esac
printf %s "$$" > "$HOME/leader"
pwd -P > "$HOME/directory"
printf '%s\n' "$@" > "$HOME/args"
# Ignore shell bookkeeping only.
/usr/bin/env | grep -Ev '^(_|PWD|OLDPWD|SHLVL)=' > "$HOME/environment"

stall() {
  case "$mode" in
    overflow) while :; do printf '%08192d\n' 1; done ;;
    line) while :; do printf '%08192d' 1; done ;;
    closed) exec 1>&-; exec sleep 20 ;;
    dead) exit 7 ;;
    hang) trap '' TERM; exec sleep 20 ;;
  esac
}
descendant() {
  if [ "$mode" = descendant ]; then
    (trap '' TERM; exec sleep 20) &
    printf %s "$!" > "$HOME/pid"
  fi
}
if [ -z "$CODEX_HOME" ]; then
  cat > "$HOME/input"
  echo '{"type":"system","subtype":"init","session_id":"native-session"}'
  echo 'private response' >&2
  stall
  descendant
  if [ "$mode" = heartbeat ]; then sleep 0.15; fi
  error=false subtype=success result='fixture\u0001 result'
  if [ "$mode" = error ]; then error=true subtype=error_future; fi
  if [ "$mode" = long ]; then result=$(printf '%05000d' 1); fi
  printf '{"type":"result","is_error":%s,"subtype":"%s","duration_ms":19,"num_turns":2,"result":"%s"}' "$error" "$subtype" "$result"
  if [ "$mode" = reported ]; then
    echo
    : > "$HOME/reported"
    exec sleep 20
  fi
  exit 0
fi

notify() {
  printf '{"method":"%s","params":{"threadId":"native-thread","turnId":"native-turn",%s}}\n' "$1" "$2"
}
finish() {
  notify turn/completed "\"turn\":{\"id\":\"native-turn\",\"status\":\"$1\",\"error\":\"private response\"}"
}
read_request() {
  IFS= read -r line || return 1
  printf '%s\n' "$line" >> "$HOME/trace"
}
while read_request; do
  case "$line" in
    *'"method":"initialize"'*)
      if [ "$mode" = startup ]; then exec sleep 20; fi
      echo '{"id":1,"result":{}}' ;;
    *'"method":"account/read"'*)
      kind=chatgpt
      if [ "$mode" = api ]; then kind=apiKey; fi
      printf '{"id":2,"result":{"account":{"type":"%s","email":"client@example.invalid"}}}\n' "$kind" ;;
    *'"method":"account/rateLimits/read"'*)
      used=4 credits=false account=synthetic reset=4102444800 allowed=true alias=null
      case "$mode" in
        exhausted) used=100 ;;
        credits) credits=true ;;
        identity) account=different ;;
        crossed) reset=$(cat "$HOME/reset") ;;
        included) allowed=false ;;
        alias) alias='""' ;;
      esac
      printf '{"id":3,"result":{"accountId":"%s","ordinaryUsageAllowed":%s,"rateLimitsByLimitId":null,"rateLimits":{"normalModelSlug":%s,"limitId":"codex","spendControlReached":false,"rateLimitReachedType":null,"primary":{"usedPercent":%s,"windowDurationMins":60,"resetsAt":%s},"secondary":null,"credits":{"hasCredits":%s,"unlimited":false}}}}\n' "$account" "$allowed" "$alias" "$used" "$reset" "$credits" ;;
    *'"method":"config/read"'*)
      hooks=false search=disabled docs=0 provider=openai
      case "$mode" in
        hooks) hooks=true ;;
        search) search=live ;;
        docs) docs=4096 ;;
        provider) provider=other ;;
      esac
      printf '{"id":4,"result":{"config":{"features":{"apps":false,"plugins":false,"hooks":%s,"multi_agent":false,"shell_tool":false,"browser_use":false,"computer_use":false,"image_generation":false,"goals":false,"memories":false},"model_provider":"%s","web_search":"%s","project_doc_max_bytes":%s,"mcp_servers":{"fixture":{}}}}}\n' "$hooks" "$provider" "$search" "$docs" ;;
    *'"method":"thread/start"'*)
      model=fixture-model provider=openai approval=never sandbox=readOnly network=false effort=high
      case "$mode" in
        model) model=different ;;
        thread-provider) provider=other ;;
        approval) approval=on-request ;;
        sandbox) sandbox=workspaceWrite ;;
        network) network=true ;;
        effort) effort=low ;;
      esac
      printf '{"id":5,"result":{"thread":{"id":"native-thread"},"model":"%s","modelProvider":"%s","approvalPolicy":"%s","sandbox":{"type":"%s","networkAccess":%s},"reasoningEffort":"%s"}}\n' "$model" "$provider" "$approval" "$sandbox" "$network" "$effort" ;;
    *'"method":"mcpServerStatus/list"'*)
      data='[]'
      if [ "$mode" = mcp ]; then data='[{}]'; fi
      printf '{"id":6,"result":{"data":%s,"nextCursor":null}}\n' "$data" ;;
    *'"method":"turn/start"'*)
      stall
      case "$mode" in
        invalid) echo '{"id":7,"result":{}}'; continue ;;
        refused) echo '{"id":7,"error":{"message":"private response"}}'; continue ;;
        early) sleep 0.07 ;;
      esac
      echo '{"id":7,"result":{"turn":{"id":"native-turn"}}}'
      notify item/agentMessage/delta '"delta":"partial"'
      case "$mode" in
        tool) notify item/started '"item":{"type":"fileChange"}'; continue ;;
        reroute) notify model/rerouted '"model":"other"'; continue ;;
        quota) notify account/rateLimits/updated '"rateLimits":{"spendControlReached":true}'; continue ;;
        fail) finish failed; continue ;;
        lost) exit 0 ;;
        wait|early|unconfirmed|stop-lost) continue ;;
      esac
      descendant
      for action in item/permissions/requestApproval item/fileChange/requestApproval item/commandExecution/requestApproval; do
        printf '{"id":"%s","method":"%s","params":{"networkAccess":true}}\n' "$action" "$action"
        read_request
        case "$line" in *'"code":-32000'*) ;; *) exit 1 ;; esac
      done
      notify item/completed '"item":{"type":"agentMessage","text":"fixture result"}'
      finish completed ;;
    *'"method":"turn/interrupt"'*)
      if [ "$mode" = stop-lost ]; then exit 0; fi
      echo '{"id":8,"result":{}}'
      if [ "$mode" != unconfirmed ]; then finish interrupted; fi ;;
  esac
done
