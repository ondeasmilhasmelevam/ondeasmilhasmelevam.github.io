/* Boas-vindas (prévia): janela em etapas para quem está começando nas milhas.
   Abre sozinha só na primeira visita; depois, em Ajuda → "Como funciona" ou no botão "?" do topo.
   Os números vêm dos dados do site (Termômetro e histórico de promoções), nunca de texto fixo. */
(() => {
  const CHAVE = 'oamml-boasvindas', APP_AVISO = 'oamml-app-aviso';
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n).toLocaleString('pt-BR');
  const ler = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const gravar = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* só nesta visita */ } };

  // ---------- números do site ----------
  let num = null;
  async function numeros() {
    if (num) return num;
    const json = u => fetch(u).then(r => r.json()).catch(() => null);
    const [termo, hist] = await Promise.all([json('dados/termometro.json'), json('dados/promos-historico.json')]);
    const teto = nome => ((termo && termo.milheiro) || []).find(m => m.programa === nome && m.moeda === 'BRL')?.teto || null;
    // Bônus de transferência dos últimos 90 dias (título com "transfer" e "bônus"; fica o maior "até X%").
    const corte = new Date(Date.now() - 90 * 864e5).toISOString();
    const bonus = Object.values(hist || {}).filter(p => (p.data || '') >= corte && /TRANSF/i.test(p.titulo) && /B[OÔ]NUS/i.test(p.titulo))
      .map(p => Math.max(0, ...(p.titulo.match(/(\d{2,3})\s*%(?!\s*(?:OFF|DE DESCONTO))/gi) || []).map(x => parseInt(x, 10)).filter(n => n >= 10 && n <= 150)))
      .filter(n => n > 0);
    num = { smiles: teto('Smiles'), latam: teto('LATAM Pass'), azul: teto('Azul Fidelidade'), livelo: teto('Livelo'), esfera: teto('Esfera'),
      bonusQtd: bonus.length, bonusMax: bonus.length ? Math.max(...bonus) : 0,
      bonusComum: bonus.length ? [...bonus].sort((a, b) => a - b)[Math.floor(bonus.length / 2)] : 0 };
    return num;
  }

  // ---------- telas ----------
  const botao = (txt, href) => ({ txt, href });
  function caminhos(n) {
    const exemplo = n.smiles ? `Exemplo: um trecho de 30 mil milhas Smiles, com o milheiro no preço bom de hoje (R$ ${n.smiles}), sai por cerca de <b>R$ ${fmt(30 * n.smiles)}</b> + taxas.` : '';
    const bonusTxt = n.bonusQtd ? `Nos últimos 90 dias, avisamos <b>${n.bonusQtd} vezes</b> de bônus de transferência, de até <b>${n.bonusMax}%</b>. Com ${n.bonusComum}% de bônus, 10 mil pontos viram <b>${fmt(10000 * (1 + n.bonusComum / 100))} milhas</b> (numa transferência de 1 para 1).` : 'De tempos em tempos, os programas dão bônus de transferência: os mesmos pontos viram bem mais milhas.';
    const precos = [['Smiles', n.smiles], ['LATAM Pass', n.latam], ['Azul', n.azul]].filter(([, v]) => v).map(([p, v]) => `${p} até <b>R$ ${v}</b>`).join(' · ');
    const passoCadastro = { ico: '📝', t: 'Abra conta nos programas antes de precisar', d: 'Muita promoção só vale para quem já é cadastrado, e alguns programas levam um tempo para liberar a conta. A passagem boa para o seu destino pode estar justamente no programa que você ainda não tem.', b: botao('Marcar meus cadastros', '#perfil') };
    const passoBonus = { ico: '🔁', t: 'Transfira só com bônus', d: bonusTxt, b: botao('Ver quando tem bônus', '#bonus') };
    const passoPreco = { ico: '🌡️', t: 'Saiba o preço bom antes de comprar', d: `Cada programa tem um preço justo por mil milhas. Acima dele, não compensa.${precos ? ` Hoje: ${precos}.` : ''}`, b: botao('Ver o preço bom', '#termometro') };
    const passoAlerta = { ico: '🔔', t: 'A passagem boa some em horas', d: 'Por isso a gente avisa. Receba as melhores toda semana no e-mail, de graça, ou vigie a rota da sua viagem.', b: botao('Receber o alerta grátis', '#gratis') };
    const passoFim = { ico: '✈', t: 'Pronto! Agora monte seu perfil', d: 'Conte onde tem cadastro, seus cartões e seus pontos. Leva 2 minutos, e o site passa a mostrar primeiro o que serve para você.', b: botao('Montar meu perfil', '#perfil'), fim: true };
    return {
      compra: [
        { ico: '💡', t: 'Milha não vem só do cartão: também se compra', d: `Quem viaja 1 ou 2 vezes por ano não precisa gastar muito no cartão. Dá para comprar pontos e milhas, e o segredo é comprar na hora certa, em promoção. ${exemplo}` },
        passoCadastro,
        { ico: '🏦', t: 'O caminho mais barato: comprar no banco e transferir', d: `Compre pontos Livelo ou Esfera quando estiverem em promoção e guarde. Quando aparecer um bônus de transferência para a companhia, transfira. ${n.bonusQtd ? bonusTxt : ''}`, b: botao('Ver transferências', '#transferencias') },
        passoPreco, passoAlerta, passoFim
      ],
      cartao: [
        { ico: '💳', t: 'Seu cartão é a sua fábrica de milhas', d: 'Quem gasta bastante no cartão junta muito ponto todo mês. Mas cartões diferentes rendem muito diferente no mesmo gasto, mesmo descontando a anuidade.', b: botao('Comparar meu cartão', '#simulador') },
        { ico: '⏳', t: 'Não deixe ponto parado', d: 'Pontos de banco vencem, e ponto parado não ganha bônus. O ideal é juntar no banco e mandar para a companhia na hora certa.' },
        passoBonus, passoCadastro, passoAlerta, passoFim
      ],
      ja: [
        { ico: '🧭', t: 'Onde está cada coisa', mapa: [
          ['✈ Passagens de hoje', '#passagens'], ['🏷️ Promoções de pontos', '#promocoes'], ['🌡️ Preço bom em milhas', '#termometro'],
          ['🔁 Transferências e bônus', '#transferencias'], ['🧮 Calculadoras', '#calculadoras'], ['📍 Rota Vigiada', '#radar'],
          ['💳 Comparador de cartões', '#simulador'], ['👤 Meu perfil', '#perfil']] },
        passoFim
      ]
    };
  }

  // ---------- janela ----------
  let caixa = null, telas = [], i = 0;
  function montar() {
    caixa = document.createElement('dialog');
    caixa.className = 'bv';
    caixa.setAttribute('aria-label', 'Como funcionam as milhas');
    document.body.appendChild(caixa);
    caixa.addEventListener('click', e => {
      if (e.target === caixa) return fechar();
      const b = e.target.closest('[data-bv]'); if (!b) return;
      const acao = b.dataset.bv;
      if (acao === 'fechar') fechar();
      else if (acao === 'voltar') { i ? (i--, desenhar()) : inicio(); }
      else if (acao === 'proximo') { i < telas.length - 1 ? (i++, desenhar()) : fechar(); }
      else if (acao.startsWith('#')) { fechar(); location.hash = acao; }
      else escolher(acao);
    });
    caixa.addEventListener('cancel', () => gravar(CHAVE, 'visto'));
  }
  function inicio() {
    telas = []; i = 0;
    caixa.innerHTML = `<button type="button" class="bv-x" data-bv="fechar" aria-label="Fechar">✕</button>
      <div class="bv-corpo">
        <img class="bv-logo" src="img/logo.webp" alt="" width="64" height="64">
        <p class="eyebrow">Boas-vindas</p>
        <h2>Viajar com milhas é mais simples do que parece</h2>
        <p class="bv-texto">Em 1 minuto a gente mostra como funciona. Para começar: como você junta milhas?</p>
        <div class="bv-opcoes">
          <button type="button" data-bv="compra"><span>✈</span><b>Gasto pouco no cartão</b><small>e viajo 1 ou 2 vezes por ano</small></button>
          <button type="button" data-bv="cartao"><span>💳</span><b>Gasto bastante no cartão</b><small>e quero tirar o máximo dele</small></button>
          <button type="button" data-bv="ja"><span>🧭</span><b>Já entendo de milhas</b><small>quero só saber onde está cada coisa</small></button>
        </div>
        <button type="button" class="bv-pular" data-bv="fechar">Pular e ver o site</button>
      </div>`;
  }
  async function escolher(caminho) {
    telas = caminhos(await numeros())[caminho] || []; i = 0;
    desenhar();
  }
  function desenhar() {
    const t = telas[i];
    caixa.innerHTML = `<button type="button" class="bv-x" data-bv="fechar" aria-label="Fechar">✕</button>
      <div class="bv-corpo">
        <p class="bv-passo">Passo ${i + 1} de ${telas.length}</p>
        <div class="bv-ico" aria-hidden="true">${t.ico}</div>
        <h2>${esc(t.t)}</h2>
        ${t.d ? `<p class="bv-texto">${t.d}</p>` : ''}
        ${t.mapa ? `<div class="bv-mapa">${t.mapa.map(([n, h]) => `<button type="button" data-bv="${h}">${esc(n)}</button>`).join('')}</div>` : ''}
        ${t.b ? `<button type="button" class="bv-acao${t.fim ? ' cta cta-a' : ''}" data-bv="${t.b.href}">${esc(t.b.txt)} →</button>` : ''}
      </div>
      <div class="bv-pe">
        <button type="button" class="bv-nav" data-bv="voltar">← Voltar</button>
        <span class="bv-pontos" aria-hidden="true">${telas.map((_, j) => `<i class="${j === i ? 'on' : j < i ? 'ok' : ''}"></i>`).join('')}</span>
        <button type="button" class="bv-nav bv-prox" data-bv="proximo">${i === telas.length - 1 ? 'Fechar' : 'Próximo →'}</button>
      </div>`;
    caixa.querySelector('.bv-prox').focus();
  }
  function abrir() {
    if (!caixa) montar();
    inicio();
    if (!caixa.open) caixa.showModal();
    numeros(); // já busca os números enquanto a pessoa escolhe
  }
  function fechar() { gravar(CHAVE, 'visto'); if (caixa && caixa.open) caixa.close(); }
  window.oammlBoasVindas = abrir;

  // Reabrir: Ajuda → Como funciona e o "?" do topo.
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-boasvindas]'); if (!a) return;
    e.preventDefault(); abrir();
  });

  // Primeira visita: depois da animação de entrada. Nesse dia o aviso "Instalar o app" fica para amanhã.
  if (!ler(CHAVE) && !/[?&]viagem=/.test(location.search)) {
    setTimeout(() => {
      if (window.oammlAssinatura && window.oammlAssinatura.ativo) return; // assinante já conhece o site
      const adiado = +ler(APP_AVISO) || 0;
      if (Date.now() - adiado > 21 * 864e5) gravar(APP_AVISO, String(Date.now() - 20 * 864e5));
      document.getElementById('app-aviso')?.remove();
      abrir();
    }, 2800);
  }
})();
