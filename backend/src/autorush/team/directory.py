"""Shared account directory and revocable, project-independent browser sessions."""

from contextlib import closing, contextmanager
from dataclasses import dataclass
import hashlib
import hmac
from pathlib import Path
import secrets
import sqlite3
import time
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field, SecretStr, StringConstraints

Username = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, pattern=r'^[a-z0-9_.-]{2,48}$')]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Role = Literal['admin', 'designer', 'reviewer', 'viewer']
Password = Annotated[SecretStr, Field(min_length=12, max_length=256)]


class Credentials(BaseModel):
    """Validate credentials without including passwords in object representations."""

    username: Username
    password: Password


class Membership(BaseModel):
    """Assign a project role or remove a member with a null role."""

    username: Username
    role: Role | None


@dataclass(frozen=True)
class Actor:
    """Identify a signed-in user and their authority in the selected project."""

    username: str
    platform_admin: bool
    project: str | None = None
    role: Role | None = None

    def require(self, *roles: Role) -> None:
        """Deny actions outside an explicit set of project roles."""
        if self.role not in roles:
            raise HTTPException(403, 'Insufficient project permissions')


def password_hash(password: SecretStr, salt: bytes) -> bytes:
    """Derive the stored verifier using a per-user salt and PBKDF2-HMAC-SHA256."""
    return hashlib.pbkdf2_hmac('sha256', password.get_secret_value().encode(), salt, 600_000)


def digest(token: str) -> bytes:
    """Keep high-entropy session and CI secrets out of storage."""
    return hashlib.sha256(token.encode()).digest()


