#!/usr/bin/env bash
#
# One-command SwarmNAV bring-up: deploy, fund, bond, run a round, verify.
#
#   ./scripts/deploy-and-demo.sh                 # testnet (chain 968)
#   ./scripts/deploy-and-demo.sh --rogue income  # plus a corrupted-feed agent, to show slashing
#
# Requires a funded DEPLOYER_PRIVATE_KEY in .env. Testnet tBOT:
#   https://faucet.botchain.ai/basic
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[ -f .env ] || { echo "No .env — copy .env.example and fill it in."; exit 1; }
set -a; . ./.env; set +a

CHAIN_ID="${CHAIN_ID:-968}"
case "$CHAIN_ID" in
  968) RPC="${RPC_TESTNET:-https://rpc.bohr.life}";  EXPLORER="https://scan.bohr.life";  NAME="testnet" ;;
  677) RPC="${RPC_MAINNET:-https://rpc.botchain.ai}"; EXPLORER="https://scan.botchain.ai"; NAME="MAINNET" ;;
  *)   RPC="${RPC_LOCAL:-http://127.0.0.1:8545}";     EXPLORER="";                        NAME="local" ;;
esac

say() { printf '\n\033[1m== %s\033[0m\n' "$1"; }

say "SwarmNAV on BOT Chain $NAME (chain $CHAIN_ID)"
echo "rpc      $RPC"
echo "deployer $DEPLOYER_ADDRESS"

BALANCE=$(cast balance "$DEPLOYER_ADDRESS" --rpc-url "$RPC" --ether)
echo "balance  $BALANCE"
if [ "$(printf '%.0f' "$BALANCE")" -lt 2 ] 2>/dev/null; then
  echo
  echo "Deployer needs at least ~2 native tokens to deploy, fund four agents, and run a round."
  [ "$CHAIN_ID" = "968" ] && echo "Claim testnet tBOT: https://faucet.botchain.ai/basic"
  [ "$CHAIN_ID" = "677" ] && echo "Acquire BOT via BDEX: https://dex.botchain.ai"
  exit 1
fi

if [ "$CHAIN_ID" = "677" ]; then
  say "MAINNET DEPLOYMENT — this spends real BOT"
  read -rp "Type 'deploy mainnet' to continue: " confirm
  [ "$confirm" = "deploy mainnet" ] || { echo "aborted"; exit 1; }
fi

say "1/5  Testing contracts"
(cd contracts && forge test --summary)

say "2/5  Deploying"
(cd contracts && PRIVATE_KEY="$DEPLOYER_PRIVATE_KEY" forge script script/Deploy.s.sol \
  --rpc-url "$RPC" --broadcast --slow)

say "3/5  Funding agent wallets"
(cd agents && [ -d node_modules ] || npm install --silent; node src/cli.ts fund 0.6)

say "4/5  Running a valuation round"
(cd agents && node src/cli.ts round "$@")

say "5/5  Final state"
(cd agents && node src/cli.ts status)

if [ -n "$EXPLORER" ]; then
  say "Verifying contracts on $EXPLORER"
  MANIFEST="contracts/deployments/$CHAIN_ID.json"
  for pair in \
    "priceFeed:src/PriceFeed.sol:PriceFeed" \
    "agentRegistry:src/AgentRegistry.sol:AgentRegistry" \
    "consensusRound:src/ConsensusRound.sol:ConsensusRound" \
    "collateralVault:src/examples/RWACollateralVault.sol:RWACollateralVault"
  do
    key="${pair%%:*}"; path="${pair#*:}"
    addr=$(python3 -c "import json;print(json.load(open('$MANIFEST'))['$key'])")
    echo "  $key -> $addr"
    (cd contracts && forge verify-contract "$addr" "$path" \
      --chain-id "$CHAIN_ID" --verifier blockscout \
      --verifier-url "$EXPLORER/api" --watch) || echo "    (verification failed — retry manually)"
  done
fi

say "Done"
echo "Dashboard:  (cd agents && npm run serve) then (cd web && npm run dev)"
[ -n "$EXPLORER" ] && echo "Explorer:   $EXPLORER"
