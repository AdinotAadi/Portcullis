#!/usr/bin/env python3
"""Run a SonarQube scan and judge the quality gate. Standard library only.

  aidlc_sonar_scan.py [--src DIR] [--project-key KEY] [--base GIT_REF] [--out DIR] [--dry-run]
  aidlc_sonar_scan.py --selftest

Mode 1 (configured): the env vars SONAR_HOST_URL and SONAR_TOKEN are both set. The script uses that server.
Mode 2 (disposable): neither is set. The script starts a SonarQube container with Docker. The container
listens on 127.0.0.1 only. The script sets a random admin password and creates a token for the scan.
It deletes the container when it ends, also after an error. The password and the token stay in memory.
If only one of the two env vars is set, the script stops. It never falls back without telling you.
The scanner runs in a container. It sees the source folder read-only.

Verdict PASS needs all of: quality gate OK, 0 open Blocker or Critical issues, 0 hotspots to review.
Without --base the scan covers the whole source tree. With --base REF it covers the files that differ from REF
and the untracked files. A fresh disposable server has no history, so "new code" is the scanned files.
Exit: 0 PASS, 1 FAIL, 2 usage error, 3 NOT RUN (the scan did not complete).
"""
import argparse
import base64
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SERVER_IMAGE = os.environ.get('AIDLC_SONAR_IMAGE', 'sonarqube:community')
SCANNER_IMAGE = os.environ.get('AIDLC_SONAR_SCANNER_IMAGE', 'sonarsource/sonar-scanner-cli:latest')
SERVER_WAIT = 420
ANALYSIS_WAIT = 900


class NotRun(Exception):
    """The scan could not complete. Exit 3."""


def sh(cmd, **kw):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, **kw)
    except FileNotFoundError as e:
        raise NotRun('command not found: %s' % cmd[0]) from e


def to_container_host(url):
    return re.sub(r'//(localhost|127\.0\.0\.1)(?=[:/]|$)', '//host.docker.internal', url)


def verdict(gate_status, blocker_critical, hotspots_to_review):
    reasons = []
    if gate_status != 'OK':
        reasons.append('quality gate is %s' % gate_status)
    if blocker_critical:
        reasons.append('%d open Blocker or Critical issue(s)' % blocker_critical)
    if hotspots_to_review:
        reasons.append('%d security hotspot(s) to review' % hotspots_to_review)
    return ('PASS' if not reasons else 'FAIL'), reasons


def auth_header(user, password):
    return 'Basic ' + base64.b64encode(('%s:%s' % (user, password)).encode()).decode()


def api(base, path, auth, method='GET', params=None, timeout=30):
    url = base.rstrip('/') + path
    data = None
    if params:
        enc = urllib.parse.urlencode(params)
        if method == 'GET':
            url += '?' + enc
        else:
            data = enc.encode()
    req = urllib.request.Request(url, data=data, method=method, headers={'Authorization': auth})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read().decode('utf-8', 'replace')
            return r.status, (json.loads(body) if body.strip().startswith(('{', '[')) else body)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')
    except (urllib.error.URLError, OSError) as e:
        return 0, str(e)


def wait_until(fn, timeout, what, step=5):
    end = time.time() + timeout
    while time.time() < end:
        got = fn()
        if got:
            return got
        time.sleep(step)
    raise NotRun('timeout while waiting for %s' % what)


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def changed_inclusions(src, ref):
    out = sh(['git', '-C', str(src), 'diff', '--name-only', '--diff-filter=ACMR', ref])
    new = sh(['git', '-C', str(src), 'ls-files', '--others', '--exclude-standard'])
    if out.returncode != 0:
        raise NotRun('git diff against %s failed' % ref)
    names = [n for n in (out.stdout + '\n' + new.stdout).splitlines() if n.strip()]
    names = sorted({n for n in names if (src / n).is_file()})
    return names


