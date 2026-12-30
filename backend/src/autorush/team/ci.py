"""Plan-scoped pipeline credentials and idempotent jobs for trusted CI runners."""

import asyncio
from datetime import datetime, timezone
import secrets
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from .directory import Directory, digest

Provider = Literal['jenkins', 'github-actions', 'gitlab-ci']


class Binding(BaseModel):
    """Authorize one provider to run one immutable ready plan."""

    provider: Provider
    plan_id: UUID


class Trigger(BaseModel):
    """Deduplicate retries of one pipeline build without accepting execution overrides."""

    model_config = {'extra': 'forbid'}
    build_id: str = Field(pattern=r'^[A-Za-z0-9_./:-]{1,160}$')


class Pipelines:
    """Own CI bindings and jobs separately from interactive operator sessions."""

    def __init__(self, directory: Directory, project_app):
        """Initialize durable run references and retire jobs interrupted by a restart."""
        self.directory = directory
        self.project_app = project_app
        self.tasks = set()
        with directory.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS ci_tokens (
                    id TEXT PRIMARY KEY, digest BLOB UNIQUE, project TEXT, plan_id TEXT, provider TEXT,
                    created_by TEXT, created_at TEXT);
                CREATE TABLE IF NOT EXISTS ci_jobs (
                    id TEXT PRIMARY KEY, token_id TEXT, build_id TEXT, state TEXT, run_id TEXT, created_at TEXT,
                    UNIQUE(token_id,build_id));
                UPDATE ci_jobs SET state='interrupted' WHERE state='running';
            """)

    def project_router(self, store):
        """Give project administrators access to token issuance, history and revocation."""
        router = APIRouter(prefix='/api/v1/team/ci-tokens')

        @router.post('', status_code=201)
        def issue(payload: Binding, request: Request):
            """Return the raw secret only once and store its digest."""
            actor = request.state.actor
            actor.require('admin')
            plan = store.get_plan(payload.plan_id)
            if not plan or plan.status.value != 'ready':
                raise HTTPException(409, 'Select a ready plan')
            secret = 'ar_ci_' + secrets.token_urlsafe(32)
            token_id = str(uuid4())
            with self.directory.connect(write=True) as db:
                db.execute('INSERT INTO ci_tokens VALUES (?,?,?,?,?,?,?)',
                           (token_id, digest(secret), actor.project, str(plan.id), payload.provider,
                            actor.username, datetime.now(timezone.utc).isoformat()))
            return {'id': token_id, 'token': secret}

        @router.get('')
        def bindings(request: Request):
            """List scoped tokens and recent build results, never secret values."""
            actor = request.state.actor
            actor.require('admin')
            with self.directory.connect() as db:
                tokens = db.execute('''SELECT id,plan_id,provider,created_by,created_at FROM ci_tokens
                    WHERE project=? AND digest IS NOT NULL ORDER BY created_at DESC''', (actor.project,))
                jobs = db.execute('''SELECT j.*,t.provider,t.plan_id FROM ci_jobs j JOIN ci_tokens t ON j.token_id=t.id
                    WHERE t.project=? ORDER BY j.created_at DESC LIMIT 30''', (actor.project,))
                return {'tokens': [dict(row) for row in tokens], 'jobs': [dict(row) for row in jobs]}

        @router.delete('/{token_id}', status_code=204)
        def revoke(token_id: UUID, request: Request):
            """Invalidate future triggers and polling while keeping historical attribution."""
            actor = request.state.actor
            actor.require('admin')
            with self.directory.connect(write=True) as db:
                db.execute('UPDATE ci_tokens SET digest=NULL WHERE project=? AND id=?', (actor.project, str(token_id)))

        return router

    @staticmethod
    def authorize(db, request, provider):
        """Accept only a live CI token for the provider in the request URL."""
        value = request.headers.get('authorization', '')
        if value.startswith('Bearer ar_ci_'):
            row = db.execute('SELECT * FROM ci_tokens WHERE digest=? AND provider=?',
                             (digest(value[7:]), provider)).fetchone()
            if row:
                return row
        raise HTTPException(401, 'Invalid pipeline credential')

    def public_router(self):
        """Expose trigger and polling endpoints without granting normal console access."""
        router = APIRouter(prefix='/api/v1/ci')

        @router.post('/{provider}/runs', status_code=202)
        async def start(provider: Provider, payload: Trigger, request: Request):
            """Reserve the build ID before scheduling any side effects."""
            with self.directory.connect(write=True) as db:
                binding = self.authorize(db, request, provider)
                job_id = str(uuid4())
                inserted = db.execute("INSERT OR IGNORE INTO ci_jobs VALUES (?,?,?,'running',NULL,?)",
                                      (job_id, binding['id'], payload.build_id, datetime.now(timezone.utc).isoformat()))
                if not inserted.rowcount:
                    return dict(db.execute('SELECT id,state,run_id FROM ci_jobs WHERE token_id=? AND build_id=?',
                                           (binding['id'], payload.build_id)).fetchone())
            task = asyncio.create_task(self.execute(job_id, binding['project'], UUID(binding['plan_id'])))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
            return {'id': job_id, 'state': 'running', 'run_id': None}

        @router.get('/{provider}/runs/{job_id}')
        def status(provider: Provider, job_id: UUID, request: Request):
            """Return only the job outcome and reference to the issuing pipeline."""
            with self.directory.connect() as db:
                binding = self.authorize(db, request, provider)
                row = db.execute('SELECT id,state,run_id FROM ci_jobs WHERE id=? AND token_id=?',
                                 (str(job_id), binding['id'])).fetchone()
                if not row:
                    raise HTTPException(404, 'Job not found')
                return dict(row)

        return router

    async def execute(self, job_id, project, plan_id):
        """Run an approved structured or agent plan with the project's own execution services."""
        state, run_id = 'error', None
        try:
            app = await self.project_app(project)
            store = app.state.team_store
            plan = store.get_plan(plan_id)
            if not plan or plan.status.value != 'ready':
                raise ValueError('Plan not ready')
            cases = [store.get_case(case_id) for case_id in plan.case_ids]
            if any(not case or case.status.value != 'approved' or case.archived_at for case in cases):
                raise ValueError('Case unavailable')
            if any(step.driver not in ('web', 'api') for case in cases for step in case.steps + case.postconditions):
                raise ValueError('Unsupported team driver')
            if any(case.execution_mode == 'agent' for case in cases):
                manager = app.state.agent_runs
                execution = await manager.start(plan.id, idempotency_key=uuid4())
                task = manager.tasks.get(execution.id)
                if task:
                    await asyncio.shield(task)
                run = store.get_run(execution.id)
            else:
                run = await app.state.execute_structured(plan, cases)
            if run:
                state, run_id = run.status.value, str(run.id)
        except asyncio.CancelledError:
            state = 'interrupted'
            raise
        except (HTTPException, ValueError):
            state = 'blocked'
        except Exception:
            # Pipeline clients must never receive driver internals or request payloads.
            state = 'error'
        finally:
            with self.directory.connect(write=True) as db:
                db.execute('UPDATE ci_jobs SET state=?,run_id=? WHERE id=?', (state, run_id, job_id))

    async def close(self):
        """Stop scheduling work before project execution managers shut down."""
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*list(self.tasks), return_exceptions=True)
