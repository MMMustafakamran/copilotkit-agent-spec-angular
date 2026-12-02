#!/usr/bin/env bash
# HARNESS: starts every Agent Spec-Angular server on its harness ports (never 3000/8000).
#   8611 Agent Spec agent server (backend/main.py: the LangGraph and WayFlow pages' backend/app.py at
#        /langgraph/ and /wayflow/; doc: `uvicorn backend.app:app --port 8000`). agent.json is written first
#        by backend/make_agent_json.py (ADDED: neither page gives one).
#   8610 Copilot Runtime (frontend/server.ts; doc: 8200), with the MCP Apps / Threads / Voice page runtimes
#        under /mcp-apps, /threads, /voice (frontend/server.pages.ts)
#   4380 ng serve (doc: 4200)
# Keys: backend/.env (OPENAI_API_KEY) and frontend/.env.intelligence (CPK_INTELLIGENCE_API_KEY, threads pages);
# names in .env.example.
cd "$(dirname "$0")"
mkdir -p logs

(cd backend && uv run python make_agent_json.py > ../logs/make-agent-json.log 2>&1)
(cd backend && uv run --env-file .env uvicorn main:app --port 8611 > ../logs/backend-8611.log 2>&1) &
echo "waiting for the Agent Spec agent server on :8611 ..."
for _ in $(seq 1 90); do
  curl -sf http://localhost:8611/docs > /dev/null 2>&1 && break
  sleep 2
done

cd frontend
# OPENAI_TRANSCRIPTION_API_KEY (Voice page runtime) falls back to OPENAI_API_KEY.
[ -z "${OPENAI_API_KEY:-}" ] && [ -f ../backend/.env ] && OPENAI_API_KEY="$(sed -n 's/^OPENAI_API_KEY=//p' ../backend/.env)"
(OPENAI_TRANSCRIPTION_API_KEY="${OPENAI_TRANSCRIPTION_API_KEY:-${OPENAI_API_KEY:-}}" npx tsx server.ts > ../logs/runtime-8610.log 2>&1) &
(npm start > ../logs/angular-4380.log 2>&1) &
wait
