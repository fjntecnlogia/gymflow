import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcrypt'
import dayjs from 'dayjs'

// ─────────────────────────────────────────────────────────────────────────────
// Seed: demo local completa (docker-compose.demo.yml).
//
// Cria uma academia fictícia com dono, planos, alunos, matrículas,
// pagamentos e registros de acesso — o suficiente pro dashboard e as
// telas principais ficarem "vivas" numa demonstração/venda.
//
// Idempotente: usa upsert com IDs fixos, pode rodar quantas vezes quiser.
//
// Como rodar manualmente:
//   npx tsx prisma/seeds/demo-local.ts
//
// Credenciais criadas:
//   Painel web  → demo@gymflow.local  / Demo1234!
//   App aluno   → aluno@gymflow.local / Aluno1234!
// ─────────────────────────────────────────────────────────────────────────────

const prisma = new PrismaClient()

const SLUG = 'academia-demo'
const DONO_EMAIL = 'demo@gymflow.local'
const DONO_SENHA = 'Demo1234!'
const ALUNO_DEMO_EMAIL = 'aluno@gymflow.local'
const ALUNO_DEMO_SENHA = 'Aluno1234!'

const NOMES_ALUNOS = [
  'Ana Souza',
  'Bruno Lima',
  'Carla Mendes',
  'Diego Ferreira',
  'Elaine Castro',
  'Felipe Rocha',
  'Gabriela Nunes',
  'Henrique Alves',
  'Isabela Martins',
  'João Pedro Costa',
  'Karen Oliveira',
  'Lucas Barbosa',
]

