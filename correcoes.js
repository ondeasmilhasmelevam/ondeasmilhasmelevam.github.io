/* Correções do site por cima da planilha do colega (o arquivo dele não muda).
   A chave é o nome do cartão como aparece no site (sem acentos, maiúsculas).
   - pontuacao: pontos por US$ 1 em compras nacionais (troca o número da planilha);
   - exterior: pontos por US$ 1 em compras internacionais (aparece na ficha; a conta usa a nacional);
   - gastoNoLugarDoDolar: a fórmula da planilha usa a célula do dólar onde devia usar a do gasto;
   - isencaoInvestindo: quanto investir no banco para não pagar anuidade (campo do simulador);
   - mensal: parcela mensal da anuidade por faixa de gasto, do maior gasto para o menor: [[gasto mínimo, parcela], ...];
     a última faixa vale para qualquer gasto (troca a fórmula da planilha; a anuidade é a parcela × 12);
   - obsTroca: trechos das observações da planilha que mudaram: [[texto antigo, texto novo], ...]
     (se o colega mudar o texto, a troca simplesmente não acontece).
   Conferido em 31/10/2026 nos sites dos bancos e em sites de cartões; Altus, Altus Liv, Caixa Ícone e
   Caixa Elo Diners conferidos de novo em 10/11/2026 nas páginas oficiais do BB e da Caixa.
   Conferido em 13/12/2026 pelo assistente dos cartões nas páginas oficiais (Santander, BTG, Bradesco, Nubank, Nomad, Itaú). */