def start_disposable():
    if sh(['docker', 'info']).returncode != 0:
        raise NotRun('Docker is not available or not running')
    name = 'aidlc-sonar-' + secrets.token_hex(4)
    port = free_port()
    r = sh(['docker', 'run', '-d', '--rm', '--name', name, '-p', '127.0.0.1:%d:9000' % port,
            '-e', 'SONAR_ES_BOOTSTRAP_CHECKS_DISABLE=true', SERVER_IMAGE])
    if r.returncode != 0:
        raise NotRun('could not start %s: %s' % (SERVER_IMAGE, r.stderr.strip()[:200]))
    base = 'http://127.0.0.1:%d' % port

    def up():
        code, body = api(base, '/api/system/status', auth_header('x', 'x'), timeout=5)
        return isinstance(body, dict) and body.get('status') == 'UP'
    return name, base, up


def provision(base):
    admin_pw = 'Aa1!' + secrets.token_urlsafe(24)
    code, body = api(base, '/api/users/change_password', auth_header('admin', 'admin'), 'POST',
                     {'login': 'admin', 'previousPassword': 'admin', 'password': admin_pw})
    if code not in (200, 204):
        raise NotRun('could not set the admin password (HTTP %s)' % code)
    auth = auth_header('admin', admin_pw)
    code, body = api(base, '/api/user_tokens/generate', auth, 'POST', {'name': 'aidlc-' + secrets.token_hex(3)})
    if code != 200 or not isinstance(body, dict) or 'token' not in body:
        raise NotRun('could not create a scan token (HTTP %s)' % code)
    return auth, body['token']


def run_scanner(src, base, token, key, inclusions):
    cmd = ['docker', 'run', '--rm', '--add-host', 'host.docker.internal:host-gateway',
           '--mount', 'type=bind,source=%s,target=/usr/src,readonly' % src,
           '-e', 'SONAR_HOST_URL=' + to_container_host(base), '-e', 'SONAR_TOKEN', SCANNER_IMAGE,
           '-Dsonar.projectKey=' + key, '-Dsonar.sources=.', '-Dsonar.working.directory=/tmp/.scannerwork',
           '-Dsonar.scm.disabled=true']
    if inclusions:
        cmd.append('-Dsonar.inclusions=' + ','.join(inclusions))
    r = sh(cmd, env=dict(os.environ, SONAR_TOKEN=token))
    if r.returncode != 0:
        tail = '\n'.join((r.stdout + r.stderr).splitlines()[-8:])
        raise NotRun('the scanner failed (exit %d). Last lines:\n%s' % (r.returncode, tail.replace(token, '[REDACTED]')))


def wait_analysis(base, auth, key):
    def done():
        code, body = api(base, '/api/ce/component', auth, params={'component': key})
        if code != 200 or not isinstance(body, dict):
            return None
        if body.get('queue'):
            return None
        cur = body.get('current') or {}
        if cur.get('status') == 'SUCCESS':
            return True
        if cur.get('status') in ('FAILED', 'CANCELED'):
            raise NotRun('the analysis task ended with status %s' % cur.get('status'))
        return None
    wait_until(done, ANALYSIS_WAIT, 'the analysis task')


def fetch(base, auth, key):
    code, gate = api(base, '/api/qualitygates/project_status', auth, params={'projectKey': key})
    if code != 200 or not isinstance(gate, dict):
        raise NotRun('could not read the quality gate (HTTP %s)' % code)
    ps = gate['projectStatus']
    issues, page = [], 1
    while True:
        code, body = api(base, '/api/issues/search', auth, params={
            'componentKeys': key, 'severities': 'BLOCKER,CRITICAL', 'resolved': 'false', 'ps': 500, 'p': page})
        if code != 200 or not isinstance(body, dict):
            raise NotRun('could not read issues (HTTP %s)' % code)
        issues += body.get('issues', [])
        if page * 500 >= body.get('paging', {}).get('total', 0):
            break
        page += 1
    code, facets = api(base, '/api/issues/search', auth, params={
        'componentKeys': key, 'resolved': 'false', 'ps': 1, 'facets': 'severities'})
    counts = {}
    if code == 200 and isinstance(facets, dict):
        for f in facets.get('facets', []):
            if f.get('property') == 'severities':
                counts = {v['val']: v['count'] for v in f.get('values', [])}
    code, hs = api(base, '/api/hotspots/search', auth, params={'projectKey': key, 'status': 'TO_REVIEW', 'ps': 500})
    if code != 200 or not isinstance(hs, dict):
        raise NotRun('could not read security hotspots (HTTP %s)' % code)
    return ps, issues, counts, hs.get('hotspots', [])


