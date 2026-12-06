"""lazurio-module-kit: the Lazurio Module Standard runtime helpers for Python.

Same semantics as the TypeScript package @lazurio/module-kit: host and port
come only from LAZURIO_RUNTIME_LISTENER_<ID>_HOST/_PORT (LazurioPlatform
decision F26); no PORT, no LAZURIO_RUNTIME_HOST/PORT, no defaults.
"""

from __future__ import annotations

import inspect
import json
import os
import re
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal, NamedTuple
from urllib.parse import urlsplit

__all__ = [
    "GATEWAY_HEADERS",
    "VIEW_PREVIEW_COOKIE",
    "AppAccess",
    "AppPerson",
    "Endpoint",
    "HealthResponse",
    "Listener",
    "ModuleKitError",
    "app_access",
    "deployment",
    "endpoint",
    "health",
    "is_lazurio_username",
    "listener",
    "listener_variable_key",
]

ErrorCode = Literal["listener-missing", "listener-socket", "listeners-invalid", "environment-missing"]


class ModuleKitError(Exception):
    """A fail-closed runtime environment error with a stable ``code``."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: ErrorCode = code


@dataclass(frozen=True)
class Listener:
    host: str
    port: int
    external_origin: str | None


def listener_variable_key(listener_id: str) -> str:
    """Upper-cased id, anything but a letter or digit as ``_``."""
    return re.sub(r"[^A-Z0-9]", "_", listener_id.upper())


def _parse_port(value: str | None) -> int | None:
    if value is None or re.fullmatch(r"[0-9]{1,5}", value) is None:
        return None
    port = int(value)
    return port if 1 <= port <= 65535 else None


def _parse_origin(value: str) -> str | None:
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return value if value == f"{parts.scheme}://{parts.netloc}" else None


def listener(listener_id: str, env: Mapping[str, str] | None = None) -> Listener:
    """Host, port and external origin of one declared listener."""
    environment = os.environ if env is None else env
    prefix = f"LAZURIO_RUNTIME_LISTENER_{listener_variable_key(listener_id)}"
    host_name, port_name = f"{prefix}_HOST", f"{prefix}_PORT"
    origin_name = f"{prefix}_EXTERNAL_ORIGIN"
    host = environment.get(host_name, "")
    if host.strip() == "":
        if environment.get(f"{prefix}_SOCKET", "") != "":
            raise ModuleKitError(
                "listener-socket",
                f"{prefix}_SOCKET names a unix socket and there is no host and port; "
                "listen with endpoint(listener_id)",
            )
        raise ModuleKitError(
            "listener-missing",
            f"{host_name} is not set; start the App through Lazurio (lazurio module start)",
        )
    raw_port = environment.get(port_name)
    port = _parse_port(raw_port)
    if port is None:
        raise ModuleKitError(
            "listener-missing",
            f"{port_name} is not set; start the App through Lazurio (lazurio module start)"
            if raw_port is None
            else f"{port_name} is not a port (1-65535): {json.dumps(raw_port)}",
        )
    raw_origin = environment.get(origin_name, "")
    if raw_origin == "":
        return Listener(host, port, None)
    origin = _parse_origin(raw_origin)
    if origin is None:
        raise ModuleKitError(
            "listener-missing",
            f"{origin_name} is not an origin (https://<host>, no path): {json.dumps(raw_origin)}",
        )
    return Listener(host, port, origin)


@dataclass(frozen=True)
class Endpoint:
    """Where the App listens: a unix socket when the runtime names one
    (``LAZURIO_RUNTIME_LISTENER_<ID>_SOCKET``), else host and port. On an
    Application host the socket directory's permissions decide who may
    connect; module-kit sets none."""

    socket: str | None
    host: str | None
    port: int | None
    external_origin: str | None


def endpoint(listener_id: str, env: Mapping[str, str] | None = None) -> Endpoint:
    """The unix socket of one declared listener when its ``_SOCKET`` names an
    absolute path, else its host and port (``listener``)."""
    environment = os.environ if env is None else env
    prefix = f"LAZURIO_RUNTIME_LISTENER_{listener_variable_key(listener_id)}"
    socket_name, origin_name = f"{prefix}_SOCKET", f"{prefix}_EXTERNAL_ORIGIN"
    socket = environment.get(socket_name, "")
    if socket == "":
        found = listener(listener_id, environment)
        return Endpoint(None, found.host, found.port, found.external_origin)
    if not socket.startswith("/") or "\x00" in socket or "\n" in socket:
        raise ModuleKitError(
            "listener-missing", f"{socket_name} is not an absolute path: {json.dumps(socket)}"
        )
    raw_origin = environment.get(origin_name, "")
    if raw_origin == "":
        return Endpoint(socket, None, None, None)
    origin = _parse_origin(raw_origin)
    if origin is None:
        raise ModuleKitError(
            "listener-missing",
            f"{origin_name} is not an origin (https://<host>, no path): {json.dumps(raw_origin)}",
        )
    return Endpoint(socket, None, None, origin)


def deployment(env: Mapping[str, str] | None = None) -> Literal["production", "environment"]:
    """Where this App runs, as ``deployment`` of the TypeScript package: an
    Application on an Application host (``production``) or a Module version in
    an Environment; without ``LAZURIO_RUNTIME_DEPLOYMENT`` an App whose runtime
    sets ``LAZURIO_RUNTIME_DATA_WRITER`` is on an Application host."""
    environment = os.environ if env is None else env
    stated = environment.get("LAZURIO_RUNTIME_DEPLOYMENT")
    if stated in ("production", "environment"):
        return "production" if stated == "production" else "environment"
    return "environment" if "LAZURIO_RUNTIME_DATA_WRITER" not in environment else "production"


class HealthResponse(NamedTuple):
    status: int
    body: bytes
    content_type: str


Ready = Callable[[], bool | Awaitable[bool]]


async def _is_ready(ready: Ready) -> bool:
    try:
        result = ready()
        if inspect.isawaitable(result):
            result = await result
        return result is True
    except Exception:
        return False


def health(ready: Ready) -> Callable[[], Awaitable[HealthResponse]]:
    """A framework-neutral health check: 200 ``{"status":"ok"}`` when ready,
    else (or when ``ready`` raises) 503 ``{"status":"starting"}``."""

    async def check() -> HealthResponse:
        ok = await _is_ready(ready)
        body = json.dumps({"status": "ok" if ok else "starting"}).encode()
        return HealthResponse(200 if ok else 503, body, "application/json")

    return check


GATEWAY_HEADERS: Mapping[str, str] = MappingProxyType(
    {
        "subject": "x-auth-request-user",
        "username": "x-auth-request-preferred-username",
        "entry": "x-lazurio-entry",
        "app_role": "x-lazurio-app-role",
        "service": "x-lazurio-service",
    }
)
"""How the Environment's gateway carries its statement to the App. Internal
transport, not a contract: only ``app_access`` reads it. Exported for a
Module's own tests."""

