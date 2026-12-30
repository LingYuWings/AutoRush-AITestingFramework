"""Authenticated team entry point with one isolated FastAPI application per project."""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import replace
from pathlib import Path
import secrets
from urllib.parse import urlsplit

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.requests import HTTPConnection
from starlette.websockets import WebSocketDisconnect

from .ci import Pipelines
from .delivery import DeliveryBroker
from .directory import Actor, Credentials, Directory, Membership, Name, Password
from .reviews import Reviews


class NewProject(BaseModel):
    """Accept a display name only, never a filesystem path."""

    name: Name


class PasswordChange(BaseModel):
    """Keep password updates out of URL and validation error details."""

    password: Password


def bearer(request: HTTPConnection) -> str:
    """Extract a single explicit session credential, never a cookie or query value."""
    headers = request.headers.getlist('authorization')
    if len(headers) != 1 or not headers[0].startswith('Bearer '):
        raise HTTPException(401, 'Sign in required')
    return headers[0][7:]


def authorize_route(request: HTTPConnection):
    """Apply fail-closed permissions to resolved route templates, including nested routers."""
    actor: Actor = request.state.actor
    route = request.scope['route'].path.removeprefix('/api/v1/')
    method = request.scope.get('method', 'WS')
    if method == 'WS' and route == 'events/ws':
        return
    if route.startswith('team/'):
        # Each collaboration action also checks its specific role in the service layer.
        return
    if method == 'GET' and (route in ('devices/operator-session', 'automation/capabilities',
                                     'providers/presets', 'providers/configs', 'run-summaries',
                                     'plans', 'plans/{plan_id}', 'cases', 'cases/{case_id}', 'runs')
                            or route.startswith('runs/')):
        return
    if route.startswith('providers/') and actor.platform_admin and actor.role == 'admin':
        return
    if method == 'POST' and route == 'cases/{case_id}/approve':
        return actor.require('admin', 'reviewer')
    if method == 'POST' and route == 'plans/{plan_id}/ready':
        return actor.require('admin', 'reviewer')
    if route.split('/')[0] in ('api-testing', 'case-debug-runs', 'case-imports', 'agent-runs', 'cases', 'plans'):
        return actor.require('admin', 'designer')
    raise HTTPException(403, 'Unavailable in team mode')


def directory_router(directory: Directory):
    """Provide login, account maintenance, project discovery and membership management."""
    router = APIRouter(prefix='/api/v1/team')

    @router.post('/login')
    def login(payload: Credentials):
        """Authenticate without selecting an implicit project."""
        return {'token': directory.login(payload)}

    @router.post('/logout', status_code=204)
    def logout(request: Request):
        """Revoke the calling session."""
        directory.logout(bearer(request))

    @router.put('/password', status_code=204)
    def change_password(payload: PasswordChange, request: Request):
        """Rotate a password and require a fresh login."""
        directory.change_password(bearer(request), payload.password)

    @router.get('/me')
    def profile(request: Request):
        """List active memberships for the project picker."""
        actor = directory.actor(bearer(request))
        return {'username': actor.username, 'platform_admin': actor.platform_admin,
                'projects': directory.projects(actor)}

    @router.post('/users', status_code=201)
    def create_user(payload: Credentials, request: Request):
        """Restrict account provisioning to the platform administrator."""
        if not directory.actor(bearer(request)).platform_admin:
            raise HTTPException(403, 'Platform administrator required')
        directory.create_user(payload)
        return {'username': payload.username}

    @router.post('/projects', status_code=201)
    def create_project(payload: NewProject, request: Request):
        """Create an isolated workspace with its own initial administrator."""
        return directory.create_project(directory.actor(bearer(request)), payload.name)

    @router.get('/members')
    def members(request: Request):
        """Only expose the roster of the selected project."""
        actor = directory.actor(bearer(request), request.headers.get('x-autorush-project', ''))
        return directory.members(actor.project)

    @router.put('/members')
    def set_member(payload: Membership, request: Request):
        """Assign, update or withdraw project membership."""
        actor = directory.actor(bearer(request), request.headers.get('x-autorush-project', ''))
        directory.set_role(actor, payload)
        return directory.members(actor.project)

    return router


