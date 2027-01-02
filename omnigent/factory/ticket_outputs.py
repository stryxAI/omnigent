"""A ticket's outputs: the pull requests its work opened, recorded as ``output`` events.

A comment or edit may add outputs. Each is stored in canonical form, so the same
pull request linked twice reads as one link.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.git_providers import resolve_pr_url

OUTPUT_EVENT = "output"
PULL_REQUEST_OUTPUT = "pull_request"
OUTPUT_TYPES = (PULL_REQUEST_OUTPUT,)
#: Most outputs one comment or edit adds.
OUTPUTS_MAX = 10
OUTPUT_URL_MAX_CHARS = 2_048
PULL_REQUEST_PATH_ALIASES = ("pull", "pull-requests", "merge_requests")
# Another code host's pull request, up to its number.
_PULL_REQUEST_PATH = re.compile(
    rf"(.+?/(?:{'|'.join(PULL_REQUEST_PATH_ALIASES)})/[1-9][0-9]*)(?:/.*)?$"
)
_STRYX_REPO_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")


def parse_stryx_git_branch_url(url: str) -> tuple[str, str] | None:
    """Return ``(repo, branch)`` if *url* is a Stryx Git branch link (``/git-ci?...``)."""
    text = (url or "").strip()
    if not text or re.search(r"\s", text):
        return None
    try:
        parts = urlsplit(text)
    except ValueError:
        return None
    if parts.scheme not in ("https", "http") or not parts.hostname:
        return None
    if parts.username is not None or parts.password is not None:
        return None
    if parts.path.rstrip("/") != "/git-ci":
        return None
    qs = parse_qs(parts.query, keep_blank_values=False)
    repo = (qs.get("repo") or [""])[0].strip()
    branch = (qs.get("branch") or [""])[0].strip()
    if not repo or not branch or not _STRYX_REPO_RE.fullmatch(repo):
        return None
    return (repo, branch)


def canonical_stryx_git_branch_url(url: str) -> str | None:
    """Canonicalize a Stryx Git branch URL, keeping only ``tab=branches&repo=...&branch=...``."""
    parsed_ref = parse_stryx_git_branch_url(url)
    if parsed_ref is None:
        return None
    repo, branch = parsed_ref
    parts = urlsplit(url.strip())
    query = urlencode({"tab": "branches", "repo": repo, "branch": branch})
    return urlunsplit(
        parts._replace(netloc=parts.netloc.lower(), path="/git-ci", query=query, fragment="")
    )


def _invalid(message: str) -> OmnigentError:
    return OmnigentError(message, code=ErrorCode.INVALID_INPUT)


def pull_request_url(url: str) -> str:
    """*url* as one pull request's canonical link: a known provider's own canonical URL,
    else with its host in lower case and no query, fragment or page under the pull request.

    :raises OmnigentError: ``INVALID_INPUT`` when *url* isn't a pull request link.
    """
    text = url.strip()
    try:
        parts = urlsplit(text)
        host = parts.hostname
    except ValueError:
        parts, host = None, None
    if parts is None or host is None or parts.scheme not in ("https", "http"):
        raise _invalid("A pull request output needs an HTTP or HTTPS link")
    if len(text) > OUTPUT_URL_MAX_CHARS:
        raise _invalid(f"A pull request link has at most {OUTPUT_URL_MAX_CHARS} characters")
    if parts.username is not None or parts.password is not None or re.search(r"\s", text):
        raise _invalid("A pull request link can't hold credentials or spaces")
    stryx_canonical = canonical_stryx_git_branch_url(text)
    if stryx_canonical is not None:
        return stryx_canonical
    known = resolve_pr_url(text)
    if known is not None:
        return known.url
    path = _PULL_REQUEST_PATH.match(parts.path)
    if path is None:
        raise _invalid(
            "Link a pull request or Stryx Git branch, such as "
            "https://stryx-os.tail199424.ts.net/git-ci?tab=branches&repo=<repo>&branch=<branch>"
        )
    trimmed = urlunsplit(
        parts._replace(netloc=parts.netloc.lower(), path=path[1], query="", fragment="")
    )
    # A page under the pull request, such as its changes or one commit, canonicalizes
    # as the pull request itself does.
    known = resolve_pr_url(trimmed)
    return known.url if known is not None else trimmed


def output_events(outputs: Sequence[Mapping[str, Any]]) -> list[tuple[str, dict[str, Any]]]:
    """The ``output`` events that record *outputs*, each pull request once.

    :raises OmnigentError: ``INVALID_INPUT`` for too many outputs, an unknown type or a
        link that isn't a pull request.
    """
    if len(outputs) > OUTPUTS_MAX:
        raise _invalid(f"Add at most {OUTPUTS_MAX} outputs at once")
    events: list[tuple[str, dict[str, Any]]] = []
    seen: set[str] = set()
    for output in outputs:
        url = output.get("url")
        if output.get("type") not in OUTPUT_TYPES or not isinstance(url, str):
            raise _invalid("An output is a pull_request with its url")
        canonical = pull_request_url(url)
        if canonical not in seen:
            seen.add(canonical)
            events.append((OUTPUT_EVENT, {"type": PULL_REQUEST_OUTPUT, "url": canonical}))
    return events


def linked_pull_requests(
    outputs: Iterable[tuple[int, Mapping[str, Any]]], limit: int
) -> list[tuple[str, int]]:
    """The first *limit* distinct pull request links in ``(position, payload)`` outputs read
    newest first, each with the position of the output that first linked it."""
    links: dict[str, int] = {}
    for position, payload in outputs:
        url = payload.get("url")
        if payload.get("type") == PULL_REQUEST_OUTPUT and isinstance(url, str):
            links.setdefault(url, position)
            if len(links) == limit:
                break
    return list(links.items())
