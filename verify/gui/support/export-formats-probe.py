#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Record the real engine's export_formats reply for the visible GUI case.

This starts an isolated headless engine with bounded requests and writes only
the capability reply. It never opens a user photo or launches the app GUI.
"""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import engine_session


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine', type=Path, required=True)
    parser.add_argument('--work', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    engine_session.require_memory('export format probe')
    args.work.mkdir(parents=True, exist_ok=True)
    engine = engine_session.Eng(args.engine.resolve(), args.work / 'engine')
    try:
        reply = engine.ask({'cmd': 'export_formats'}, timeout=120)
        if reply is None:
            raise RuntimeError('export_formats did not answer within 120 seconds')
        if reply.get('ok') is not True or not isinstance(reply.get('formats'), dict):
            raise RuntimeError(f'unexpected export_formats reply: {reply}')
        temporary = args.output.with_name(args.output.name + '.tmp')
        temporary.write_text(json.dumps(reply, indent=2, sort_keys=True) + '\n')
        temporary.replace(args.output)
    finally:
        engine.shutdown()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'export-formats-probe: {error}', file=sys.stderr)
        sys.exit(1)
