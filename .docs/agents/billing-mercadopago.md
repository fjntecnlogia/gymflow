# 💳 Cobrança dos planos SaaS — Mercado Pago

Substitui o Stripe na venda dos planos do GymFlow (Starter R$ 197, Pro R$ 397, Enterprise R$ 797).
O Stripe continua no código só para as mensalidades que as academias cobram dos alunos (módulo `pagamentos`).

## Como funciona
| Forma | API do Mercado Pago | Renovação |
|---|---|---|
| **Cartão** | Assinaturas (`POST /preapproval`) | Automática, todo mês |
| **PIX** | Checkout Pro (`POST /checkout/preferences`, só PIX) | Job diário envia link por e-mail 5 dias antes do vencimento (`jobs/renovacao-pix.ts`); pagamento aprovado soma 31 dias |

Fluxo de venda (cliente novo):
1. `/planos-saas` → `POST /billing/checkout-publico { plano, metodo, email, nomeAcademia, nomeContato }`
2. A API grava uma `CompraPendente` e devolve o link do Mercado Pago (`external_reference = compra:<id>`).
3. O cliente paga. O Mercado Pago chama `POST /billing/webhook`.
4. A API **re-consulta** o recurso no Mercado Pago (nunca confia só no corpo da notificação) e, se aprovado, cria Academia + usuário DONO e envia o e-mail de primeiro acesso. É idempotente (notificação repetida não duplica).

Estados da academia: cartão autorizado/cobrança aprovada → `ATIVO`; cobrança recusada ou assinatura pausada → `INADIMPLENTE`; assinatura cancelada → `CANCELADO`; PIX vencido há mais de 3 dias → `INADIMPLENTE`.

## Configuração (uma vez)
1. Mercado Pago → **Suas integrações** → criar aplicação → copiar o **Access Token de produção** → variável `MP_ACCESS_TOKEN` no Render.
2. Na mesma aplicação → **Webhooks** → modo produção:
   - URL: `https://api.gymflowgestor.com.br/billing/webhook`
   - Eventos: **Pagamentos**, **Planos e assinaturas** (`subscription_preapproval`, `subscription_authorized_payment`)
   - Copiar a **Assinatura secreta** → variável `MP_WEBHOOK_SECRET` no Render.
3. Variáveis de ambiente no Render: `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `API_URL` (já existe), `WEB_URL` (já existe).

## Pontos de atenção
- `MP_WEBHOOK_SECRET` vazio = a API aceita qualquer notificação (os dados continuam sendo re-consultados, mas configure o segredo em produção).
- Pagamento aprovado para um e-mail que já tem conta marca a compra como `DUPLICADA` e avisa o admin por e-mail — não cria outra conta.
- Cancelamento de assinatura de cartão é feito pelo cliente em mercadopago.com.br/subscriptions (rota `GET /billing/portal`).
- Tabela nova: `compras_pendentes` (`CompraPendente`), criada pelo `prisma db push` no deploy.