def short(text, n=160):
    text = ' '.join(str(text).split())
    return text if len(text) <= n else text[:n - 1] + '…'


def render(mode, key, scope, sha, ps, issues, counts, hotspots, result, reasons):
    L = ['# SonarQube Gate Report', '', '- Verdict: **%s**' % result,
         '- Mode: %s' % mode, '- Project key: %s' % key, '- Scope: %s' % scope, '- Commit: %s' % sha,
         '- Quality gate: %s' % ps.get('status')]
    L += ['- Reasons: %s' % '; '.join(reasons) if reasons else '- Reasons: none', '', '## Quality gate conditions', '',
          '| Metric | Status | Actual | Threshold |', '|---|---|---|---|']
    for c in ps.get('conditions', []):
        L.append('| %s | %s | %s | %s |' % (c.get('metricKey'), c.get('status'), c.get('actualValue', ''), c.get('errorThreshold', '')))
    L += ['', '## Open issues by severity', '']
    L += ['- %s: %d' % (k, v) for k, v in sorted(counts.items())] or ['- none']
    L += ['', '## Blocker and Critical issues', '']
    if issues:
        L += ['| Severity | File:line | Rule | Message |', '|---|---|---|---|']
        for i in issues:
            f = i.get('component', '').split(':', 1)[-1]
            L.append('| %s | %s:%s | %s | %s |' % (i.get('severity'), f, i.get('line', ''), i.get('rule'), short(i.get('message', '')).replace('|', '/')))
    else:
        L.append('none')
    L += ['', '## Security hotspots to review', '']
    if hotspots:
        L += ['| Probability | File:line | Rule | Message |', '|---|---|---|---|']
        for h in hotspots:
            f = h.get('component', '').split(':', 1)[-1]
            L.append('| %s | %s:%s | %s | %s |' % (h.get('vulnerabilityProbability'), f, h.get('line', ''), h.get('ruleKey'), short(h.get('message', '')).replace('|', '/')))
    else:
        L.append('none')
    return '\n'.join(L) + '\n'


