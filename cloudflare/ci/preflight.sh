#!/usr/bin/env bash
# Préflight read-only pour la migration pzz-link vers Cloudflare Workers.
#
# Ne déploie rien, ne modifie ni DNS, ni D1, ni R2, ni Worker, ni secrets.
# À lancer depuis n'importe où : ./cloudflare/ci/preflight.sh
# Variables optionnelles :
#   PZZ_LINK_ZONE=bc1pzzfnxl.com
#   PZZ_LINK_HOST=pzz-link.bc1pzzfnxl.com
#   PZZ_LINK_WORKER=pzz-link
#   PZZ_LINK_D1_PROD_ID / PZZ_LINK_D1_PREVIEW_ID (sinon lus dans vars GitHub)
#   CF_BIN=cf
set -euo pipefail

CF_BIN="${CF_BIN:-cf}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIGRATIONS_DIR="$REPO_ROOT/cloudflare/d1/migrations"
ZONE="${PZZ_LINK_ZONE:-bc1pzzfnxl.com}"
HOST="${PZZ_LINK_HOST:-pzz-link.bc1pzzfnxl.com}"
WORKER="${PZZ_LINK_WORKER:-pzz-link}"
D1_PROD_ID="${PZZ_LINK_D1_PROD_ID:-}"
D1_PREVIEW_ID="${PZZ_LINK_D1_PREVIEW_ID:-}"

warn=0
ok()   { printf '  [OK]   %s\n' "$*"; }
note() { printf '  [INFO] %s\n' "$*"; }
warn() { printf '  [WARN] %s\n' "$*"; warn=$((warn + 1)); }
fail() { printf '  [FAIL] %s\n' "$*"; warn=$((warn + 1)); }

section() { printf '\n== %s ==\n' "$*"; }

json_pick() {
  # $1 = mode; lit le JSON sur stdin. Ne jamais imprimer d'IDs de compte/zone.
  python3 -c '
import json, sys
mode = sys.argv[1]
raw = sys.stdin.read()
data = None
for i, ch in enumerate(raw):
    if ch in "[{":
        try:
            data = json.loads(raw[i:])
            break
        except Exception:
            continue
if data is None:
    print("NO_JSON")
    raise SystemExit(0)
if mode == "auth":
    print(data.get("authenticated") if isinstance(data, dict) else "NO_JSON")
elif mode == "limits":
    if isinstance(data, dict) and "has_reached_build_minutes_limit" in data:
        print("exhausted=%s refresh=%s" % (data.get("has_reached_build_minutes_limit"), data.get("build_minutes_refresh_on")))
    else:
        print("NO_JSON")
elif mode == "subs":
    if isinstance(data, list):
        print(", ".join(sorted((s.get("rate_plan") or {}).get("id", "?") for s in data)))
    else:
        print("NO_JSON")
elif mode == "d1names":
    if isinstance(data, list):
        print(", ".join(sorted(d.get("name", "?") for d in data)))
    else:
        print("NO_JSON")
elif mode == "worker":
    if isinstance(data, dict) and data.get("id"):
        print(data.get("id"))
    elif isinstance(data, dict) and "error" in data:
        print("NOT_FOUND")
    else:
        print("NO_JSON")
elif mode == "builds":
    if isinstance(data, dict) and ("production_settings" in data or "git_repository" in data):
        print("connected")
    elif isinstance(data, dict) and "error" in data:
        print("NOT_CONNECTED")
    else:
        print("NO_JSON")
else:
    print("UNKNOWN_MODE")
' "$1"
}

section "Outils"
if ! command -v "$CF_BIN" >/dev/null 2>&1; then
  fail "cf introuvable (installer cf 1.4.0 ou définir CF_BIN)"
  exit 1
fi
cf_version="$("$CF_BIN" --version 2>/dev/null | head -1 | tr -d '[:space:]')"
if [ "$cf_version" = "1.4.0" ]; then ok "cf $cf_version"; else warn "cf $cf_version (attendu 1.4.0)"; fi
node_version="$(node --version 2>/dev/null | sed 's/^v//')"
if [ -n "$node_version" ] && node -e 'const [a,b]=process.argv[1].split(".").map(Number); process.exit((a>22 || (a===22 && b>=19)) ? 0 : 1)' "$node_version"; then
  ok "Node $node_version (>= 22.19 requis par cf)"
else
  fail "Node ${node_version:-absent} (cf exige >= 22.19 ; Bun n'est pas supporté pour cloudflare.config.ts)"
fi

section "Authentification cf"
whoami_out="$("$CF_BIN" auth whoami 2>&1 || true)"
auth_state="$(printf '%s' "$whoami_out" | json_pick auth)"
if [ "$auth_state" = "True" ]; then
  ok "cf authentifié (whoami authentifié=true)"
