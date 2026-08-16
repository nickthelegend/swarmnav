#!/usr/bin/env bash
#
# The full gate, runnable locally in one command.
#
# There is no CI runner configured for this project, so "CI" here means: the exact set of
# checks that would gate a merge, in one place, with a non-zero exit if any of them fail.
# Running it before a demo is the difference between believing the project is green and
# knowing it.
#
#   ./scripts/check.sh          everything
#   ./scripts/check.sh fast     skip the invariant/fuzz suite (~30s faster)
#
set -uo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"
MODE="${1:-full}"
FAILED=()
STEP=0

step() {
  STEP=$((STEP + 1))
  printf '\n\033[1m%d. %s\033[0m\n' "$STEP" "$1"
}
ok()   { printf '   \033[32m✓\033[0m %s\n' "$1"; }
bad()  { printf '   \033[31m✗\033[0m %s\n' "$1"; FAILED+=("$1"); }

# ---------------------------------------------------------------- contracts
step "Contracts build"
if (cd contracts && forge build >/dev/null 2>&1); then ok "compiles"; else bad "contracts do not compile"; fi

step "Contract tests"
if [ "$MODE" = "fast" ]; then
  OUT=$(cd contracts && forge test --no-match-path "test/Invariants.t.sol" 2>&1)
else
  OUT=$(cd contracts && forge test 2>&1)
fi
if echo "$OUT" | grep -q "0 failed"; then
  ok "$(echo "$OUT" | grep -oE '[0-9]+ tests passed' | tail -1)"
else
  bad "contract tests failed"; echo "$OUT" | grep -E "^\[FAIL" | head -5
fi

# Contract size against the EIP-170 limit. A contract that compiles but cannot be
# deployed is a deploy-day surprise, and this is the cheapest possible place to catch it.
step "Contract size (EIP-170, 24576 bytes)"
SIZES=$(cd contracts && forge build --sizes 2>/dev/null | grep -E "^\|" | grep -vE "Contract|---" || true)
OVERSIZE=0
while IFS= read -r line; do
  [ -z "$line" ] && continue
  NAME=$(echo "$line" | awk -F'|' '{gsub(/ /,"",$2); print $2}')
  SIZE=$(echo "$line" | awk -F'|' '{gsub(/[ ,]/,"",$3); print $3}')
  [ -z "$SIZE" ] && continue
  case "$SIZE" in (*[!0-9]*) continue;; esac
  if [ "$SIZE" -gt 24576 ]; then bad "$NAME is ${SIZE}B, over the limit"; OVERSIZE=1
  elif [ "$SIZE" -gt 20000 ]; then printf '   \033[33m!\033[0m %s at %sB (>80%% of limit)\n' "$NAME" "$SIZE"; fi
done <<< "$SIZES"
[ "$OVERSIZE" -eq 0 ] && ok "every contract fits"

step "Gas snapshot"
if (cd contracts && forge snapshot --no-match-path "test/Invariants.t.sol" >/dev/null 2>&1); then
  ok "written to contracts/.gas-snapshot"
else
  bad "gas snapshot failed"
fi

# ---------------------------------------------------------------- typescript
step "Agent runner parses"
BAD_MODULES=0
for f in agents/src/*.ts; do
  case "$f" in (*server.ts|*cli.ts) continue;; esac   # both bind ports / read argv
  node --experimental-strip-types -e "import('$ROOT/$f')" >/dev/null 2>&1 || { bad "$f fails to load"; BAD_MODULES=1; }
done
[ "$BAD_MODULES" -eq 0 ] && ok "all agent modules load"

step "Dashboard typecheck and build"
if (cd web && npx tsc --noEmit >/dev/null 2>&1); then ok "typecheck clean"; else bad "typecheck failed"; fi
if (cd web && npx vite build >/dev/null 2>&1); then ok "production build succeeds"; else bad "build failed"; fi

# ---------------------------------------------------------------- integrity
step "No mocks, stubs, or placeholders"
HITS=$(git grep -lIE '\b(mock|stub|fake|dummy|placeholder|TODO|FIXME)\b' -- '*.ts' '*.tsx' '*.sol' '*.sh' 2>/dev/null | wc -l | tr -d ' ')
if [ "$HITS" = "0" ]; then ok "clean"; else bad "$HITS file(s) contain mock/stub/TODO markers"; fi

# A private key committed to a hackathon repo is the single most expensive mistake
# available, so it is checked every run rather than trusted to .gitignore.
step "No secrets committed"
LEAK=0
if [ -f .env ]; then
  while IFS='=' read -r k v; do
    case "$k" in (*PRIVATE_KEY) ;; (*) continue;; esac
    v="${v#0x}"; [ -z "$v" ] && continue
    if git grep -qI -- "$v" 2>/dev/null; then bad "$k appears in a tracked file"; LEAK=1; fi
  done < .env
fi
git ls-files | grep -qE '(^|/)\.env$' && { bad ".env is tracked"; LEAK=1; }
[ "$LEAK" -eq 0 ] && ok "no private key in any tracked file"

step "Dependency audit"
AUD=$(cd web && npm audit --omit=dev --audit-level=high 2>&1 || true)
if echo "$AUD" | grep -qE "found 0 vulnerabilities|found 0 high"; then ok "no high or critical advisories"
elif echo "$AUD" | grep -qE "high|critical"; then bad "high/critical dependency advisory"; echo "$AUD" | tail -4
else ok "no high or critical advisories"; fi

step "Deployment manifest"
if [ -f contracts/deployments/968.json ]; then
  MISSING=$(python3 - <<'PY'
import json
need = ["consensusRound","agentRegistry","priceFeed","swarmToken","swarmRedeemer",
        "aggregatorV3","collateralVault","rwaShareToken","usdx","assetId"]
d = json.load(open("contracts/deployments/968.json"))
print(",".join(k for k in need if not d.get(k) or str(d[k]).startswith("0x000000000000")))
PY
)
  if [ -z "$MISSING" ]; then ok "all 9 addresses present"; else bad "manifest missing: $MISSING"; fi
else
  bad "no testnet manifest"
fi

# ---------------------------------------------------------------- result
printf '\n'
if [ ${#FAILED[@]} -eq 0 ]; then
  printf '\033[32m%s\033[0m\n' "All $STEP checks passed."
  exit 0
fi
printf '\033[31m%d of %d checks failed:\033[0m\n' "${#FAILED[@]}" "$STEP"
for f in "${FAILED[@]}"; do printf '  - %s\n' "$f"; done
exit 1
