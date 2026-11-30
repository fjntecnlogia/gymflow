import { prisma } from '../../lib/prisma'
import { gerarTokenPrimeiroAcesso } from '../auth/auth.service'
import {
  enviarEmail,
  templatePrimeiroAcesso,
  templateNovaVendaAdmin,
} from '../../integrations/email'
import {
  criarAssinaturaCartao,
  criarCheckoutPix,
  obterAssinatura,
  obterPagamento,
  obterPagamentoAssinatura,
  parseReferencia,
  refAcademia,
  refCompra,
  DIAS_POR_PAGAMENTO_PIX,
  PLANO_VALORES,
  type AssinaturaMP,
  type MetodoCobranca,
  type PagamentoMP,
  type PlanoSaas,
} from '../../integrations/mercadopago'

const WEB_URL = process.env.WEB_URL ?? 'https://www.gymflowgestor.com.br'
const ADMIN_LEAD_EMAIL = process.env.ADMIN_LEAD_EMAIL ?? 'contato@gymflowgestor.com.br'

export function gerarSlug(nome: string): string {
  const base =
    nome
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'academia'
  const sufixo = Date.now().toString(36).slice(-5)
  return `${base}-${sufixo}`
}

const addDias = (base: Date, dias: number) => new Date(base.getTime() + dias * 86_400_000)

// ─── Criar cobrança ──────────────────────────────────────────────────────────

/** Cliente novo (sem conta): guarda os dados e devolve o link de pagamento. */
export async function criarCompraPublica(params: {
  plano: PlanoSaas
  metodo: MetodoCobranca
  email: string
  nomeAcademia: string
  nomeContato: string
}): Promise<{ url: string; compraId: string }> {
  const compra = await prisma.compraPendente.create({
    data: {
      plano: params.plano,
      metodo: params.metodo,
      email: params.email,
      nomeAcademia: params.nomeAcademia,
      nomeContato: params.nomeContato,
    },
  })

  try {
    const args = {
      referencia: refCompra(compra.id),
      plano: params.plano,
      email: params.email,
      backUrl: `${WEB_URL}/assinatura-sucesso`,
    }
    const cobranca =
      params.metodo === 'PIX' ? await criarCheckoutPix(args) : await criarAssinaturaCartao(args)
    await prisma.compraPendente.update({ where: { id: compra.id }, data: { mpId: cobranca.id } })
    return { url: cobranca.url, compraId: compra.id }
  } catch (err) {
    await prisma.compraPendente.update({ where: { id: compra.id }, data: { status: 'CANCELADA' } })
    throw err
  }
}

/** Academia que já existe (upgrade de plano ou renovação). */
export async function criarCobrancaAcademia(params: {
  academiaId: string
  plano: PlanoSaas
  metodo: MetodoCobranca
  email: string
  backUrl?: string
}): Promise<{ url: string; id: string }> {
  const args = {
    referencia: refAcademia(params.academiaId, params.plano, params.metodo),
    plano: params.plano,
    email: params.email,
    backUrl: params.backUrl ?? `${WEB_URL}/assinatura-sucesso`,
  }
  return params.metodo === 'PIX' ? criarCheckoutPix(args) : criarAssinaturaCartao(args)
}

// ─── Processar notificações do Mercado Pago ─────────────────────────────────

/**
 * Ponto de entrada do webhook. A notificação é só um "gatilho": consultamos
 * o recurso na API do MP e agimos pelo estado real dele (idempotente).
 */
export async function processarNotificacao(tipo: string, id: string): Promise<void> {
  switch (tipo) {
    case 'subscription_preapproval': {
      await aplicarAssinatura(await obterAssinatura(id))
      break
    }
    case 'subscription_authorized_payment': {
      const cobranca = await obterPagamentoAssinatura(id)
      if (!cobranca.preapproval_id) break
      const sub = await obterAssinatura(cobranca.preapproval_id)
      const recusado = cobranca.payment?.status === 'rejected' || cobranca.status === 'cancelled'
      await aplicarAssinatura(sub, { cobrancaRecusada: recusado })
      break
    }
    case 'payment': {
      await aplicarPagamento(await obterPagamento(id))
      break
    }
    default:
      break // outros tópicos (merchant_order etc.) não interessam
  }
}