else
  warn "cf non authentifié ou sortie inattendue ($auth_state) — les contrôles suivants peuvent échouer"
fi

section "Workers Builds — minutes"
limits_out="$("$CF_BIN" builds limits get 2>&1 || true)"
limits_state="$(printf '%s' "$limits_out" | json_pick limits)"
if [ "$limits_state" = "NO_JSON" ] || [ "${limits_state#BAD_JSON}" != "$limits_state" ]; then
  warn "cf builds limits get indisponible : $limits_state"
else
  note "$limits_state"
  case "$limits_state" in
    *exhausted=True*) warn "quota de minutes Workers Builds atteint" ;;
    *) ok "quota de minutes Workers Builds non atteint" ;;
  esac
fi

section "Abonnements du compte (ce que cf expose)"
subs_out="$("$CF_BIN" accounts subscriptions get --per-page 50 2>&1 || true)"
subs_list="$(printf '%s' "$subs_out" | json_pick subs)"
if [ "$subs_list" = "NO_JSON" ] || [ "${subs_list#BAD_JSON}" != "$subs_list" ]; then
  warn "abonnements illisibles via cf : $subs_list"
else
  note "rate_plan visibles : $subs_list"
  case ",$subs_list," in
    *,r2_paid,*) warn "r2_paid présent : R2 est activé avec un abonnement payant (free tier R2 inclus, mais dépassement facturable) — à confirmer avec la décision 'Free uniquement, pas de Paid/pay-as-you-go/debit'" ;;
    *) ok "aucun abonnement r2_paid visible" ;;
  esac
  case ",$subs_list," in
    *,workers_paid,*|*,workers_standard,*|*,workers_unbound,*) warn "abonnement Workers payant visible" ;;
    *) note "aucun abonnement Workers payant visible ; le plan Workers Free n'apparaît pas dans les subscriptions — vérifier dans le dashboard (Workers & Pages > Plans)" ;;
  esac
fi

section "Zone $ZONE"
zones_out="$("$CF_BIN" zones list 2>&1 || true)"
zone_info="$(printf '%s' "$zones_out" | python3 -c '
import json, sys
raw = sys.stdin.read()
data = None
for i, ch in enumerate(raw):
    if ch in "[{":
        try:
            data = json.loads(raw[i:]); break
        except Exception:
            continue
if data is None:
    print("NO_JSON"); raise SystemExit(0)
zone = sys.argv[1]
for z in data if isinstance(data, list) else []:
    if z.get("name") == zone:
        plan = z.get("plan")
        plan_name = plan.get("name") if isinstance(plan, dict) else plan
        print("status=%s plan=%s" % (z.get("status"), plan_name))
        break
else:
    print("NOT_FOUND")
' "$ZONE")"
if [ "$zone_info" = "NOT_FOUND" ] || [ "${zone_info#BAD_JSON}" != "$zone_info" ] || [ "$zone_info" = "NO_JSON" ]; then
  fail "zone $ZONE introuvable ou illisible ($zone_info)"
else
  note "zone $ZONE : $zone_info"
  case "$zone_info" in
    *status=active*) ok "zone active" ;;
    *) warn "zone non active" ;;
  esac
  case "$zone_info" in
    *plan=Free*) ok "plan de zone Free" ;;
    *) warn "plan de zone non Free ($zone_info)" ;;
  esac
fi

section "DNS — $HOST et routes existantes"
dns_out="$("$CF_BIN" dns records list --zone "$ZONE" --per-page 100 2>&1 || true)"
dns_report="$(printf '%s' "$dns_out" | python3 -c '
import json, sys
raw = sys.stdin.read()
data = None
for i, ch in enumerate(raw):
    if ch in "[{":
        try:
            data = json.loads(raw[i:]); break
        except Exception:
            continue
if data is None:
    print("NO_JSON"); raise SystemExit(0)
host = sys.argv[1]
records = data if isinstance(data, list) else []
exact = [r for r in records if r.get("name") == host]
workers = [r for r in records if (r.get("meta") or {}).get("origin_worker_id")]
print("records=%d worker_backed=%d exact=%d" % (len(records), len(workers), len(exact)))
for r in exact:
    print("exact:%s proxied=%s origin_worker=%s" % (r.get("type"), r.get("proxied"), (r.get("meta") or {}).get("origin_worker_id") is not None))
' "$HOST")"
if [ "$dns_report" = "NO_JSON" ] || [ "${dns_report#BAD_JSON}" != "$dns_report" ]; then
  warn "DNS illisible : $dns_report"
