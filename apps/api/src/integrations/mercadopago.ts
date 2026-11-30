import axios, { AxiosInstance } from 'axios'
import crypto from 'crypto'

/**
 * Integração com o Mercado Pago para cobrança dos planos SaaS do GymFlow.
 *
 * - Cartão: Assinaturas (POST /preapproval) — cobrança recorrente mensal.
 * - PIX: Checkout Pro (POST /checkout/preferences) restrito a PIX — pagamento
 *   mensal avulso; a renovação é enviada por e-mail (ver jobs/renovacao-pix.ts).
 *
 * Variáveis de ambiente:
 *   MP_ACCESS_TOKEN    → Access Token de produção (Mercado Pago → Suas integrações)
 *   MP_WEBHOOK_SECRET  → "Assinatura secreta" do webhook (valida x-signature)
 *   API_URL            → URL pública da API (notification_url)
 *   MP_API_BASE        → só para testes (default https://api.mercadopago.com)
 */

export type PlanoSaas = 'STARTER' | 'PRO' | 'ENTERPRISE'
export type MetodoCobranca = 'CARTAO' | 'PIX'

export const PLANO_VALORES: Record<PlanoSaas, number> = {
  STARTER: 197,
  PRO: 397,
  ENTERPRISE: 797,
}

const NOMES_PLANO: Record<PlanoSaas, string> = {
  STARTER: 'Starter',
  PRO: 'Pro',
  ENTERPRISE: 'Enterprise',
}

export const DIAS_POR_PAGAMENTO_PIX = 31

let _http: AxiosInstance | null = null
function http(): AxiosInstance {
  const token = process.env.MP_ACCESS_TOKEN
  if (!token) throw new Error('MP_ACCESS_TOKEN não configurado')
  if (!_http) {
    _http = axios.create({
      baseURL: process.env.MP_API_BASE ?? 'https://api.mercadopago.com',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 15000,
    })
  }
  return _http
}

function erroMP(err: any, contexto: string): Error {
  const d = err?.response?.data
  const msg = d?.message ?? d?.error ?? err?.message ?? 'erro desconhecido'
  return new Error(`[MercadoPago] ${contexto}: ${msg}`)
}

// ─── external_reference ──────────────────────────────────────────────────────
// compra:<id>                        → cliente novo (academia ainda não existe)
// academia:<id>:<PLANO>:<METODO>     → academia existente (upgrade / renovação)
export type Referencia =
  | { tipo: 'compra'; compraId: string }
  | { tipo: 'academia'; academiaId: string; plano: PlanoSaas; metodo: MetodoCobranca }

export const refCompra = (compraId: string) => `compra:${compraId}`
export const refAcademia = (academiaId: string, plano: PlanoSaas, metodo: MetodoCobranca) =>
  `academia:${academiaId}:${plano}:${metodo}`

export function parseReferencia(ref?: string | null): Referencia | null {
  if (!ref) return null
  const p = ref.split(':')
  if (p[0] === 'compra' && p[1]) return { tipo: 'compra', compraId: p[1] }
  if (
    p[0] === 'academia' && p[1] &&
    (p[2] === 'STARTER' || p[2] === 'PRO' || p[2] === 'ENTERPRISE') &&
    (p[3] === 'CARTAO' || p[3] === 'PIX')
  ) {
    return { tipo: 'academia', academiaId: p[1], plano: p[2], metodo: p[3] }
  }
  return null
}

// ─── Criar cobranças ─────────────────────────────────────────────────────────
export async function criarAssinaturaCartao(params: {
  referencia: string
  plano: PlanoSaas
  email: string
  backUrl: string
}): Promise<{ id: string; url: string }> {
  try {
    const { data } = await http().post('/preapproval', {
      reason: `GymFlow Gestor — Plano ${NOMES_PLANO[params.plano]}`,
      external_reference: params.referencia,
      payer_email: params.email,
      back_url: params.backUrl,
      status: 'pending',
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: PLANO_VALORES[params.plano],
        currency_id: 'BRL',
      },
    })
    if (!data?.init_point) throw new Error('resposta sem init_point')
    return { id: String(data.id), url: data.init_point }
  } catch (err: any) {
    throw erroMP(err, 'criar assinatura')
  }
}

