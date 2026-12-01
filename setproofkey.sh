#!/bin/bash
# Saves the conference-portal feed token (PROOFCHECK_TOKEN) in .env and restarts. The token is typed hidden.
cd "$(dirname "$0")" || exit 1
[ -f .env ] || touch .env
read -r -s -p "Portal token yahan paste karo (dikhega nahi) aur Enter dabao: " K; echo
if [ ${#K} -lt 20 ]; then echo "Token chhota lag raha hai, kuch save nahi hua."; exit 1; fi
grep -v '^PROOFCHECK_TOKEN=' .env > .env.tmp; printf 'PROOFCHECK_TOKEN=%s\n' "$K" >> .env.tmp; mv .env.tmp .env; chmod 600 .env
grep -q '^PORTAL_URL=' .env || echo 'PORTAL_URL=https://conferenceportal.delhicrestenterprise.com' >> .env
bash ./restart.sh && echo "Token save ho gaya. Ab Proceedings tab me conference chun sakti ho."
