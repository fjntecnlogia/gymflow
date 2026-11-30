import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authMiddleware } from '../../middleware/auth.middleware'
import { prisma } from '../../lib/prisma'
import { PLANO_VALORES, validarAssinaturaWebhook } from '../../integrations/mercadopago'
import {
  criarCompraPublica,
  criarCobrancaAcademia,
  processarNotificacao,
} from './billing.service'

const planoSchema = z.enum(['STARTER', 'PRO', 'ENTERPRISE'])
const metodoSchema = z.enum(['CARTAO', 'PIX'])

// Painel do cliente para gerenciar/cancelar assinatura de cartão no Mercado Pago
const MP_GERENCIAR_ASSINATURAS = 'https://www.mercadopago.com.br/subscriptions'

export async function billingRoutes(app: FastifyInstance) {
  // ─── Webhook Mercado Pago (sem auth) ──────────────────────────────────────
  // O MP envia { type, data: { id } } (e ?data.id=&type= na query).
  // Também aceita o formato antigo (IPN): ?topic=payment&id=123.
  app.post('/webhook', async (req, reply) => {
    const body = (req.body ?? {}) as any
    const query = (req.query ?? {}) as Record<string, string>

    const tipo: string = body.type ?? query.type ?? query.topic ?? ''
    const dataId: string = String(body.data?.id ?? query['data.id'] ?? query.id ?? '')

    const assinaturaOk = validarAssinaturaWebhook({
      xSignature: req.headers['x-signature'] as string | undefined,
      xRequestId: req.headers['x-request-id'] as string | undefined,
      dataId: query['data.id'] ?? (body.data?.id ? String(body.data.id) : undefined),
    })
    if (!assinaturaOk) {
      return reply.status(401).send({ error: 'Assinatura inválida' })
    }

    if (!tipo || !dataId) return reply.status(200).send({ received: true })

    try {
      await processarNotificacao(tipo, dataId)
    } catch (err: any) {
      console.error(`[Billing] falha ao processar ${tipo}/${dataId}:`, err?.message)
      // 500 → o Mercado Pago reenvia a notificação depois
      return reply.status(500).send({ error: 'Falha ao processar notificação' })
    }
    return reply.status(200).send({ received: true })
  })

  // ─── Checkout PÚBLICO (sem auth) ─────────────────────────────────────────
  //
  // Usado por cliente novo em /planos-saas. Guarda os dados em CompraPendente
  // e devolve o link do Mercado Pago (cartão recorrente ou PIX). A academia
  // e o usuário são criados quando o pagamento for confirmado (webhook).
  app.post('/checkout-publico', {
    config: {
      rateLimit: {
        max: 3,
        timeWindow: '5 minutes',
        keyGenerator: (req) => req.ip,
        errorResponseBuilder: () => ({
          statusCode: 429,
          error: 'Too Many Requests',
          message: 'Muitas tentativas. Aguarde alguns minutos.',
        }),
      },
    },
  }, async (req, reply) => {
    const parsed = z.object({
      plano: planoSchema,
      metodo: metodoSchema.default('CARTAO'),
      email: z.string().trim().toLowerCase().email('E-mail inválido'),
      nomeAcademia: z.string().trim().min(2, 'Nome da academia muito curto').max(120),
      nomeContato: z.string().trim().min(2, 'Nome do contato muito curto').max(120),
    }).safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos' })
    }
    const body = parsed.data

    // Bloqueia se já existe academia com esse e-mail (evita conta duplicada)
    const existente = await prisma.academia.findUnique({ where: { email: body.email } })
    if (existente) {
      return reply.status(409).send({
        error: 'Já existe uma conta com este e-mail. Faça login em vez de criar nova.',
      })
    }

    try {
      const { url, compraId } = await criarCompraPublica({
        plano: body.plano,
        metodo: body.metodo,
        email: body.email,
        nomeAcademia: body.nomeAcademia,
        nomeContato: body.nomeContato,
      })
      return { url, compraId }
    } catch (err: any) {
      console.error('[Billing] checkout-publico:', err?.message)
      return reply.status(502).send({
        error: 'Não foi possível iniciar o pagamento agora. Tente novamente em instantes.',
      })
    }
  })

  // ─── Rotas protegidas (preHandler por rota — não usar addHook global aqui,
  //     porque ele se aplicaria também a /webhook e /checkout-publico) ────────

  // Contratar / trocar de plano (academia já cadastrada)
  app.post('/checkout', { preHandler: authMiddleware }, async (req, reply) => {
    const academiaId = (req as any).academiaId
    const { plano, metodo } = z.object({
      plano: planoSchema,
      metodo: metodoSchema.default('CARTAO'),
    }).parse(req.body)

    const academia = await prisma.academia.findUnique({ where: { id: academiaId } })
    if (!academia) return reply.status(404).send({ error: 'Academia não encontrada' })

    try {
      const cobranca = await criarCobrancaAcademia({
        academiaId,
        plano,
        metodo,
        email: academia.email,
      })
      return { url: cobranca.url }
    } catch (err: any) {
      console.error('[Billing] checkout:', err?.message)
      return reply.status(502).send({ error: 'Não foi possível iniciar o pagamento agora.' })
    }
  })

  // Gerenciar assinatura: cartão → painel do Mercado Pago; PIX → novo link de pagamento
  app.get('/portal', { preHandler: authMiddleware }, async (req, reply) => {
    const academiaId = (req as any).academiaId
    const academia = await prisma.academia.findUnique({ where: { id: academiaId } })
    if (!academia) return reply.status(404).send({ error: 'Academia não encontrada' })
    const cfg = (academia.configuracoes as any) ?? {}

    if (cfg.mpMetodo === 'CARTAO' && cfg.mpSubscriptionId) {
      return { url: MP_GERENCIAR_ASSINATURAS }
    }
    if (cfg.mpMetodo === 'PIX') {
      try {
        const cobranca = await criarCobrancaAcademia({
          academiaId,
          plano: academia.planoSaas as any,
          metodo: 'PIX',
          email: academia.email,
        })
        return { url: cobranca.url }
      } catch (err: any) {
        console.error('[Billing] portal PIX:', err?.message)
        return reply.status(502).send({ error: 'Não foi possível gerar o pagamento agora.' })
      }
    }
    return reply.status(400).send({ error: 'Sem assinatura ativa. Assine um plano primeiro.' })
  })

  // Status da assinatura atual
  app.get('/status', { preHandler: authMiddleware }, async (req) => {
    const academiaId = (req as any).academiaId
    const academia = await prisma.academia.findUnique({ where: { id: academiaId } })
    const cfg = (academia?.configuracoes as any) ?? {}
    const plano = (academia?.planoSaas ?? 'STARTER') as keyof typeof PLANO_VALORES

    return {
      plano,
      status: academia?.status,
      metodo: cfg.mpMetodo ?? null,
      assinaturaId: cfg.mpSubscriptionId ?? null,
      proximoVencimento: cfg.mpMetodo === 'PIX' ? cfg.planoExpiraEm ?? null : null,
      valor: PLANO_VALORES[plano],
    }
  })

  // MRR para admin SaaS (calculado a partir das academias ativas)
  app.get('/mrr', { preHandler: authMiddleware }, async (req, reply) => {
    const role = (req as any).role
    if (role !== 'SUPER_ADMIN') return reply.status(403).send({ error: 'Apenas admins' })

    const ativas = await prisma.academia.findMany({
      where: { status: 'ATIVO' },
      select: { id: true, planoSaas: true, configuracoes: true },
    })
    const assinaturas = ativas.map((a) => {
      const cfg = (a.configuracoes as any) ?? {}
      return {
        academiaId: a.id,
        plano: a.planoSaas,
        metodo: cfg.mpMetodo ?? null,
        valor: PLANO_VALORES[a.planoSaas as keyof typeof PLANO_VALORES] ?? 0,
        proximaCobranca: cfg.mpMetodo === 'PIX' ? cfg.planoExpiraEm ?? null : null,
      }
    })
    return {
      mrr: assinaturas.reduce((s, a) => s + a.valor, 0),
      assinaturasAtivas: assinaturas.length,
      assinaturas,
    }
  })
}
