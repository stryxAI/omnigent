"""Fast background title generation for Antigravity native sessions via OpenRouter."""

from __future__ import annotations

import logging
import os

import httpx

from omnigent.debug_logging import runner_primary_session_id
from omnigent.runner.background_titles.service import (
    BACKGROUND_TITLE_INFERENCE_TIMEOUT_SECONDS,
    BackgroundTitleContext,
    background_title_max_output_tokens,
    build_background_title_instructions,
)

_logger = logging.getLogger("omnigent.runner.background_titles.antigravity_native")

_DEFAULT_OPENROUTER_TITLE_MODEL = "anthropic/claude-haiku-5.5"
_OPENROUTER_TITLE_MODEL_ENV = "OMNIGENT_BACKGROUND_TITLE_OPENROUTER_MODEL"
_OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"


async def generate_openrouter_background_title(
    *,
    prompt: str,
    additional_instructions: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout_seconds: float = BACKGROUND_TITLE_INFERENCE_TIMEOUT_SECONDS,
) -> str | None:
    """Call OpenRouter chat completions with a fast economy model to generate a session title."""
    resolved_key = (api_key or os.environ.get("OPENROUTER_API_KEY") or "").strip()
    if not resolved_key:
        _logger.debug(
            "skipping OpenRouter background title: OPENROUTER_API_KEY not set",
            extra={"session_id": runner_primary_session_id()},
        )
        return None
    resolved_model = (
        (model or "").strip()
        or os.environ.get(_OPENROUTER_TITLE_MODEL_ENV, "").strip()
        or _DEFAULT_OPENROUTER_TITLE_MODEL
    )
    system_prompt = build_background_title_instructions(additional_instructions)
    max_tokens = max(96, background_title_max_output_tokens(additional_instructions))
    payload = {
        "model": resolved_model,
        "max_tokens": max_tokens,
        "temperature": 0.2,
        "reasoning": {"enabled": False},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": f"<user_message>\n{prompt}\n</user_message>"},
        ],
    }
    try:
        async with httpx.AsyncClient(timeout=min(timeout_seconds, 20.0)) as client:
            response = await client.post(
                _OPENROUTER_CHAT_URL,
                json=payload,
                headers={
                    "Authorization": f"Bearer {resolved_key}",
                    "Content-Type": "application/json",
                },
            )
            response.raise_for_status()
            data = response.json()
    except Exception:
        _logger.warning(
            "background OpenRouter title generation failed model=%s",
            resolved_model,
            exc_info=True,
            extra={"session_id": runner_primary_session_id()},
        )
        return None
    choices = data.get("choices") if isinstance(data, dict) else None
    if not isinstance(choices, list) or not choices:
        _logger.warning(
            "background OpenRouter title returned no choices model=%s provider=%s error=%s",
            resolved_model,
            data.get("provider") if isinstance(data, dict) else None,
            data.get("error") if isinstance(data, dict) else None,
            extra={"session_id": runner_primary_session_id()},
        )
        return None
    first_choice = choices[0] if isinstance(choices[0], dict) else {}
    message = first_choice.get("message") if isinstance(first_choice.get("message"), dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if not isinstance(content, str) or not content.strip():
        _logger.warning(
            "background OpenRouter title returned empty content model=%s provider=%s finish_reason=%s",
            resolved_model,
            data.get("provider") if isinstance(data, dict) else None,
            first_choice.get("finish_reason"),
            extra={"session_id": runner_primary_session_id()},
        )
        return None
    return content.strip()


async def generate_background_title(context: BackgroundTitleContext) -> str | None:
    """Generate a background session title for an ``antigravity-native`` session."""
    api_key = (
        context.spawn_env.get("OPENROUTER_API_KEY")
        or os.environ.get("OPENROUTER_API_KEY")
        or ""
    ).strip()
    return await generate_openrouter_background_title(
        prompt=context.prompt,
        additional_instructions=context.additional_instructions,
        api_key=api_key,
    )
