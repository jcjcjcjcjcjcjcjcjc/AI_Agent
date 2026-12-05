# AI_Agent

A personal AI agent that helps with finals week: track assignments and get a
day-by-day study plan leading up to their due dates.

## Quick start

Requires Python 3.10+ (standard library only).

```bash
python -m agent add "CS 101" "Problem set 4" --due 2026-12-10
python -m agent add "History" "Essay outline" --due 2026-12-12
python -m agent list
python -m agent plan --days 7
```

Tasks are stored in `data/tasks.json`. Set `AI_AGENT_DATA_DIR` to store them
elsewhere.

## Layout

- `agent/main.py` — CLI entrypoint (`add`, `list`, `plan`)
- `agent/tools.py` — scheduling logic and task persistence
- `agent/config.py` — environment-based configuration