VIEW_PREVIEW_COOKIE = "lazurio-view"
"""The cookie that holds the view preview of a Module version in an
Environment (``user``); the same as ``VIEW_PREVIEW_COOKIE`` of the TypeScript
package. Exported for a Module's own tests."""


def _view_preview(headers: Mapping[str, str]) -> Literal["user"] | None:
    """``user`` only when the Cookie header names ``lazurio-view=user`` exactly
    once; anything else asks for no preview."""
    cookie = _header(headers, "cookie")
    if not isinstance(cookie, str):
        return None
    prefix = f"{VIEW_PREVIEW_COOKIE}="
    values = [pair.strip()[len(prefix) :] for pair in cookie.split(";") if pair.strip().startswith(prefix)]
    return "user" if values == ["user"] else None


_SUBJECT = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

Entry = Literal["environment", "app", "service", "local", "unknown"]
AppRole = Literal["admin", "user"]
Source = Literal["gateway", "auth"]
Reason = Literal["not-hosted", "not-through-gateway", "local-entry", "no-identity"]


@dataclass(frozen=True)
class AppPerson:
    """A person the Environment's gateway admitted: the account's subject (a
    lowercase UUID, the key to remember them by) and the Lazurio username to
    show, or ``None``."""

    subject: str
    username: str | None


@dataclass(frozen=True)
class AppAccess:
    """Who came to this App and with which application role (decision 0231);
    the same contract as ``appAccess`` of the TypeScript package, with the
    same five fields in every answer.

    ``app_role`` carries the application role of decision 0234 as a stable
    value: ``admin`` is the Application Admin and ``user`` the Application
    User. ``entry`` is ``environment`` (the whole Environment, so ``app_role``
    is ``admin``), ``app`` (this App only, with the application role the
    Organization gave), ``local`` (a request from inside the Environment: an
    Application Admin without a name) or ``unknown`` (no role). With a person
    ``source`` says who stated it and ``reason`` is ``None``; without one
    ``source`` is ``None`` and ``reason`` says why. ``service`` (with no role
    and no person) is another Module calling this App's API. In production a
    request from inside the server is ``unknown``. Fields and values never
    change meaning or disappear."""

    entry: Entry
    app_role: AppRole | None
    person: AppPerson | None
    source: Source | None
    reason: Reason | None
    service: str | None = None
    """The calling Module's slug when ``entry`` is ``service``: another
    Module's App calling this App's API through the gateway's own socket for
    that pair, never a person."""
    preview: Literal["user"] | None = None
    """``user`` only in the view preview of a Module version in an
    Environment: the person has the whole Environment and chose, in the
    frame's label, to see the App as an Application User. A view, never access
    control; never in production."""


