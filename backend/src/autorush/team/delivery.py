"""Project-scoped report delivery, explicit retries and durable non-secret receipts."""

import asyncio
from contextlib import closing
from datetime import datetime, timezone
import logging
import sqlite3
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request

from autorush.events import EventBroker
from autorush.storage.sqlite import SqliteStore
from .adapters import CHANNELS, TRACKERS, Connectors, Target, deliver, summary

log = logging.getLogger(__name__)


class DeliveryBroker(EventBroker):
    """Fan out normal events and enqueue opted-in notifications after a report is saved."""

    def __init__(self, path, transport=None, report_base=None):
        """Initialize the outbox and flag interrupted deliveries for manual inspection."""
        super().__init__()
        self.path = path
        self.config = path.with_name('autorush.team-secrets.json')
        self.store = SqliteStore(path)
        self.transport = transport
        self.report_base = report_base
        self.tasks = set()
        with closing(sqlite3.connect(path)) as db, db:
            db.execute('''CREATE TABLE IF NOT EXISTS deliveries (
                run_id TEXT, target TEXT, actor TEXT, state TEXT, reference TEXT, updated_at TEXT,
                PRIMARY KEY(run_id,target))''')
            db.execute("UPDATE deliveries SET state='unknown' WHERE state='sending'")

    def read_config(self):
        """Load provisioned channels on demand without returning settings or validation inputs."""
        try:
            return Connectors.model_validate_json(self.config.read_bytes())
        except FileNotFoundError:
            return Connectors()
        except (ValueError, OSError):
            raise HTTPException(503, 'Check the project integration file') from None

    def reserve(self, run_id, target, actor, *, retry=False):
        """Allow one delivery per run and channel, with explicit retries for failures only."""
        with closing(sqlite3.connect(self.path)) as db, db:
            now = datetime.now(timezone.utc).isoformat()
            if retry:
                cursor = db.execute("""UPDATE deliveries SET state='sending',actor=?,updated_at=?
                    WHERE run_id=? AND target=? AND state IN ('failed','unknown')""",
                                    (actor, now, str(run_id), target))
            else:
                cursor = db.execute("INSERT OR IGNORE INTO deliveries VALUES (?,?,?,'sending','',?)",
                                    (str(run_id), target, actor, now))
            return cursor.rowcount == 1

    async def send(self, run, target, config):
        """Record delivery separately from the immutable test result."""
        reference, state = '', 'delivered'
        try:
            async with asyncio.timeout(30):
                reference = await deliver(target, config, run, self.transport, self.report_base)
        except Exception as exc:
            # Transport errors may include the webhook URL or credential-bearing headers.
            log.warning('Delivery to %s failed (%s)', target, type(exc).__name__)
            state = 'failed'
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('UPDATE deliveries SET state=?,reference=?,updated_at=? WHERE run_id=? AND target=?',
                       (state, reference, datetime.now(timezone.utc).isoformat(), str(run.id), target))

    def schedule(self, run, target, config):
        """Keep pending sends alive independently of the triggering HTTP request."""
        task = asyncio.create_task(self.send(run, target, config))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def publish(self, event):
        """Notify subscribers first and isolate all integration errors from execution."""
        await super().publish(event)
        if event.type != 'report.ready':
            return
        try:
            configs = self.read_config()
            run_id = UUID(str(event.payload['run_id']))
            for channel in CHANNELS:
                config = getattr(configs, channel)
                if config and config.automatic:
                    run = self.store.get_run(run_id)
                    if run and self.reserve(run_id, channel, 'system'):
                        self.schedule(run, channel, config)
        except Exception as exc:
            log.warning('Could not enqueue project notifications (%s)', type(exc).__name__)

    async def close(self):
        """Allow outstanding notification receipts to settle during orderly shutdown."""
        if self.tasks:
            await asyncio.gather(*list(self.tasks), return_exceptions=True)

    def router(self):
        """Expose safe channel status, preview and manually confirmed dispatch."""
        router = APIRouter(prefix='/api/v1/team')

        @router.get('/integrations')
        def integrations():
            """List configured destinations and automatic subscriptions without secrets."""
            configs = self.read_config()
            return [{'target': key, 'automatic': getattr(config, 'automatic', False)}
                    for key in (*TRACKERS, *CHANNELS) if (config := getattr(configs, key))]

        @router.get('/runs/{run_id}/delivery')
        def receipts(run_id: UUID):
            """Preview exactly what will be sent and list prior receipts."""
            run = self.store.get_run(run_id)
            if not run:
                raise HTTPException(404, 'Run not found')
            with closing(sqlite3.connect(self.path)) as db:
                db.row_factory = sqlite3.Row
                rows = db.execute('SELECT * FROM deliveries WHERE run_id=? ORDER BY target', (str(run_id),))
                return {'preview': '\n'.join(summary(run, self.report_base)), 'receipts': [dict(row) for row in rows]}

        @router.post('/runs/{run_id}/delivery/{target}', status_code=202)
        async def dispatch(run_id: UUID, target: Target, request: Request, retry: bool = False):
            """Validate and reserve a manual delivery before starting it on the event loop."""
            actor = request.state.actor
            actor.require('admin', 'reviewer')
            config = getattr(self.read_config(), target)
            if not config:
                raise HTTPException(409, 'Destination is not configured')
            run = self.store.get_run(run_id)
            if not run:
                raise HTTPException(404, 'Run not found')
            if target in TRACKERS and run.status.value == 'passed':
                raise HTTPException(409, 'Only unsuccessful runs can create defects')
            if not self.reserve(run_id, target, actor.username, retry=retry):
                raise HTTPException(409, 'Check the current receipt before retrying')
            self.schedule(run, target, config)
            return {'state': 'sending'}

        return router
