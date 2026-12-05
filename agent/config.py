import os
from dataclasses import dataclass

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@dataclass(frozen=True)
class Config:
    data_dir: str
    openai_api_key: str | None

    @property
    def tasks_file(self) -> str:
        return os.path.join(self.data_dir, "tasks.json")

    @classmethod
    def from_env(cls) -> "Config":
        return cls(
            data_dir=os.environ.get(
                "AI_AGENT_DATA_DIR", os.path.join(PROJECT_ROOT, "data")
            ),
            openai_api_key=os.environ.get("OPENAI_API_KEY"),
        )