async function resolverAcademiaId(ref: ReturnType<typeof parseReferencia>): Promise<string | null> {
  if (!ref) return null
  if (ref.tipo === 'academia') return ref.academiaId
  const compra = await prisma.compraPendente.findUnique({ where: { id: ref.compraId } })
  return compra?.academiaId ?? null
}

async function mesclarConfig(academiaId: string, extra: Record<string, unknown>) {
  const atual = await prisma.academia.findUnique({ where: { id: academiaId } })
  return { ...((atual?.configuracoes as any) ?? {}), ...extra }
}

/** Assinatura de cartão (preapproval). */
async function aplicarAssinatura(sub: AssinaturaMP, opts: { cobrancaRecusada?: boolean } = {}) {
  const ref = parseReferencia(sub.external_reference)
  if (!ref) {
    console.warn(`[Billing] assinatura ${sub.id} sem referência válida — ignorada`)
    return
  }

  if (sub.status === 'authorized' && !opts.cobrancaRecusada) {
    if (ref.tipo === 'compra') {
      await ativarCompra(ref.compraId, { metodo: 'CARTAO', mpId: sub.id })
      // Compra já processada antes (ex.: voltou a pagar depois de INADIMPLENTE):
      // a assinatura está autorizada agora, então a academia volta a ficar ativa.
      const academiaId = await resolverAcademiaId(ref)
      if (academiaId) {
        await prisma.academia.updateMany({
          where: { id: academiaId, status: { not: 'ATIVO' } },
          data: { status: 'ATIVO' },
        })
      }
    } else {
      await prisma.academia.update({
        where: { id: ref.academiaId },
        data: {
          status: 'ATIVO',
          planoSaas: ref.plano,
          trialExpiraEm: null,
          configuracoes: await mesclarConfig(ref.academiaId, {
            mpMetodo: 'CARTAO',
            mpSubscriptionId: sub.id,
          }),
        },
      })
    }
    return
  }

  const academiaId = await resolverAcademiaId(ref)

  if (sub.status === 'cancelled') {
    if (academiaId) {
      await prisma.academia.update({ where: { id: academiaId }, data: { status: 'CANCELADO' } })
      console.log(`[Billing] academia ${academiaId} → CANCELADO`)
    } else if (ref.tipo === 'compra') {
      await prisma.compraPendente.updateMany({
        where: { id: ref.compraId, status: 'PENDENTE' },
        data: { status: 'CANCELADA' },
      })
    }
    return
  }

  if ((sub.status === 'paused' || opts.cobrancaRecusada) && academiaId) {
    await prisma.academia.update({ where: { id: academiaId }, data: { status: 'INADIMPLENTE' } })
    console.log(`[Billing] academia ${academiaId} → INADIMPLENTE`)
  }
}

/** Pagamento avulso (PIX). Cartão é tratado via assinatura. */
async function aplicarPagamento(pg: PagamentoMP) {
  if (pg.status !== 'approved') return
  const ref = parseReferencia(pg.external_reference)
  if (!ref) return

  if (ref.tipo === 'compra') {
    const compra = await prisma.compraPendente.findUnique({ where: { id: ref.compraId } })
    if (!compra || compra.metodo !== 'PIX') return // cartão: ativa pelo evento da assinatura
    await ativarCompra(ref.compraId, { metodo: 'PIX', mpId: String(pg.id) })
    return
  }

  if (ref.metodo !== 'PIX') return
  const academia = await prisma.academia.findUnique({ where: { id: ref.academiaId } })
  if (!academia) return
  const cfg = (academia.configuracoes as any) ?? {}
  // Soma 31 dias a partir do vencimento atual (ou de hoje, se já venceu)
  const venc = cfg.planoExpiraEm ? new Date(cfg.planoExpiraEm) : new Date(0)
  if (cfg.ultimoPagamentoPixId === String(pg.id)) return // notificação repetida
  const base = venc.getTime() > Date.now() ? venc : new Date()
  await prisma.academia.update({
    where: { id: academia.id },
    data: {
      status: 'ATIVO',
      planoSaas: ref.plano,
      trialExpiraEm: null,
      configuracoes: {
        ...cfg,
        mpMetodo: 'PIX',
        planoExpiraEm: addDias(base, DIAS_POR_PAGAMENTO_PIX).toISOString(),
        ultimoPagamentoPixId: String(pg.id),
      },
    },
  })
  console.log(`[Billing] PIX renovado: academia=${academia.id} plano=${ref.plano}`)
}