else
  printf '%s\n' "$dns_report" | sed 's/^/  /'
  if printf '%s\n' "$dns_report" | grep -q 'exact=0'; then
    ok "aucun enregistrement existant pour $HOST (Custom Domain peut créer DNS + certificat)"
  else
    warn "un enregistrement existe déjà pour $HOST : le supprimer/confirmer avant d'attacher le Custom Domain"
  fi
  note "les enregistrements worker_backed existants (apex, autres sous-domaines) doivent être préservés"
fi

section "Ressources D1 / R2 / Worker"
d1_out="$("$CF_BIN" d1 list 2>&1 || true)"
d1_names="$(printf '%s' "$d1_out" | json_pick d1names)"
if [ "$d1_names" = "NO_JSON" ] || [ "${d1_names#BAD_JSON}" != "$d1_names" ]; then
  warn "D1 illisible : $d1_names"
else
  note "bases D1 : $d1_names"
  d1_names_compact="${d1_names// /}"
  for name in pzz-link pzz-link-preview; do
    case ",$d1_names_compact," in
      *,"$name",*) ok "base D1 $name présente" ;;
      *) note "base D1 $name absente (à créer par la track D1)" ;;
    esac
  done
fi

r2_out="$("$CF_BIN" r2 buckets list 2>&1 || true)"
r2_names="$(printf '%s' "$r2_out" | python3 -c '
import json, sys
raw = sys.stdin.read()
data = None
for i, ch in enumerate(raw):
    if ch in "[{":
        try:
            data = json.loads(raw[i:]); break
        except Exception:
            continue
if data is None:
    print("NO_JSON"); raise SystemExit(0)
buckets = data.get("buckets", []) if isinstance(data, dict) else data
print(", ".join(sorted(b.get("name", "?") for b in buckets)))
')"
if [ "$r2_names" = "NO_JSON" ] || [ "${r2_names#BAD_JSON}" != "$r2_names" ]; then
  warn "R2 illisible : $r2_names"
else
  note "buckets R2 : $r2_names"
  r2_names_compact="${r2_names// /}"
  for name in pzz-link-images pzz-link-images-preview; do
    case ",$r2_names_compact," in
      *,"$name",*) ok "bucket R2 $name présent" ;;
      *) note "bucket R2 $name absent (à créer)" ;;
    esac
  done
fi

worker_out="$("$CF_BIN" workers get "$WORKER" 2>&1 || true)"
worker_state="$(printf '%s' "$worker_out" | json_pick worker)"
if [ "$worker_state" = "NOT_FOUND" ]; then
  note "Worker $WORKER absent (premier déploiement à venir)"
elif [ "$worker_state" = "NO_JSON" ] || [ "${worker_state#BAD_JSON}" != "$worker_state" ]; then
  warn "Worker $WORKER illisible : $worker_state"
else
  ok "Worker $WORKER présent (tag récupéré, non affiché)"
  builds_out="$("$CF_BIN" builds workers get "$worker_state" 2>&1 || true)"
  builds_state="$(printf '%s' "$builds_out" | json_pick builds)"
  case "$builds_state" in
    connected) ok "Workers Builds connecté pour $WORKER (détails via cf builds workers get)" ;;
    NOT_CONNECTED) note "Workers Builds non connecté pour $WORKER" ;;
    *) note "Workers Builds : $builds_state" ;;
  esac
fi

section "Migrations D1 (si IDs fournis)"
if [ -n "$D1_PROD_ID" ] || [ -n "$D1_PREVIEW_ID" ]; then
  for pair in "prod:${D1_PROD_ID}" "preview:${D1_PREVIEW_ID}"; do
    label="${pair%%:*}"; id="${pair#*:}"
    [ -n "$id" ] || continue
    mig_out="$("$CF_BIN" d1 migrations list "$id" --dir "$MIGRATIONS_DIR" 2>&1 || true)"
    if printf '%s' "$mig_out" | grep -q '\['; then
      note "migrations non appliquées ($label) : $(printf '%s' "$mig_out" | tr -d '\n' | cut -c1-200)"
    else
      warn "impossible de lister les migrations ($label) : $(printf '%s' "$mig_out" | head -1)"
    fi
  done
else
  note "PZZ_LINK_D1_PROD_ID / PZZ_LINK_D1_PREVIEW_ID non fournis ; lister avec : cf d1 migrations list <ID> --dir cloudflare/d1/migrations"
fi

section "Résumé"
if [ "$warn" -eq 0 ]; then
  printf '  Aucun avertissement bloquant. Rappels : plan Workers Free et abonnements à confirmer dans le dashboard.\n'
else
  printf '  %s avertissement(s)/échec(s) — voir ci-dessus.\n' "$warn"
fi