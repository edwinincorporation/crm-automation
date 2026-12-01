#!/bin/bash
# Usage: bash setclaudekey.sh   (Claude API key .env me save karta hai aur portal restart karta hai; key screen par nahi dikhti)
# Is key se "Check Proceedings" kaam karta hai. Key console.anthropic.com se banti hai.
set -e
cd "$(dirname "$0")"
read -r -s -p "Claude API key yahan paste karo (dikhegi nahi) aur Enter dabao: " KEY
echo
if [ -z "$KEY" ]; then echo "Key khali thi, kuch nahi badla."; exit 1; fi
case "$KEY" in sk-ant-*) ;; *) echo "Yeh Claude key jaisi nahi lagti (sk-ant- se shuru honi chahiye). Kuch nahi badla."; exit 1;; esac
touch .env
if grep -q '^ANTHROPIC_API_KEY=' .env; then
  grep -v '^ANTHROPIC_API_KEY=' .env > .env.tmp && mv .env.tmp .env
fi
printf 'ANTHROPIC_API_KEY=%s\n' "$KEY" >> .env
chmod 600 .env
unset KEY
bash restart.sh
echo "Claude key save ho gayi. Portal me 'Check Proceedings' ab chalega."