window.CORRECOES = {
  conferido: '2026-12-18',
  cartoes: {
    // bb.com.br/site/private/cartoes/altus: R$ 4.000 (12x R$ 333,33) desde 13/07/2026; 50% a partir de R$ 25 mil; isenção a partir de R$ 40 mil.
    'BANCO DO BRASIL ALTUS': {
      exterior: 5,
      mensal: [[40000, 0], [25000, 166.67], [0, 333.33]],
      obsTroca: [
        ['Promoção prorrogada até 30/09/2026', 'Promoção até 31/12/2026'],
        ['Faturas com valor acima de R$ 25 mil você isenta a anuidade', ' Anuidade de R$ 4.000 (12x R$ 333,33): 50% de desconto com faturas a partir de R$ 25 mil e isenção a partir de R$ 40 mil ou com R$ 5 milhões investidos no BB']
      ]
    },
    // bb.com.br/site/estilo/cartoes/altus-liv: R$ 3.600 (12x R$ 300); 50% acima de R$ 15 mil; isenção a partir de R$ 25 mil.
    'BANCO DO BRASIL ALTUS LIV': {
      gastoNoLugarDoDolar: true, exterior: 4, // nacional: 3 até R$ 15 mil, 3,5 até R$ 25 mil, 4 acima
      mensal: [[25000, 0], [15000, 150], [0, 300]],
      obsTroca: [['Isenção de anuidade com gastos mensais a partir de 25.000 ou mantendo 2 milhões investidos no BB.',
        'Anuidade de R$ 3.600 (12x R$ 300): 50% de desconto com gasto mensal acima de R$ 15 mil e isenção a partir de R$ 25 mil ou com R$ 2 milhões investidos no BB.']]
    },
    // caixa.gov.br .../credito/icone: R$ 1.650 (12x R$ 137,50); Private: isenção no primeiro ano. A planilha já tem as faixas certas.
    'CAIXA ICONE': {
      obsTroca: [['Clientes Private têm isenção total.', 'Anuidade de R$ 1.650 (12x R$ 137,50); clientes Private têm isenção no primeiro ano.']]
    },
    // brbcard.com.br/loungekey, /priority-pass e /visa-airport-companion (18/12/2026): DUX tem salas ilimitadas com até 3 convidados
    // por visita, com R$ 5.000 em compras no último ciclo da fatura (R$ 3.000 no adicional), não R$ 10.000.
    'BRB DUX': {
      obsTroca: [['⚠️ MUDANÇA 2026: acesso às salas VIP agora exige R$ 10.000 por mês de gasto na fatura (antes era ilimitado sem meta).',
        '✔️ Salas VIP (LoungeKey, Priority Pass, Visa Airport Companion e Sala BRB em Brasília): acesso ilimitado com até 3 convidados por visita, desde que a última fatura tenha R$ 5.000 em compras no titular (R$ 3.000 no adicional).'],
        [', e passou a exigir gasto mínimo de R$ 10.000 mensais para liberação do acesso às salas VIP.', '.']]
    },
    // banco.bradesco/cartoes/aeternum (18/12/2026): 4 pontos Livelo por US$ no Brasil e 7 no exterior.
    'BRADESCO AETERNUM': {
      exterior: 7,
      obsTroca: [['4,0 pontos Livelo por dólar gasto (pontos não expiram).', '4 pontos Livelo por dólar gasto no Brasil e 7 no exterior (pontos não expiram).']]
    },
    // xpi.com.br/produtos/cartao-de-credito (18/12/2026): XP Infinite chega a 3 pontos por US$ ou 1,5% de Investback com o Turbo Benefícios.
    'XP INVESTIMENTOS': {
      obsTroca: [['✔️ Isenção total de anuidade.', '✔️ Com o Turbo Benefícios, chega a 3 pontos por dólar ou 1,5% de Investback (site da XP). ✔️ Isenção total de anuidade.']]
    },
    'SANTANDER ELITE': { mensal: [[2000, 27.5], [0, 55]] },
    'PICPAY EPIC': { mensal: [[5000, 0], [0, 49.9]] },
    'SANTANDER UNIQUE': { pontuacao: 2.2, exterior: 3 },
    'SANTANDER UNLIMITED': { exterior: 3.6 },
    'XP INVESTIMENTOS PRIVILEGE': { pontuacao: 5, exterior: 7 },
    'C6 BANK GRAPHENE WORLD LEGEND': { pontuacao: 5, exterior: 8 },
    // caixa.gov.br .../credito/elodiners: 3 e 4 pontos; R$ 1.440 (12x R$ 120); 50% a partir de R$ 7 mil; 100% a partir de R$ 14 mil.
    'CAIXA ELO DINERS': {
      pontuacao: 3, exterior: 4,
      mensal: [[14000, 0], [7000, 60], [0, 120]],
      obsTroca: [
        ['2,5 pontos para cada 1 dólar gasto em compras nacionais e 3,5 pontos em compras internacionais', '3 pontos para cada 1 dólar gasto em compras nacionais e 4 pontos em compras internacionais'],
        ['Valor da anuidade de volta em crédito da fatura gastando a partir de 10.000 por mês. Fatura de 5.000 tem 50% de desconto.',
          'Anuidade de R$ 1.440 (12x R$ 120), de volta na fatura gastando a partir de R$ 14 mil por mês; a partir de R$ 7 mil, 50% de desconto.']
      ]
    },
    // soliciteseucartao.bradesco/home/cartoes/cartao-elo-nanquim (13/12/2026): 1,8 ponto por US$ no Brasil e 2,5 no exterior; anuidade 12x R$ 119 (R$ 1.428).
    'BRADESCO ELO NANQUIM': { exterior: 2.5, mensal: [[0, 119]] },
    // banking.btgpactual.com/cartao-de-credito/cartao-ultrablue (13/12/2026): 3 pontos por US$ no Brasil e 3,5 no exterior.
    'BTG ULTRABLUE': { exterior: 3.5 },
    // santander.com.br/cartao-de-credito/aadvantage/black (13/12/2026): 2 milhas por US$ e 1 extra em moeda estrangeira; 12x R$ 136.
    'SANTANDER AADVANTAGE': { exterior: 3 }
  },
  // Cartões que não estão na planilha do colega, com dados do site oficial (Felipe, 18/12/2026).
  // modelo = cartão da planilha com o mesmo programa/transferência; pontuacao e mensal valem para gasto abaixo das faixas
  // (as faixas ficam em "cartoes" acima, pelo nome).
  novos: [
    // santander.com.br/cartao-de-credito/elite (18/12/2026): 1,5 ponto por US$ (até 2,25 com Santander Rewards); 12x R$ 55;
    // 3 meses grátis; R$ 2.000 por fatura = 50%; correntista com pacote ativo + R$ 2.000 = 100%.
    { modelo: 'SANTANDER UNIQUE', banco: 'Santander', produto: 'Elite', programa: 'Esfera', bandeira: 'Visa Signature ou Mastercard Platinum',
      tipo: 'Platinum', renda: '?', pontuacao: 1.5, mensal: 55, fundo: '#EC0000', link: 'https://www.santander.com.br/cartao-de-credito/elite',
      obs: '✔️ 1,5 ponto Esfera por dólar gasto; chega a 2,25 pontos com o Santander Rewards (até 50% a mais concentrando o relacionamento no Santander).\n✔️ Anuidade de 12x R$ 55, sem cobrança nos 3 primeiros meses. Gastando a partir de R$ 2.000 por fatura, 50% de desconto; correntista com pacote de serviços ativo (exceto Essencial e Free) que gasta R$ 2.000 fica isento.\n✔️ Existe também a versão Elite Cashback, com 0,8% de volta (até R$ 500 por fatura).\n✔️ Seguro viagem gratuito.' },
    // picpay.com/epic-conta-alta-renda (18/12/2026): 1,3% de cashback no Brasil e 4% no exterior; R$ 49,90/mês, grátis com
    // R$ 5 mil por mês no cartão ou R$ 50 mil investidos; Sala VIP Mastercard em GRU ilimitada e 2 LoungeKey por ano.
    { modelo: 'BANCO PAN BUSCAPE', banco: 'PicPay', produto: 'Epic', programa: 'Cashback (Cofrinho do Cartão)', bandeira: 'Mastercard',
      tipo: 'Black', renda: '?', pontuacao: 0.013, mensal: 49.9, fundo: '#11C76F', link: 'https://picpay.com/epic-conta-alta-renda',
      obs: '✔️ 1,3% de cashback nas compras no Brasil e 4% no exterior; o cashback rende 102% do CDI no Cofrinho do Cartão.\n✔️ Mensalidade de R$ 49,90, grátis no mês em que gastar R$ 5 mil no cartão ou tiver R$ 50 mil investidos no PicPay.\n✔️ Acesso às salas VIP: Sala VIP Mastercard Black em Guarulhos ilimitada e 2 acessos LoungeKey por ano.\n✔️ Compras internacionais em até 3x sem juros.' }
  ],
  // Cartões que saem da lista do site.
  fora: ['BANESE BANESE CARD'],
  // Anuidade zerada para quem tem pelo menos "valor" investido no banco (tirado das observações da planilha).
  // "trecho" separa cartões com o mesmo nome; "gastoMin" quando a regra pede gasto e investimento juntos.
  isencaoInvestindo: [
    { cartao: 'NUBANK CROMA', valor: 30000 },
    { cartao: 'BTG+ BLACK', valor: 40000 },
    { cartao: 'NUBANK ULTRAVIOLETA', valor: 50000 },
    { cartao: 'PICPAY CARD', valor: 50000 },
    { cartao: 'PICPAY EPIC', valor: 50000 },
    { cartao: 'C6 BANK', trecho: 'investe a partir de R$ 50 mil', valor: 50000 },
    { cartao: 'SANTANDER UNIQUE', valor: 50000, gastoMin: 8000 },
    { cartao: 'BANESCARD', valor: 150000 },
    { cartao: 'PORTO SEGURO', valor: 200000 },
    { cartao: 'BTG ULTRABLUE', valor: 400000 },
    { cartao: 'BANCO DO BRASIL ALTUS LIV', valor: 2000000 },
    { cartao: 'BANCO DO BRASIL ALTUS', valor: 5000000 },
    { cartao: 'UNICRED IMPAR', valor: 3000000 },
    { cartao: 'ITAU THE ONE', valor: 5000000 },
    { cartao: 'BRADESCO AETERNUM', valor: 5000000 },
    { cartao: 'C6 BANK GRAPHENE WORLD LEGEND', valor: 5000000 }
  ]
};
