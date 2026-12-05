import json
import os
from datetime import date, timedelta


def load_tasks(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_tasks(path: str, tasks: list[dict]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(tasks, f, indent=2)
        f.write("\n")


def add_task(tasks: list[dict], subject: str, task: str, due: str) -> dict:
    entry = {"subject": subject, "task": task, "due": due}
    tasks.append(entry)
    return entry


def overdue(tasks: list[dict], today: date | None = None) -> list[dict]:
    today = today or date.today()
    return [t for t in tasks if date.fromisoformat(t["due"]) < today]


def build_plan(
    tasks: list[dict], days: int = 7, today: date | None = None
) -> list[tuple[str, list[dict]]]:
    """Spread in-horizon tasks across distinct days, earliest due first."""
    today = today or date.today()
    horizon = today + timedelta(days=days)
    pending = [
        t for t in tasks if today <= date.fromisoformat(t["due"]) <= horizon
    ]
    plan: dict[date, list[dict]] = {}
    cursor = today
    for task in sorted(pending, key=lambda t: t["due"]):
        due = date.fromisoformat(task["due"])
        slot = max(today, min(cursor, due - timedelta(days=1)))
        plan.setdefault(slot, []).append(task)
        cursor = slot + timedelta(days=1)
    return [(day.isoformat(), plan[day]) for day in sorted(plan)]
