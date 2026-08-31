# GymFlow Gestor — Runbook de Demonstração / Reativação

> Contexto: a infraestrutura de produção no Railway foi **desligada e deletada**
> (ago/2026) porque o sistema não tinha usuários ativos. O banco estava vazio,
> então nada foi perdido — **todo o produto vive neste repositório**.
> Este runbook explica como subir o GymFlow do zero para uma demonstração,
> avaliação de venda ou reativação em produção.

---

## 1. Demo local no PC (custo zero) — RECOMENDADO para demonstrações

Pré-requisito: [Docker Desktop](https://www.docker.com/products/docker-desktop/) instalado.

```bash
git clone https://github.com/fjntecnlogia/gymflow.git
cd gymflow
docker compose -f docker-compose.demo.yml up --build
```

Primeira execução demora alguns minutos (build da API + install do Next.js).
Quando estabilizar:

| O quê | URL | Credenciais |
|---|---|---|
| Painel da academia (web) | http://localhost:3000 | `demo@gymflow.local` / `Demo1234!` |
| API + Swagger | http://localhost:3001/docs | — |
| Login de aluno (app mobile) | — | `aluno@gymflow.local` / `Aluno1234!` |

O seed (`apps/api/prisma/seeds/demo-local.ts`) cria automaticamente uma academia
fictícia com 12 alunos, 3 planos, matrículas ativas/vencidas, 3 meses de
histórico de pagamentos e registros de acesso (QR Code e biometria) dos últimos
14 dias — o dashboard abre "vivo", com KPIs e gráficos populados.

**Comandos úteis:**

```bash
# Parar (mantém os dados)
docker compose -f docker-compose.demo.yml down

# Resetar tudo do zero (apaga banco da demo)
docker compose -f docker-compose.demo.yml down -v

# Rodar o seed de novo manualmente (é idempotente)
docker compose -f docker-compose.demo.yml exec api npx tsx prisma/seeds/demo-local.ts
```

### O que funciona na demo local

- ✅ Login, dashboard com KPIs, gestão de alunos, planos, matrículas
- ✅ Pagamentos (listagem/histórico), controle de acesso, QR Code de aluno
- ✅ Swagger com todos os endpoints

### O que fica desligado (integrações externas)

| Integração | Por quê | Como ativar se precisar |
|---|---|---|
| WhatsApp (Evolution/Baileys) | precisa de instância e número | configurar `EVOLUTION_*` |
| Biometria facial | precisa de CompreFace ou AWS Rekognition | subir CompreFace ou configurar `AWS_*` |
| PIX (Efí) / Cartão (Stripe) | precisa de credenciais reais | configurar `EFI_*` / `STRIPE_*` |
| E-mail (Resend) | precisa de API key | configurar `RESEND_API_KEY` |

Para uma demonstração comercial, nada disso é necessário — as telas existem e
podem ser mostradas; apenas o disparo real fica inerte.

---

## 2. Reativar em produção (Railway ou similar)

A arquitetura original era: **9 serviços no Railway** — `gymflow` (API),
`gymflow-db` (Postgres), `gymflow-redis`, `evolution-api` (WhatsApp) e
5 serviços do CompreFace (`-core`, `-api`, `-fe`, `-db`, `-admin`).

> ⚠️ Lição da fatura de US$ 64: o CompreFace sozinho consumia ~6 GB de RAM
> 24/7 (~US$ 60/mês). **Só suba o CompreFace se a biometria for exigida** —
> ou use AWS Rekognition (pago por chamada), que o código já suporta (`AWS_*`).

Passos mínimos (Railway):

1. Criar projeto novo → adicionar **PostgreSQL** e **Redis** do catálogo.
2. Adicionar serviço a partir do repo GitHub `fjntecnlogia/gymflow`
   - Root Directory: `apps/api` (usa `apps/api/Dockerfile` automaticamente)
   - O start já roda `prisma db push` (schema é criado sozinho no primeiro boot).
3. Variáveis mínimas da API: `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`
   (32+ chars), `NODE_ENV=production`, `API_URL`, `WEB_URL`.
   Lista completa: `.env.example` na raiz.
4. Web no Vercel: importar o repo, Root Directory `apps/web`,
   `NEXT_PUBLIC_API_URL` apontando pra URL da API.
5. Rodar o seed demo se quiser dados fictícios:
   `npx tsx prisma/seeds/demo-local.ts` (shell do serviço da API).

Custo estimado sem CompreFace: **~US$ 5–10/mês** (API + Postgres + Redis leves).

### Controle de custo (não repetir o susto)

- Definir **Usage Limit** no workspace (ex.: US$ 15).
- Definir **Resource Limits** por serviço (API: 512 MB; workers: 256 MB).
- Conferir a aba **Metrics → Memory** de cada serviço após o deploy.

---

## 3. Domínios

- `gymflowgestor.com.br` — Registro.br, DNS no Cloudflare.
- Em caso de venda, o domínio se transfere de forma independente da infra;
  os apontamentos (`api.` → Railway, raiz/`www` → Vercel) são recriados em minutos.
