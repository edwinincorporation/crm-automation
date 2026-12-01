#!/bin/bash
set -e
cd /opt/crmautomation
read -p 'Zoho Client ID: ' CID
read -s -p 'Zoho Client Secret (hidden): ' CSEC; echo
read -s -p 'Grant code (hidden): ' CODE; echo
R=$(curl -s -X POST https://accounts.zoho.in/oauth/v2/token -d grant_type=authorization_code --data-urlencode client_id="$CID" --data-urlencode client_secret="$CSEC" --data-urlencode code="$CODE")
RT=$(echo "$R" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).refresh_token||"")}catch(e){console.log("")}})')
if [ -z "$RT" ]; then echo "FAILED - no refresh token. Zoho said: $(echo "$R" | head -c 200)"; exit 1; fi
sed -i '/^ZOHO_/d;/^DEMO=/d' .env
printf 'ZOHO_CLIENT_ID=%s\nZOHO_CLIENT_SECRET=%s\nZOHO_REFRESH_TOKEN=%s\nDEMO=0\n' "$CID" "$CSEC" "$RT" >> .env
chmod 600 .env
set -a; . ./.env; set +a
pm2 restart crmautomation --update-env >/dev/null
echo 'Connected to Zoho. Reload the portal page.'
