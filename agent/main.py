import argparse
from datetime import date

from agent import tools
from agent.config import Config


def cmd_add(args: argparse.Namespace, config: Config) -> None:
    tasks = tools.load_tasks(config.tasks_file)
    tools.add_task(tasks, args.subject, args.task, args.due.isoformat())
    tools.save_tasks(config.tasks_file, tasks)
    print(f"Added: {args.subject} - {args.task} (due {args.due.isoformat()})")


def cmd_list(config: Config) -> None:
    tasks = tools.load_tasks(config.tasks_file)
    if not tasks:
        print("No tasks yet. Add one with `python -m agent add`.")
        return
    for t in sorted(tasks, key=lambda t: t["due"]):
        print(f"{t['due']}  {t['subject']}: {t['task']}")


def cmd_plan(args: argparse.Namespace, config: Config) -> None:
    tasks = tools.load_tasks(config.tasks_file)
    today = date.today()
    for t in tools.overdue(tasks, today):
        print(f"OVERDUE  {t['due']}  {t['subject']}: {t['task']}")
    plan = tools.build_plan(tasks, days=args.days, today=today)
    if not plan:
        print("Nothing scheduled in this window. Add tasks with `python -m agent add`.")
        return
    for day, items in plan:
        print(day)
        for t in items:
            print(f"  - {t['subject']}: {t['task']}")


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="agent", description="Plan finals-week study around your deadlines."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_add = sub.add_parser("add", help="add an assignment or study task")
    p_add.add_argument("subject", help="course or subject name")
    p_add.add_argument("task", help="what needs doing")
    p_add.add_argument("--due", type=date.fromisoformat, required=True,
                       help="due date, YYYY-MM-DD")
    p_add.set_defaults(func=cmd_add)

    p_list = sub.add_parser("list", help="list all tasks")
    p_list.set_defaults(func=lambda args, config: cmd_list(config))

    p_plan = sub.add_parser("plan", help="print a day-by-day study plan")
    p_plan.add_argument("--days", type=int, default=7, help="planning horizon")
    p_plan.set_defaults(func=cmd_plan)

    args = parser.parse_args()
    args.func(args, Config.from_env())


if __name__ == "__main__":
    main()
