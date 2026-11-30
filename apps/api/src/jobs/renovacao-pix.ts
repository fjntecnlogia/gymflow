import dayjs from 'dayjs'
import { prisma } from '../lib/prisma'
import { criarCobrancaAcademia } from '../modules/billing/billing.service'
import { enviarEmail, templateRenovacaoPix } from '../integrations/email'
import { PLANO_VALORES } from '../integrations/mercadopago'

const AVISAR_DIAS_ANTES = 5 // começa a lembrar 5 dias antes do vencimento
const REPETIR_A_CADA_DIAS = 3 // reenvia o lembrete a cada 3 dias
const CARENCIA_DIAS = 3 // depois de vencido + 3 dias → INADIMPLENTE

/**
 * Academias que pagam por PIX não têm cobrança automática: a cada mês
 * mandamos um link novo de pagamento por e-mail e, se não pagarem, passam
 * para INADIMPLENTE. O pagamento aprovado renova +31 dias (webhook).
 */
export async function processarRenovacoesPix() {
  const academias = await prisma.academia.findMany({
    where: {
      status: { in: ['ATIVO', 'INADIMPLENTE'] },
      configuracoes: { path: ['mpMetodo'], equals: 'PIX' },
    },
  })

  let enviados = 0
  for (const a of academias) {
    const cfg = (a.configuracoes as any) ?? {}
    if (!cfg.planoExpiraEm) continue

    const vence = dayjs(cfg.planoExpiraEm)
    const diasParaVencer = vence.startOf('day').diff(dayjs().startOf('day'), 'day')

    // 1) Lembrete com link de pagamento
    if (diasParaVencer <= AVISAR_DIAS_ANTES) {
      const ultimo = cfg.renovacaoEnviadaEm ? dayjs(cfg.renovacaoEnviadaEm) : null
      if (!ultimo || dayjs().diff(ultimo, 'day') >= REPETIR_A_CADA_DIAS) {
        try {
          const plano = a.planoSaas as keyof typeof PLANO_VALORES
          const cobranca = await criarCobrancaAcademia({
            academiaId: a.id,
            plano,
            metodo: 'PIX',
            email: a.email,
          })
          const ok = await enviarEmail({
            to: a.email,
            subject:
              diasParaVencer < 0
                ? '⚠️ Seu plano GymFlow Gestor venceu — pague para manter o acesso'
                : `Renove seu plano GymFlow Gestor (vence em ${vence.format('DD/MM')})`,
            html: templateRenovacaoPix({
              nomeAcademia: a.nome,
              plano,
              valor: PLANO_VALORES[plano],
              venceEm: vence.format('DD/MM/YYYY'),
              vencido: diasParaVencer < 0,
              link: cobranca.url,
            }),
          })
          if (ok) {
            enviados++
            await prisma.academia.update({
              where: { id: a.id },
              data: { configuracoes: { ...cfg, renovacaoEnviadaEm: new Date().toISOString() } },
            })
          }
        } catch (err: any) {
          console.error(`[RenovacaoPIX] academia ${a.id}:`, err?.message)
        }
      }
    }

    // 2) Venceu e passou da carência → inadimplente
    if (diasParaVencer < -CARENCIA_DIAS && a.status === 'ATIVO') {
      await prisma.academia.update({ where: { id: a.id }, data: { status: 'INADIMPLENTE' } })
      console.log(`[RenovacaoPIX] academia ${a.id} → INADIMPLENTE (PIX vencido)`)
    }
  }
  console.log(`[RenovacaoPIX] ${academias.length} academias verificadas, ${enviados} lembretes enviados`)
}