def git_sha(src):
    r = sh(['git', '-C', str(src), 'rev-parse', 'HEAD'])
    sha = r.stdout.strip() if r.returncode == 0 else 'not a git repository'
    d = sh(['git', '-C', str(src), 'status', '--porcelain'])
    return sha + (' (working tree has uncommitted changes)' if d.stdout.strip() else '')


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--src', default='.')
    ap.add_argument('--project-key', default=None)
    ap.add_argument('--base', default=None, help='scan only files that differ from this git ref')
    ap.add_argument('--out', default=None)
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--selftest', action='store_true')
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    src = Path(a.src).resolve()
    if not src.is_dir():
        print('usage error: %s is not a folder' % src, file=sys.stderr)
        return 2
    key = a.project_key or ('aidlc-' + re.sub(r'[^A-Za-z0-9_.:-]', '-', src.name))
    host, token = os.environ.get('SONAR_HOST_URL'), os.environ.get('SONAR_TOKEN')
    if bool(host) != bool(token):
        print('NOT RUN: set both SONAR_HOST_URL and SONAR_TOKEN, or neither. Only one is set.', file=sys.stderr)
        return 3
    mode = 'configured server' if host else 'disposable container (%s)' % SERVER_IMAGE
    out = Path(a.out) if a.out else Path('aidlc-docs/operations/sonar') / key
    try:
        inclusions = changed_inclusions(src, a.base) if a.base else []
        if a.base and not inclusions:
            print('NOT RUN: no changed files against %s.' % a.base, file=sys.stderr)
            return 3
        scope = ('%d changed file(s) against %s' % (len(inclusions), a.base)) if a.base else 'whole source tree'
        if a.dry_run:
            print('Plan: mode=%s; project key=%s; scope=%s; scanner image=%s; report folder=%s' % (mode, key, scope, SCANNER_IMAGE, out))
            return 0
        container = None
        try:
            if host:
                base, auth, scan_token = host, auth_header(token, ''), token
                if api(base, '/api/system/status', auth, timeout=10)[0] != 200:
                    raise NotRun('the configured server does not answer: %s' % host)
            else:
                container, base, up = start_disposable()
                print('Waiting for the SonarQube container (this can take a few minutes)...', flush=True)
                wait_until(up, SERVER_WAIT, 'the SonarQube server', step=5)
                auth, scan_token = provision(base)
            print('Running the scanner...', flush=True)
            run_scanner(src, base, scan_token, key, inclusions)
            wait_analysis(base, auth, key)
            ps, issues, counts, hotspots = fetch(base, auth, key)
        finally:
            if container:
                sh(['docker', 'rm', '-f', container])
        bc = len(issues)
        result, reasons = verdict(ps.get('status'), bc, len(hotspots))
        out.mkdir(parents=True, exist_ok=True)
        report = render(mode, key, scope, git_sha(src), ps, issues, counts, hotspots, result, reasons)
        (out / 'report.md').write_text(report, encoding='utf-8')
        (out / 'result.json').write_text(json.dumps({'verdict': result, 'reasons': reasons, 'gate': ps.get('status'),
                                                      'blocker_critical': bc, 'hotspots_to_review': len(hotspots)}, indent=2), encoding='utf-8')
        print('%s. Report: %s' % (result, out / 'report.md'))
        return 0 if result == 'PASS' else 1
    except NotRun as e:
        print('NOT RUN: %s' % e, file=sys.stderr)
        return 3


def selftest():
    bad = []

    def check(name, cond):
        if not cond:
            bad.append(name)
    check('pass', verdict('OK', 0, 0) == ('PASS', []))
    check('gate fail', verdict('ERROR', 0, 0)[0] == 'FAIL')
    check('blocker fail', verdict('OK', 2, 0)[0] == 'FAIL')
    check('hotspot fail', verdict('OK', 0, 1)[0] == 'FAIL')
    check('host map', to_container_host('http://localhost:9000') == 'http://host.docker.internal:9000')
    check('host map 127', to_container_host('http://127.0.0.1:1234/x') == 'http://host.docker.internal:1234/x')
    check('host keep', to_container_host('https://sonar.example.com') == 'https://sonar.example.com')
    check('auth', auth_header('u', '') == 'Basic ' + base64.b64encode(b'u:').decode())
    rep = render('m', 'k', 's', 'sha', {'status': 'ERROR', 'conditions': [{'metricKey': 'x', 'status': 'ERROR', 'actualValue': '1', 'errorThreshold': '0'}]},
                 [{'severity': 'BLOCKER', 'component': 'k:a/b.py', 'line': 3, 'rule': 'r', 'message': 'a|b'}], {'BLOCKER': 1}, [], 'FAIL', ['x'])
    check('report row', '| BLOCKER | a/b.py:3 | r | a/b |' in rep)
    check('report verdict', '**FAIL**' in rep)
    print('SELFTEST: %s' % ('PASS' if not bad else 'FAIL ' + ', '.join(bad)))
    return 0 if not bad else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
