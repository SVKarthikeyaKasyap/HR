# AegisHR — Reference Multi-Service Architecture (Next.js + FastAPI + PostgreSQL/pgvector)

## Runtime Environment Note
Google AI Studio's live preview container runs a single Node.js runtime on port 3000 (`server.ts` + React + Vite + Cloud SQL PostgreSQL + Firebase Auth + `@google/genai`). It cannot simultaneously host a separate Python FastAPI process or Next.js server in the preview sandbox.

Accordingly:
1. **Root Workspace (`/`)**: Runs the complete, live, interactive AegisHR platform backed by **Cloud SQL PostgreSQL + pgvector**, **Firebase Auth**, **TOTP MFA**, **Zero-Trust IP/CIDR Network Security Center**, and **Google Gemini RAG**.
2. **`/ai-hr-operations/` (this directory)**: Contains the full standalone **Next.js App Router + Python FastAPI + SQLAlchemy 2.x + Alembic + PostgreSQL RLS + Argon2id + Docker Compose** deployment bundle ready for Vercel (frontend), Render / Cloud Run (backend), and Managed PostgreSQL with `pgvector`.

## Quick Start (Docker Compose)
```bash
cp .env.example .env
docker compose up --build
```