class ProjectApps:
    """Route authenticated traffic and CI work to independent project runtimes."""

    def __init__(self, settings, directory, factory, origin, transport, options):
        """Keep sessions, API vaults, execution managers and event brokers project-local."""
        self.settings = settings
        self.directory = directory
        self.factory = factory
        self.origin = origin
        self.transport = transport
        self.options = options
        self.apps = {}
        self.lock = asyncio.Lock()
        self.stack = AsyncExitStack()
        self.ci = Pipelines(directory, self.project)

    async def project(self, project_id):
        """Start one project on first use and recover interrupted work once."""
        async with self.lock:
            if project_id not in self.apps:
                root = self.directory.project_dir(project_id)
                settings = replace(self.settings, database_path=root / 'project.sqlite3',
                                   report_dir=root / 'reports', operator_token=secrets.token_urlsafe(32),
                                   portal_token='', desktop_enabled=False, local_vision_launcher=None)
                report_base = f'{self.origin}/?project={project_id}#/reports/' if self.origin else None
                broker = DeliveryBroker(settings.database_path, self.transport, report_base)
                reviews = Reviews(settings.database_path, self.directory)
                child = self.factory(settings, event_broker=broker, reviews=reviews,
                                     team_origin=self.origin, **self.options)
                child.include_router(reviews.router())
                child.include_router(broker.router())
                child.include_router(self.ci.project_router(broker.store))
                self.stack.push_async_callback(broker.close)
                await self.stack.enter_async_context(child.router.lifespan_context(child))
                self.apps[project_id] = child
            return self.apps[project_id]

    async def __call__(self, scope, receive, send):
        """Require a current membership for all project requests, including live streams."""
        request = HTTPConnection(scope)
        if scope['type'] == 'websocket':
            protocols = scope.get('subprotocols', [])
            if (scope['path'] != '/api/v1/events/ws' or len(protocols) != 3
                    or protocols[0] != 'autorush' or not protocols[1].startswith('session.')
                    or not protocols[2].startswith('project.')):
                return await send({'type': 'websocket.close', 'code': 1008})
            token, project = protocols[1][8:], protocols[2][8:]
            try:
                actor = self.directory.actor(token, project)
            except HTTPException:
                return await send({'type': 'websocket.close', 'code': 1008})
        else:
            project = request.headers.get('x-autorush-project', '')
            actor = self.directory.actor(bearer(request), project)
        request.state.actor = actor
        child = await self.project(project)
        if scope['type'] != 'websocket':
            return await child(scope, receive, send)

        async def checked_send(message):
            """Recheck revocation before transmitting each event to an open socket."""
            if message['type'] in ('websocket.accept', 'websocket.send'):
                try:
                    self.directory.actor(token, project)
                except HTTPException:
                    await send({'type': 'websocket.close', 'code': 1008})
                    raise WebSocketDisconnect(1008) from None
                if message['type'] == 'websocket.accept':
                    message['subprotocol'] = 'autorush'
            await send(message)

        try:
            await child(scope, receive, checked_send)
        except WebSocketDisconnect:
            pass

    @asynccontextmanager
    async def lifespan(self, app):
        """Drain pipeline jobs, project managers and delivery tasks in dependency order."""
        async with self.stack:
            try:
                yield
            finally:
                await self.ci.close()
                self.apps.clear()


def create_team_app(settings, root: Path, *, origin=None, delivery_transport=None, **options):
    """Start a shared console only after explicit offline account initialization."""
    from autorush.api.app import create_app

    if not settings.allowed_api_hosts:
        raise ValueError('Set AUTORUSH_ALLOWED_API_HOSTS for team mode')
    if origin:
        parsed = urlsplit(origin)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None
                or parsed.path or parsed.query or parsed.fragment):
            raise ValueError('AUTORUSH_TEAM_ORIGIN must be an exact HTTPS origin without a path')
    directory = Directory(root)
    with directory.connect() as db:
        if not db.execute('SELECT 1 FROM users WHERE platform_admin=1').fetchone():
            raise ValueError('Initialize AUTORUSH_TEAM_DIR with python -m autorush.team first')
    projects = ProjectApps(settings, directory, create_app, origin, delivery_transport, options)
    app = FastAPI(title='AutoRush Teams', lifespan=projects.lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.projects = projects
    origins = [f'http://127.0.0.1:{settings.frontend_port}', f'http://localhost:{settings.frontend_port}', 'app://autorush']
    if origin:
        origins.append(origin)
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=['GET', 'POST', 'PUT', 'DELETE'],
                       allow_headers=['Content-Type', 'Authorization', 'X-Autorush-Project', 'X-Autorush-Operator-Token'])

    @app.middleware('http')
    async def protect(request: Request, call_next):
        """Reject unknown browser origins and prevent caching credentials or project data."""
        if request.headers.get('origin') and request.headers['origin'] not in origins:
            return JSONResponse({'detail': 'Untrusted origin'}, status_code=403)
        response = await call_next(request)
        response.headers['Cache-Control'] = 'no-store'
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        """Avoid echoing passwords or tokens in validation responses."""
        return JSONResponse({'detail': 'Check username, password length and request fields'}, status_code=422)

    @app.get('/health')
    def health():
        """Let the console select the login screen without exposing project details."""
        return {'status': 'ok', 'team': True}

    app.include_router(directory_router(directory))
    app.include_router(projects.ci.public_router())
    app.mount('/', projects)
    return app
