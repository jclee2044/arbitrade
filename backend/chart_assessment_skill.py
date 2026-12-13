"""Built-in slash command for Chart Evaluator."""
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

COMMAND = '/assess-chart'
PROMPT = (Path(__file__).parent / 'agent_skills/assess-chart/SKILL.md').read_text(
    encoding='utf-8').split('---\n', 2)[2].strip()


@contextmanager
def prompt_db(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('''CREATE TABLE IF NOT EXISTS builtin_skill_prompts (
            command TEXT PRIMARY KEY,
            prompt TEXT NOT NULL
        )''')
        yield db


def load_prompt(path):
    with prompt_db(path) as db:
        row = db.execute('SELECT prompt FROM builtin_skill_prompts WHERE command = ?', (COMMAND,)).fetchone()
    # An empty override records a deletion. User prompts cannot be empty.
    return (row[0] or None) if row is not None else PROMPT


def save_prompt(path, prompt):
    with prompt_db(path) as db:
        return db.execute('''INSERT INTO builtin_skill_prompts (command, prompt) VALUES (?, ?)
            ON CONFLICT(command) DO UPDATE SET prompt = excluded.prompt
            WHERE builtin_skill_prompts.prompt <> ''
        ''', (COMMAND, prompt)).rowcount > 0


def delete_prompt(path):
    save_prompt(path, '')


def restore_prompt(path, prompt):
    with prompt_db(path) as db:
        return db.execute("UPDATE builtin_skill_prompts SET prompt = ? WHERE command = ? AND prompt = ''",
                          (prompt, COMMAND)).rowcount > 0
