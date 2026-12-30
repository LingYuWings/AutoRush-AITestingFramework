"""Send only generated run summaries through administrator-provisioned channels."""

import asyncio
from collections import Counter
from email.message import EmailMessage
import re
import smtplib
import ssl
from typing import Literal
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from autorush.domain.models import RunRecord

Target = Literal['jira', 'github', 'zentao', 'feishu', 'dingtalk', 'wecom', 'email']
TRACKERS = ('jira', 'github', 'zentao')
CHANNELS = ('feishu', 'dingtalk', 'wecom', 'email')


class Connector(BaseModel):
    """Reject unrecognized options in server-side configuration."""

    model_config = ConfigDict(extra='forbid')


class GitHub(Connector):
    """Identify a GitHub repository and its write token."""

    repository: str = Field(pattern=r'^[\w.-]+/[\w.-]+$')
    token: SecretStr


class Jira(Connector):
    """Provide Jira Cloud project and basic authentication details."""

    base_url: str
    project: str
    issue_type: str = 'Bug'
    email: str
    token: SecretStr


class Zentao(Connector):
    """Target a ZenTao API v2 product and affected build."""

    base_url: str
    product_id: int = Field(gt=0)
    build: str = 'trunk'
    token: SecretStr


class Bot(Connector):
    """Use a preconfigured bot URL with optional report completion subscription."""

    webhook: SecretStr
    automatic: bool = False


class Mail(Connector):
    """Address one SMTP-over-TLS notification destination."""

    host: str
    port: int = Field(default=465, ge=1, le=65535)
    username: str
    password: SecretStr
    sender: str
    recipient: str
    automatic: bool = False


class Connectors(Connector):
    """Keep every destination disabled unless provisioned for this project."""

    github: GitHub | None = None
    jira: Jira | None = None
    zentao: Zentao | None = None
    feishu: Bot | None = None
    dingtalk: Bot | None = None
    wecom: Bot | None = None
    email: Mail | None = None


def summary(run: RunRecord, report_base: str | None = None) -> tuple[str, str]:
    """Exclude user-authored text, private paths, credentials and evidence from outbound data."""
    counts = Counter(case.status.value for case in run.cases)
    title = f'AutoRush · {run.status.value} · {str(run.id)[:8]}'
    totals = ' · '.join(f'{key} {count}' for key, count in sorted(counts.items()))
    body = f'Plan {run.plan_id}\nRun {run.id}\n{totals}'
    if report_base:
        body += f'\n{report_base}{run.id}'
    return title, body


def send_mail(config: Mail, title: str, body: str):
    """Deliver a text summary with certificate verification in a worker thread."""
    message = EmailMessage()
    message['Subject'], message['From'], message['To'] = title, config.sender, config.recipient
    message.set_content(body)
    with smtplib.SMTP_SSL(config.host, config.port, timeout=10, context=ssl.create_default_context()) as smtp:
        smtp.login(config.username, config.password.get_secret_value())
        if smtp.send_message(message):
            raise ValueError('Recipient refused')


async def deliver(target: Target, config, run: RunRecord, transport=None, report_base=None) -> str:
    """Post to one configured service and return a validated external reference."""
    title, body = summary(run, report_base)
    headers, auth = {}, None
    if target == 'email':
        await asyncio.to_thread(send_mail, config, title, body)
        return ''
    if target == 'github':
        url = f'https://api.github.com/repos/{config.repository}/issues'
        headers = {'Authorization': f'Bearer {config.token.get_secret_value()}', 'Accept': 'application/vnd.github+json'}
        payload = {'title': title, 'body': body}
    elif target == 'jira':
        url = config.base_url.rstrip('/') + '/rest/api/3/issue'
        auth = httpx.BasicAuth(config.email, config.token.get_secret_value())
        paragraphs = [{'type': 'paragraph', 'content': [{'type': 'text', 'text': line}]}
                      for line in body.splitlines()]
        payload = {'fields': {'project': {'key': config.project}, 'issuetype': {'name': config.issue_type},
                              'summary': title, 'description': {'type': 'doc', 'version': 1, 'content': paragraphs}}}
    elif target == 'zentao':
        url = config.base_url.rstrip('/') + '/api.php/v2/bugs'
        headers = {'Token': config.token.get_secret_value()}
        payload = {'productID': config.product_id, 'openedBuild': [config.build], 'title': title, 'steps': body}
    else:
        url = config.webhook.get_secret_value()
        text = f'{title}\n{body}'
        payload = ({'msg_type': 'text', 'content': {'text': text}} if target == 'feishu'
                   else {'msgtype': 'text', 'text': {'content': text}})
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None or parsed.fragment:
        raise ValueError('HTTPS required')
    async with httpx.AsyncClient(transport=transport, timeout=10, trust_env=False, follow_redirects=False) as client:
        response = await client.post(url, headers=headers, json=payload, auth=auth)
        response.raise_for_status()
        result = response.json()
    if target == 'jira':
        key = result.get('key', '')
        if re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,60}-[0-9]+', key):
            return key
    elif target in ('github', 'zentao'):
        number = result.get('number' if target == 'github' else 'id')
        if type(number) is int and number > 0 and (target == 'github' or result.get('status') == 'success'):
            return str(number)
    else:
        code = result.get('code', result.get('StatusCode')) if target == 'feishu' else result.get('errcode')
        if type(code) is int and code == 0:
            return ''
    raise ValueError('Invalid provider receipt')
