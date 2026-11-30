# GymFlow Gestor — Monorepo Context

SaaS de gestão para academias com QR Code, biometria facial e WhatsApp.

## Agentes do Projeto
| Área | Guia |
|---|---|
| 🔵 Backend API | `.docs/agents/backend.md` |
| 🟢 Frontend Web | `.docs/agents/frontend.md` |
| ⚙️ DevOps/Infra | `.docs/agents/devops.md` |
| 🏗️ Arquitetura | `.docs/agents/architecture.md` |
| 📣 Marketing | `.docs/agents/marketing.md` |

## Monorepo (Turborepo)
```
apps/
  api/      ← Fastify API (Render)
  web/      ← Next.js (Vercel, projeto `gymflow-web`)
  mobile/   ← React Native (Expo)
packages/   ← shared types/utils
```

## URLs de Produção
- **Web (canônico)**: `https://gymflowgestor.com.br`
- **API (canônico)**: `https://api.gymflowgestor.com.br`
- **Web (Vercel native)**: `https://web-gules-phi-97.vercel.app` — fallback, não exibir publicamente
- **API (Render native)**: `https://gymflow-api-cm3o.onrender.com` — fallback, não exibir publicamente
- ~~API Railway~~ (`gymflow-production-abf9.up.railway.app`) — desativada em nov/2026 (custo); não usar

> Domínio principal: `gymflowgestor.com.br` (Registro.br, DNS no Cloudflare). Migração em curso — ver `.docs/agents/migration-runbook.md`.

## Regras Globais
- Commits em português, código em inglês
- Nunca commitar `.env` ou segredos
- Sempre testar antes de marcar como feito
- Multi-tenant: sempre filtrar por `academiaId`

## Estado dos Serviços (atualizado 2026-11-30)
| Serviço | Onde | Status |
|---|---|---|
| Web | Vercel (`gymflow-web`) | ✅ Online |
| API (Fastify) | Render (`gymflow-api`, `render.yaml`) | ✅ Online (`/health` 200) |
| PostgreSQL | Supabase (pooler 6543 + `DIRECT_URL` 5432) | ✅ Online — banco novo, vazio |
| Redis (BullMQ) | Render Key Value (`gymflow-redis`) | ✅ Online |
| CompreFace | Railway (antigo) | ⚠️ Não migrado — biometria facial indisponível até recriar |
| WhatsApp | Bridge local + Cloudflare Tunnel | ⚠️ Reconfigurar `WA_LOCAL_SERVER` no Render |
| Stripe / Resend | Variáveis no Render | ⚠️ Pendente preencher |