/**
 * Cria academia + dono quando o primeiro pagamento é confirmado.
 * Idempotente: só a primeira notificação "reivindica" a compra.
 */
export async function ativarCompra(
  compraId: string,
  info: { metodo: MetodoCobranca; mpId: string },
): Promise<void> {
  const claim = await prisma.compraPendente.updateMany({
    where: { id: compraId, status: 'PENDENTE' },
    data: { status: 'PROCESSANDO' },
  })
  if (claim.count === 0) return // já processada (ou em andamento)

  const compra = await prisma.compraPendente.findUniqueOrThrow({ where: { id: compraId } })
  const plano = compra.plano as PlanoSaas

  try {
    const existente = await prisma.academia.findUnique({ where: { email: compra.email } })
    if (existente) {
      await prisma.compraPendente.update({
        where: { id: compraId },
        data: { status: 'DUPLICADA', mpId: info.mpId, academiaId: existente.id },
      })
      console.error(
        `[Billing] compra ${compraId} paga, mas já existe academia com o e-mail ${compra.email} — revisar manualmente`,
      )
      enviarEmail({
        to: ADMIN_LEAD_EMAIL,
        subject: `⚠️ Pagamento recebido para e-mail já cadastrado: ${compra.email}`,
        html: `<p>O pagamento <b>${info.mpId}</b> (${plano}, ${info.metodo}) foi aprovado, mas já existe uma academia com o e-mail ${compra.email}. Verifique no painel do Mercado Pago e na base antes de reembolsar ou vincular.</p>`,
      }).catch(() => {})
      return
    }

    const { academia, usuario } = await prisma.$transaction(async (tx) => {
      const academia = await tx.academia.create({
        data: {
          nome: compra.nomeAcademia,
          email: compra.email,
          slug: gerarSlug(compra.nomeAcademia),
          planoSaas: plano,
          status: 'ATIVO',
          configuracoes: {
            source: 'public_signup',
            mpMetodo: info.metodo,
            ...(info.metodo === 'CARTAO'
              ? { mpSubscriptionId: info.mpId }
              : {
                  planoExpiraEm: addDias(new Date(), DIAS_POR_PAGAMENTO_PIX).toISOString(),
                  ultimoPagamentoPixId: info.mpId,
                }),
          },
        },
      })
      const usuario = await tx.usuario.create({
        data: {
          academiaId: academia.id,
          supabaseId: null,
          nome: compra.nomeContato,
          email: compra.email,
          role: 'DONO',
          ativo: true,
        },
      })
      await tx.compraPendente.update({
        where: { id: compraId },
        data: { status: 'PROCESSADA', mpId: info.mpId, academiaId: academia.id },
      })
      return { academia, usuario }
    })

    const token = await gerarTokenPrimeiroAcesso(usuario.id)
    const link = `${WEB_URL}/criar-senha?token=${token}`

    enviarEmail({
      to: compra.email,
      subject: '✅ Bem-vindo(a) ao GymFlow Gestor — crie sua senha',
      html: templatePrimeiroAcesso({
        nomeContato: compra.nomeContato,
        nomeAcademia: compra.nomeAcademia,
        plano,
        link,
      }),
    }).catch((e) => console.error('[Billing] email cliente:', e?.message))

    enviarEmail({
      to: ADMIN_LEAD_EMAIL,
      subject: `💰 Nova venda: ${compra.nomeAcademia} (${plano})`,
      html: templateNovaVendaAdmin({
        nomeContato: compra.nomeContato,
        nomeAcademia: compra.nomeAcademia,
        email: compra.email,
        plano,
        valor: PLANO_VALORES[plano],
        pagamentoId: info.mpId,
        metodo: info.metodo,
      }),
      replyTo: compra.email,
    }).catch((e) => console.error('[Billing] email admin:', e?.message))

    console.log(`[Billing] venda OK: academia=${academia.id} plano=${plano} metodo=${info.metodo}`)
  } catch (err) {
    // Libera a compra para o Mercado Pago poder reenviar a notificação
    await prisma.compraPendente
      .updateMany({ where: { id: compraId, status: 'PROCESSANDO' }, data: { status: 'PENDENTE' } })
      .catch(() => {})
    throw err
  }
}
