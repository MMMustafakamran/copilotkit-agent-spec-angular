# Agent Spec + Angular: CopilotKit docs QA harness

Doc QA harness for https://docs.copilotkit.ai/angular/agent-spec. Each sidebar page has a route that
holds the page's code as published (doc snippets verbatim) and a `<route>/demo` that runs it. Lines added
only to reach a page are marked `ADDED:` / `CHANGED:` / `HARNESS`. Every page that works as documented gets
a clip. Open doc defects: [FINDINGS.md](FINDINGS.md). Page list and status: [assignment.json](assignment.json).

## Layout

| Folder | What |
|---|---|
| `frontend/` | Angular 22 app (`ng serve` on 4380), Copilot Runtime `server.ts` (8610; MCP Apps / Threads / Voice runtimes under `/mcp-apps`, `/threads`, `/voice` from `server.pages.ts`), `doc-verbatim/` (snippets kept as published that don't build) |
| `backend/` | Agent Spec agent server `main.py` (8611): the LangGraph page's `backend/app.py` at `/langgraph/` and the WayFlow page's at `/wayflow/`; `make_agent_json.py` writes the `agent.json` both read |
| `autorecorder/` | clip recorder: doc -> IDE -> demo, one clip per working page (`npm run record -- --pages=<id>`) |
| `doc-snapshot/` | snapshot of the doc pages, sidebar and links (drift check) |

## Run it

1. Keys: `backend/.env` (`OPENAI_API_KEY`); for the threads pages `frontend/.env.intelligence` (`CPK_INTELLIGENCE_API_KEY`). Names in `.env.example`.
2. `cd frontend && npm install`, `cd autorecorder && npm install`, `cd backend && uv sync`.
3. `bash start-all.sh` writes `backend/agent.json` and starts the agent server, the runtime and `ng serve`.
4. Open http://localhost:4380. Film a ✅ page: `cd autorecorder && npm run record -- --pages=<id>`.

Ports are never 3000 / 8000 so the harness can run beside other apps.
