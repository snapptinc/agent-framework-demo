"""Web search and help article search through the Nest API (`POST /api/search/web`
and `POST /api/search/kb`).

Mirrors `WebSearchResponseSchema` in packages/shared/src/search.ts and
`KbSearchResponseSchema` in packages/shared/src/knowledge.ts. The API
holds the provider key, applies the cache and limits, and expects
`Authorization: Bearer <SEARCH_API_TOKEN>`. Every request also says who's
calling (`x-search-client: parlant`), for per-backend cost attribution.
"""

import os

import httpx
from pydantic import BaseModel

# The API's SEARCH_CLIENT_HEADER (packages/shared/src/search.ts).
SEARCH_CLIENT_HEADER = "x-search-client"


class WebSearchResult(BaseModel):
    title: str
    url: str
    snippet: str
    publishedAt: str | None = None


class WebSearchResponse(BaseModel):
    query: str
    searchedAt: str
    results: list[WebSearchResult]


class KbPassage(BaseModel):
    sourceId: str
    title: str
    category: str | None = None
    effective: str | None = None
    score: float
    text: str


class KbSearchResponse(BaseModel):
    query: str
    retrievedAt: str
    passages: list[KbPassage]


class SearchNotConfiguredError(RuntimeError):
    """SEARCH_API_TOKEN isn't set; the tool falls back instead of searching."""


class SearchClient:
    def __init__(self, base_url: str, token: str | None, *, timeout: float = 10.0) -> None:
        self._token = token
        headers = {SEARCH_CLIENT_HEADER: "parlant"}
        if token:
            headers["authorization"] = f"Bearer {token}"
        self._http = httpx.AsyncClient(base_url=base_url, headers=headers, timeout=timeout)

    @classmethod
    def from_env(cls) -> "SearchClient":
        # Unlike IntakeClient, a missing token doesn't raise here: search() fails
        # instead, and the tool answers with its fallback.
        return cls(
            os.environ.get("INTAKE_API_URL", "http://localhost:3000"),
            os.environ.get("SEARCH_API_TOKEN") or None,
        )

    async def search(
        self, query: str, max_results: int = 5, recency_days: int | None = None
    ) -> WebSearchResponse:
        if not self._token:
            raise SearchNotConfiguredError("SEARCH_API_TOKEN is not set")
        body: dict[str, object] = {"query": query, "maxResults": max_results}
        if recency_days is not None:
            body["recencyDays"] = recency_days
        res = await self._http.post("/api/search/web", json=body)
        res.raise_for_status()
        return WebSearchResponse.model_validate(res.json())

    async def kb(self, query: str, max_results: int = 3) -> KbSearchResponse:
        if not self._token:
            raise SearchNotConfiguredError("SEARCH_API_TOKEN is not set")
        res = await self._http.post(
            "/api/search/kb", json={"query": query, "maxResults": max_results}
        )
        res.raise_for_status()
        return KbSearchResponse.model_validate(res.json())

    async def aclose(self) -> None:
        await self._http.aclose()
