import ipaddress
import os
import uuid
from datetime import datetime, timezone
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql+asyncpg://aegis_app:change_me@localhost:5432/aegishr")
engine = create_async_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)

app = FastAPI(title="AegisHR Operations API", version="1.0.0")

allowed_origins = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:3000").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Device-Credential-Id"],
)


def parse_trusted_proxy_cidrs() -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    raw = (os.getenv("TRUSTED_PROXY_CIDRS") or os.getenv("TRUSTED_PROXY_CONFIGURATION") or "").strip()
    if not raw:
        return []
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for entry in [c.strip() for c in raw.split(",") if c.strip()]:
        if entry == "*":
            raise HTTPException(status_code=403, detail="Invalid wildcard trusted proxy configuration.")
        try:
            net = ipaddress.ip_network(entry, strict=False)
        except ValueError:
            raise HTTPException(status_code=403, detail="Malformed trusted proxy CIDR configuration.")
        if net.prefixlen == 0:
            raise HTTPException(status_code=403, detail="Overly broad /0 trusted proxy CIDR is prohibited.")
        networks.append(net)
    return networks


def extract_verified_source_ip(request: Request) -> str:
    if not request.client or not request.client.host:
        raise HTTPException(status_code=403, detail="Peer IP verification unavailable.")
    try:
        peer_ip = ipaddress.ip_address(request.client.host)
    except ValueError:
        raise HTTPException(status_code=403, detail="Invalid peer IP address.")

    trusted_cidrs = parse_trusted_proxy_cidrs()
    if not trusted_cidrs:
        # Unset in development/direct mode: ignore arbitrary X-Forwarded-For headers
        return str(peer_ip)

    is_trusted_proxy = any(peer_ip in net for net in trusted_cidrs)
    if not is_trusted_proxy:
        return str(peer_ip)

    xff = request.headers.get("x-forwarded-for", "").strip()
    if not xff:
        return str(peer_ip)

    hops = [h.strip() for h in xff.split(",") if h.strip()]
    for hop in reversed(hops):
        try:
            hop_ip = ipaddress.ip_address(hop)
        except ValueError:
            raise HTTPException(status_code=403, detail="Malformed X-Forwarded-For hop.")
        if not any(hop_ip in net for net in trusted_cidrs):
            return str(hop_ip)

    raise HTTPException(status_code=403, detail="No verifiable client IP hop in X-Forwarded-For.")


async def get_rls_session(
    request: Request,
    x_user_id: str | None = Header(default=None),
    x_user_role: str | None = Header(default=None),
) -> AsyncSession:
    async with SessionLocal() as session:
        async with session.begin():
            if x_user_id and x_user_role:
                await session.execute(
                    text("SELECT set_config('app.current_user_id', :uid, true), set_config('app.current_role', :role, true)"),
                    {"uid": x_user_id, "role": x_user_role},
                )
            yield session


@app.get("/health")
async def health():
    return {"status": "ok", "timestamp": datetime.now(timezone.utc).isoformat()}


@app.get("/ready")
async def ready():
    return {"status": "ready"}


@app.get("/health/database")
async def health_database():
    try:
        async with SessionLocal() as session:
            await session.execute(text("SELECT 1"))
        return {"status": "healthy"}
    except Exception:
        raise HTTPException(status_code=503, detail="Database unavailable")