async function main() {
  console.log('🌱 Seed demo-local: iniciando...')

  // 1. Academia
  const academia = await prisma.academia.upsert({
    where: { slug: SLUG },
    create: {
      nome: 'Academia Demo GymFlow',
      slug: SLUG,
      email: 'academia@gymflow.local',
      telefone: '65999990000',
      planoSaas: 'PRO',
      status: 'ATIVO',
    },
    update: { status: 'ATIVO' },
  })

  // 2. Dono (login do painel web)
  const donoSenhaHash = await bcrypt.hash(DONO_SENHA, 10)
  await prisma.usuario.upsert({
    where: { academiaId_email: { academiaId: academia.id, email: DONO_EMAIL } },
    create: {
      academiaId: academia.id,
      nome: 'Dono Demo',
      email: DONO_EMAIL,
      role: 'DONO',
      ativo: true,
      senhaHash: donoSenhaHash,
      onboardingConcluido: true,
      onboardingConcluidoEm: new Date(),
    },
    update: { senhaHash: donoSenhaHash, ativo: true },
  })

  // 3. Planos
  const planosDef = [
    { id: 'demo-plano-mensal', nome: 'Mensal', valor: 99.9, duracaoDias: 30, tipo: 'MENSAL' as const },
    { id: 'demo-plano-trimestral', nome: 'Trimestral', valor: 269.9, duracaoDias: 90, tipo: 'TRIMESTRAL' as const },
    { id: 'demo-plano-anual', nome: 'Anual', valor: 899.9, duracaoDias: 365, tipo: 'ANUAL' as const },
  ]
  for (const p of planosDef) {
    await prisma.plano.upsert({
      where: { id: p.id },
      create: {
        id: p.id,
        academiaId: academia.id,
        nome: p.nome,
        descricao: `Plano ${p.nome} — acesso ilimitado`,
        valor: p.valor,
        duracaoDias: p.duracaoDias,
        tipo: p.tipo,
        ativo: true,
      },
      update: {},
    })
  }

  // 4. Alunos + matrículas + pagamentos
  const alunoSenhaHash = await bcrypt.hash(ALUNO_DEMO_SENHA, 10)

  for (let i = 0; i < NOMES_ALUNOS.length; i++) {
    const nome = NOMES_ALUNOS[i]
    const email =
      i === 0 ? ALUNO_DEMO_EMAIL : `${nome.split(' ')[0].toLowerCase()}.demo${i}@gymflow.local`

    // Distribuição: 9 ativos, 2 inadimplentes, 1 cancelado
    const statusAluno = i < 9 ? 'ATIVO' : i < 11 ? 'INADIMPLENTE' : 'CANCELADO'
    const plano = planosDef[i % planosDef.length]

    const aluno = await prisma.aluno.upsert({
      where: { academiaId_email: { academiaId: academia.id, email } },
      create: {
        academiaId: academia.id,
        nome,
        email,
        telefone: `659999${String(10000 + i).slice(-5)}`,
        status: statusAluno,
        senhaHash: i === 0 ? alunoSenhaHash : null,
        qrCodeToken: `demo-qr-${i}`,
      },
      update: { status: statusAluno },
    })

    // Matrícula: ativos vencem no futuro, inadimplentes/cancelados no passado
    const dataInicio = dayjs().subtract(2 + (i % 6), 'month')
    const dataVencimento =
      statusAluno === 'ATIVO'
        ? dayjs().add(3 + (i * 2) % 25, 'day')
        : dayjs().subtract(10 + i, 'day')

    await prisma.matricula.upsert({
      where: { id: `demo-mat-${i}` },
      create: {
        id: `demo-mat-${i}`,
        academiaId: academia.id,
        alunoId: aluno.id,
        planoId: plano.id,
        dataInicio: dataInicio.toDate(),
        dataVencimento: dataVencimento.toDate(),
        valorPago: plano.valor,
        status: statusAluno === 'ATIVO' ? 'ATIVA' : statusAluno === 'CANCELADO' ? 'CANCELADA' : 'VENCIDA',
      },
      update: {
        dataVencimento: dataVencimento.toDate(),
        status: statusAluno === 'ATIVO' ? 'ATIVA' : statusAluno === 'CANCELADO' ? 'CANCELADA' : 'VENCIDA',
      },
    })

    // Pagamentos: 3 meses de histórico pago + pendência pros inadimplentes
    for (let m = 0; m < 3; m++) {
      const venc = dayjs().subtract(m, 'month').date(5)
      const pago = !(statusAluno !== 'ATIVO' && m === 0)
      await prisma.pagamento.upsert({
        where: { id: `demo-pag-${i}-${m}` },
        create: {
          id: `demo-pag-${i}-${m}`,
          academiaId: academia.id,
          alunoId: aluno.id,
          matriculaId: `demo-mat-${i}`,
          valor: plano.valor,
          metodo: i % 3 === 0 ? 'PIX' : i % 3 === 1 ? 'CARTAO_CREDITO' : 'DINHEIRO',
          status: pago ? 'PAGO' : 'VENCIDO',
          dataVencimento: venc.toDate(),
          dataPagamento: pago ? venc.add(1, 'day').toDate() : null,
          descricao: `Mensalidade ${plano.nome} — ${venc.format('MM/YYYY')}`,
        },
        update: {},
      })
    }

    // Registros de acesso: frequência nos últimos 14 dias pros ativos
    if (statusAluno === 'ATIVO') {
      for (let d = 0; d < 14; d++) {
        // Cada aluno treina ~metade dos dias, em horários variados
        if ((i + d) % 2 !== 0) continue
        const quando = dayjs()
          .subtract(d, 'day')
          .hour(6 + ((i * 3 + d) % 15))
          .minute((i * 7 + d * 11) % 60)
        await prisma.registroAcesso.upsert({
          where: { id: `demo-acesso-${i}-${d}` },
          create: {
            id: `demo-acesso-${i}-${d}`,
            academiaId: academia.id,
            alunoId: aluno.id,
            tipo: i % 2 === 0 ? 'QR_CODE' : 'BIOMETRIA',
            resultado: 'LIBERADO',
            criadoEm: quando.toDate(),
          },
          update: {},
        })
      }
    }
  }

  console.log('✅ Seed demo-local concluído!')
  console.log('')
  console.log('   Painel web  → http://localhost:3000')
  console.log(`   Login dono  → ${DONO_EMAIL} / ${DONO_SENHA}`)
  console.log(`   Login aluno → ${ALUNO_DEMO_EMAIL} / ${ALUNO_DEMO_SENHA}`)
}

main()
  .catch((e) => {
    console.error('❌ Seed demo-local falhou:', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
