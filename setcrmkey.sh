#!/bin/bash
# Usage: bash setcrmkey.sh   (DCE CRM ka API key .env me save karta hai aur portal restart karta hai; key screen par nahi dikhti)
# Key kahan se: DCE CRM (crm.edwin.co.in) > Settings > API key > nayi key banao aur copy karo.
# Purani .env ki copy /root/crmauto-bak/ me rakhi jati hai. Portal ke folder ke bahar se chalana ho to: APP=/opt/crmautomation bash setcrmkey.sh
set -e
cd "${APP:-$(dirname "$0")}"
[ -f restart.sh ] || { echo "Yeh portal ka folder nahi hai ($(pwd)). APP=/opt/crmautomation ke saath chalao."; exit 1; }
read -r -s -p "DCE CRM API key yahan paste karo (dikhegi nahi) aur Enter dabao: " KEY
echo
KEY=$(printf '%s' "$KEY" | tr -d '\r\n' | sed 's/^ *//; s/ *$//')
if [ -z "$KEY" ]; then echo "Key khali thi, kuch nahi badla."; exit 1; fi
case "$KEY" in *' '*|*'"'*|*"'"*) echo "Key me space ya quote hai, yeh sahi key nahi lagti. Kuch nahi badla."; exit 1;; esac
URL=${DCE_CRM_URL:-https://crm.edwin.co.in}
CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $KEY" "$URL/api/compat/zoho/v8/users" || echo 000)
if [ "$CODE" != "200" ]; then echo "DCE CRM ne is key ko nahi maana (HTTP $CODE). Kuch nahi badla. Nayi key banakar dobara chalao."; exit 1; fi
touch .env
mkdir -p /root/crmauto-bak 2>/dev/null && cp -a .env "/root/crmauto-bak/env-$(date +%Y%m%d-%H%M%S)" 2>/dev/null || true
grep -v -e '^DCE_CRM_API_KEY=' -e '^DCE_CRM_URL=' .env > .env.tmp || true
mv .env.tmp .env
printf 'DCE_CRM_URL=%s\nDCE_CRM_API_KEY=%s\n' "$URL" "$KEY" >> .env
chmod 600 .env
unset KEY
bash restart.sh
echo "DCE CRM key save ho gayi aur jaanch li. Portal ab DCE CRM se chalega."
