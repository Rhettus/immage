#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check that the engine never frees an AI model that is running.

The engine lets its selection models go once none was asked for in a while.
IMMAGE_TEST_AI_IDLE_MS makes that while shorter than one run of the Subject
model. A selection asked for without a tag, as the command line and the
assistant's own copy ask, must still finish and reply, and so must a tagged
one. Needs the Subject model (--models) and about 7 GB of free memory; it says
SKIP without the model. No GUI.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
MODEL = 'mask-subject-birefnet-lite'


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--models', type=Path, default=ROOT / 'build/ai-models')
    args = ap.parse_args()
    if not (args.models / MODEL).is_dir():
        print(f'SKIP no {MODEL} in {args.models}')
        return
    with tempfile.TemporaryDirectory(prefix='immage-ai-idle-') as tmp:
        work = Path(tmp)
        shutil.copyfile(ROOT / 'app/sample/stairs-to-mountain.jpg', work / 'photo.jpg')
        with (work / 'engine.log').open('w') as log:
            child = subprocess.Popen(
                [str(args.engine.resolve()), '--models', str(args.models.resolve()), '--core', '--configdir',
                 str(work / 'config'), '--cachedir', str(work / 'cache'), '--conf', 'opencl=false'],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True,
                env=os.environ | {'XDG_DATA_HOME': str(work / 'data'), 'IMMAGE_TEST_AI_IDLE_MS': '1'})

            def ask(**request):
                child.stdin.write(json.dumps(request) + '\n')
                child.stdin.flush()

            def reply(what):
                line = child.stdout.readline()
                assert line, f'{what}: the engine ended with {child.wait()}\n' \
                             + (work / 'engine.log').read_text()[-1500:]
                return json.loads(line)

            try:
                ask(cmd='open', path=str(work / 'photo.jpg'))
                assert reply('open').get('imgid')
                ask(cmd='ai_mask', kind='subject')
                first = reply('a selection without a tag')
                assert first.get('paths'), first
                print('ok  a selection without a tag outlives the idle time')
                # other pixels, so the model runs again
                ask(cmd='set', op='exposure', params={'exposure': 0.5}, enabled=True)
                reply('set')
                ask(cmd='ai_mask', kind='subject', tag=7)
                got = [reply('a selection with a tag') for _ in range(2)]
                done = [r for r in got if r.get('tag') == 7 and r.get('paths')]
                assert done, [str(r)[:200] for r in got]
                print('ok  a selection with a tag outlives it too')
                child.stdin.close()
                assert child.wait(60) == 0, child.returncode
                print('ALL OK')
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()


if __name__ == '__main__':
    main()
