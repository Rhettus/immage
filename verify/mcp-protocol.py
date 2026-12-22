#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""`immage mcp` against a real engine, with no display.

    python3 -I verify/mcp-protocol.py PHOTO [--immage BIN] [--engine BIN] [--work DIR]

PHOTO is a RAW; it is copied into a folder under --work (default: the system
temp folder) and the original is never touched. The app's data folder is the
build's own (build/app-runtime for a debug build). Checks the handshake, the
five tools, both framings, that stdout carries nothing but protocol, that the
end of the input stops the server and removes its private copy, and that no
file appears beside the photo.
"""
import argparse
import base64
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ROOT / 'build/app-runtime'


def snapshot(folder):
    return {str(p.relative_to(folder)): (hashlib.sha1(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
            for p in sorted(folder.rglob('*')) if p.is_file()}


def jpeg_size(data):
    assert data[:2] == b'\xff\xd8', 'not a JPEG'
    i = 2
    while i < len(data):
        assert data[i] == 0xff, 'bad marker'
        marker, length = data[i + 1], struct.unpack('>H', data[i + 2:i + 4])[0]
        if marker in (0xc0, 0xc1, 0xc2):
            h, w = struct.unpack('>HH', data[i + 5:i + 9])
            return w, h
        i += 2 + length
    raise AssertionError('no frame header')


class Server:
    def __init__(self, cmd, env, cwd):
        self.p = subprocess.Popen(cmd, env=env, cwd=cwd, stdin=-1, stdout=-1, stderr=-1)
        self.n = 0
        self.err = []
        threading.Thread(target=lambda: self.err.append(self.p.stderr.read()), daemon=True).start()
        # a hung server must fail the run, not hold it
        self.timer = threading.Timer(600, self.p.kill)
        self.timer.start()

    def send(self, msg, framed=False):
        body = json.dumps(msg).encode()
        self.p.stdin.write(b'Content-Length: %d\r\n\r\n' % len(body) + body if framed else body + b'\n')
        self.p.stdin.flush()

    def read(self):
        line = self.p.stdout.readline()
        assert line, b''.join(self.err)
        if line.lower().startswith(b'content-length:'):
            n = int(line.split(b':')[1])
            assert self.p.stdout.readline().strip() == b''
            return json.loads(self.p.stdout.read(n)), True
        return json.loads(line), False

    def rpc(self, method, params=None, framed=False):
        self.n += 1
        self.send({'jsonrpc': '2.0', 'id': self.n, 'method': method, **({'params': params} if params is not None else {})}, framed)
        reply, was_framed = self.read()
        assert reply['id'] == self.n and was_framed == framed, reply
        return reply

    def tool(self, name, **args):
        reply = self.rpc('tools/call', {'name': name, 'arguments': args})
        assert 'result' in reply, reply
        return reply['result']

    def end(self):
        self.p.stdin.close()
        code = self.p.wait(timeout=60)
        self.timer.cancel()
        rest = self.p.stdout.read()
        assert rest == b'', rest
        return code


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('photo', type=Path)
    ap.add_argument('--immage', type=Path, default=ROOT / 'app/src-tauri/target/debug/immage')
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--work', type=Path, default=None)
    args = ap.parse_args()

    work = Path(tempfile.mkdtemp(prefix='immage-mcp-', dir=args.work))
    env = {k: v for k, v in os.environ.items() if k not in ('DISPLAY', 'WAYLAND_DISPLAY')}
    env['DT_ENGINE_BIN'] = str(args.engine)
    runs = RUNTIME / 'command-line'

    def left():
        return sorted(p.name for p in runs.iterdir() if p.name.startswith('run-') and not p.name.endswith(('.engine.log', '.lock'))) if runs.exists() else []

    servers = []
    try:
        photos = work / 'my phötos'
        photos.mkdir()
        raw = photos / f'one{args.photo.suffix}'
        shutil.copy(args.photo, raw)
        # a photo's defaults are written when it is first opened, so the
        # comparison needs one never opened
        bare_raw = photos / f'two{args.photo.suffix}'
        shutil.copy(args.photo, bare_raw)
        before = snapshot(photos)
        existing = set(left())

        s = servers.append(Server([args.immage, 'mcp'], env, work)) or servers[-1]
        init = s.rpc('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'test', 'version': '0'}})
        info = init['result']
        assert info['protocolVersion'] == '2025-06-18' and info['serverInfo']['name'] == 'immage', info
        assert info['capabilities'] == {'tools': {'listChanged': False}}, info
        s.send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        s.send({'jsonrpc': '2.0', 'method': 'notifications/cancelled', 'params': {'requestId': 99}})
        print('ok  initialize')

        # the framing of the request is the reply's; a notification gets none
        assert s.rpc('ping', framed=True)['result'] == {}
        assert s.rpc('ping')['result'] == {}
        print('ok  both framings')

        tools = s.rpc('tools/list')['result']['tools']
        names = [t['name'] for t in tools]
        assert names == ['open_photo', 'photo_info', 'close_photo', 'render', 'image_stats'], names
        assert all(t['description'] and t['inputSchema']['type'] == 'object' for t in tools)
        print('ok  tools/list')

        assert s.rpc('nope')['error']['code'] == -32601
        assert s.rpc('tools/call', {'name': 'nope', 'arguments': {}})['error']['code'] == -32602
        r = s.tool('render')
        assert r['isError'] and 'open_photo' in r['content'][0]['text'], r
        r = s.tool('open_photo', path=str(photos / 'missing.orf'))
        assert r['isError'], r
        r = s.tool('photo_info')
        assert not r['isError'] and json.loads(r['content'][0]['text']) == {'open': False}, r
        print('ok  errors')

        r = s.tool('open_photo', path=str(raw))
        assert not r['isError'], r
        opened = json.loads(r['content'][0]['text'])
        assert opened['open'] and opened['raw'] and opened['width'] > 0 and opened['height'] > 0, opened
        info = json.loads(s.tool('photo_info')['content'][0]['text'])
        assert info == opened, (info, opened)
        print('ok  open_photo, photo_info:', opened['camera'], f"{opened['width']}x{opened['height']}")

        r = s.tool('render', size=640)
        assert not r['isError'], r
        image = r['content'][0]
        assert image['type'] == 'image' and image['mimeType'] == 'image/jpeg', image['type']
        w, h = jpeg_size(base64.b64decode(image['data']))
        assert max(w, h) == 640 and r['content'][1]['text'] == f'{w}x{h}', (w, h, r['content'][1])
        assert s.tool('render', size=5000)['isError'] and s.tool('render', size=8)['isError']
        print(f'ok  render {w}x{h}')

        stats = json.loads(s.tool('image_stats', size=256)['content'][0]['text'])
        with_defaults = stats
        assert max(stats['width'], stats['height']) == 256, stats
        for c in ('red', 'green', 'blue', 'luminance'):
            v = stats[c]
            assert 0 <= v['min'] <= v['p1'] <= v['p50'] <= v['p99'] <= v['max'] <= 255 and v['min'] <= v['mean'] <= v['max'], (c, v)
        assert 20 < stats['luminance']['mean'] < 235, stats['luminance']
        print('ok  image_stats, luminance mean', stats['luminance']['mean'])

        # the new-photo defaults change the picture of a never-edited photo
        s.tool('open_photo', path=str(bare_raw), defaults=False)
        bare = json.loads(s.tool('image_stats', size=256)['content'][0]['text'])
        assert bare['luminance'] != with_defaults['luminance'], 'the new-photo defaults changed nothing'
        print('ok  defaults')

        assert s.tool('close_photo')['content'][0]['text'] == 'closed'
        assert json.loads(s.tool('photo_info')['content'][0]['text']) == {'open': False}
        assert s.tool('render')['isError']
        print('ok  close_photo')

        mine = [n for n in left() if n not in existing]
        assert len(mine) == 1, mine
        assert s.end() == 0, b''.join(s.err)
        assert not [n for n in left() if n not in existing], 'the private copy was left'
        assert snapshot(photos) == before, 'files appeared or changed beside the photo'
        print('ok  end of input: exit 0, private copy removed, nothing beside the photo')

        # shutdown ends it too
        s = servers.append(Server([args.immage, 'mcp'], env, work)) or servers[-1]
        s.rpc('initialize', {})
        assert s.rpc('shutdown')['result'] == {}
        assert s.p.wait(timeout=60) == 0
        s.timer.cancel()
        assert not [n for n in left() if n not in existing]
        print('ok  shutdown')

        # an option that does not exist is a usage error, with nothing on stdout
        r = subprocess.run([args.immage, 'mcp', '--bogus'], env=env, cwd=work, stdin=-3, stdout=-1, stderr=-1, text=True)
        assert r.returncode == 2 and r.stdout == '', (r.returncode, r.stdout)
        print('ok  usage error')
    finally:
        for server in servers:
            server.timer.cancel()
            server.p.kill()
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    main()
