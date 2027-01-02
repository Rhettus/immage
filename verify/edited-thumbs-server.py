#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""Edited photos' thumbnails through a real Immage Accelerator: starts the given
server on 127.0.0.1 over a temporary folder, and runs the client's ignored test
against it (edited_thumbs.rs, a_real_server_takes_serves_and_drops_them).

    python3 verify/edited-thumbs-server.py ../immage-accelerator/build/service/morfphoto
"""
import json, os, socket, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main():
    server = Path(sys.argv[1]).resolve()
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix='edited-thumbs-') as temp:
        temp = Path(temp).resolve()
        photos = temp / 'photos'
        for d in ('photos', 'state', 'thumbs'): (temp / d).mkdir()
        # the image's own configuration, with this folder for its photos
        config = json.loads((server.parents[2] / 'docker/morfphoto.json').read_text().replace('/photos', str(photos))
                            .replace('/data', str(temp / 'state')))
        (temp / 'config.json').write_text(json.dumps(config))
        env = os.environ | {'MORFPHOTO_API_KEY': 'test-key', 'STATE_DIRECTORY': str(temp / 'state'),
                            'MORFPHOTO_THUMBNAIL_CACHE_DIR': str(temp / 'thumbs'), 'QT_QPA_PLATFORM': 'offscreen',
                            'XDG_CONFIG_HOME': str(temp / 'state'), 'XDG_DATA_HOME': str(temp / 'state')}
        log = open(temp / 'server.log', 'w+')
        child = subprocess.Popen([server, '--config', temp / 'config.json', '--loopback-http-port', str(port)],
                                 env=env, stdout=log, stderr=log)
        try:
            url = f'http://127.0.0.1:{port}'
            status = urllib.request.Request(url + '/api/v1/index/status', headers={'Authorization': 'Bearer test-key'})
            for _ in range(60):
                try: print('server:', json.load(urllib.request.urlopen(status, timeout=2)).get('thumbnails')); break
                except OSError: time.sleep(0.5)
            else: raise SystemExit('the server did not start:\n' + (temp / 'server.log').read_text()[-3000:])
            test = subprocess.run(['cargo', 'test', '--locked', '--bin', 'immage', '--', '--ignored', '--nocapture', 'a_real_server_takes'],
                                  cwd=ROOT / 'app/src-tauri', env=os.environ | {
                                      'IMMAGE_TEST_ACCELERATOR_URL': url, 'IMMAGE_TEST_ACCELERATOR_FOLDER': str(photos)})
            if test.returncode: print((temp / 'server.log').read_text()[-3000:])
            return test.returncode
        finally:
            child.terminate(); child.wait(20)


if __name__ == '__main__':
    sys.exit(main())