class Directory:
    """Keep team membership separate from every project's operational database."""

    def __init__(self, root: Path):
        """Create the private directory and shared identity schema."""
        self.root = root.resolve()
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = self.root / 'directory.sqlite3'
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users (
                    username TEXT PRIMARY KEY, salt BLOB NOT NULL, verifier BLOB NOT NULL,
                    platform_admin INTEGER NOT NULL, failures INTEGER DEFAULT 0, retry_after REAL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL);
                CREATE TABLE IF NOT EXISTS members (
                    project TEXT REFERENCES projects, username TEXT REFERENCES users, role TEXT NOT NULL,
                    PRIMARY KEY(project, username));
                CREATE TABLE IF NOT EXISTS sessions (
                    digest BLOB PRIMARY KEY, username TEXT REFERENCES users, expires REAL NOT NULL);
            """)

    @contextmanager
    def connect(self, write=False):
        """Close connections deterministically and serialize membership changes."""
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db

    def create_user(self, credentials: Credentials, *, bootstrap=False):
        """Allow only offline initialization to create the first platform administrator."""
        salt = secrets.token_bytes(16)
        verifier = password_hash(credentials.password, salt)
        with self.connect(write=True) as db:
            if bootstrap and db.execute('SELECT 1 FROM users').fetchone():
                raise HTTPException(409, 'Team directory already initialized')
            try:
                db.execute('INSERT INTO users(username,salt,verifier,platform_admin) VALUES (?,?,?,?)',
                           (credentials.username, salt, verifier, int(bootstrap)))
            except sqlite3.IntegrityError:
                raise HTTPException(409, 'Username already exists') from None

    def login(self, credentials: Credentials) -> str:
        """Check credentials, throttle repeated failures and issue an eight-hour session."""
        username = credentials.username
        with self.connect() as db:
            user = db.execute('SELECT * FROM users WHERE username=?', (username,)).fetchone()
        if user and user['retry_after'] > time.time():
            raise HTTPException(429, 'Please wait before signing in again')
        candidate = password_hash(credentials.password, user['salt'] if user else bytes(16))
        if not user or not hmac.compare_digest(candidate, user['verifier']):
            if user:
                with self.connect(write=True) as db:
                    db.execute('''UPDATE users SET failures=failures+1,
                        retry_after=CASE WHEN failures>=4 THEN ? ELSE 0 END WHERE username=?''',
                               (time.time() + 60, username))
            raise HTTPException(401, 'Invalid username or password')
        token = secrets.token_urlsafe(32)
        with self.connect(write=True) as db:
            current = db.execute('SELECT verifier FROM users WHERE username=?', (username,)).fetchone()
            if not current or current[0] != candidate:
                raise HTTPException(401, 'Sign in again')
            db.execute('UPDATE users SET failures=0,retry_after=0 WHERE username=?', (username,))
            db.execute('DELETE FROM sessions WHERE expires<=?', (time.time(),))
            db.execute('INSERT INTO sessions VALUES (?,?,?)', (digest(token), username, time.time() + 28800))
        return token

    def logout(self, token: str):
        """Revoke the current session immediately."""
        with self.connect(write=True) as db:
            db.execute('DELETE FROM sessions WHERE digest=?', (digest(token),))

    def change_password(self, token: str, password: Password):
        """Rotate the current user's verifier and invalidate all their sessions."""
        actor = self.actor(token)
        salt = secrets.token_bytes(16)
        verifier = password_hash(password, salt)
        with self.connect(write=True) as db:
            if not db.execute('SELECT 1 FROM sessions WHERE digest=? AND expires>?', (digest(token), time.time())).fetchone():
                raise HTTPException(401, 'Sign in again')
            db.execute('UPDATE users SET salt=?,verifier=? WHERE username=?', (salt, verifier, actor.username))
            db.execute('DELETE FROM sessions WHERE username=?', (actor.username,))

    def actor(self, token: str, project: str | None = None) -> Actor:
        """Recheck the session and project membership for every request."""
        with self.connect() as db:
            row = db.execute('''SELECT u.username,u.platform_admin,m.role FROM sessions s
                JOIN users u ON u.username=s.username
                LEFT JOIN members m ON m.username=u.username AND m.project=?
                WHERE s.digest=? AND s.expires>?''', (project, digest(token), time.time())).fetchone()
        if not row:
            raise HTTPException(401, 'Sign in again')
        if project is not None and not row['role']:
            raise HTTPException(403, 'Project access denied')
        return Actor(row['username'], bool(row['platform_admin']), project, row['role'])

    def projects(self, actor: Actor):
        """Return only projects the caller belongs to, even for platform administrators."""
        with self.connect() as db:
            return [dict(row) for row in db.execute('''SELECT id,name,role FROM projects
                JOIN members ON project=id WHERE username=? ORDER BY name''', (actor.username,))]

    def create_project(self, actor: Actor, name: str):
        """Assign a server-generated directory and the first administrator atomically."""
        if not actor.platform_admin:
            raise HTTPException(403, 'Platform administrator required')
        project = str(uuid4())
        with self.connect(write=True) as db:
            try:
                db.execute('INSERT INTO projects VALUES (?,?)', (project, name))
            except sqlite3.IntegrityError:
                raise HTTPException(409, 'Project name already exists') from None
            db.execute("INSERT INTO members VALUES (?,?,'admin')", (project, actor.username))
        return {'id': project, 'name': name, 'role': 'admin'}

    def members(self, project: str):
        """List the people available for assignments in this project."""
        with self.connect() as db:
            return [dict(row) for row in db.execute(
                'SELECT username,role FROM members WHERE project=? ORDER BY username', (project,))]

    def set_role(self, actor: Actor, change: Membership):
        """Apply a membership change while retaining at least one project administrator."""
        with self.connect(write=True) as db:
            admin = db.execute("SELECT 1 FROM members WHERE project=? AND username=? AND role='admin'",
                               (actor.project, actor.username)).fetchone()
            if not admin:
                raise HTTPException(403, 'Project administrator required')
            if change.role is None:
                db.execute('DELETE FROM members WHERE project=? AND username=?', (actor.project, change.username))
            else:
                try:
                    db.execute('INSERT OR REPLACE INTO members VALUES (?,?,?)',
                               (actor.project, change.username, change.role))
                except sqlite3.IntegrityError:
                    raise HTTPException(404, 'Create the account before assigning a role') from None
            if not db.execute("SELECT 1 FROM members WHERE project=? AND role='admin'", (actor.project,)).fetchone():
                raise HTTPException(409, 'A project needs at least one administrator')

    def project_dir(self, project: str) -> Path:
        """Resolve only canonical project UUIDs below the team root."""
        return self.root / 'projects' / str(UUID(project))
