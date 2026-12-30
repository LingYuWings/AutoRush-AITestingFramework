"""Revision-specific review history, comments and case assignments."""

from contextlib import closing
from datetime import datetime, timezone
import sqlite3
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, StringConstraints

from autorush.domain.models import CaseRecord, CaseStatus
from .directory import Actor, Directory, Username


class ReviewAction(BaseModel):
    """Bind an action to the exact revision shown in the console."""

    version: int = Field(ge=1)
    action: Literal['comment', 'assign', 'submit', 'changes']
    text: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ''
    assignee: Username | None = None


class Reviews:
    """Store activity alongside cases so approval and its audit entry commit together."""

    def __init__(self, path, directory: Directory):
        """Create the per-project activity log."""
        self.path = path
        self.directory = directory
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS case_activity (
                    id INTEGER PRIMARY KEY, case_id TEXT NOT NULL, version INTEGER NOT NULL,
                    actor TEXT NOT NULL, action TEXT NOT NULL, text TEXT NOT NULL,
                    assignee TEXT, created_at TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS by_case ON case_activity(case_id,id);
            ''')

    def history(self, case_id: UUID):
        """Read all revisions in chronological order for the case timeline."""
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            if not db.execute('SELECT 1 FROM cases WHERE id=?', (str(case_id),)).fetchone():
                raise HTTPException(404, 'Case not found')
            return [dict(row) for row in db.execute(
                'SELECT * FROM case_activity WHERE case_id=? ORDER BY id', (str(case_id),))]

    def inbox(self, actor: Actor):
        """List current assignments and actionable requests without loading step evidence."""
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("""
                SELECT c.id, json_extract(c.payload,'$.title') AS title,
                       json_extract(c.payload,'$.version') AS version,
                       a.assignee, r.action, r.actor AS submitted_by
                  FROM cases c
                  LEFT JOIN case_activity a ON a.id = (
                      SELECT max(id) FROM case_activity WHERE case_id=c.id AND action='assign')
                  LEFT JOIN case_activity r ON r.id = (
                      SELECT max(id) FROM case_activity WHERE case_id=c.id
                        AND version=json_extract(c.payload,'$.version')
                        AND action IN ('submit','approve','changes'))
                 WHERE json_extract(c.payload,'$.archived_at') IS NULL AND c.status='draft'
                   AND (a.assignee=? OR (r.action='submit' AND r.actor<>? AND ?))
                 ORDER BY max(coalesce(r.id,0),coalesce(a.id,0)) DESC
            """, (actor.username, actor.username, actor.role in ('admin', 'reviewer')))
            return [dict(row) for row in rows]

    def record(self, case_id: UUID, actor: Actor, *, review: ReviewAction | None = None,
               approved: CaseRecord | None = None, expected_version: int | None = None):
        """Validate the latest workflow state under a write lock and append one action."""
        action = review.action if review else 'approve'
        version = review.version if review else expected_version
        text = review.text if review else ''
        assignee = review.assignee if review else None
        if action in ('changes', 'approve'):
            actor.require('reviewer', 'admin')
        elif action == 'submit':
            actor.require('designer', 'admin')
        else:
            actor.require('admin', 'designer', 'reviewer')
        if action in ('changes', 'comment') and not text:
            raise HTTPException(422, 'Enter a comment')
        if action == 'assign' and assignee and not any(
                m['username'] == assignee and m['role'] != 'viewer' for m in self.directory.members(actor.project)):
            raise HTTPException(422, 'Choose an active project contributor')
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT payload FROM cases WHERE id=?', (str(case_id),)).fetchone()
            if not row:
                raise HTTPException(404, 'Case not found')
            case = CaseRecord.model_validate_json(row[0])
            if case.version != version or case.archived_at:
                raise HTTPException(409, 'Case changed or archived. Refresh the case.')
            if action not in ('comment', 'assign') and case.status != CaseStatus.DRAFT:
                raise HTTPException(409, 'Only drafts can be reviewed')
            previous = db.execute("""SELECT action,actor FROM case_activity WHERE case_id=? AND version=?
                AND action IN ('submit','changes','approve') ORDER BY id DESC LIMIT 1""",
                                  (str(case_id), version)).fetchone()
            pending = previous and previous[0] == 'submit'
            if action == 'submit' and pending:
                raise HTTPException(409, 'Review already requested')
            if action in ('changes', 'approve') and not pending:
                raise HTTPException(409, 'Submit this revision for review first')
            if action == 'approve':
                if previous[1] == actor.username:
                    raise HTTPException(403, 'Another reviewer must approve this submission')
                if approved != case.model_copy(update={'status': CaseStatus.APPROVED}):
                    raise HTTPException(409, 'Case changed during approval')
                db.execute('UPDATE cases SET status=?,payload=? WHERE id=?',
                           (approved.status.value, approved.model_dump_json(), str(case_id)))
            db.execute('INSERT INTO case_activity(case_id,version,actor,action,text,assignee,created_at) VALUES (?,?,?,?,?,?,?)',
                       (str(case_id), version, actor.username, action, text,
                        assignee if action == 'assign' else None, datetime.now(timezone.utc).isoformat()))

    def router(self):
        """Expose collaboration endpoints under the active project's API."""
        router = APIRouter(prefix='/api/v1/team')

        @router.get('/inbox')
        def inbox(request: Request):
            """Return work assigned to this member and drafts they can review."""
            return self.inbox(request.state.actor)

        @router.get('/cases/{case_id}/activity')
        def activity(case_id: UUID):
            """List the selected case's conversation and decisions."""
            return self.history(case_id)

        @router.post('/cases/{case_id}/activity', status_code=201)
        def post_activity(case_id: UUID, payload: ReviewAction, request: Request):
            """Append a non-approval action using the authenticated identity."""
            self.record(case_id, request.state.actor, review=payload)
            return self.history(case_id)

        return router
