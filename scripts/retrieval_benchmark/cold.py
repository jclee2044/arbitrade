"""Measure first watchlist paint across five fresh offline services and browsers."""
import argparse
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from scripts.retrieval_benchmark.run import measure, prepare


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    output = parser.parse_args().output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    rows = []
    with TemporaryDirectory(prefix='arbitrade-cold-') as directory:
        scratch = Path(directory)
        env = prepare(scratch, 1)
        env['ARBITRADE_BENCH_COLD_ONLY'] = '1'
        frontend = scratch / 'frontend'
        subprocess.run([str(frontend / 'node_modules/.bin/vite'), 'build'], cwd=frontend, env=env,
                       stdout=subprocess.DEVNULL, check=True)
        for index in range(5):
            sample = output / str(index)
            sample.mkdir()
            measure('watch', scratch, sample, env)
            rows.append(json.loads((sample / 'watch.json').read_text()))
            # This directory owns the fixture databases. Each service starts with no rows or cache.
            for file in scratch.glob('watch*.sqlite3*'):
                file.unlink()
    (output / 'cold-watch.json').write_text(json.dumps(rows, indent=2) + '\n')


if __name__ == '__main__':
    main()