export async function criarCheckoutPix(params: {
  referencia: string
  plano: PlanoSaas
  email: string
  backUrl: string
}): Promise<{ id: string; url: string }> {
  const apiUrl = process.env.API_URL ?? 'https://api.gymflowgestor.com.br'
  try {
    const { data } = await http().post('/checkout/preferences', {
      items: [
        {
          id: params.plano,
          title: `GymFlow Gestor — Plano ${NOMES_PLANO[params.plano]} (1 mês)`,
          quantity: 1,
          unit_price: PLANO_VALORES[params.plano],
          currency_id: 'BRL',
        },
      ],
      payer: { email: params.email },
      external_reference: params.referencia,
      notification_url: `${apiUrl}/billing/webhook`,
      back_urls: { success: params.backUrl, pending: params.backUrl, failure: params.backUrl },
      auto_return: 'approved',
      // Só PIX: tira cartão, débito e boleto da tela
      payment_methods: {
        excluded_payment_types: [
          { id: 'credit_card' },
          { id: 'debit_card' },
          { id: 'ticket' },
          { id: 'prepaid_card' },
        ],
      },
    })
    if (!data?.init_point) throw new Error('resposta sem init_point')
    return { id: String(data.id), url: data.init_point }
  } catch (err: any) {
    throw erroMP(err, 'criar checkout PIX')
  }
}

// ─── Consultas (fonte da verdade: sempre re-consultamos a API do MP) ─────────
export interface AssinaturaMP {
  id: string
  status: 'pending' | 'authorized' | 'paused' | 'cancelled' | string
  external_reference?: string
  payer_email?: string
}
export interface PagamentoMP {
  id: number | string
  status: 'approved' | 'pending' | 'in_process' | 'rejected' | 'cancelled' | 'refunded' | 'charged_back' | string
  external_reference?: string
  payment_method_id?: string
}

export async function obterAssinatura(id: string): Promise<AssinaturaMP> {
  try {
    return (await http().get(`/preapproval/${encodeURIComponent(id)}`)).data
  } catch (err: any) {
    throw erroMP(err, `consultar assinatura ${id}`)
  }
}

export async function obterPagamento(id: string): Promise<PagamentoMP> {
  try {
    return (await http().get(`/v1/payments/${encodeURIComponent(id)}`)).data
  } catch (err: any) {
    throw erroMP(err, `consultar pagamento ${id}`)
  }
}

/** Pagamento recorrente de uma assinatura (tópico subscription_authorized_payment). */
export async function obterPagamentoAssinatura(id: string): Promise<{
  preapproval_id?: string
  status?: string
  payment?: { status?: string }
}> {
  try {
    return (await http().get(`/authorized_payments/${encodeURIComponent(id)}`)).data
  } catch (err: any) {
    throw erroMP(err, `consultar cobrança recorrente ${id}`)
  }
}

// ─── Validação da assinatura do webhook (x-signature) ───────────────────────
/**
 * Se MP_WEBHOOK_SECRET estiver definido, exige x-signature válida:
 *   manifest = "id:<data.id minúsculo>;request-id:<x-request-id>;ts:<ts>;"
 *   v1 = HMAC-SHA256(secret, manifest) em hex.
 * Sem o segredo, aceita (as notificações são só um "gatilho": os dados
 * sempre são re-consultados na API do Mercado Pago com o nosso token).
 */
export function validarAssinaturaWebhook(params: {
  xSignature?: string
  xRequestId?: string
  dataId?: string
}): boolean {
  const secret = process.env.MP_WEBHOOK_SECRET
  if (!secret) return true
  if (!params.xSignature) return false

  let ts = ''
  let v1 = ''
  for (const parte of params.xSignature.split(',')) {
    const [k, v] = parte.split('=').map((x) => x?.trim())
    if (k === 'ts') ts = v ?? ''
    if (k === 'v1') v1 = v ?? ''
  }
  if (!ts || !v1) return false

  let manifest = ''
  if (params.dataId) manifest += `id:${params.dataId.toLowerCase()};`
  if (params.xRequestId) manifest += `request-id:${params.xRequestId};`
  manifest += `ts:${ts};`

  const esperado = crypto.createHmac('sha256', secret).update(manifest).digest('hex')
  const a = Buffer.from(esperado)
  const b = Buffer.from(v1)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
