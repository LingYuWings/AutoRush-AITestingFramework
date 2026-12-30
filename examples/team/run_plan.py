"""Trigger one token-bound AutoRush plan and return its test result to the CI job."""

import os
import sys
import time
from urllib.parse import urlsplit
from uuid import UUID

import httpx


def pipeline(env):
    """Build a stable provider-specific retry key from trusted runner metadata."""
    if env.get('GITHUB_ACTIONS') == 'true':
        return 'github-actions', f"{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}"
    if env.get('GITLAB_CI') == 'true':
        return 'gitlab-ci', env['CI_JOB_ID']
    if env.get('JENKINS_URL'):
        return 'jenkins', env['BUILD_TAG']
    raise ValueError('Unknown CI environment')


def run(env, *, transport=None, interval=2, timeout=3600):
    """Use the same build ID after transport errors and never print response bodies."""
    provider, build = pipeline(env)
    base = env['AUTORUSH_URL'].rstrip('/')
    url = urlsplit(base)
    if not url.hostname or url.username is not None or url.path or url.query or url.fragment:
        raise ValueError('Set AUTORUSH_URL to the team server origin')
    if url.scheme != 'https' and not (url.scheme == 'http' and url.hostname in ('127.0.0.1', 'localhost', '::1')):
        raise ValueError('Remote runners require HTTPS')
    path = f'{base}/api/v1/ci/{provider}/runs'
    headers = {'Authorization': 'Bearer ' + env['AUTORUSH_CI_TOKEN']}
    deadline = time.monotonic() + timeout
    job = None
    with httpx.Client(headers=headers, transport=transport, timeout=15, follow_redirects=False, trust_env=False) as client:
        while time.monotonic() < deadline:
            try:
                response = client.get(f'{path}/{job}') if job else client.post(path, json={'build_id': build})
                response.raise_for_status()
                result = response.json()
                job = UUID(result['id'])
                if result['state'] != 'running':
                    print('AutoRush', provider, job, result['state'], result.get('run_id') or '')
                    return 0 if result['state'] == 'passed' else 1
            except httpx.TransportError:
                print('AutoRush temporarily unreachable. Retrying.', file=sys.stderr)
            time.sleep(interval)
    raise TimeoutError('Polling deadline reached. Check the job in the team console.')


if __name__ == '__main__':
    try:
        sys.exit(run(os.environ))
    except (KeyError, ValueError, httpx.HTTPError, TimeoutError) as exc:
        print(f'AutoRush pipeline error ({type(exc).__name__}). Check runner configuration and access.', file=sys.stderr)
        sys.exit(2)
