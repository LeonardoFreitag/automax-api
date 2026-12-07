#!/usr/bin/env bash
# Cria o usuário de integração de TESTES do sipagPayment (app da maquineta),
# no mesmo customer do PDV de testes.
#
# NÃO roda sozinho: exige CONFIRM=sim. Uso:
#
#   API=https://automax.htcode.net \
#   ADMIN_EMAIL=... ADMIN_PASS=... \
#   NEW_EMAIL=sipag-teste@... NEW_PASS=... \
#   CONFIRM=sim ./scripts/create-sipag-test-user.sh
#
# ADMIN_* é o login do PDV de testes: o customerId do novo usuário é copiado
# do token dele (override opcional: CUSTOMER_ID).
#
# ATENÇÃO: POST /users com um e-mail que JÁ EXISTE não falha — ele sobrescreve
# senha, customer e regras daquele usuário. NEW_EMAIL precisa ser inédito.
set -euo pipefail

: "${API:?}" "${ADMIN_EMAIL:?}" "${ADMIN_PASS:?}" "${NEW_EMAIL:?}" "${NEW_PASS:?}"

if [ "${CONFIRM:-}" != "sim" ]; then
  echo "Nada foi feito. Rode com CONFIRM=sim para criar $NEW_EMAIL em $API." >&2
  exit 1
fi

if [ "$NEW_EMAIL" = "$ADMIN_EMAIL" ]; then
  echo "NEW_EMAIL não pode ser o e-mail do PDV (seria sobrescrito)." >&2
  exit 1
fi

json() { node -e "process.stdout.write(JSON.stringify($1))" "${@:2}"; }

session=$(curl -fsS -X POST "$API/users/sessions" \
  -H 'Content-Type: application/json' \
  -d "$(json '{email:process.argv[1],password:process.argv[2]}' "$ADMIN_EMAIL" "$ADMIN_PASS")")

token=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).token)' "$session")
customer=${CUSTOMER_ID:-$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).user.customerId||"")' "$session")}

if [ -z "$customer" ]; then
  echo "Não foi possível obter o customerId do PDV de testes." >&2
  exit 1
fi

echo "Criando $NEW_EMAIL no customer $customer ..."

curl -fsS -X POST "$API/users" \
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -d "$(json '{customerId:process.argv[1],isAdmin:false,name:"Sipag SmartPOS (testes)",email:process.argv[2],password:process.argv[3],UserRules:[]}' "$customer" "$NEW_EMAIL" "$NEW_PASS")" \
  >/dev/null

# Confere: o novo usuário loga e cai no mesmo customer.
check=$(curl -fsS -X POST "$API/users/sessions" \
  -H 'Content-Type: application/json' \
  -d "$(json '{email:process.argv[1],password:process.argv[2]}' "$NEW_EMAIL" "$NEW_PASS")")

node -e '
  const u = JSON.parse(process.argv[1]).user;
  if (u.customerId !== process.argv[2]) { console.error("customerId divergente:", u.customerId); process.exit(1); }
  console.log("OK: usuário criado, customerId =", u.customerId);
' "$check" "$customer"
