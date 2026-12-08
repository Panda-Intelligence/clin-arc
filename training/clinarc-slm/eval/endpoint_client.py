#!/usr/bin/env python3
"""
Unified OpenAI-Compatible Endpoint Client & Thread-Safe Checkpoint Store.

Supports both ClinArc 4B (`llama-server` GGUF `q8_0`) and ClinArc 35B (`vLLM` FP8)
via standard `/v1/chat/completions` JSON endpoints, plus pluggable offline transport for tests.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import http.client
import json
from pathlib import Path
import random
import re
import struct
import threading
import time
from typing import Any, Callable, Optional
from urllib.parse import urlparse

THINK_BLOCK_RE = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)
GGUF_MAGIC = b"GGUF"


def build_local_v1_url(port: int, host: str = "localhost", scheme: str = "http") -> str:
    return f"{scheme}://{host}:{port}/v1"


def strip_thinking_trace(text: str) -> str:
    """Strips `<think>...</think>` blocks if a reasoning baseline emits chain-of-thought tags."""
    if not text:
        return ""
    cleaned = THINK_BLOCK_RE.sub("", text)
    if "</think>" in cleaned:
        cleaned = cleaned.split("</think>", 1)[-1]
    return cleaned.strip()


@dataclass(frozen=True)
class EndpointConfig:
    name: str
    base_url: str
    model: str
    token: str = "EMPTY"
    backend_kind: str = "openai"  # "llama-server" | "vllm" | "openai"
    temperature: float = 0.0
    max_tokens: int = 1024
    max_context_tokens: int = 16384
    concurrency: int = 4
    timeout_seconds: float = 120.0
    max_retries: int = 4
    disable_thinking: bool = True
    extra_body: dict[str, Any] = field(default_factory=dict)

    @property
    def normalized_base_url(self) -> str:
        url = self.base_url.rstrip("/")
        if not url.endswith("/v1"):
            url = f"{url}/v1"
        return url

    @property
    def root_url(self) -> str:
        url = self.normalized_base_url
        return url[:-3] if url.endswith("/v1") else url


@dataclass
class ChatCompletionResult:
    content: str
    raw_content: str
    latency_ms: float
    prompt_tokens: int
    completion_tokens: int
    finish_reason: str
    error: str | None = None


TransportFn = Callable[
    [EndpointConfig, list[dict[str, Any]], int, float, Optional[list[str]]], dict[str, Any]
]


def _json_request(
    target_url: str,
    method: str,
    timeout: float,
    token: str,
    payload: dict[str, Any] | None = None,
) -> tuple[int, str]:
    parsed = urlparse(target_url)
    use_tls = parsed.scheme == "https"
    host = parsed.hostname or "localhost"
    port = parsed.port or (443 if use_tls else 80)
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"

    conn_cls = http.client.HTTPSConnection if use_tls else http.client.HTTPConnection
    conn = conn_cls(host, port, timeout=timeout)
    try:
        headers = {"Accept": "application/json"}
        if token and token != "EMPTY":
            headers["Authorization"] = f"Bearer {token}"
        body_bytes = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        conn.request(method, path, body=body_bytes, headers=headers)
        resp = conn.getresponse()
        text = resp.read().decode("utf-8", errors="replace")
        return resp.status, text
    finally:
        conn.close()


class OpenAICompatClient:
    """Thread-safe `/v1/chat/completions` client for `llama-server` (4B) and `vLLM` (35B)."""

    def __init__(self, config: EndpointConfig, transport_fn: TransportFn | None = None) -> None:
        self.config = config
        self._transport_fn = transport_fn

    def probe_ready(self, timeout_seconds: float = 5.0) -> tuple[bool, str]:
        if self._transport_fn is not None:
            return True, "in-memory-transport"
        for url in (
            f"{self.config.root_url}/health",
            f"{self.config.normalized_base_url}/models",
        ):
            try:
                status, _ = _json_request(url, "GET", timeout=timeout_seconds, token=self.config.token)
                if 200 <= status < 300:
                    return True, url
            except Exception:
                continue
        return False, f"Endpoint not reachable: {self.config.normalized_base_url}"

    def resolve_served_model_id(self) -> str:
        if self.config.model and self.config.model.lower() != "auto":
            return self.config.model
        if self._transport_fn is not None:
            return "mock-clinarc-model"
        status, raw = _json_request(
            f"{self.config.normalized_base_url}/models",
            "GET",
            timeout=10.0,
            token=self.config.token,
        )
        if status >= 400:
            raise RuntimeError(f"/v1/models returned HTTP {status}: {raw[:200]}")
        data = json.loads(raw)
        models = data.get("data") or []
        if not models:
            raise RuntimeError(f"No served models reported by {self.config.normalized_base_url}/models")
        return str(models[0]["id"])

    def chat_completion(
        self,
        messages: list[dict[str, Any]],
        max_tokens: int | None = None,
        temperature: float | None = None,
        stop: list[str] | None = None,
    ) -> ChatCompletionResult:
        eff_max_tokens = self.config.max_tokens if max_tokens is None else max_tokens
        eff_temp = self.config.temperature if temperature is None else temperature

        payload: dict[str, Any] = {
            "model": self.config.model,
            "messages": messages,
            "temperature": eff_temp,
            "max_tokens": eff_max_tokens,
        }
        if stop:
            payload["stop"] = stop
        if self.config.disable_thinking:
            payload["chat_template_kwargs"] = {"enable_thinking": False}
        if self.config.extra_body:
            payload.update(self.config.extra_body)

        url = f"{self.config.normalized_base_url}/chat/completions"
        last_err = ""

        for attempt in range(self.config.max_retries + 1):
            t0 = time.perf_counter()
            try:
                if self._transport_fn is not None:
                    data = self._transport_fn(self.config, messages, eff_max_tokens, eff_temp, stop)
                    latency_ms = (time.perf_counter() - t0) * 1000.0
                else:
                    status, raw_str = _json_request(
                        url,
                        "POST",
                        timeout=self.config.timeout_seconds,
                        token=self.config.token,
                        payload=payload,
                    )
                    latency_ms = (time.perf_counter() - t0) * 1000.0
                    if status < 200 or status >= 300:
                        last_err = f"HTTP {status}: {raw_str[:300]}"
                        if status not in (408, 429, 500, 502, 503, 504) or attempt >= self.config.max_retries:
                            break
                        time.sleep(min(15.0, (0.6 * (2**attempt)) + random.uniform(0.05, 0.35)))
                        continue
                    data = json.loads(raw_str)

                choice = (data.get("choices") or [{}])[0]
                msg = choice.get("message") or {}
                raw_text = str(msg.get("content") or "")
                usage = data.get("usage") or {}
                return ChatCompletionResult(
                    content=strip_thinking_trace(raw_text),
                    raw_content=raw_text,
                    latency_ms=latency_ms,
                    prompt_tokens=int(usage.get("prompt_tokens") or 0),
                    completion_tokens=int(usage.get("completion_tokens") or 0),
                    finish_reason=str(choice.get("finish_reason") or "stop"),
                    error=None,
                )
            except Exception as exc:
                last_err = f"{type(exc).__name__}: {exc}"
                if attempt >= self.config.max_retries:
                    break
                time.sleep(min(15.0, (0.6 * (2**attempt)) + random.uniform(0.05, 0.35)))

        return ChatCompletionResult(
            content="",
            raw_content="",
            latency_ms=0.0,
            prompt_tokens=0,
            completion_tokens=0,
            finish_reason="error",
            error=last_err,
        )


class CheckpointStore:
    """Append-only, thread-safe JSONL checkpoint store keyed by `sample_id`."""

    def __init__(self, jsonl_path: Path) -> None:
        self.jsonl_path = jsonl_path
        self.jsonl_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._completed: dict[str, dict[str, Any]] = {}
        self._load_existing()

    def _load_existing(self) -> None:
        if not self.jsonl_path.exists():
            return
        with self.jsonl_path.open("r", encoding="utf-8", errors="ignore") as fin:
            for line in fin:
                stripped = line.strip()
                if not stripped:
                    continue
                try:
                    rec = json.loads(stripped)
                except json.JSONDecodeError:
                    continue
                sid = str(rec.get("sample_id") or "")
                if sid and not rec.get("error"):
                    self._completed[sid] = rec

    @property
    def completed_records(self) -> dict[str, dict[str, Any]]:
        return self._completed

    def has(self, sample_id: str) -> bool:
        with self._lock:
            return sample_id in self._completed

    def append(self, record: dict[str, Any]) -> None:
        sid = str(record["sample_id"])
        line = json.dumps(record, ensure_ascii=False) + "\n"
        with self._lock:
            with self.jsonl_path.open("a", encoding="utf-8") as fout:
                fout.write(line)
                fout.flush()
            if not record.get("error"):
                self._completed[sid] = record


def verify_gguf_file(gguf_path: Path, expected_sha256: str | None = None) -> str:
    """Validates GGUF v2/v3 header and streams SHA-256 in 1 MiB chunks (Desktop Gate G5)."""
    if not gguf_path.is_file():
        raise FileNotFoundError(f"GGUF weights not found: {gguf_path}")
    with gguf_path.open("rb") as fh:
        header = fh.read(8)
        if len(header) < 8 or header[:4] != GGUF_MAGIC:
            raise ValueError(f"Invalid GGUF magic header in {gguf_path}")
        (version,) = struct.unpack("<I", header[4:8])
        if version not in (2, 3):
            raise ValueError(f"Unsupported GGUF version {version} in {gguf_path} (expected v2 or v3)")

    digest = hashlib.sha256()
    with gguf_path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    actual_sha = digest.hexdigest()
    if expected_sha256 and actual_sha.lower() != expected_sha256.strip().lower():
        raise ValueError(
            f"GGUF SHA-256 mismatch for {gguf_path.name}: expected {expected_sha256[:12]}..., got {actual_sha[:12]}..."
        )
    return actual_sha
