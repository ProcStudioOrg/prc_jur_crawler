#!/bin/bash
# Agente fixer do jur — 1 execução por dia (05:30 BRT, depois da sentinela das 04:00 no H2).
# Puxa as falhas ativas do FFD e, se houver, abre uma sessão Claude que conserta, testa,
# mergeia em main e faz o deploy (prompt.md). Resumo vai ao Telegram do Bruno.
# Mesma receita do agente-diario: PATH reconstruído, lock, preflight de credencial e de disco.
set -uo pipefail

export HOME="${HOME:-/home/brpl}"
NODE_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)"
export PATH="$NODE_BIN:$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

REPO="/home/brpl/code/ProcStudio/prc_jur_crawler"
WT="${JUR_FIXER_WT:-/mnt/dados/worktrees/jur-fixer-auto}"  # no HD de arquivos: o / da debian2 vive cheio
MAX="${JUR_FIXER_MAX:-3}"
STAMP="$(date +%Y-%m-%d)"
LOGDIR="${JUR_FIXER_LOGS:-/mnt/dados/logs/jur-fixer}"
LOG="$LOGDIR/$STAMP.log"
NOTIFY="$LOGDIR/notify-$STAMP.txt"
LOCK="$LOGDIR/.run.lock"
TELEGRAM="/home/brpl/code/masterFucker/scripts/telegram-lembrete.py"
mkdir -p "$LOGDIR"; rm -f "$NOTIFY"
log() { echo "[$(date '+%F %T')] $*" >> "$LOG"; }

avisar() {
  local rc="$1" msg
  if [ -s "$NOTIFY" ]; then msg="$(cut -c1-3500 "$NOTIFY")"; else msg="jurCrawler fixer: rodada encerrada (exit $rc), sem relatório. Log em $LOG"; fi
  [ -n "${JUR_FIXER_SILENCIO:-}" ] && return 0
  python3 "$TELEGRAM" "$msg" >> "$LOG" 2>&1 || log "AVISO: Telegram falhou"
}

if ! mkdir "$LOCK" 2>/dev/null; then log "execução anterior ainda ativa, abortando"; exit 0; fi
trap 'rc=$?; avisar "$rc"; rmdir "$LOCK"' EXIT

# Preflight barato, sem sessão Claude
if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ -z "${ANTHROPIC_API_KEY:-}" ] && [ ! -f "$HOME/.claude/.credentials.json" ]; then
  log "ABORTADO: sem credencial do claude"; echo "jurCrawler fixer: abortado, claude sem login (rodar claude auth login)" > "$NOTIFY"; exit 78
fi
LIVRE_KB="$(df -Pk / | awk 'NR==2{print $4}')"
if [ "${LIVRE_KB:-0}" -lt 1000000 ]; then
  log "ABORTADO: disco / com menos de 1 GB livre"; echo "jurCrawler fixer: abortado, disco da debian2 com menos de 1 GB livre" > "$NOTIFY"; exit 75
fi

# Worktree próprio, sempre recomeçando de origin/main limpo (o checkout do Bruno não é tocado)
git -C "$REPO" fetch -q origin || { log "ABORTADO: git fetch falhou"; exit 1; }
if [ ! -d "$WT/.git" ] && [ ! -f "$WT/.git" ]; then
  git -C "$REPO" worktree add -q --detach "$WT" origin/main >> "$LOG" 2>&1 || { log "ABORTADO: worktree"; exit 1; }
fi
cd "$WT" || exit 1
git checkout -q -B "agente-fixer/$STAMP" origin/main >> "$LOG" 2>&1 && git clean -qfd >> "$LOG" 2>&1
if [ ! -d jur/node_modules ] || ! cmp -s jur/package-lock.json jur/node_modules/.package-lock.json; then
  log "npm ci"; (cd jur && npm ci --no-audit --no-fund >> "$LOG" 2>&1) || { log "ABORTADO: npm ci"; exit 1; }
fi

FALHAS="$(python3 -I agente-fixer/falhas.py ativas --horas 48 --max "$MAX" 2>>"$LOG")" || { log "ABORTADO: FFD não respondeu"; echo "jurCrawler fixer: FFD não respondeu à lista de falhas" > "$NOTIFY"; exit 1; }
N="$(echo "$FALHAS" | python3 -c 'import json,sys;print(len(json.load(sys.stdin)))')"
if [ "$N" = "0" ]; then
  log "nenhuma falha ativa"; echo "jurCrawler fixer: nenhuma falha ativa nas últimas 48 h. Tudo verde." > "$NOTIFY"; exit 0
fi
log "$N falha(s): $(echo "$FALHAS" | python3 -c 'import json,sys;print("; ".join(a["assinatura"][:60] for a in json.load(sys.stdin)))')"

SID="$(cat /proc/sys/kernel/random/uuid)"
echo "$FALHAS" > "$LOGDIR/falhas-$STAMP.json"
PROMPT="$(D="$STAMP" S="$SID" W="$WT" M="$MAX" NF="$NOTIFY" F="$LOGDIR/falhas-$STAMP.json" python3 -c '
import os,sys
e=os.environ; s=open(sys.argv[1]).read()
for k,v in {"__DATE__":e["D"],"__SESSION_ID__":e["S"],"__WT__":e["W"],"__MAX__":e["M"],"__NOTIFY__":e["NF"],"__FALHAS__":open(e["F"]).read().strip()}.items(): s=s.replace(k,v)
print(s)' "$WT/agente-fixer/prompt.md")"
if [ -n "${JUR_FIXER_DRY:-}" ]; then echo "$PROMPT"; echo "jurCrawler fixer: teste a seco, $N falha(s)" > "$NOTIFY"; exit 0; fi
log "iniciando sessão $SID"
timeout 4h claude -p "$PROMPT" --model "${JUR_FIXER_MODELO:-claude-opus-5}" --dangerously-skip-permissions --session-id "$SID" >> "$LOG" 2>&1
RC=$?
log "sessão $SID finalizada (exit=$RC) — retomar: cd $WT && claude --resume $SID"
if [ "$RC" -ne 0 ] && tail -20 "$LOG" | grep -qiE "not logged in|invalid bearer token|failed to authenticate"; then
  log "AUTH: credencial do claude rejeitada/expirada"; echo "jurCrawler fixer: claude sem login (rodar claude auth login)" >> "$NOTIFY"
fi
exit $RC