def is_lazurio_username(value: object) -> bool:
    """3 to 39 lowercase letters and digits with single dashes between them,
    never shaped like a UUID and never a service account's."""
    return (
        isinstance(value, str)
        and 3 <= len(value) <= 39
        and re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", value) is not None
        and _SUBJECT.fullmatch(value.lower()) is None
        and not value.startswith("service-account-")
    )


class _Repeated:
    """A header sent more than once: never one valid value."""


_REPEATED = _Repeated()


def _header(headers: Mapping[str, str], name: str) -> str | _Repeated | None:
    """One header, matched case-insensitively: its value, ``None`` when absent,
    ``_REPEATED`` when sent more than once."""
    values = [value for key, value in headers.items() if key.lower() == name]
    if not values:
        return None
    return values[0] if len(values) == 1 else _REPEATED


_HOST = re.compile(r"(\[[^\]]*\]|[^:\[\]]*)(?::[0-9]*)?")
_LOOPBACK_HOST = re.compile(r"127(?:\.[0-9]{1,3}){3}|localhost|\[::1\]")
_SERVICE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def _hostname(host: str | _Repeated | None) -> str | None:
    """The hostname a Host header names, lowercased, without a port and a
    trailing dot, as the gateway matches it; ``None`` when it names none."""
    if not isinstance(host, str):
        return None
    match = _HOST.fullmatch(host.strip())
    name = match.group(1).lower().rstrip(".") if match else ""
    return name or None


def app_access(
    headers: Mapping[str, str],
    listener_id: str = "app",
    env: Mapping[str, str] | None = None,
) -> AppAccess:
    """Who came to this App and with which application role, for one request;
    the same rules as ``appAccess`` of the TypeScript package. Without an
    external origin every request is ``local``. A request whose Host names the
    external origin's hostname (any letter case, any port) counts only by the
    gateway's statement, and a missing, repeated or malformed statement is
    ``unknown``, never a role. A loopback Host is ``local``; any other Host is
    ``unknown``. Read it per request, never cache it. Raises
    ``listener-missing`` like ``listener``."""
    origin = endpoint(listener_id, env).external_origin
    production = deployment(env) == "production"
    unknown = AppAccess("unknown", None, None, None, "no-identity")
    if origin is None:
        # In production a gateway always stands in front of the App; without
        # its external origin nobody is stated, so fail closed.
        return unknown if production else AppAccess("local", "admin", None, None, "not-hosted")
    host = _hostname(_header(headers, "host"))
    if host != _hostname(urlsplit(origin).netloc):
        if host is not None and _LOOPBACK_HOST.fullmatch(host) and not production:
            return AppAccess("local", "admin", None, None, "not-through-gateway")
        return unknown
    entry = _header(headers, GATEWAY_HEADERS["entry"])
    subject = _header(headers, GATEWAY_HEADERS["subject"])
    username = _header(headers, GATEWAY_HEADERS["username"])
    role = _header(headers, GATEWAY_HEADERS["app_role"])
    if entry == "local" and not production and subject is None and username is None and role is None:
        return AppAccess("local", "admin", None, None, "local-entry")
    if entry == "service":
        service = _header(headers, GATEWAY_HEADERS["service"])
        if (
            subject is None
            and username is None
            and role is None
            and isinstance(service, str)
            and len(service) <= 63
            and _SERVICE.fullmatch(service) is not None
        ):
            return AppAccess("service", None, None, "gateway", None, service)
        return unknown
    if not isinstance(subject, str) or _SUBJECT.fullmatch(subject) is None:
        return unknown
    person = AppPerson(
        subject, username if isinstance(username, str) and is_lazurio_username(username) else None
    )
    if entry == "environment":
        # The view preview only narrows, and never in production.
        if not production and _view_preview(headers) == "user":
            return AppAccess("app", "user", person, "gateway", None, preview="user")
        return AppAccess("environment", "admin", person, "gateway", None)
    if entry == "app":
        if role == "admin":
            return AppAccess("app", "admin", person, "gateway", None)
        if role == "user":
            return AppAccess("app", "user", person, "gateway", None)
    return unknown
