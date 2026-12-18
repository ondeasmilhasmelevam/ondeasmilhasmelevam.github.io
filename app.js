(() => {
  'use strict';

  // Planilha pública mantida pelo colega. O .xlsx traz as fórmulas, então
  // a página refaz as contas com o gasto de cada visitante.
  const ID_PLANILHA = '17tS6ShE1bx1vonm9WXApKO5N_jdPePq8zwBGMnpySQE';
  const URL_PLANILHA = `https://docs.google.com/spreadsheets/d/${ID_PLANILHA}/export?format=xlsx`;
  const RESERVA = 'dados/reserva.xlsx';
  const CHAVE_CACHE = 'oamml:planilha';
  const CHAVE_PREFS = 'oamml:prefs';
  const RELER_A_CADA = 10 * 60 * 1000;

  const $ = s => document.querySelector(s);
  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const brl2 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const inteiro = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
  const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
  const ehNum = v => typeof v === 'number' && isFinite(v);

  const PASSOS = (() => {
    const v = [];
    for (let g = 500; g <= 10000; g += 500) v.push(g);
    for (let g = 11000; g <= 30000; g += 1000) v.push(g);
    for (let g = 32500; g <= 100000; g += 2500) v.push(g);
    return v;
  })();

  const estado = { gasto: 5000, recompensa: 'todos', renda: null, investido: null, esconderRestritos: false, semAnuidade: false, isentos: new Set(), abertos: new Set(),
    limite: 10, verRestritos: false, verAcimaRenda: false };
  // O ranking começa com os 10 melhores; cada clique em "ver mais" abre outros 10.
  const POR_PAGINA = 10;
  let listaVisivel = [];
  let livro = null, modelo = null, resultados = [];

  /* ---------- preferências e endereço ---------- */

  try {
    const p = JSON.parse(localStorage.getItem(CHAVE_PREFS) || '{}');
    if (ehNum(p.gasto)) estado.gasto = p.gasto;
    if (['todos', 'pontos', 'milhas', 'cashback'].includes(p.recompensa)) estado.recompensa = p.recompensa;
    if (ehNum(p.renda)) estado.renda = p.renda;
    if (ehNum(p.investido)) estado.investido = p.investido;
    estado.esconderRestritos = !!p.esconderRestritos;
    estado.semAnuidade = !!p.semAnuidade;
    if (Array.isArray(p.isentos)) estado.isentos = new Set(p.isentos.filter(x => typeof x === 'string'));
  } catch (e) { /* sem armazenamento: segue com o padrão */ }
  const daUrl = +new URLSearchParams(location.search).get('gasto');
  if (daUrl > 0) estado.gasto = Math.min(daUrl, 1e7);

  function guardarPrefs() {
    try {
      const { gasto, recompensa, renda, investido, esconderRestritos, semAnuidade } = estado;
      localStorage.setItem(CHAVE_PREFS, JSON.stringify({ gasto, recompensa, renda, investido, esconderRestritos, semAnuidade, isentos: [...estado.isentos] }));
    } catch (e) { /* ok */ }
    try {
      const u = new URL(location.href);
      u.searchParams.set('gasto', estado.gasto);
      history.replaceState(null, '', u);
    } catch (e) { /* página dentro de moldura */ }
  }

  /* ---------- download da planilha ---------- */

  const paraBase64 = buf => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
  const deBase64 = txt => { const s = atob(txt), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b.buffer; };

  async function baixarAoVivo() {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(URL_PLANILHA, { cache: 'no-store', signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.arrayBuffer();
    } finally { clearTimeout(t); }
  }

  // Cotação comercial do dólar direto da fonte; se falhar, vale a da planilha
  // (que também é automática, pelo GOOGLEFINANCE, no momento do download).
  let dolarAoVivo = null;
  async function buscarDolar() {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    try {
      const r = await fetch('https://economia.awesomeapi.com.br/json/last/USD-BRL', { cache: 'no-store', signal: ctrl.signal });
      const bid = parseFloat((await r.json()).USDBRL.bid);
      if (bid > 1 && bid < 50) dolarAoVivo = { valor: bid, quando: new Date() };
    } catch (e) { /* segue com o valor da planilha */ }
    finally { clearTimeout(t); }
  }

  async function carregar() {
    const fontes = [
      async () => { if (window.MODO_TESTE) throw new Error('teste'); return { buf: await baixarAoVivo(), origem: 'vivo', quando: new Date() }; },
      async () => { const c = JSON.parse(localStorage.getItem(CHAVE_CACHE)); return { buf: deBase64(c.dados), origem: 'cache', quando: new Date(c.quando) }; },
      async () => { if (window.RESERVA_B64) return { buf: deBase64(window.RESERVA_B64), origem: 'reserva', quando: null }; const r = await fetch(RESERVA); if (!r.ok) throw new Error('sem reserva'); return { buf: await r.arrayBuffer(), origem: 'reserva', quando: null }; }
    ];
    for (const fonte of fontes) {
      try {
        const { buf, origem, quando } = await fonte();
        const novoLivro = await Planilha.abrir(buf);
        const novoModelo = aplicarCorrecoes(montarModelo(novoLivro));
        if (!novoModelo.cartoes.length) throw new Error('nenhum cartão lido');
        livro = novoLivro; modelo = novoModelo;
        if (origem === 'vivo') { try { localStorage.setItem(CHAVE_CACHE, JSON.stringify({ dados: paraBase64(buf), quando: quando.toISOString() })); } catch (e) { /* ok */ } }
        mostrarStatus(origem, quando);
        return true;
      } catch (e) {
        console.warn('Fonte da planilha falhou:', e);
      }
    }
    return false;
  }

  let planilhaLidaEm = null;
  function mostrarStatus(origem, quando) {
    planilhaLidaEm = quando || null;
    try { mostrarAtualizado(paginaAtual); } catch (e) { /* menu ainda não montado */ }
    const el = $('#status');
    const hora = quando ? quando.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    el.className = 'foot-status ' + (origem === 'vivo' ? 'vivo' : 'velho');
    el.innerHTML = '<span class="ponto"></span>' + (window.MODO_TESTE ? `Versão de teste · dados da planilha de ${esc(window.MODO_TESTE)}` : origem === 'vivo'
      ? `Dados ao vivo · atualizados em ${esc(hora)}`
      : origem === 'cache' ? `Sem conexão com a planilha · usando a leitura de ${esc(hora)}`
        : 'Sem conexão com a planilha · usando a cópia de reserva');
  }

  /* ---------- leitura da estrutura da planilha ---------- */

  const COLUNAS = [
    ['banco', h => h.startsWith('BANCO')],
    ['programa', h => h.includes('PROGRAMA')],
    ['bandeira', h => h === 'BANDEIRA'],
    ['tipo', h => h.startsWith('TIPO')],
    ['acelerador', h => h.startsWith('ACELERADOR')],
    ['renda', h => h.startsWith('RENDA')],
    ['mensal', h => h === 'MENSAL' || h.startsWith('MENSALIDADE')],
    ['anuidade', h => h === 'ANUIDADE'],
    ['pontuaPor', h => h.startsWith('PONTUA POR')],
    ['pontuacao', h => h === 'PONTUACAO'],
    ['obs', h => h === 'OBS' || h.startsWith('OBSERV') || h.startsWith('BENEF')],
    ['pontosAno', h => h.startsWith('QUANTOS PONTOS')],
    ['transferencia', h => h.startsWith('TRANSFERENCIA')],
    ['bonus', h => h.startsWith('BONUS')],
    ['valorMilhas', h => h.startsWith('VALOR EM MILHAS')],
    ['liquido', h => h.includes('ANUIDADE E TAXAS') || h.startsWith('MILHAS -')],
    ['tarifas', h => h.startsWith('TARIFAS')]
  ];

  function montarModelo(lv) {
    const aba = lv.abas.find(a => /cart/i.test(a.nome)) || lv.abas[0];
    const { partes, colTxt } = Planilha;
    const col = {};
    for (const [ref, c] of aba.celulas) {
      if (partes(ref).r !== 1) continue;
      const h = norm(c.v);
      const regra = COLUNAS.find(([k, teste]) => !col[k] && h && teste(h));
      if (regra) col[regra[0]] = ref.replace(/\d+$/, '');
    }
    if (!col.banco || !col.liquido) throw new Error('Cabeçalho da planilha mudou');

    const cel = (letra, r) => aba.celulas.get(letra + r);
    const txt = (k, r) => col[k] ? String(cel(col[k], r)?.v ?? '').trim() : '';

    const cartoes = [];
    let r = 2;
    for (; r <= aba.maxLinha; r++) {
      const nome = txt('banco', r);
      if (!nome) break;
      const linhas = nome.split(/\n/).map(s => s.trim()).filter(Boolean);
      const est = lv.estilo(cel(col.banco, r));
      const links = [];
      for (const [ref, url] of Object.entries(aba.links)) {
        if (partes(ref).r === r && !links.includes(url)) links.push(url);
      }
      const pontuaPor = txt('pontuaPor', r);
      const np = norm(pontuaPor);
      const temCash = /CASHBACK|INVESTBACK/.test(np), temPontos = /DOLAR|REAL/.test(np);
      cartoes.push({
        linha: r,
        id: 'c' + r,
        banco: linhas[0],
        produto: linhas.slice(1).join(' '),
        nome: linhas.join(' '),
        fundo: est.fundo && est.fundo !== '#FFFFFF' ? est.fundo : '#1B2540',
        corTexto: est.fundo && est.fundo !== '#FFFFFF' ? (est.texto || '#FFFFFF') : '#FFFFFF',
        programa: txt('programa', r),
        bandeira: txt('bandeira', r).replace(/\s+/g, ' '),
        tipo: txt('tipo', r).replace(/\s+/g, ' '),
        acelerador: txt('acelerador', r),
        renda: txt('renda', r).replace(/\s+/g, ' '),
        requisito: classificarRenda(txt('renda', r)),
        obs: txt('obs', r),
        pontuaPor,
        pontuacaoPct: col.pontuacao ? !!lv.estilo(cel(col.pontuacao, r)).porcento : false,
        recompensa: temCash && !temPontos ? 'cashback' : temCash ? 'ambos' : 'milhas',
        links
      });
    }

    // Mesmo nome em várias linhas (ex.: "C6 Bank"): acrescenta a categoria.
    const repetidos = cartoes.filter(k => cartoes.filter(o => o.nome === k.nome).length > 1);
    for (const k of repetidos) {
      if (!k.produto) k.produto = k.tipo;
      k.nome += ' ' + k.tipo;
    }
    // Se ainda repetir (ex.: três "C6 Bank C6 normal"), o plano da coluna
    // Acelerador diferencia: "(C6 + Bônus)", "(sem assinatura)"...
    const aindaRepetidos = cartoes.filter(k => cartoes.filter(o => o.nome === k.nome).length > 1);
    for (const k of aindaRepetidos) {
      const a = (k.acelerador || '').trim();
      if (!a || a === '-') continue;
      k.nome += /^SEM$/i.test(a) ? ' (sem assinatura)' : /^[\d.,]+$/.test(a) ? ' (com acelerador)' : ` (${a})`;
    }

    // Chave que não muda se a planilha mudar a ordem das linhas.
    for (const k of cartoes) { k.chave = norm(k.nome + '|' + (k.acelerador || '')); k.vip = lerSalasVip(k.obs); }

    // Área de parâmetros abaixo dos cartões: gasto mensal, dólar e milheiros.
    const numADireita = (linha, c0) => {
      for (let c = c0 + 1; c <= c0 + 8; c++) {
        const ref = colTxt(c) + linha, x = aba.celulas.get(ref);
        if (x && (x.f || ehNum(x.v))) return ref;
      }
      return null;
    };
    let refGasto = null, refDolar = null;
    const milheiros = [];
    for (const [ref, c] of aba.celulas) {
      const p = partes(ref);
      if (p.r <= r || typeof c.v !== 'string') continue;
      const h = norm(c.v);
      if (!h || h.startsWith('ASSINE')) continue;
      const alvo = numADireita(p.r, p.c);
      if (!alvo) continue;
      if (h.includes('GASTO MENSAL')) refGasto = alvo;
      else if (h === 'DOLAR') refDolar = alvo;
      else if (h.startsWith('VALOR DO MILHEIRO') || h === 'AVIOS') {
        const pa = partes(alvo);
        const bonus = aba.celulas.get(colTxt(pa.c + 1) + pa.r);
        milheiros.push({
          nome: h === 'AVIOS' ? 'Avios' : c.v.replace(/valor do milheiro/i, '').trim(),
          ref: alvo,
          bonusRef: bonus && (bonus.f || ehNum(bonus.v)) ? colTxt(pa.c + 1) + pa.r : null
        });
      }
    }
    if (!refGasto) throw new Error('Não achei a célula do gasto mensal');

    const historico = lerHistorico(lv.abas.find(a => /hist/i.test(a.nome)));
    return { aba, col, cartoes, refGasto, refDolar, milheiros, historico };
  }

  // Salas VIP: não há coluna própria na planilha, então o resumo sai do texto
  // de benefícios. Linhas com ⚠️ (regras e mudanças) aparecem como avisos.
  const REDES_VIP = [
    ['Priority Pass', /PRIORITY\s*PASS|PRIOTIY\s*PASS/],
    ['LoungeKey', /LOUNGE\s*KEY/],
    ['Dragon Pass (Visa Airport Companion)', /DRAGON\s*PASS|AIRPORT COMPANION/],
    ['Sala Mastercard Black (Guarulhos)', /MASTERCARD.{0,15}BLACK.{0,40}(LOUNGE|GUARULHOS|GRU|SALA)|SALAS? (VIP )?MASTERCARD.{0,4}BLACK/],
    ['Centurion Lounge (Amex)', /CENTURION LOUNGE|LOUNGES AMERICAN EXPRESS/],
    ['Delta Sky Club', /DELTA SKY CLUB/],
    ['The Club by Mastercard', /THE CLUB BY MASTERCARD/],
    ['Salas Bradesco', /BRADESCO CARTOES LOUNGE|SALAS (VIP )?(PROPRIAS )?DO BRADESCO|SALAS VIP BRADESCO/],
    ['Nomad Lounge (Guarulhos)', /NOMAD LOUNGE/],
    ['VIP Lounge Inter', /VIP LOUNGE (INTER|EXCLUSIVA)/],
    ['Lounge Ultravioleta (Guarulhos)', /LOUNGE ULTRAVIOLETA/],
    ['Sala VIP LATAM (voando LATAM)', /SALA VIP LATAM/],
    ['Visa Infinite Privilege Lounge (Guarulhos)', /VISA INFINITE PRIVILEGE LOUNGE/],
    ['Taste of Priceless (Guarulhos)', /TASTE OF PRICELESS/],
    ['Airspace Lounge', /AIRSPACE LOUNGE/]
  ];
  function mesclarVip(a, b) {
    if (!a) return { ...b };
    return {
      ilimitado: a.ilimitado || b.ilimitado,
      qtd: a.qtd && b.qtd ? Math.max(a.qtd, b.qtd) : a.qtd || b.qtd,
      conv: a.conv && b.conv ? Math.max(a.conv, b.conv) : a.conv || b.conv,
      acomp: a.acomp || b.acomp
    };
  }
  function lerSalasVip(obs) {
    const redes = new Map(), avisos = [];
    let ultima = null, geral = null, linhaAnteriorVip = false;
    for (const bruta of String(obs || '').split(/\n+/)) {
      const linha = bruta.trim();
      const n = norm(linha);
      const falaDeSala = /SALA|LOUNGE|VIP|PRIORITY|DRAGON|AIRPORT COMPANION|SKY CLUB/.test(n) || /\d+\s*ACESSOS?( GRATUITOS)? (POR|AO) ANO/.test(n);
      // linha seguinte a uma de sala VIP que só diz a quantidade (ex.: "4 acessos por ano")
      const continuacao = !falaDeSala && linhaAnteriorVip && /ACESSOS?/.test(n);
      linhaAnteriorVip = falaDeSala || continuacao;
      if (!falaDeSala && !continuacao) continue;
      const texto = linha.replace(/^(✔️|✔|✅|⚠️|⚠|•|·|-|–|\*)\s*/u, '').replace(/^\uFE0F/, '').trim();
      if (/^⚠/.test(linha)) { avisos.push(texto); continue; }
      if (/OBRIGATORI|EXIGE|GASTO MINIMO|CAUCAO/.test(n)) avisos.push(texto);
      // cada frase da linha é lida à parte, para "ilimitada" não valer para a rede vizinha
      const frases = texto.split(/(?<=\.)\s+(?=[A-ZÀ-Ú0-9])/);
      frases.forEach((frase, idx) => {
        const f = norm(frase);
        if (/ENCERROU|PERDEU|ACABOU|NUNCA FOI|INVESTID/.test(f)) return;
        const qtd = (/(\d+)\s*(ACESSOS?|VEZES)/.exec(f) || [])[1];
        const conv = /(\d+)\s*CONVIDADOS?/.exec(f);
        const info = { ilimitado: /ILIMITAD/.test(f), qtd: qtd ? +qtd : null, conv: conv ? +conv[1] : null, acomp: /ACOMPANHANTE/.test(f) };
        const achadas = REDES_VIP.filter(([, re]) => re.test(f)).map(([nome]) => nome);
        if (!achadas.length) {
          if (!(info.ilimitado || info.qtd || info.conv)) return;
          // só herda a rede da linha anterior quando a frase abre a linha
          if (ultima && idx === 0) achadas.push(ultima);
          else { if (!redes.size) geral = mesclarVip(geral, info); return; }
        }
        for (const r of achadas) { redes.set(r, mesclarVip(redes.get(r), info)); ultima = r; }
      });
    }
    if (geral && !redes.size) redes.set('Salas VIP', geral);
    const lista = [...redes].map(([rede, i]) => ({ rede, ...i }));
    return { lista, avisos, tem: lista.length > 0 };
  }
  const vipResumo = r => (r.ilimitado ? 'ilimitado' : r.qtd ? `${r.qtd} ${r.qtd === 1 ? 'acesso' : 'acessos'} por ano` : 'incluído')
    + (r.conv ? ` + ${r.conv} convidados` : r.acomp ? ' + acompanhante' : '');
  // Quando transferir: só para cartões que acumulam pontos (não milhas
  // direto nem cashback puro). A Iberia só aparece para Santander e Revolut.
  // Ao lado do bônus, as milhas que os pontos do ano viram com esse bônus.
  // Link de indicação (extras.js → indicacao), identificado como tal.
  function indicacaoHtml(k) {
    const extra = (window.EXTRAS || {})[norm(k.nome.replace(/\s*\([^)]*\)$/, ''))];
    const i = extra && extra.indicacao;
    if (!i || !i.link) return '';
    return `<div class="indicacao">
        <p class="indicacao-tag">Link de indicação</p>
        <b>${esc(i.titulo || 'Use o meu código')}</b>
        ${i.beneficio ? `<p>${esc(i.beneficio)}</p>` : ''}
        <div class="indicacao-acoes">
          <a class="cta cta-a" href="${esc(i.link)}" target="_blank" rel="noopener sponsored">${esc(i.botao || 'Abrir conta')} ↗</a>
          ${i.codigo ? `<button type="button" class="codigo" data-copiar="${esc(i.codigo)}" aria-label="Copiar o código ${esc(i.codigo)}"><span>Código</span><strong>${esc(i.codigo)}</strong><em>copiar</em></button>` : ''}
        </div>
      </div>`;
  }

  function transferirHtml(r) {
    const B = window.BONUS_MINIMO, k = r.cartao, destino = r.transferencia;
    if (!B || ehAereo(k) || k.recompensa === 'cashback') return '';
    const origem = norm(programaDe(k) + ' ' + k.banco);
    const lista = B.programas.filter(p => (!p.so || p.so.test(origem)) && !(p.nao && p.nao.test(origem)));
    if (!lista.length) return '';
    const d = norm(destino || '');
    const pontos = ehNum(r.pontosAno) && r.pontosAno > 0 ? r.pontosAno : null;
    const milhas = p => {
      if (!pontos) return null;
      const chave = Object.keys(p.proporcao || {}).find(c => origem.includes(c));
      const prop = chave ? p.proporcao[chave] : 1;
      return Math.round(pontos * prop * (1 + (parseFloat(p.minimo) || 0) / 100));
    };
    return `<div class="transferir">
        <h4>Quando transferir seus pontos</h4>
        <p class="transferir-nota">Espere uma promoção com pelo menos este bônus antes de mandar os pontos para a companhia${pontos ? `. Com os seus ${inteiro.format(pontos)} pontos do ano, você teria:` : ':'}</p>
        <ul>${lista.map(p => {
          const m = milhas(p), seu = d && p.destino.test(d);
          return `<li class="${seu ? 'seu' : ''}">
          <span><b>${esc(p.nome)}</b>${seu ? '<em>destino usado na conta</em>' : ''}${p.obs ? `<small>${esc(p.obs)}</small>` : ''}</span>
          <span class="transferir-num"><strong>${esc(p.minimo)}</strong>${m ? `<span>≈ ${inteiro.format(m)} ${esc(p.unidade || 'milhas')}</span>` : ''}</span></li>`;
        }).join('')}</ul>
        ${B.dica ? `<p class="transferir-dica">${esc(B.dica)}</p>` : ''}
      </div>`;
  }

  function salasHtml(k) {
    const v = k.vip;
    if (!v.tem && !v.avisos.length) return '';
    return `<div class="salas">
        <h4>Salas VIP</h4>
        ${v.tem ? `<ul>${v.lista.map(x => `<li><b>${esc(x.rede)}</b><span>${esc(vipResumo(x))}</span></li>`).join('')}</ul>` : ''}
        ${v.avisos.map(a => `<p class="aviso-vip">${esc(a)}</p>`).join('')}
        ${v.lista.some(x => /Dragon|LoungeKey|Priority/.test(x.rede)) ? '<a class="link-rest" href="#restaurantes">Seu cartão também vale em restaurantes VIP nos aeroportos · ver lista</a>' : ''}
      </div>`;
  }

  function valorEmReais(n) {
    const m = /(\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?\s*(MILHOES|MILHAO|MIL\b)?/.exec(n);
    if (!m) return null;
    const v = parseFloat(m[1].replace(/\./g, ''));
    return m[2] === 'MIL' ? v * 1e3 : m[2] ? v * 1e6 : v;
  }
  function classificarRenda(bruto) {
    const n = norm(bruto);
    if (!n || n === '-' || n.includes('NAO EXIGIDA') || n.includes('SEM INVESTIMENTO')) return { tipo: 'livre' };
    if (n.includes('CONVITE')) return { tipo: 'convite' };
    if (n.includes('INVESTID') && !n.includes(' OU ') && !n.includes('R$')) return { tipo: 'investimento', valor: valorEmReais(n) };
    const m = /(\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?\s*(MILHOES|MILHAO|MIL\b)?/.exec(n);
    if (m) {
      let v = parseFloat(m[1].replace(/\./g, ''));
      if (m[2] === 'MIL') v *= 1e3; else if (m[2]) v *= 1e6;
      return { tipo: 'renda', valor: v };
    }
    return { tipo: 'desconhecida' };
  }

  function lerHistorico(aba) {
    if (!aba) return [];
    const { partes, colTxt } = Planilha;
    const cab = {};
    for (const [ref, c] of aba.celulas) {
      if (partes(ref).r !== 1) continue;
      const h = norm(c.v);
      if (h.startsWith('DATA DETECTADA')) cab.detectada = partes(ref).c;
      else if (h.startsWith('DATA DA MUDANCA')) cab.mudanca = partes(ref).c;
      else if (h.includes('MUDANCA') || h.includes('CARTAO')) cab.texto = partes(ref).c;
    }
    if (!cab.texto) return [];
    const val = (c, r) => c ? aba.celulas.get(colTxt(c) + r)?.v ?? '' : '';
    const data = v => {
      if (ehNum(v)) return new Date(Math.round((v - 25569) * 864e5));
      const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v));
      return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
    };
    const out = [];
    for (let r = 2; r <= aba.maxLinha; r++) {
      const texto = String(val(cab.texto, r)).trim();
      if (!texto) continue;
      const det = val(cab.detectada, r);
      out.push({ r, texto, detectada: data(det), detectadaTxt: ehNum(det) ? '' : String(det), mudanca: String(val(cab.mudanca, r) || '').trim() });
    }
    return out.sort((a, b) => ((b.detectada?.getTime() || 0) - (a.detectada?.getTime() || 0)) || b.r - a.r);
  }

  /* ---------- contas ---------- */

  // Correções do site por cima da planilha (correcoes.js): pontuação nacional, pontuação no exterior,
  // fórmula que usava o dólar no lugar do gasto e cartões que saem da lista.
  function aplicarCorrecoes(m) {
    const C = window.CORRECOES;
    if (!C) return m;
    m.cartoes = m.cartoes.filter(k => !(C.fora || []).includes(norm(k.nome)));
    // Cartões que não estão na planilha (correcoes.js → novos): copiam as fórmulas de um cartão parecido
    // ("modelo", mesmo programa/transferência) numa linha nova e trocam os dados pelos do site oficial.
    (C.novos || []).forEach((n, i) => {
      const base = m.cartoes.find(k => norm(k.nome) === n.modelo);
      if (!base || m.cartoes.some(k => norm(k.nome) === norm(n.nome))) return;
      const lin = 1000 + i;
      for (const [ref, c] of [...m.aba.celulas]) {
        const p = Planilha.partes(ref);
        if (p.r !== base.linha) continue;
        const nova = { ...c, arvore: undefined };
        if (c.f) nova.f = c.f.replace(/(\$?[A-Z]{1,3})(\$?)(\d+)/g, (t, cl, d, num) => !d && +num === base.linha ? cl + lin : t);
        m.aba.celulas.set(Planilha.colTxt(p.c) + lin, nova);
      }
      const por = (chave, v) => { const l = m.col[chave], x = l && m.aba.celulas.get(l + lin); if (x) { x.f = null; x.v = v; x.arvore = undefined; } };
      por('pontuacao', n.pontuacao);
      por('mensal', n.mensal);
      if (n.transferencia) por('transferencia', n.transferencia);
      const nome = `${n.banco} ${n.produto}`;
      m.cartoes.push({ ...base, linha: lin, id: 'n' + i, banco: n.banco, produto: n.produto, nome, fundo: n.fundo || base.fundo, corTexto: n.corTexto || '#FFFFFF',
        programa: n.programa, bandeira: n.bandeira, tipo: n.tipo, acelerador: '-', renda: n.renda, requisito: classificarRenda(n.renda),
        obs: n.obs, links: n.link ? [n.link] : [], chave: norm(nome + '|-'), vip: lerSalasVip(n.obs), daCasa: true });
    });
    const celula = (col, k) => col && m.aba.celulas.get(col + k.linha);
    const ref = r => { const x = /^\$?([A-Z]+)\$?(\d+)$/.exec(r || ''); return x && { col: x[1], lin: x[2] }; };
    const dolar = ref(m.refDolar), gasto = ref(m.refGasto);
    for (const k of m.cartoes) {
      const inv = (C.isencaoInvestindo || []).find(x => x.cartao === norm(k.nome) && (!x.trecho || norm(k.obs).includes(norm(x.trecho))));
      if (inv) k.isencaoInvest = inv;
      const c = (C.cartoes || {})[norm(k.nome)];
      if (!c) continue;
      if (c.exterior) k.exterior = c.exterior;
      if (typeof c.pontuacao === 'number') {
        const cel = celula(m.col.pontuacao, k);
        if (cel) { cel.f = null; cel.v = c.pontuacao; cel.arvore = undefined; }
      }
      if (c.gastoNoLugarDoDolar && dolar && gasto) {
        const re = new RegExp('\\$?' + dolar.col + '\\$?' + dolar.lin + '(?!\\d)', 'g');
        for (const chave of ['mensal', 'anuidade', 'pontuacao']) {
          const cel = celula(m.col[chave], k);
          if (cel && cel.f) { cel.f = cel.f.replace(re, `$${gasto.col}$${gasto.lin}`); cel.arvore = undefined; }
        }
      }
      // Anuidade conferida no site do banco: a parcela mensal passa a seguir as faixas de gasto do correcoes.js.
      if (Array.isArray(c.mensal) && c.mensal.length && gasto) {
        const cel = celula(m.col.mensal, k);
        if (cel) {
          const g = `$${gasto.col}$${gasto.lin}`;
          cel.f = c.mensal.slice(0, -1).reduceRight((resto, [min, v]) => `IF(${g}>=${Number(min)},${Number(v)},${resto})`, String(Number(c.mensal[c.mensal.length - 1][1])));
          cel.arvore = undefined;
        }
      }
      for (const [de, para] of c.obsTroca || []) if (k.obs && k.obs.includes(de)) k.obs = k.obs.replace(de, para);
      if ((c.obsTroca || []).length) k.vip = lerSalasVip(k.obs);   // salas VIP lidas de novo com o texto corrigido
    }
    return m;
  }

  function milheiroProprio(nome) {
    const M = window.MILHEIROS || {};
    const chave = Object.keys(M).find(k => norm(k) === norm(nome));
    return chave && ehNum(M[chave]) ? M[chave] : null;
  }

  // A anuidade sai de graça com o valor que o visitante informou ter investido (correcoes.js).
  const isentoInvestindo = (k, gasto = estado.gasto) => {
    const q = k.isencaoInvest;
    return !!(q && estado.investido && estado.investido >= q.valor && (!q.gastoMin || gasto >= q.gastoMin));
  };
  const investimentoBasta = k => k.requisito.tipo === 'investimento' && ehNum(k.requisito.valor) && estado.investido >= k.requisito.valor;
  function calculadora(gasto) {
    const trocas = { [modelo.aba.nome + '!' + modelo.refGasto]: gasto };
    if (dolarAoVivo && modelo.refDolar) trocas[modelo.aba.nome + '!' + modelo.refDolar] = dolarAoVivo.valor;
    // Valor do milheiro definido pelo site (milheiros.js) no lugar do da planilha.
    for (const m of modelo.milheiros) {
      const v = milheiroProprio(m.nome);
      if (v !== null) trocas[modelo.aba.nome + '!' + m.ref] = v;
    }
    // Isenção vitalícia marcada pelo visitante, ou alcançada com o valor investido: anuidade e mensalidade zeradas.
    for (const k of modelo.cartoes) {
      if (!estado.isentos.has(k.chave) && !isentoInvestindo(k, gasto)) continue;
      for (const c of ['anuidade', 'mensal']) if (modelo.col[c]) trocas[modelo.aba.nome + '!' + modelo.col[c] + k.linha] = 0;
    }
    return new Planilha.Calculo(livro, trocas);
  }
  function ler(calc, cartao, chave) {
    const letra = modelo.col[chave];
    if (!letra) return null;
    try { return calc.valor(modelo.aba, letra + cartao.linha); } catch (e) { return null; }
  }

  function calcular() {
    const calc = calculadora(estado.gasto);
    resultados = modelo.cartoes.map(k => {
      const v = chave => ler(calc, k, chave);
      const r = {
        cartao: k,
        liquido: v('liquido'),
        anuidade: v('anuidade'),
        mensal: v('mensal'),
        pontuacao: v('pontuacao'),
        pontosAno: v('pontosAno'),
        bonus: v('bonus'),
        valorMilhas: v('valorMilhas'),
        tarifas: v('tarifas'),
        transferencia: String(v('transferencia') ?? '').trim()
      };
      if (!ehNum(r.anuidade) && ehNum(r.mensal)) r.anuidade = r.mensal * 12;
      return r;
    }).filter(r => ehNum(r.liquido));
    resultados.sort((a, b) => b.liquido - a.liquido);
  }

  const ehIsento = k => estado.isentos.has(k.chave);
  function visivel(r) {
    const k = r.cartao;
    const f = estado.recompensa, tipo = tipoRetorno(k);
    if (f !== 'todos' && !tipo.includes(f)) return 'filtro';
    if (ehIsento(k)) return true; // o cartão já é do visitante
    if (estado.semAnuidade && ehNum(r.anuidade) && r.anuidade > 0) return 'filtro';
    // Com a renda informada, ficam de fora os só por convite e os de investimento alto (até pedir para ver).
    const escondeRestritos = estado.esconderRestritos || (estado.renda && !estado.verRestritos);
    if (escondeRestritos && (k.requisito.tipo === 'convite' || k.requisito.tipo === 'investimento') && !investimentoBasta(k)) return 'restrito';
    if (estado.renda && !estado.verAcimaRenda && k.requisito.tipo === 'renda' && k.requisito.valor > estado.renda) return 'renda';
    return true;
  }

  // Varre gastos de 0 a 150 mil e anota onde o valor de uma coluna muda
  // (ex.: anuidade some a partir de R$ 25 mil). Só roda ao abrir um cartão.
  function faixas(cartao, chave) {
    const out = [];
    let anterior;
    for (let g = 0; g <= 150000; g += g < 20000 ? 250 : 1000) {
      let v = ler(calculadora(g), cartao, chave);
      if (chave === 'anuidade' && !ehNum(v)) { const m = ler(calculadora(g), cartao, 'mensal'); v = ehNum(m) ? m * 12 : v; }
      const chaveV = ehNum(v) ? Math.round(v * 100) / 100 : String(v ?? '');
      if (chaveV !== anterior) { out.push({ desde: g, v }); anterior = chaveV; }
    }
    return out;
  }

  /* ---------- textos ---------- */

  const moedaGasto = () => brl.format(estado.gasto);

  // Programa onde os pontos caem, como está na coluna "Programa fidelidade".
  const programaDe = k => {
    const p = String(k.programa || '').replace(/[®™]/g, '').replace(/\s+/g, ' ').trim();
    return p === '-' || norm(p) === 'PONTOS' ? '' : p;
  };
  // Cartão de companhia aérea: já acumula milhas, sem transferência.
  const ehAereo = k => {
    const p = norm(programaDe(k));
    return /LATAM|AADVANTAGE|AZUL|SMILES|TUDOAZUL|TAP MILES/.test(p) && !/LIVELO|ESFERA|ATOMOS|DOTZ/.test(p);
  };
  const unidadeDe = k => ehAereo(k) ? 'milhas' : 'pontos';
  const unidadeDestino = destino => /IBERIA|BRITISH|QATAR|AVIOS/.test(norm(destino)) ? 'Avios' : 'milhas';

  const pontuacaoTxt = r => {
    const p = r.pontuacao, k = r.cartao;
    if (!ehNum(p)) return p ? String(p) : '—';
    if (k.pontuacaoPct || k.recompensa === 'cashback') return decimal.format(p * (p < 1 ? 100 : 1)) + '% de volta';
    const np = norm(k.pontuaPor);
    const moeda = np.includes('DOLAR') ? 'US$ 1' : np.includes('REAL') ? 'R$ 1' : '';
    const u = unidadeDe(k);
    return `${decimal.format(p)} ${p === 1 ? u.slice(0, -1) : u}${moeda ? ' por ' + moeda : ''}`;
  };
  const milhasNoDestino = r => ehNum(r.bonus) ? r.bonus * 1000 : null;
  const ehCashback = r => !ehNum(r.valorMilhas) && ehNum(r.pontosAno) && r.cartao.recompensa !== 'milhas';
  function milheiroDe(destino) {
    const d = norm(destino);
    if (!d) return null;
    const calc = calculadora(estado.gasto);
    const ok = modelo.milheiros.find(m => norm(m.nome).includes(d) || d.includes(norm(m.nome).split(' ')[0]))
      || (/IBERIA|BRITISH|QATAR|AVIOS/.test(d) ? modelo.milheiros.find(m => m.nome === 'Avios') : null);
    if (!ok) return null;
    try { return { nome: ok.nome, valor: calc.valor(modelo.aba, ok.ref) }; } catch (e) { return null; }
  }

  // Tipo de retorno do cartão: pontos (Livelo, Esfera...), milhas (programa
  // da companhia aérea) e/ou cashback, conforme a coluna "Pontua por".
  function tipoRetorno(k) {
    if (k.recompensa === 'cashback') return ['cashback'];
    const base = ehAereo(k) ? 'milhas' : 'pontos';
    return k.recompensa === 'ambos' ? [base, 'cashback'] : [base];
  }

  function destinoTag(r) {
    const k = r.cartao, prog = programaDe(k), d = r.transferencia;
    if (ehAereo(k)) return `<span class="tag">Milhas${prog ? ' ' + esc(prog) : ''}</span>`;
    const nome = prog && prog.length <= 18 ? ' ' + esc(prog) : '';
    return `<span class="tag">Pontos${nome}${d ? ' → ' + esc(d) : ''}</span>`;
  }

  const podePedir = r => {
    const k = r.cartao, q = k.requisito;
    if (ehIsento(k)) return true;
    if (q.tipo === 'convite' || (q.tipo === 'investimento' && !investimentoBasta(k))) return false;
    if (estado.renda && q.tipo === 'renda' && q.valor > estado.renda) return false;
    return true;
  };
  function requisitoTexto(k) {
    const q = k.requisito;
    if (q.tipo === 'convite') return 'só por convite do banco';
    if (q.tipo === 'investimento') return `exige ${k.renda.toLowerCase()}`;
    if (q.tipo === 'renda') return `renda mínima de ${brl.format(q.valor)}${/OU|CLIENTE|LIMITE/.test(norm(k.renda)) ? ` (${k.renda})` : ''}`;
    if (q.tipo === 'livre') return 'sem renda mínima exigida';
    return 'a planilha não informa a renda mínima';
  }
  function porQueNao(k) {
    const q = k.requisito;
    if (q.tipo === 'convite') return 'ele é só por convite';
    if (q.tipo === 'investimento') return `ele exige ${k.renda.toLowerCase()}`;
    if (q.tipo === 'renda') return `ele pede renda mínima de ${brl.format(q.valor)}`;
    return 'ele tem exigências maiores';
  }

  function requisitoTag(k) {
    const q = k.requisito;
    if (q.tipo === 'convite') return '<span class="tag alerta">Só por convite</span>';
    if (q.tipo === 'investimento') return `<span class="tag alerta">${esc(k.renda)}</span>`;
    if (q.tipo === 'renda') return `<span class="tag cinza">Renda ${esc(brl.format(q.valor))}+</span>`;
    if (q.tipo === 'livre') return '<span class="tag verde">Sem renda mínima</span>';
    return '';
  }

  // Cartão desenhado: o corpo segue a categoria (Black, Platinum, Gold...) e a
  // cor do banco na planilha entra como detalhe.
  function acabamento(k) {
    const t = norm(k.tipo + ' ' + k.produto);
    if (t.includes('ULTRAVIOLETA')) return 'roxo';
    if (/GOLD|OURO/.test(t)) return 'ouro';
    if (/PLATIN|GRAPHENE|CROMA/.test(t) && !/BLACK/.test(t)) return 'prata';
    if (/BLACK|INFINITE|NANQUIM|GRAFITE|CARBON|WIN|PRIVILEGE|LEGEND|CENTURION/.test(t)) return 'preto';
    return 'cor';
  }
  function bandeiraSvg(k) {
    const b = norm(k.bandeira);
    if (b.includes('AMEX')) return '<svg class="bd amex" viewBox="0 0 60 38" aria-hidden="true"><rect width="60" height="38" rx="5" fill="#2E77BC"/><text x="30" y="24" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="13" fill="#fff" letter-spacing=".5">AMEX</text></svg>';
    if (b.includes('ELO') && !b.includes('VISA')) return '<svg class="bd elo" viewBox="0 0 60 38" aria-hidden="true"><circle cx="11" cy="19" r="8" fill="#FFCB05"/><circle cx="11" cy="19" r="4" fill="currentColor"/><text x="38" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="22" fill="currentColor">elo</text></svg>';
    if (b.includes('MASTER') && !b.includes('VISA')) return '<svg class="bd mc" viewBox="0 0 60 38" aria-hidden="true"><circle cx="22" cy="19" r="14" fill="#EB001B"/><circle cx="38" cy="19" r="14" fill="#F79E1B"/><path d="M30 7.5a14 14 0 0 1 0 23 14 14 0 0 1 0-23z" fill="#FF5F00"/></svg>';
    return '<svg class="bd visa" viewBox="0 0 60 38" aria-hidden="true"><text x="58" y="29" text-anchor="end" font-family="Arial Black,Arial,sans-serif" font-style="italic" font-weight="900" font-size="22" fill="currentColor" letter-spacing="-.5">VISA</text></svg>';
  }
  const SEM_CONTATO = '<svg class="nfc" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7.5a6 6 0 0 1 0 9M11.5 5a10 10 0 0 1 0 14M15 2.8a13.5 13.5 0 0 1 0 18.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  // Foto do cartão (img/cartoes, achadas na internet e recortadas); sem foto, fica o desenho.
  const FOTO_CARTAO = {
    'BRADESCO THE CENTURION CARD': 'centurion', 'REVOLUT ULTRA': 'revolut-ultra', 'SANTANDER AADVANTAGE': 'santander-aadvantage',
    'CAIXA ICONE': 'caixa-icone', 'C6 BANK GRAPHENE WORLD LEGEND': 'c6-graphene', 'BANCO DO BRASIL ALTUS': 'bb-altus',
    'XP INVESTIMENTOS PRIVILEGE': 'xp-privilege', 'REVOLUT METAL': 'revolut-metal', 'SICOOB ZENITH': 'sicoob-zenith',
    'PORTO SEGURO': 'porto-seguro', 'BRADESCO AETERNUM': 'bradesco-aeternum', 'ITAU THE ONE': 'itau-the-one',
    'NOMAD EXPLORER': 'nomad-explorer', 'SICREDI': 'sicredi', 'BRB DUX': 'brb-dux', 'SANTANDER UNLIMITED': 'santander-unlimited',
    'UNICRED IMPAR': 'unicred-impar', 'BANESCARD': 'banescard', 'C6 BANK CARBON': 'c6-carbon', 'C6 BANK CARBON (COM ACELERADOR)': 'c6-carbon',
    'CAIXA ELO DINERS': 'caixa-elo-diners', 'C6 BANK PLATINUM': 'c6-platinum', 'BANCO DO BRASIL ALTUS LIV': 'bb-altus-liv',
    'SANTANDER UNIQUE': 'santander-unique', 'XP INVESTIMENTOS': 'xp', 'BTG+ BLACK': 'btg-black', 'NUBANK ULTRAVIOLETA': 'nubank-ultravioleta',
    'SICOOB BLACK MERIT PRO': 'sicoob-merit', 'UNICRED': 'unicred', 'C6 BANK BLACK': 'c6-black', 'BTG ULTRABLUE': 'btg-ultrablue',
    'BANCO INTER WIN': 'inter-win', 'ITAU LATAM PASS INFINITE / BLACK': 'itau-latam-black', 'UNIPRIME BLACK MASTERCARD': 'uniprime-black',
    'PICPAY CARD': 'picpay', 'BANCO INTER BLACK': 'inter-black', 'ITAU LATAM PASS PLATINUM': 'itau-latam-platinum',
    'BANCO PAN MELIUZ': 'pan-meliuz', 'ITAU AZUL': 'itau-azul', 'BRADESCO THE PLATINUM CARD': 'bradesco-platinum',
    'NUBANK CROMA': 'nubank-croma', 'BANCO PAN BUSCAPE': 'pan-buscape', 'BRADESCO ELO NANQUIM': 'bradesco-nanquim',
    'RAPPICARD INFINITE': 'rappi-infinite', 'BARI BARICARD': 'bari', 'ITAU CLICK': 'itau-click', 'RAPPICARD GOLD': 'rappi-gold', 'DIGIO': 'digio'
  };
  const fotoDe = k => {
    const n = norm(k.nome).replace(/®/g, '');
    return FOTO_CARTAO[n] || (n.startsWith('C6 BANK C6 NORMAL') ? 'c6-normal' : null);
  };

  const cartaoVisual = (k, classe = 'cartao') => {
    const foto = fotoDe(k);
    if (foto) {
      const img = `<img src="img/cartoes/${foto}.webp" alt="" loading="lazy" decoding="async">`;
      return classe === 'mini' ? `<span class="mini foto" aria-hidden="true">${img}</span>`
        : `<div class="cartao foto" role="img" aria-label="Cartão ${esc(k.nome)}, ${esc(k.bandeira)}">${img}</div>`;
    }
    const est = `style="--acc:${esc(k.fundo)};--c:${esc(k.fundo)};--t:${esc(k.corTexto)}"`;
    const ac = acabamento(k);
    if (classe === 'mini') return `<span class="mini ${ac}" ${est} aria-hidden="true"><span>${esc(k.banco)}</span>${bandeiraSvg(k)}</span>`;
    return `<div class="cartao ${ac}" ${est} role="img" aria-label="Cartão ${esc(k.nome)}, ${esc(k.bandeira)}">
        <div class="cartao-topo">
          <div><div class="cartao-banco">${esc(k.banco)}</div>${k.produto ? `<div class="cartao-produto">${esc(k.produto)}</div>` : ''}</div>
          ${SEM_CONTATO}
        </div>
        <span class="chip"><i></i></span>
        <div class="cartao-pe"><span>${k.tipo === k.produto ? '' : esc(k.tipo)}</span>${bandeiraSvg(k)}</div>
      </div>`;
  };

  // usados na página de conferência dos desenhos
  window.desenharCartao = cartaoVisual;
  window.cartoesDaPlanilha = () => modelo ? modelo.cartoes : [];

  function contaHtml(r) {
    const linhas = [];
    const g12 = estado.gasto * 12;
    if (ehCashback(r)) {
      linhas.push(['Cashback no ano', brl.format(r.pontosAno)]);
    } else {
      const k = r.cartao, prog = programaDe(k), u = unidadeDe(k);
      const U = u.charAt(0).toUpperCase() + u.slice(1);
      if (ehNum(r.pontosAno)) linhas.push([`${U}${prog ? ' ' + esc(prog) : ''} no ano (${esc(pontuacaoTxt(r))})`, `${inteiro.format(r.pontosAno)} ${u}`]);
      const destino = r.transferencia, mil = milheiroDe(destino);
      // Sem a coluna de bônus (ex.: Revolut), deduz as milhas pelo valor em reais.
      const md = milhasNoDestino(r) || (ehNum(r.valorMilhas) && mil && ehNum(mil.valor) && mil.valor > 0 ? Math.round(r.valorMilhas / mil.valor * 1000) : null);
      if (md && destino && !ehAereo(k)) {
        const taxa = ehNum(r.pontosAno) && r.pontosAno > 0 ? md / r.pontosAno : 1;
        const bonus = taxa > 1.01 ? ` com ${inteiro.format((taxa - 1) * 100)}% de bônus`
          : taxa < 0.99 ? ` (1 ${u.slice(0, -1)} vale ${decimal.format(taxa)} ${unidadeDestino(destino) === 'Avios' ? 'Avios' : 'milha'})` : '';
        linhas.push([`Transferidos para ${esc(destino)}${bonus}`, `${inteiro.format(md)} ${unidadeDestino(destino)}`]);
      }
      if (ehNum(r.valorMilhas)) linhas.push([`Valor em reais${mil && ehNum(mil.valor) ? ` (milheiro ${esc(mil.nome)} a ${brl2.format(mil.valor)})` : ''}`, brl.format(r.valorMilhas)]);
    }
    const anu = ehNum(r.anuidade) ? r.anuidade : 0;
    linhas.push([ehIsento(r.cartao) ? 'Anuidade (sua isenção vitalícia)' : isentoInvestindo(r.cartao) ? 'Anuidade (grátis com seu investimento)' : 'Anuidade no seu gasto', anu > 0 ? '− ' + brl.format(anu) : 'Grátis', anu > 0 ? 'menos' : '']);
    if (ehNum(r.tarifas) && r.tarifas > 0) linhas.push(['Tarifas extras', '− ' + brl.format(r.tarifas), 'menos']);
    linhas.push(['Sobra por ano', brl.format(r.liquido), 'total']);
    return `<ul class="conta">${linhas.map(([a, b, c]) => `<li class="${c || ''}"><span>${a}</span><span>${b}</span></li>`).join('')}</ul>`;
  }

  /* ---------- tela ---------- */

  let filtrosRkProntos = false;
  function desenhar() {
    if (!modelo) return;
    if (!filtrosRkProntos) { montarFiltrosRk(); filtrosRkProntos = true; }
    calcular();
    const lista = [], ocultos = { restrito: 0, renda: 0, filtro: 0 };
    for (const r of resultados) { const v = visivel(r); if (v === true) lista.push(r); else ocultos[v]++; }

    // Vencedor
    const venc = $('#vencedor');
    if (!lista.length) {
      venc.innerHTML = '<p class="vazio">Nenhum cartão atende a esses filtros. Tente liberar algum deles acima.</p>';
    } else {
      // O destaque é o melhor cartão que a pessoa pode pedir: fora os só por
      // convite, os de investimento alto e os de renda acima da informada.
      const r = lista.find(podePedir) || lista[0], k = r.cartao;
      const acima = lista[0] !== r ? lista[0] : null;
      const pct = r.liquido / (estado.gasto * 12) * 100;
      venc.innerHTML = top5Html(lista.filter(podePedir).slice(0, 5)) + `<article class="vencedor">
        ${cartaoVisual(k)}
        <div>
          <span class="vencedor-tag">★ Melhor para ${esc(moedaGasto())}/mês${ehIsento(k) ? ' · é o seu' : ''}</span>
          <h2>${esc(k.nome)}</h2>
          <p class="sub">${esc([k.programa, k.bandeira].filter(x => x && x !== '-').join(' · '))}</p>
          <p class="requisito">${ehIsento(k) ? 'Você já tem este cartão.' : `${k.requisito.tipo === 'desconhecida' ? '' : `<b>Para pedir:</b> ${esc(requisitoTexto(k))}. `}A aprovação depende da análise de crédito do banco.`}</p>
          <div class="valor-grande num">${esc(brl.format(r.liquido))}<small>por ano</small></div>
          <p class="valor-extra">Equivale a <b>${esc(decimal.format(pct))}% de volta</b> em tudo que você passa no cartão, ou ${esc(brl.format(r.liquido / 12))} por mês.</p>
          ${contaHtml(r)}
          ${indicacaoHtml(k)}
          ${transferirHtml(r)}
          ${salasHtml(k)}
          <div class="cta-row">
            <button type="button" class="cta cta-a" data-abrir="${k.id}">Ver benefícios</button>
            ${k.links[0] ? `<a class="cta cta-b" href="${esc(k.links[0])}" target="_blank" rel="noopener">Site oficial ↗</a>` : ''}
          </div>
          ${acima ? `<p class="vice acima">Rende mais o <b>${esc(acima.cartao.nome)}</b> (${esc(brl.format(acima.liquido))}/ano), mas ${esc(porQueNao(acima.cartao))}.</p>` : ''}
          ${comparacaoHtml(r, lista)}
        </div>
      </article>`;
    }

    // Ranking ("ver outros cartões"): só os que a renda permite pedir; primeiro os
    // sem anuidade no gasto informado, depois os que mais rendem em pontos.
    const ordem = lista.filter(passaFiltroRk).map((r, i) => [r, i]).sort(([a, i], [b, j]) => semAnuidade(b) - semAnuidade(a) || i - j).map(([r]) => r);
    listaVisivel = ordem;
    const mostrados = ordem.slice(0, estado.limite);
    const maior = Math.max(1, ...lista.map(r => r.liquido));
    $('#ranking').innerHTML = mostrados.map((r, i) => {
      const k = r.cartao, aberto = estado.abertos.has(k.id);
      const grupo = i === 0 || semAnuidade(mostrados[i - 1]) !== semAnuidade(r)
        ? `<li class="ranking-grupo">${semAnuidade(r) ? 'Sem anuidade no seu gasto' : 'Com anuidade (já descontada do valor)'}</li>` : '';
      const anu = ehNum(r.anuidade) ? r.anuidade : null;
      const tags = [
        ehIsento(k) ? '<span class="tag verde">Sua isenção vitalícia</span>' : '',
        !ehIsento(k) && isentoInvestindo(k) ? '<span class="tag verde">Anuidade grátis com seu investimento</span>' : '',
        ehIsento(k) || isentoInvestindo(k) ? '' : k.isencaoInvest && anu ? `<span class="tag cinza">Anuidade ${esc(brl.format(anu))} · grátis investindo ${esc(brl.format(k.isencaoInvest.valor))}</span>` : anu === 0 ? '<span class="tag verde">Anuidade grátis</span>' : anu ? `<span class="tag cinza">Anuidade ${esc(brl.format(anu))}</span>` : '',
        k.recompensa === 'cashback' ? '<span class="tag">Cashback</span>' : k.recompensa === 'ambos' ? `${destinoTag(r)}<span class="tag">ou cashback</span>` : destinoTag(r),
        k.acelerador && k.acelerador !== '-' ? `<span class="tag">${esc(k.acelerador.length < 20 ? k.acelerador : 'Promoção')}</span>` : '',
        k.vip.tem ? '<span class="tag">Sala VIP</span>' : '',
        requisitoTag(k)
      ].join('');
      return `${grupo}<li class="item${i < 3 ? ' top' : ''}${i < 3 ? ` medalha-${i + 1}` : ''}${aberto ? ' aberto' : ''}" id="${k.id}">
        <button type="button" class="item-linha" aria-expanded="${aberto}" aria-controls="${k.id}-d">
          <span class="pos">${i + 1}</span>
          ${cartaoVisual(k, 'mini')}
          <span class="item-corpo">
            <span class="item-nome">${esc(k.nome)}</span>
            <span class="item-desc">${esc([pontuacaoTxt(r), programaDe(k)].filter(x => x && x !== '—').join(' · '))}</span>
            <span class="tags">${tags}</span>
          </span>
          <span class="item-valor">
            <b class="${r.liquido < 0 ? 'neg' : ''}">${esc(brl.format(r.liquido))}</b>
            <small>por ano</small>
            <span class="barra"><i style="width:${Math.max(0, r.liquido / maior * 100).toFixed(1)}%"></i></span>
          </span>
          <span class="seta" aria-hidden="true"></span>
          ${metricasHtml(r)}
        </button>
        <div class="detalhe" id="${k.id}-d" ${aberto ? '' : 'hidden'}>${aberto ? detalheHtml(r) : ''}</div>
      </li>`;
    }).join('');

    $('#rk-vazio').hidden = !!ordem.length;
    const faltam = ordem.length - mostrados.length;
    const btnMais = $('#ranking-mais');
    btnMais.hidden = !faltam && ordem.length <= POR_PAGINA;
    btnMais.dataset.acao = faltam ? 'mais' : 'menos';
    btnMais.textContent = faltam ? `Ver mais ${Math.min(POR_PAGINA, faltam)} cartões (faltam ${faltam})` : `Mostrar só os ${POR_PAGINA} melhores`;

    const paraQuem = estado.renda && !estado.verAcimaRenda ?` para a sua renda de ${brl.format(estado.renda)}` : '';
    const nFiltros = [filtroRk.busca, filtroRk.banco, filtroRk.bandeira, filtroRk.vip, filtroRk.cashback, filtroRk.acelerador, estado.semAnuidade].filter(Boolean).length;
    $('#rk-filtros-n').textContent = nFiltros ? ` · ${nFiltros}` : '';
    if (document.activeElement !== $('#rk-gasto')) $('#rk-gasto').value = inteiro.format(estado.gasto);
    $('#rk-sem-anuidade').checked = estado.semAnuidade;
    const partesNota = [`${mostrados.length} de ${ordem.length} cartões${paraQuem}: primeiro os sem anuidade com ${moedaGasto()} por mês, depois os com anuidade; em cada grupo, do que mais rende em pontos para o que menos rende (valor por ano, já descontada a anuidade).`];
    if (!estado.renda) partesNota.push('Informe sua renda no simulador para ver só os cartões que você consegue pedir.');
    const nOcultos = ocultos.restrito + ocultos.renda;
    $('#ranking-nota').innerHTML = esc(partesNota.join(' ')) + (nOcultos ? ` <span class="ocultos">${[
      ocultos.restrito ? `${ocultos.restrito} só por convite ou investimento alto (<button type="button" data-mostrar-restritos>mostrar</button>)` : '',
      ocultos.renda ? `${ocultos.renda} pedem renda acima da sua (<button type="button" data-ver-acima>mostrar</button>)` : ''
    ].filter(Boolean).join(' · ')} fora da lista.</span>` : '');

    $('#carregando').hidden = true;
  }

  const semAnuidade = r => ehIsento(r.cartao) || (ehNum(r.anuidade) && r.anuidade <= 0) ? 1 : 0;

  // Filtros que valem só para a lista do ranking (o destaque do simulador não muda).
  const filtroRk = { busca: '', banco: '', bandeira: '', vip: false, cashback: false, acelerador: false };
  const temAcelerador = k => !!k.acelerador && k.acelerador !== '-';
  // "Visa / Master", "ELO"... viram as bandeiras de verdade; cartão das duas entra nas duas.
  const BANDEIRAS = [['Amex', /AMEX|AMERICAN/], ['Elo', /\bELO\b/], ['Mastercard', /MASTER/], ['Visa', /VISA/]];
  const bandeirasDe = k => BANDEIRAS.filter(([, re]) => re.test(norm(k.bandeira))).map(([nome]) => nome);
  function passaFiltroRk(r) {
    const k = r.cartao, f = filtroRk;
    if (f.busca && !norm([k.nome, k.banco, k.bandeira, k.programa].join(' ')).includes(norm(f.busca))) return false;
    if (f.banco && k.banco !== f.banco) return false;
    if (f.bandeira && !bandeirasDe(k).includes(f.bandeira)) return false;
    if (f.vip && !k.vip.tem) return false;
    if (f.cashback && k.recompensa === 'milhas') return false;
    if (f.acelerador && !temAcelerador(k)) return false;
    return true;
  }
  // Faixa de números de cada cartão na lista: como pontua, quanto entra por mês, quanto custa e quanto vale.
  function metricasHtml(r) {
    const k = r.cartao, mil = milheiroDe(r.transferencia), anu = ehNum(r.anuidade) ? r.anuidade : null;
    const m = [['Pontuação', (pontuacaoTxt(r) || '—') + (k.exterior ? ` · ${decimal.format(k.exterior)} no exterior` : '')]];
    if (ehCashback(r)) m.push(['Cashback por mês', brl.format(r.pontosAno / 12)]);
    else if (ehNum(r.pontosAno)) m.push([`${unidadeDe(k).replace(/^./, c => c.toUpperCase())} por mês`, inteiro.format(Math.round(r.pontosAno / 12))]);
    m.push(['Anuidade', ehIsento(k) ? 'isenta (sua)' : anu === 0 ? 'grátis' : anu ? brl.format(anu) : '—']);
    if (!ehCashback(r) && mil && ehNum(mil.valor)) m.push([`Milheiro ${mil.nome}`, brl2.format(mil.valor)]);
    if (!ehCashback(r) && ehNum(r.valorMilhas)) m.push(['Valem no ano', brl.format(r.valorMilhas)]);
    return `<span class="rk-metricas">${m.map(([a, b]) => `<span><small>${esc(a)}</small><b>${esc(b)}</b></span>`).join('')}</span>`;
  }
  function montarFiltrosRk() {
    const opcoes = (lista, atual) => [...new Set(lista.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'))
      .map(v => `<option${v === atual ? ' selected' : ''}>${esc(v)}</option>`).join('');
    $('#rk-banco').innerHTML = `<option value="">Todos os bancos</option>${opcoes(modelo.cartoes.map(k => k.banco), filtroRk.banco)}`;
    $('#rk-bandeira').innerHTML = `<option value="">Todas as bandeiras</option>${opcoes(modelo.cartoes.flatMap(bandeirasDe), filtroRk.bandeira)}`;
  }

  // Os 5 que mais rendem entre os que a pessoa pode pedir, logo na primeira tela.
  function top5Html(top) {
    if (top.length < 2) return '';
    const renda = estado.renda ? ` com renda de ${brl.format(estado.renda)}` : '';
    return `<div class="top5">
      <h2>Os ${top.length} melhores cartões para ${esc(moedaGasto())}/mês${esc(renda)}</h2>
      <ol>${top.map((r, i) => {
        const k = r.cartao, anu = ehNum(r.anuidade) ? r.anuidade : null;
        return `<li><button type="button" data-abrir="${k.id}">
          <span class="pos">${i + 1}</span>${cartaoVisual(k, 'mini')}
          <span class="top5-nome"><b>${esc(k.nome)}</b><small>${esc(pontuacaoTxt(r))}${ehIsento(k) ? ' · é o seu' : anu === 0 ? ' · sem anuidade' : anu ? ` · anuidade ${brl.format(anu)}` : ''}</small></span>
          <span class="top5-valor"><b class="${r.liquido < 0 ? 'neg' : ''}">${esc(brl.format(r.liquido))}</b><small>por ano</small></span>
        </button></li>`;
      }).join('')}</ol>
      ${estado.renda ? '' : '<p class="top5-nota">Informe sua renda acima para ver só os cartões que você consegue pedir.</p>'}
    </div>`;
  }

  // Os cartões com isenção vitalícia do visitante contra o melhor da lista.
  function comparacaoHtml(melhor, lista) {
    const meus = resultados.filter(x => ehIsento(x.cartao));
    if (!meus.length) return '';
    return `<div class="meus">
      <h3>Seus cartões com isenção vitalícia</h3>
      <ul>${meus.map(m => {
        const pos = lista.indexOf(m) + 1;
        const onde = pos ? `${pos}º lugar` : 'fora deste filtro';
        const fim = m === melhor
          ? '<em class="ok">É o melhor para você com esse gasto. Continue usando.</em>'
          : `<em>O 1º colocado rende <b>${esc(brl.format(melhor.liquido - m.liquido))} a mais</b> por ano.</em>`;
        return `<li><span><b>${esc(m.cartao.nome)}</b> · ${onde} · ${esc(brl.format(m.liquido))}/ano</span>${fim}</li>`;
      }).join('')}</ul>
    </div>`;
  }

  function detalheHtml(r) {
    const k = r.cartao;
    const beneficios = k.obs.split(/\n+/).map(s => s.trim()).filter(Boolean).map(l => {
      const aviso = /^⚠/.test(l);
      const sub = /^[•·\-–]/.test(l);
      const t = l.replace(/^(✔️|✔|✅|⚠️|⚠|•|·|-|–|\*)\s*/u, '').replace(/^️/, '').trim();
      if (aviso && k.vip.avisos.includes(t)) return ''; // já aparece no quadro de salas VIP
      return t ? `<li class="${aviso ? 'aviso' : sub ? 'sub' : ''}">${esc(t)}</li>` : '';
    }).join('');
    // Informações do site oficial que a planilha não tem (extras.js)
    const extra = (window.EXTRAS || {})[norm(k.nome.replace(/\s*\([^)]*\)$/, ''))];
    const extrasHtml = extra && extra.beneficios && extra.beneficios.length
      ? extra.beneficios.map(b => `<li class="extra">${esc(b)} <a href="${esc(extra.link || '#')}" target="_blank" rel="noopener">${esc(extra.fonte || 'site oficial')}</a></li>`).join('') : '';
    const todosBeneficios = beneficios + extrasHtml;

    const fAnu = ehIsento(k) ? [] : faixas(k, 'anuidade').filter(f => ehNum(f.v));
    const fPts = faixas(k, 'pontuacao');
    const regraAnu = fAnu.length > 1
      ? `<p><b>Anuidade muda com o gasto:</b> ${fAnu.map(f => `${f.desde === 0 ? 'abaixo de ' + brl.format(fAnu[1].desde) : 'a partir de ' + brl.format(f.desde)}/mês: ${f.v > 0 ? brl.format(f.v) + '/ano' : 'grátis'}`).join(' · ')}</p>` : '';
    const regraPts = fPts.length > 1
      ? `<p><b>Pontuação muda com o gasto:</b> ${fPts.map(f => `${f.desde === 0 ? 'abaixo de ' + brl.format(fPts[1].desde) : 'a partir de ' + brl.format(f.desde)}: ${esc(pontuacaoTxt({ pontuacao: f.v, cartao: k }))}`).join(' · ')}</p>` : '';

    const ficha = [
      ['Programa', k.programa],
      ['Bandeira', k.bandeira],
      ['Categoria', k.tipo],
      ['Exige', k.renda],
      ['Pontuação', pontuacaoTxt(r)],
      ['No exterior', k.exterior ? `${decimal.format(k.exterior)} pontos por US$ 1` : ''],
      ['Transfere para', r.transferencia],
      ['Anuidade no seu gasto', ehNum(r.anuidade) ? (r.anuidade > 0 ? brl.format(r.anuidade) : 'Grátis') : '']
    ].filter(([, v]) => v && !/^[-?—\s]+$/.test(String(v)));

    const nomeLink = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return 'site'; } };

    // Última mudança de regra deste cartão registrada na planilha (aba de histórico).
    const mud = (modelo.historico || []).find(n => { const i = n.texto.indexOf(':'); const t = norm(i > 0 && i < 50 ? n.texto.slice(0, i) : '').replace('PORTO BANK', 'PORTO SEGURO'); return t && (norm(k.nome).startsWith(t) || t.startsWith(norm(k.nome))); });
    const mudHtml = mud ? `<div class="mudanca-cartao"><h4>Última mudança de regra</h4><p>${esc(mud.texto.slice(mud.texto.indexOf(':') + 1).trim().replace(/^./, c => c.toUpperCase()))}</p>
      <small>${mud.detectada ? `Registrada em ${esc(mud.detectada.toLocaleDateString('pt-BR'))}` : ''}${mud.mudanca && !/^n[aã]o especificad/i.test(mud.mudanca) ? ` · vale desde ${esc(mud.mudanca)}` : ''}</small></div>` : '';

    return `<div>
        ${mudHtml}
        ${salasHtml(k)}
        ${todosBeneficios ? `<h4>Benefícios</h4><ul class="beneficios">${todosBeneficios}</ul>` : ''}
      </div>
      <div>
        <h4>Ficha</h4>
        <dl class="ficha">${ficha.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
        ${regraAnu || regraPts ? `<div class="faixas">${regraAnu}${regraPts}</div>` : ''}
        <h4 style="margin-top:18px">Como chegamos no valor</h4>
        ${contaHtml(r)}
        ${transferirHtml(r)}
        ${indicacaoHtml(k)}
        <label class="chave chave-detalhe"><input type="checkbox" data-isento="${esc(k.chave)}" ${ehIsento(k) ? 'checked' : ''}><span></span>Tenho isenção vitalícia de anuidade deste cartão</label>
        ${k.links.length ? `<div class="fontes">${k.links.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(nomeLink(u))}</a>`).join('')}</div>` : ''}
      </div>`;
  }

  function desenharNovidades() {
    // A planilha repete a mesma mudança do cartão em várias datas: de início, só a mais recente de cada cartão;
    // "Ver todas" mostra o histórico inteiro.
    const lista = modelo.historico;
    const nomeDe = n => { const i = n.texto.indexOf(':'); return norm(i > 0 && i < 50 ? n.texto.slice(0, i) : n.texto); };
    const vistas = new Set();
    const recentes = lista.filter(n => !vistas.has(nomeDe(n)) && vistas.add(nomeDe(n)));
    const ul = $('#lista-novidades'), btn = $('#mais-novidades');
    const bloco = document.querySelector('.regras-bloco');
    bloco.hidden = !lista.length; // sem histórico na planilha, só as notícias
    if (!lista.length) return;
    const todas = btn.dataset.todas === '1';
    const mostrar = todas ? lista : recentes;
    ul.innerHTML = mostrar.map(n => {
      const i = n.texto.indexOf(':');
      const titulo = i > 0 && i < 50 ? n.texto.slice(0, i) : 'Mudança de regra';
      const corpo = i > 0 && i < 50 ? n.texto.slice(i + 1).trim() : n.texto;
      const data = n.detectada ? n.detectada.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }) : n.detectadaTxt;
      const quando = n.mudanca && !/^n[aã]o especificad/i.test(n.mudanca) ? `<span class="quando">Vale desde: ${esc(n.mudanca)}</span>` : '';
      return `<li class="novidade"><time>${esc(data)}</time><h3>${esc(titulo)}</h3><p>${esc(corpo.charAt(0).toUpperCase() + corpo.slice(1))}</p>${quando}</li>`;
    }).join('');
    btn.hidden = lista.length <= recentes.length;
    btn.textContent = todas ? 'Mostrar só a mais recente de cada cartão' : `Ver o histórico completo (${lista.length} registros)`;
  }

  /* ---------- restaurantes VIP ---------- */

  const REDE_ROTULO = { dp: 'DP', lkpp: 'LK/PP' };
  const REDE_NOME = { dp: 'Dragon Pass', lkpp: 'LoungeKey / Priority Pass' };
  const selo = r => `<span class="selo ${r}" title="${REDE_NOME[r]}">${REDE_ROTULO[r]}</span>`;
  const ICONES = {
    sino: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0-6 6v3.5L4.5 16h15L18 12.5V9a6 6 0 0 0-6-6zm-2 15a2 2 0 0 0 4 0" fill="currentColor"/></svg>',
    relogio: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="currentColor"/><path d="M12 7v5l3.5 2" stroke="#0C1426" stroke-width="2" fill="none" stroke-linecap="round"/></svg>'
  };
  let redeRest = 'todos';

  // Logos só das redes grandes (ícone do site de cada marca); o resto fica com o selo de iniciais.
  const LOGOS_REST = [[/heineken/i, 'heineken.com'], [/grand cru/i, 'grandcru.com.br'], [/paris 6/i, 'paris6.com.br'], [/seara/i, 'seara.com.br']];
  // Detalhes (onde fica, horário, quanto vale) e restaurantes a mais: só assinante, vindos do servidor.
  const IATA_REST = { 'Belém': 'BEL', 'Belo Horizonte': 'CNF', 'Brasília': 'BSB', 'Campinas': 'VCP', 'Florianópolis': 'FLN', 'Fortaleza': 'FOR',
    'Foz do Iguaçu': 'IGU', 'Goiânia': 'GYN', 'Ilhéus': 'IOS', 'Maceió': 'MCZ', 'Porto Alegre': 'POA', 'Recife': 'REC', 'Salvador': 'SSA',
    'São Luís': 'SLZ', 'Vitória': 'VIX', 'Curitiba': 'CWB' };
  const iataRest = a => { const m = /·\s*([A-Z]{3})/.exec(a.sub || ''); return m ? m[1] : IATA_REST[a.cidade] || ''; };
  let restDet = null;
  async function restDoAssinante() {
    if (restDet || !(window.oammlAssinatura && window.oammlAssinatura.ativo) || !window.oammlToken) return;
    try {
      const r = await fetch(`https://oamml-assinatura.ondeasmilhasmelevam.workers.dev/restaurantes`, { headers: { authorization: `Bearer ${await window.oammlToken()}` } });
      if (!r.ok) return;
      restDet = await r.json();
      desenharRestaurantes();
    } catch (e) { /* fica com a lista pública */ }
  }
  document.addEventListener('assinatura', restDoAssinante);
  const restChave = n => norm(n).toLowerCase().replace(/[^a-z0-9]/g, '');
  function restDetalhe(d) {
    return `<div class="rest-det">${d.aviso ? `<em>${esc(d.aviso)}</em>` : ''}${d.onde ? `<p>📍 ${esc(d.onde)}</p>` : ''}${d.horario ? `<p>🕒 ${esc(d.horario)}</p>` : ''}${(d.vale || []).length ? `<p class="rest-vale">${d.vale.map(v => `<span>${esc(v)}</span>`).join('')}</p>` : ''}</div>`;
  }
  function desenharRestaurantes() {
    const R0 = window.RESTAURANTES_VIP;
    if (!R0) { erroFonte('#restaurantes'); return; }
    // Assinante: junta os detalhes a cada nome e acrescenta os restaurantes e aeroportos que a lista pública não tem.
    let R = R0;
    const det = {};
    if (restDet) {
      // Para o assinante, a lista detalhada manda (é mais completa); nomes da lista pública que não aparecem nela ficam também.
      const GEN = new Set(['living', 'restaurante', 'lounge', 'experience', 'gourmet', 'cucina', 'airport', 'steak', 'ouro', 'preto']);
      const toks = n => norm(n).toLowerCase().replace(/[’'`]/g, '').split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !GEN.has(w)).map(w => w.slice(0, 6));
      const mesmo = (a, b) => { const ta = toks(a), tb = toks(b); const ka = restChave(a), kb = restChave(b); return ta.some(t => tb.includes(t)) || (ka.length >= 4 && kb.length >= 4 && (ka.startsWith(kb) || kb.startsWith(ka))); };
      const aeros = R0.aeroportos.map(a => {
        const iata = iataRest(a), lista = (restDet.aeroportos || {})[iata] || [];
        if (!lista.length) return { ...a, _iata: iata };
        lista.forEach(d => { (det[iata + '|' + d.nome] = det[iata + '|' + d.nome] || []).push(d); });
        const publicos = (a.terminais || [{ lista: a.lista }]).flatMap(t => t.lista).filter(i => !lista.some(d => mesmo(i[0], d.nome)));
        const vistos = new Set();
        const L = [...lista.map(d => [d.nome, ...d.redes]), ...publicos].filter(i => !vistos.has(i[0]) && vistos.add(i[0]));
        return { ...a, terminais: [{ nome: '', lista: L }], _iata: iata };
      });
      const tem = new Set(aeros.map(a => a._iata));
      Object.entries(restDet.aeroportos || {}).filter(([i]) => !tem.has(i)).forEach(([i, lista]) => {
        lista.forEach(d => { det[i + '|' + d.nome] = [d]; });
        aeros.push({ cidade: (restDet.cidades || {})[i] || i, sub: i, _iata: i, terminais: [{ nome: '', lista: lista.map(d => [d.nome, ...d.redes]) }] });
      });
      R = { ...R0, aeroportos: aeros };
    }
    if (!R) { erroFonte('#restaurantes'); return; }
    const PRATO = '<svg class="rest-prato" viewBox="0 0 48 48" aria-hidden="true"><path d="M6 34h36" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/><path d="M10 32a14 14 0 0 1 28 0z" fill="currentColor" opacity=".18" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/><circle cx="24" cy="15" r="2.5" fill="currentColor"/><path d="M14 38h20" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" opacity=".5"/></svg>';
    $('#rest-valores').innerHTML = R.valores.map(v => `<div class="rest-valor ${v.rede}">${PRATO}
        <p>${REDE_ROTULO[v.rede]} · ${esc(v.titulo)}</p><b>${esc(v.valor)}</b><span>${esc(v.texto)}</span></div>`).join('');
    $('#rest-dicas').innerHTML = R.dicas.map(d => `<div class="rest-dica">${ICONES[d.icone] || ''}<div><b>${esc(d.titulo)}</b><p>${esc(d.texto)}</p></div></div>`).join('');
    const busca = norm($('#rest-busca').value);
    const serve = item => redeRest === 'todos' || item.slice(1).includes(redeRest);
    const mono = nome => { const w = nome.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(x => x.length > 2 || /^\d/.test(x));
      const ini = ((w[0] || nome)[0] + ((w[1] || '')[0] || '')).toUpperCase(); let h = 0; for (const ch of nome) h = (h * 31 + ch.charCodeAt(0)) % 360;
      const marca = LOGOS_REST.find(([re]) => re.test(nome));
      if (marca) return `<img class="rest-logo" src="https://www.google.com/s2/favicons?domain=${marca[1]}&sz=64" alt="" width="30" height="30" loading="lazy">`;
      return `<i class="rest-mono" style="--h:${h}" aria-hidden="true">${esc(ini)}</i>`; };
    const linha = (item, iata) => { const ds = det[iata + '|' + item[0]] || [];
      return `<li><span class="rest-nome">${mono(item[0])}${esc(item[0])}</span><span class="selos">${item.slice(1).map(selo).join('')}</span>${ds.map(restDetalhe).join('')}</li>`; };
    const cards = R.aeroportos.map(a => {
      const doLugar = norm(a.cidade + ' ' + (a.sub || ''));
      const bate = item => !busca || doLugar.includes(busca) || norm(item[0]).includes(busca);
      const grupos = (a.terminais || [{ nome: '', lista: a.lista }])
        .map(t => ({ nome: t.nome, lista: t.lista.filter(i => serve(i) && bate(i)) }))
        .filter(t => t.lista.length);
      if (!grupos.length) return '';
      return `<article class="aero">
          <h3><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" fill="currentColor"/></svg>${esc(a.cidade)}</h3>
          ${a.sub ? `<p class="aero-sub">${esc(a.sub)}</p>` : ''}
          ${grupos.map(g => `${g.nome ? `<p class="terminal">${esc(g.nome)}</p>` : ''}<ul>${g.lista.map(i => linha(i, a._iata || iataRest(a))).join('')}</ul>`).join('')}
        </article>`;
    }).filter(Boolean);
    $('#rest-grade').innerHTML = cards.length ? cards.join('') : '<p class="vazio">Nenhum restaurante encontrado com essa busca.</p>';
    $('#rest-mais').innerHTML = restDet ? '' : `<div class="salas-convite"><p>Assinantes veem <b>onde fica cada restaurante, o horário e quanto vale a refeição</b> em cada programa, e mais restaurantes em Curitiba, Chapecó e Teresina.</p><a class="cta cta-a" href="#assinar">Assinar</a></div>`;
    document.querySelectorAll('#rest-rede button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === redeRest)));
  }
  $('#rest-busca').addEventListener('input', desenharRestaurantes);
  $('#rest-rede').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { redeRest = b.dataset.v; desenharRestaurantes(); } });

  // Avisos para viajantes (avisos.js): em destaque no topo de Novidades.
  function desenharAvisos() {
    const hoje = new Date().toISOString().slice(0, 10);
    const lista = (window.AVISOS || []).filter(a => !a.ate || a.ate >= hoje);
    $('#avisos').innerHTML = lista.map(a => {
      const desde = /^\d{4}-\d{2}-\d{2}$/.test(a.desde || '') ? new Date(a.desde + 'T12:00:00').toLocaleDateString('pt-BR') : '';
      return `<article class="aviso-viagem">
          <p class="aviso-tag">Aviso para viajantes${desde ? ` · vale a partir de ${esc(desde)}` : ''}</p>
          <h3>${esc(a.titulo)}</h3>
          <p>${esc(a.resumo)}</p>
          ${a.itens && a.itens.length ? `<ul>${a.itens.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
          ${a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">Ver no site oficial${a.fonte ? ` · ${esc(a.fonte)}` : ''} ↗</a>` : ''}
        </article>`;
    }).join('');
  }

  // O que mudou nos cartões (dados/cartoes-mudancas.json): o assistente mensal confere no site
  // oficial de cada banco e registra aqui o que mudou, com o link da fonte.
  async function desenharMudancasCartoes() {
    try {
      const r = await fetch('dados/cartoes-mudancas.json', { cache: 'no-store' });
      const meses = r.ok ? await r.json() : [];
      if (!Array.isArray(meses) || !meses.length) return;
      const nomeMes = m => new Date(m + '-15T12:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      const dominio = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
      const bloco = (m, i) => {
        const itens = (m.itens || []).filter(x => x && x.cartao && x.texto && httpOk(x.link));
        if (!itens.length) return '';
        const conf = /^\d{4}-\d{2}-\d{2}$/.test(m.conferido || '') ? new Date(m.conferido + 'T12:00:00').toLocaleDateString('pt-BR') : '';
        const corpo = `<ul>${itens.map(x => `<li><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.5 9.5h19" stroke="currentColor" stroke-width="1.8"/></svg><div><b>${esc(x.cartao)}</b><p>${esc(x.texto)}</p><a href="${esc(x.link)}" target="_blank" rel="noopener">Fonte: ${esc(dominio(x.link))} ↗</a></div></li>`).join('')}</ul>`;
        const titulo = `Cartões: o que mudou em ${esc(nomeMes(m.mes))}`;
        const sub = `${itens.length} ${itens.length === 1 ? 'cartão conferido' : 'cartões conferidos'} direto no site oficial de cada banco${conf ? ` em ${esc(conf)}` : ''}.`;
        return i === 0
          ? `<article class="mc-mes"><p class="aviso-tag">Assistente dos cartões</p><h3>${titulo}</h3><p class="mc-sub">${sub}</p>${corpo}</article>`
          : `<details class="mc-mes mc-antigo"><summary>${titulo}</summary><p class="mc-sub">${sub}</p>${corpo}</details>`;
      };
      const html = meses.slice().sort((a, b) => String(b.mes).localeCompare(String(a.mes))).slice(0, 6).map(bloco).filter(Boolean).join('');
      if (!html) return;
      $('#mudancas-cartoes').innerHTML = html;
      $('#mudancas-cartoes').hidden = false;
    } catch (e) { /* sem arquivo: o bloco fica escondido */ }
  }

  // Notícias de cartões de outros sites: só título, data e link para a fonte.
  // O arquivo é atualizado pelo GitHub (ferramentas/noticias.py).
  let noticias = [];
  const filtroNoticia = { tema: '', todas: false };
  async function desenharNoticias() {
    try {
      const r = await fetch('dados/noticias.json', { cache: 'no-store' });
      const lista = r.ok ? await r.json() : [];
      if (!Array.isArray(lista) || !lista.length) return;
      noticias = lista;
      mostrarNoticias();
      $('#noticias').hidden = false;
    } catch (e) { /* sem notícias: a seção fica escondida */ }
  }
  function mostrarNoticias() {
    const lista = noticias.filter(n => !filtroNoticia.tema || (n.tema || 'cartoes') === filtroNoticia.tema);
    $('#noticias-tema').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tema === filtroNoticia.tema)));
    const btn = $('#mais-noticias');
    btn.hidden = lista.length <= 12;
    btn.textContent = filtroNoticia.todas ? 'Mostrar menos' : `Ver todas as ${lista.length} notícias`;
    {
      $('#lista-noticias').innerHTML = (filtroNoticia.todas ? lista : lista.slice(0, 12)).map(n => {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(n.data || '') ? new Date(n.data + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
        return `<li><a href="${esc(n.link)}" target="_blank" rel="noopener">
            <span class="noticia-meta">${esc([d, n.fonte].filter(Boolean).join(' · '))}</span>
            <b>${esc(n.titulo)}</b>
            <span class="noticia-ler">Ler no ${esc(n.fonte || 'site de origem')} ↗</span>
          </a></li>`;
      }).join('');
    }
  }
  $('#noticias-tema').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { Object.assign(filtroNoticia, { tema: b.dataset.tema, todas: false }); mostrarNoticias(); } });
  $('#mais-noticias').addEventListener('click', () => { filtroNoticia.todas = !filtroNoticia.todas; mostrarNoticias(); });

  // Termômetro de milhas (dados/termometro.json): faixas por região, cabine e
  // programa, calculadora do milheiro e o selo que aparece nas passagens.
  let termometro = null;
  const termo = { regiao: '', cabine: 'eco' };
  const NOME_CABINE = { eco: 'Econômica', exe: 'Executiva' };
  const CLASSE_NIVEL = { espetacular: 'n-esp', 'muito bom': 'n-top', bom: 'n-otimo', normal: 'n-normal', caro: 'n-caro', 'péssimo': 'n-pess' };
  const BR = new Set('GRU GIG CGH SDU BSB CNF PLU VCP POA REC FOR SSA CWB FLN BEL MAO NAT MCZ VIX GYN CGB JPA AJU THE SLZ PMW CGR IGU NVT PVH MCP BVB RBR UDI LDB MGF JOI IOS BPS JDO CPV CXJ PNZ STM IMP RAO SJP ATM BRA BYO CAC XAP JDF OPS PET CFB CKS AUX PFB GPB FEN MOC VDC IPN UNA TFF CZS ROO JTC'.split(' '));
  // Nacional: sai e chega no Brasil; senão, internacional.
  const ehNacional = p => BR.has(p.origem_iata) && BR.has(p.destino_iata);
  const programaTermo = p => {
    const t = norm(p);
    return /LATAM/.test(t) ? 'LATAM' : /SMILES|GOL/.test(t) ? 'Smiles' : /AZUL/.test(t) ? 'Azul'
      : /IBERIA|AVIOS|BRITISH|QATAR|PRIVILEGE/.test(t) ? 'Avios' : /TAP|MILES&GO/.test(t) ? 'TAP'
      : /VIRGIN/.test(t) ? 'Virgin' : /CONNECT|COPA/.test(t) ? 'Connectmiles' : /SUMA|AIR EUROPA/.test(t) ? 'Suma' : /AADVANTAGE|AMERICAN/.test(t) ? 'AA' : '';
  };
  const numeroMilhas = t => { const m = String(t || '').match(/([\d.]+)\s*(?:milhas|pontos|avios)/i); return m ? +m[1].replace(/\./g, '') : 0; };
  // Faixa da passagem: a melhor faixa cujo limite do programa cobre as milhas do trecho.
  function nivelPassagem(p) {
    const doRobo = ['espetacular', 'muito bom', 'bom'].includes(p.nivel) ? p.nivel : ''; // régua do robô (nacionais e programas fora do Termômetro)
    if (!termometro || !BR.has(p.origem_iata)) return doRobo;
    const regiao = termometro.regioes.find(r => r.aeroportos.includes(p.destino_iata));
    const faixas = regiao && regiao.cabines[ehExecutiva(p.cabine) ? 'exe' : 'eco'];
    const prog = programaTermo(p.programa), milhas = numeroMilhas(p.ida);
    if (!faixas || !prog || !milhas) return doRobo;
    const comPrograma = termometro.niveis.filter(n => faixas[n] && faixas[n][prog]);
    const nivel = comPrograma.find(n => milhas <= faixas[n][prog]);
    if (nivel) return nivel;
    return comPrograma.at(-1) === 'péssimo' ? 'péssimo' : doRobo;
  }
  const fmtMil = n => (n >= 1000 && n % 1000 === 0 ? `${n / 1000} mil` : n.toLocaleString('pt-BR'));
  function mostrarTermometro() {
    const t = termometro, regiao = t.regioes.find(r => r.id === termo.regiao) || t.regioes[0];
    termo.regiao = regiao.id;
    if (!regiao.cabines[termo.cabine]) termo.cabine = Object.keys(regiao.cabines)[0];
    const botoes = (itens, atual, attr) => itens.map(([id, nome]) => `<button type="button" data-${attr}="${esc(id)}" aria-pressed="${id === atual}">${esc(nome)}</button>`).join('');
    $('#termo-regiao').innerHTML = botoes(t.regioes.map(r => [r.id, r.nome]), termo.regiao, 'regiao');
    $('#termo-cabine').innerHTML = botoes(Object.keys(regiao.cabines).map(c => [c, NOME_CABINE[c] || c]), termo.cabine, 'cabine');
    $('#termo-cidades').textContent = regiao.cidades ? `Chegando por ${regiao.cidades}.` : '';
    const faixas = regiao.cabines[termo.cabine];
    $('#termo-faixas').innerHTML = t.niveis.filter(n => faixas[n]).map(n => `<div class="termo-faixa">
        <span class="${CLASSE_NIVEL[n]}">${esc(n)}</span>
        <ul>${Object.entries(faixas[n]).map(([prog, v]) => `<li><b>${fmtMil(v)}</b> ${esc(t.programas[prog] || prog)}</li>`).join('')}</ul>
      </div>`).join('');
  }
  const MOEDA = { BRL: 'R$', EUR: '€', GBP: '£' };
  function mostrarMilheiro() {
    const lista = termometro.milheiro, item = lista[+$('#milheiro-programa').value] || lista[0];
    const preco = parseFloat(String($('#milheiro-preco').value).replace(',', '.'));
    const sim = `${MOEDA[item.moeda] || ''} `;
    const valor = v => sim + v.toLocaleString('pt-BR', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
    const r = $('#milheiro-resposta');
    if (!(preco > 0)) {
      r.className = 'termo-resposta';
      r.textContent = `Para ${item.programa}, o milheiro vale a pena até ${valor(item.teto)}.`;
    } else if (preco <= item.teto) {
      r.className = 'termo-resposta ok';
      r.textContent = `Vale a pena: ${valor(preco)} está dentro do teto de ${valor(item.teto)} para ${item.programa}.`;
    } else {
      r.className = 'termo-resposta espera';
      r.textContent = `Melhor esperar: ${valor(preco)} passa do teto de ${valor(item.teto)}. As boas promoções costumam voltar.`;
    }
    if (item.dica) r.textContent += ` ${item.dica}`;
  }
  async function desenharTermometro() {
    try {
      const r = await fetch('dados/termometro.json', { cache: 'no-store' });
      termometro = r.ok ? await r.json() : null;
      if (window.oammlAplicarTetos) termometro = window.oammlAplicarTetos(termometro);
    } catch (e) { termometro = null; }
    document.dispatchEvent(new Event('termometro-pronto'));
    if (!termometro || !termometro.regioes || !termometro.regioes.length) { erroFonte('#termometro'); return; }
    $('#termo-dicas').innerHTML = (termometro.dicas || []).map(d => `<li>${esc(d)}</li>`).join('');
    const lista = termometro.milheiro || [];
    $('#milheiro-programa').innerHTML = lista.map((m, i) => `<option value="${i}">${esc(m.programa)}</option>`).join('');
    $('#milheiro-tetos').innerHTML = lista.map(m => `<li><b>${esc(m.programa)}</b> até ${MOEDA[m.moeda] || ''} ${m.teto.toLocaleString('pt-BR')}</li>`).join('');
    mostrarTermometro();
    aplicarContextoViagem('termometro');
    mostrarMilheiro();
    if (typeof mostrarHoje === 'function') mostrarHoje(); // o destaque de Hoje depende do Termômetro
    mostrarPassagens();
    if (window.oammlPassagens && window.oammlPassagens.length) { // custo em reais nos cartões do Início
      const recentes = [...window.oammlPassagens].sort((a, b) => b.data.localeCompare(a.data));
      $('#inicio-passagens').innerHTML = recentes.filter(p => p.id !== destaqueInicioId).slice(0, 3).map(p => passagemHtml(p, Date.now())).join('');
      buscarFotos();
    }
  }
  $('#termo-regiao').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { termo.regiao = b.dataset.regiao; mostrarTermometro(); } });
  $('#termo-cabine').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { termo.cabine = b.dataset.cabine; mostrarTermometro(); } });
  $('#milheiro-programa').addEventListener('change', mostrarMilheiro);
  $('#milheiro-preco').addEventListener('input', mostrarMilheiro);

  // Combos de economia (dados/combos.json): passos numerados e uma calculadora por combo.
  let combos = [], euro = { valor: 6.3, aoVivo: false };
  const MILHEIRO_DE = { Avios: 'Avios', 'milhas Smiles': 'Smiles' };
  const reais = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  function contaCombo(c, gasto) {
    let cashMin = 0, cashMax = 0, valorMilhas = 0;
    const linhas = [];
    for (const p of c.passos) {
      const g = p.ganho;
      if (!g) continue;
      if (g.tipo === 'cashback') {
        cashMin += gasto * g.min / 100; cashMax += gasto * g.max / 100;
        linhas.push(`<li><b>${reais(gasto * g.min / 100)} a ${reais(gasto * g.max / 100)}</b> de cashback</li>`);
      } else {
        const qtd = Math.round(g.moeda === 'EUR' ? gasto / euro.valor * g.por : gasto * g.por);
        const milheiro = (window.MILHEIROS || {})[MILHEIRO_DE[g.programa]];
        const valor = milheiro ? qtd / 1000 * milheiro : 0;
        valorMilhas += valor;
        linhas.push(`<li><b>${qtd.toLocaleString('pt-BR')} ${esc(g.programa)}</b>${g.rotulo ? ` ${esc(g.rotulo)}` : ''}${valor ? `, que valem cerca de ${reais(valor)}` : ''}</li>`);
      }
    }
    const total = cashMin === cashMax ? reais(cashMin + valorMilhas) : `${reais(cashMin + valorMilhas)} a ${reais(cashMax + valorMilhas)}`;
    return `<ul>${linhas.join('')}</ul><p class="combo-total">No fim, volta <b>${total}</b> em dinheiro e milhas.</p>`;
  }
  function comboHtml(c) {
    const quando = new Date(c.conferido + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
    const temConta = c.passos.some(p => p.ganho);
    return `<article class="combo" data-combo="${esc(c.id)}">
        <header><h3>${esc(c.titulo)}</h3><span class="combo-data">Conferido em ${esc(quando)}</span></header>
        <p class="combo-chamada">${esc(c.chamada)}</p>
        <ol class="combo-passos">${c.passos.map(p => `<li><b>${esc(p.titulo)}</b><span>${esc(p.texto)}</span></li>`).join('')}</ol>
        ${temConta ? `<div class="combo-calc">
          <label>Quanto você vai gastar? <span class="combo-campo">R$ <input type="number" min="0" step="50" value="2000" inputmode="numeric" aria-label="Valor do gasto em reais"></span></label>
          <div class="combo-resultado" aria-live="polite"></div>
          ${c.passos.some(p => p.ganho && p.ganho.moeda === 'EUR') ? `<p class="combo-nota">Com o euro a ${euro.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}${euro.aoVivo ? ' (agora)' : ' (aproximado)'}. As milhas valem pelo milheiro da tabela do site.</p>` : ''}
        </div>` : ''}
        <details class="combo-atencao"><summary>Antes de fazer, atenção</summary><ul>${c.atencao.map(a => `<li>${esc(a)}</li>`).join('')}</ul>
          <p class="combo-fontes">Fontes: ${c.fontes.map(f => `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.nome)}</a>`).join(' · ')}</p></details>
      </article>`;
  }
  function atualizarCombo(el) {
    const c = combos.find(x => x.id === el.dataset.combo), campo = el.querySelector('input');
    if (!c || !campo) return;
    const gasto = parseFloat(campo.value);
    el.querySelector('.combo-resultado').innerHTML = gasto > 0 ? contaCombo(c, gasto) : '<p class="combo-total">Digite um valor maior que zero.</p>';
  }
  async function desenharCombos() {
    try {
      const [r, e] = await Promise.all([fetch('dados/combos.json', { cache: 'no-store' }),
        fetch('https://economia.awesomeapi.com.br/json/last/EUR-BRL', { cache: 'no-store' }).catch(() => null)]);
      combos = r.ok ? await r.json() : [];
      const bid = e && e.ok ? parseFloat((await e.json()).EURBRL.bid) : NaN;
      if (bid > 1 && bid < 50) euro = { valor: bid, aoVivo: true };
    } catch (err) { combos = combos || []; }
    if (!combos.length) { $('#combos').hidden = true; return; }
    $('#lista-combos').innerHTML = combos.map(comboHtml).join('');
    document.querySelectorAll('.combo').forEach(atualizarCombo);
  }
  $('#lista-combos').addEventListener('input', e => { const el = e.target.closest('.combo'); if (el) atualizarCombo(el); });

  // Guia de emissão (dados/guia.json): por companhia, onde procurar a tarifa award,
  // por qual programa emitir, quando costuma aparecer e quantos assentos libera.
  let guia = null;
  const filtroGuia = { grupo: '', busca: '', programa: '' };
  // Quem tem Avios emite por Iberia, British ou Qatar: no filtro, tudo isso é um programa só.
  const familia = n => (/Avios/.test(n) ? 'Avios (Iberia, British ou Qatar)' : n);
  const chaveCia = n => norm(n).replace(/\b(AIRLINES|AIRWAYS|AIR LINES)\b/g, '').replace(/\s+/g, '');
  function ciaHtml(e) {
    const ap = guia.aparece.find(a => chaveCia(a.cia) === chaveCia(e.cia));
    const as = guia.assentos.find(a => chaveCia(a.cia) === chaveCia(e.cia));
    const melhor = e.programas.filter(p => p.melhor).map(p => p.nome);
    const onde = e.pesquisar || guia.pesquisar[e.grupo] || [];
    const assentos = as && [['Econômica', as.eco], ['Executiva', as.exe], ['Primeira', as.first]].filter(([, v]) => v);
    return `<li><details>
        <summary><span class="guia-nome">${logosCia(e.cia)}${esc(e.cia)}</span><small>${esc(e.grupo)}</small>${melhor.length ? `<em>Emita por ${esc(melhor.join(' ou '))}</em>` : ''}</summary>
        <div class="guia-corpo">
          ${e.nota ? `<p>${esc(e.nota)}</p>` : ''}
          ${e.propria ? `<h5>Na própria companhia</h5><p>${esc(e.propria)}</p>` : ''}
          ${onde.length ? `<h5>Onde procurar a tarifa award</h5><ul>${onde.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          ${e.programas.length ? `<h5>Por qual programa emitir</h5><ul class="guia-progs">${e.programas.map(p => `<li${p.melhor ? ' class="melhor"' : ''}><b>${esc(p.nome)}</b>${p.melhor ? '<em>melhor opção</em>' : ''}${p.obs ? `<span>${esc(p.obs)}</span>` : ''}</li>`).join('')}</ul>` : ''}
          ${ap ? `<h5>Quando costuma aparecer</h5><dl class="guia-cab">${Object.entries(ap.cabines).map(([c, t]) => `<dt>${esc(c)}</dt><dd>${esc(t)}</dd>`).join('')}</dl>${ap.obs ? `<p class="guia-obs">${esc(ap.obs)}</p>` : ''}` : ''}
          ${assentos && assentos.length ? `<h5>Assentos award por voo, no máximo</h5><p class="guia-assentos">${assentos.map(([c, v]) => `<span>${esc(c)} <b>${esc(v)}</b></span>`).join('')}</p>${as.obs ? `<p class="guia-obs">${esc(as.obs)}</p>` : ''}` : ''}
        </div>
      </details></li>`;
  }
  function mostrarGuia() {
    const busca = norm(filtroGuia.busca);
    const grupos = [...new Set(guia.emitir.map(e => e.grupo))];
    $('#guia-grupos').innerHTML = [['', 'Todas'], ...grupos.map(g => [g, g])].map(([id, nome]) =>
      `<button type="button" data-grupo="${esc(id)}" aria-pressed="${id === filtroGuia.grupo}">${esc(nome)}</button>`).join('');
    const prog = filtroGuia.programa;
    const lista = guia.emitir.filter(e => (!filtroGuia.grupo || e.grupo === filtroGuia.grupo) && (!busca || norm(e.cia).includes(busca))
      && (!prog || e.programas.some(p => familia(p.nome) === prog)));
    const dicas = filtroGuia.grupo && guia.pesquisar[filtroGuia.grupo];
    $('#guia-pesquisa').textContent = [
      prog ? `Com pontos em ${prog}, dá para emitir ${lista.length} ${lista.length === 1 ? 'companhia' : 'companhias'}${filtroGuia.grupo ? ` da ${filtroGuia.grupo}` : ''}.` : '',
      dicas ? `Na ${filtroGuia.grupo}, a busca é parecida para todas as companhias: ${dicas.join('; ')}.` : '',
    ].filter(Boolean).join(' ');
    $('#guia-cias').innerHTML = lista.map(ciaHtml).join('');
    $('#guia-vazio').hidden = !!lista.length;
    if (busca && lista.length === 1) $('#guia-cias details').open = true;
  }
  function mostrarCancelamento() {
    const c = guia.cancelamento[+$('#canc-programa').value] || guia.cancelamento[0];
    $('#canc-regras').innerHTML = `<ul>${c.regras.map(r => `<li class="n${r.n}">${esc(r.t)}</li>`).join('')}</ul>`;
  }
  async function desenharGuia() {
    try {
      const r = await fetch('dados/guia.json', { cache: 'no-store' });
      guia = r.ok ? await r.json() : null;
    } catch (e) { guia = null; }
    if (!guia || !guia.emitir) { erroFonte('#guia'); return; }
    const progs = [...new Set(guia.emitir.flatMap(e => e.programas.map(p => familia(p.nome))))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    $('#guia-programa').insertAdjacentHTML('beforeend', progs.map(p => `<option>${esc(p)}</option>`).join(''));
    mostrarGuia();
    $('#canc-programa').innerHTML = guia.cancelamento.map((c, i) => `<option value="${i}">${esc(c.programa)}</option>`).join('');
    mostrarCancelamento();
    mostrarLatamFixa();
    if (guia.bonus && guia.bonus.length) {
      $('#bonus-lista').innerHTML = guia.bonus.map(b => `<li><b>${esc(b.programa)}</b><span>${esc(b.minimo)}</span>${b.obs ? `<small>${esc(b.obs)}</small>` : ''}</li>`).join('');
      $('#bonus-bloco').hidden = false;
    }
  }
  $('#guia-busca').addEventListener('input', e => { filtroGuia.busca = e.target.value; mostrarGuia(); });
  $('#guia-grupos').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { filtroGuia.grupo = b.dataset.grupo; mostrarGuia(); } });
  $('#guia-programa').addEventListener('change', e => { filtroGuia.programa = e.target.value; mostrarGuia(); });
  $('#canc-programa').addEventListener('change', mostrarCancelamento);

  // Teto do milheiro (Termômetro) de um programa, para dar a ideia do valor em reais.
  const tetoChave = chave => {
    const m = termometro && (termometro.milheiro || []).find(x => x.programa === chave && x.moeda === 'BRL');
    return m ? m.teto : null;
  };
  const milBr = n => n.toLocaleString('pt-BR');

  // Tabela fixa do LATAM Pass (dados/guia.json → latam_fixa). Antes da data do reajuste mostra
  // o valor de hoje e o novo; depois, só o novo.
  function mostrarLatamFixa() {
    const f = guia && guia.latam_fixa;
    if (!f || !f.regioes) return;
    const muda = new Date(`${f.muda_em}T00:00:00-03:00`), agora = new Date();
    const antes = agora < muda, teto = tetoChave('LATAM Pass');
    const dataMuda = muda.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
    const faltam = Math.ceil((muda - agora) / 864e5);
    const aviso = $('#lf-aviso');
    aviso.hidden = !antes;
    if (antes) aviso.innerHTML = `<b>Reajuste em ${esc(dataMuda)}${faltam <= 30 ? ` · faltam ${faltam} ${faltam === 1 ? 'dia' : 'dias'}` : ''}</b>
      A partir dessa data o resgate com parceiras fica 20% mais caro para quase todas as regiões. Só América do Sul e Ásia Ocidental ficam como estão. Se a viagem já está em vista, vale emitir antes.`;
    const cel = ([hoje, novo]) => {
      const v = antes ? hoje : novo;
      return `<td><b>${milBr(v)}</b>${teto ? `<small>≈ ${esc(brl0(Math.round(v / 1000 * teto)))}</small>` : ''}${antes ? (novo !== hoje ? `<em>${milBr(novo)} a partir de ${esc(dataMuda)}</em>` : '<em class="ok">sem reajuste</em>') : ''}</td>`;
    };
    $('#lf-tabela').innerHTML = `<table><caption>Saindo do Brasil, em milhas por trecho (só ida)${teto ? `, e quanto valem comprando cada 1.000 milhas por R$ ${esc(String(teto))}` : ''}</caption>
      <thead><tr><th scope="col">Destino</th><th scope="col">Econômica</th><th scope="col">Executiva</th></tr></thead>
      <tbody>${f.regioes.map(r => `<tr><th scope="row">${esc(r.destino)}</th>${cel(r.eco)}${cel(r.exe)}</tr>`).join('')}</tbody></table>`;
    $('#lf-cuidados').innerHTML = (f.cuidados || []).map(c => `<li><b>${esc(c.titulo)}</b><span>${esc(c.texto)}</span></li>`).join('');
    $('#lf-contatos').innerHTML = `<p>Para emitir, fale com a LATAM:</p><ul>${(f.contatos || []).map(c =>
      `<li><small>${esc(c.canal)}</small><a href="${esc(c.link)}"${/^https/.test(c.link) ? ' target="_blank" rel="noopener"' : ''}>${esc(c.valor)}</a></li>`).join('')}</ul>`;
    $('#latam-fixa').hidden = false;
  }

  // Roteiros prontos (dados/roteiros.json): entra por uma cidade, volta por outra.
  let roteiros = null;
  const MEIO = { trem: ['Trem', '🚄'], voo: ['Voo', '✈'], barco: ['Barco', '⛴'] };
  const meios = r => {
    const xs = [...new Set(r.paradas.map(([, m]) => m).filter(m => MEIO[m]))].map(m => ({ trem: 'trens', voo: 'voos', barco: 'barcos' }[m]));
    const t = xs.length > 1 ? `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}` : xs[0] || 'deslocamentos';
    return t[0].toUpperCase() + t.slice(1);
  };
  function mostrarRoteiros() {
    if (!roteiros || !roteiros.roteiros || !roteiros.roteiros.length) return;
    const teto = tetoChave('Iberia (Avios)');
    const reais = n => (teto ? Math.round(n / 1000 * teto) : null);
    $('#rt-lista').innerHTML = roteiros.roteiros.map(r => {
      const eco = reais(r.eco), exe = reais(r.exe);
      const total = eco ? eco + r.taxa_eco + r.interno : null;
      const passos = r.paradas.map(([cid, meio], i) => `${i && MEIO[meio] ? `<i class="rt-meio" title="${MEIO[meio][0]}" aria-label="${MEIO[meio][0]}">${MEIO[meio][1]}</i>` : ''}<span>${esc(cid)}</span>`).join('');
      return `<article class="rt-card">
        <header><small>${esc(r.paises.join(' · '))}</small><h4>${esc(r.titulo)}</h4><p>${esc(r.dias)}</p></header>
        <p class="rt-voo"><span><em>Ida</em>${esc(r.ida.join(' → '))}</span><span><em>Volta</em>${esc(r.volta.join(' → '))}</span></p>
        <div class="rt-passos">${passos}</div>
        <dl class="rt-precos">
          <div><dt>Econômica</dt><dd><b>${milBr(r.eco)} Avios</b>${eco ? `<small>≈ ${esc(brl0(eco))} em milhas</small>` : ''}<small>+ ${esc(brl0(r.taxa_eco))} de taxas</small></dd></div>
          <div><dt>Executiva</dt><dd><b>${milBr(r.exe)} Avios</b>${exe ? `<small>≈ ${esc(brl0(exe))} em milhas</small>` : ''}<small>+ ${esc(brl0(r.taxa_exe))} de taxas</small></dd></div>
          <div><dt>Deslocamentos internos</dt><dd><b>≈ ${esc(brl0(r.interno))}</b><small>${esc(meios(r))} entre as cidades</small></dd></div>
        </dl>
        ${total ? `<p class="rt-total">Viagem na econômica, tudo somado: <b>≈ ${esc(brl0(total))}</b> por pessoa, sem hospedagem.</p>` : ''}
        ${r.dica ? `<p class="rt-dica">${esc(r.dica)}</p>` : ''}
      </article>`;
    }).join('');
    const [a, m, d] = (roteiros.conferido || '').split('-');
    $('#rt-conferido').textContent = `${a ? `Conferido em ${d}/${m}/${a}. ` : ''}${teto ? `Avios calculados a R$ ${teto} o milheiro. ` : ''}Disponibilidade, taxas e preços mudam: confira antes de emitir.`;
    $('#roteiros').hidden = false;
  }
  (async () => {
    try { roteiros = await (await fetch('dados/roteiros.json', { cache: 'no-store' })).json(); } catch (e) { roteiros = null; }
    mostrarRoteiros();
  })();
  document.addEventListener('termometro-pronto', () => { mostrarLatamFixa(); mostrarRoteiros(); });

  // Mapa de transferências (dados/transferencias.json): de onde os pontos saem e para onde vão.
  let transf = null;
  const filtroTransf = { modo: 'origem', origem: '', destino: '' };
  const destinoLinha = (d, rotulo) => `<li>
      <span class="transf-nome"><b>${esc(rotulo)}</b>${d.obs ? `<small>${esc(d.obs)}</small>` : ''}</span>
      <span class="transf-prop">${esc(d.proporcao)}</span>
      <span class="transf-bonus">${esc(d.bonus)}</span>
    </li>`;
  function mostrarTransferencias() {
    const { modo } = filtroTransf;
    document.querySelectorAll("#transf-modo button").forEach(b => b.setAttribute('aria-pressed', String(b.dataset.modo === modo)));
    const destinos = [...new Set(transf.origens.flatMap(o => o.destinos.map(d => d.programa)))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const nomes = modo === 'origem' ? transf.origens.map(o => o.nome) : destinos;
    const atual = modo === 'origem' ? (filtroTransf.origem ||= nomes[0]) : (filtroTransf.destino ||= 'Smiles');
    $('#transf-chips').innerHTML = nomes.map(n => `<button type="button" data-v="${esc(n)}" aria-pressed="${n === atual}">${esc(n)}</button>`).join('');
    const cab = '<li class="transf-cab"><span>Programa</span><span>Proporção</span><span>Bônus que costuma aparecer</span></li>';
    if (modo === 'origem') {
      const o = transf.origens.find(x => x.nome === atual);
      $('#transf-resultado').innerHTML = `<article class="transf-card">
        <header><p class="eyebrow">${esc(o.banco)}</p><h3>${esc(o.nome)}</h3><p>${esc(o.resumo)}</p></header>
        <ul class="transf-lista">${cab}${o.destinos.map(d => destinoLinha(d, d.programa)).join('')}</ul>
      </article>`;
    } else {
      const chegam = transf.origens.map(o => [o, o.destinos.find(d => d.programa === atual)]).filter(([, d]) => d);
      const sem = transf.sem_banco.find(x => x.programa === atual);
      $('#transf-resultado').innerHTML = `<article class="transf-card">
        <header><p class="eyebrow">Como chegar em</p><h3>${esc(atual)}</h3>
          <p>${chegam.length} ${chegam.length === 1 ? 'programa transfere' : 'programas transferem'} para cá.${sem ? ` ${esc(sem.caminho)}` : ''}</p></header>
        <ul class="transf-lista">${cab.replace('Programa', 'Seus pontos em')}${chegam.map(([o, d]) => destinoLinha(d, o.nome)).join('')}</ul>
      </article>${caminhosHtml(atual)}`;
    }
  }

  // "Por onde chego mais barato": caminhos diretos e em dois passos (banco → programa do meio → destino) até o programa,
  // com quantos pontos viram 1 milha (as proporções se multiplicam) e, quando o ponto tem preço de compra na nossa
  // tabela (Livelo, Esfera), o milheiro final em reais sem bônus e com o maior bônus que costuma aparecer.
  const pontosPorMilha = t => { const m = /^\s*(\d+(?:,\d+)?)\s*:\s*(\d+(?:,\d+)?)/.exec(t || ''); return m ? Number(m[1].replace(',', '.')) / Number(m[2].replace(',', '.')) : null; };
  const maiorBonus = t => /sem campanha/i.test(t || '') ? 0 : Math.max(0, ...((t || '').match(/\d+(?=\s*%)/g) || []).map(Number)) / 100;
  const precoTabela = nome => {
    const n = norm(nome), P = window.PRECO_MILHAS || [];
    const alvo = /IBERIA|BRITISH|QATAR|PRIVILEGE|AVIOS/.test(n) ? 'AVIOS' : /AEGEAN/.test(n) ? 'MILES+BONUS' : /JAL/.test(n) ? 'JAL' : n;
    const p = P.find(x => norm(x.nome) === alvo || norm(x.nome).startsWith(alvo) || alvo.startsWith(norm(x.nome)));
    const v = p && /^R\$/.test(p.preco.trim()) && (p.preco.match(/\d+/g) || []);
    return v ? Math.max(...v.map(Number)) : null;
  };
  const numPontos = x => x.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  function caminhosHtml(destino) {
    if (!transf) return '';
    const origem = nome => transf.origens.find(o => o.nome === nome);
    const caminhos = [];
    for (const o of transf.origens) {
      const d = o.destinos.find(x => x.programa === destino);
      if (d) caminhos.push({ passos: [o.nome, destino], prop: pontosPorMilha(d.proporcao), bonus: maiorBonus(d.bonus), detalhe: d.proporcao, cond: d.obs });
      for (const meio of o.destinos) { // dois passos: o programa do meio também é origem e chega no destino
        const m = origem(meio.programa), d2 = m && m.nome !== o.nome && m.destinos.find(x => x.programa === destino);
        if (!d2) continue;
        const p1 = pontosPorMilha(meio.proporcao), p2 = pontosPorMilha(d2.proporcao);
        caminhos.push({ passos: [o.nome, m.nome, destino], prop: p1 && p2 ? p1 * p2 : null, bonus: (1 + maiorBonus(meio.bonus)) * (1 + maiorBonus(d2.bonus)) - 1,
          detalhe: `${meio.proporcao} e depois ${d2.proporcao}` });
      }
    }
    if (!caminhos.length) return '';
    caminhos.forEach(c => {
      const preco = precoTabela(c.passos[0]);
      c.sem = preco && c.prop ? preco * c.prop : null;
      c.com = c.sem != null ? c.sem / (1 + c.bonus) : null;
    });
    caminhos.sort((a, b) => (a.com == null) - (b.com == null) || (a.com ?? 0) - (b.com ?? 0) || (a.prop ?? 99) - (b.prop ?? 99));
    const direto = precoTabela(destino);
    const linha = c => `<li class="${c.com != null ? 'com-custo' : ''}">
        <span class="cam-passos">${c.passos.map(esc).join(' <i>→</i> ')}</span>
        <span class="cam-prop">${c.prop ? `${esc(numPontos(c.prop))} ${c.prop === 1 ? 'ponto' : 'pontos'} = 1 milha` : esc(c.detalhe)}${c.passos.length > 2 ? `<small>${esc(c.detalhe)}</small>` : ''}</span>
        <span class="cam-custo">${c.com != null
          ? `<b>${esc(emReais(c.com))}</b><small>${c.bonus ? `o milheiro com ${esc(decimal.format(c.bonus * 100))}% de bônus · ${esc(emReais(c.sem))} sem bônus` : 'o milheiro · sem campanha de bônus nesse caminho'}</small>`
          : `<small>custo depende de quanto seus pontos custaram${c.bonus ? ` · bônus de até ${esc(decimal.format(c.bonus * 100))}%` : ''}</small>`}</span>
      </li>`;
    return `<article class="transf-card transf-caminhos">
      <header><p class="eyebrow">Por onde chego mais barato</p><h3>Todos os caminhos até ${esc(destino)}</h3>
        <p>Direto do banco ou passando por outro programa. Quando os pontos têm preço de compra na nossa tabela, mostramos quanto sai cada 1.000 milhas no fim.${direto ? ` Para comparar: comprando ${esc(destino)} direto, um bom preço é até <b>${esc(emReais(direto))}</b> o milheiro.` : ''}</p></header>
      <ul class="cam-lista">${caminhos.map(linha).join('')}</ul>
      <p class="fine">Estimativa: usa o preço de compra da nossa tabela e o maior bônus que já apareceu em cada caminho, não o de hoje. Proporções e regras mudam: confira no site do programa e confirme o assento antes de transferir, porque transferência não volta.</p>
    </article>`;
  }
  async function desenharTransferencias() {
    try {
      const r = await fetch('dados/transferencias.json', { cache: 'no-store' });
      transf = r.ok ? await r.json() : null;
    } catch (e) { transf = null; }
    document.dispatchEvent(new Event('transf')); // a calculadora usa as proporções
    if (!transf || !transf.origens) { erroFonte('#transferencias'); return; }
    $('#transf-data').textContent = `Conferido em ${new Date(transf.conferido + 'T12:00:00').toLocaleDateString('pt-BR')}. ${transf.aviso}`;
    $('#transf-extras').innerHTML = `<div class="termo-bloco">
        <h3>Programas que nenhum banco do Brasil alcança direto</h3>
        <ul class="transf-sem">${transf.sem_banco.map(x => `<li><b>${esc(x.programa)}</b><span>${esc(x.caminho)}</span></li>`).join('')}</ul>
      </div>
      <div class="termo-bloco">
        <h3>Cuidado: estes não viram milha</h3>
        <ul class="transf-sem">${transf.nao_vira_milha.map(t => { const [a, ...b] = t.split(':'); return `<li><b>${esc(a)}</b><span>${esc(b.join(':').trim())}</span></li>`; }).join('')}</ul>
      </div>`;
    mostrarTransferencias();
  }
  $('#transf-modo').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { filtroTransf.modo = b.dataset.modo; mostrarTransferencias(); } });
  $('#transf-chips').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    filtroTransf[filtroTransf.modo] = b.dataset.v;
    mostrarTransferencias();
  });

  // Passagens e promoções dos grupos de alertas do Telegram (ferramentas/alertas.py).
  // O arquivo já vem só com o que ainda vale; aqui o prazo é conferido de novo,
  // para o item sumir na hora certa mesmo se a atualização atrasar.
  // 72 h para o que chegou depois de 25/11/2026 07h30; o que é de antes segue com as 48 h de antes (não volta).
  const PRAZO_PASSAGEM = 72 * 3600e3, PRAZO_ANTES = 48 * 3600e3, MUDOU_EM = Date.parse('2026-11-25T10:30:00Z'), POR_VEZ = 12;
  // Cidades com mais de um aeroporto contam todos (São Paulo = GRU, CGH e Viracopos). A escolhida fica no navegador.
  const CIDADES = [['São Paulo', ['GRU', 'CGH', 'VCP']], ['Rio de Janeiro', ['GIG', 'SDU']], ['Belo Horizonte', ['CNF', 'PLU']], ['Brasília', ['BSB']],
    ['Porto Alegre', ['POA']], ['Curitiba', ['CWB']], ['Florianópolis', ['FLN']], ['Salvador', ['SSA']], ['Recife', ['REC']],
    ['Fortaleza', ['FOR']], ['Natal', ['NAT']], ['Maceió', ['MCZ']], ['João Pessoa', ['JPA']], ['Aracaju', ['AJU']], ['São Luís', ['SLZ']],
    ['Teresina', ['THE']], ['Belém', ['BEL']], ['Manaus', ['MAO']], ['Goiânia', ['GYN']], ['Cuiabá', ['CGB']], ['Campo Grande', ['CGR']],
    ['Vitória', ['VIX']], ['Uberlândia', ['UDI']], ['Londrina', ['LDB']], ['Navegantes', ['NVT']], ['Foz do Iguaçu', ['IGU']]];
  const CIDADE_CHAVE = 'oamml-cidade';
  let cidadeSalva = '';
  try { cidadeSalva = localStorage.getItem(CIDADE_CHAVE) || ''; } catch (e) { /* sem armazenamento */ }
  const iatasDaCidade = nome => (CIDADES.find(([n]) => n === nome) || [, []])[1];
  const filtroPassagem = { tipo: 'passagem', busca: '', destino: '', programa: '', ordem: '', cabine: '', escopo: '', mes: '', todas: false, cidade: cidadeSalva };
  let passagens = [];
  function haQuanto(ms) {
    const min = Math.max(1, Math.round(ms / 60e3));
    return min < 60 ? `há ${min} min` : min < 48 * 60 ? `há ${Math.round(min / 60)} h` : `há ${Math.round(min / 1440)} dias`;
  }
  const ehExecutiva = c => /execut|primeira|first|business|premium/i.test(c || '');
  const ehPromocao = p => p.tipo === 'promocao';
  // Promoção com validade vale até o fim desse dia; as outras, 72 h depois de postadas.
  const venceEm = p => (ehPromocao(p) && !isNaN(Date.parse(p.ate)) ? Date.parse(p.ate) : Date.parse(p.data) + (Date.parse(p.data) >= MUDOU_EM ? PRAZO_PASSAGEM : PRAZO_ANTES));
  const diaBR = t => new Date(t).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const ultimoDia = (p, agora) => (!isNaN(Date.parse(p.ate)) ? diaBR(Date.parse(p.ate)) === diaBR(agora) : p.ultimo_dia && agora - Date.parse(p.data) < 86400e3);
  const httpOk = u => /^https?:\/\//.test(u || '');
  // Busca já preenchida: cada programa abre a própria busca com origem, destino e as datas que a pessoa tocar.
  // Formatos conferidos nos sites (Smiles, LATAM, Azul, TAP, Qatar, Aeroplan). Os outros seguem com o link do alerta.
  const qs = o => new URLSearchParams(o).toString();
  const BUSCA = [
    [/smiles/i, (o, d, ida, volta, exe) => {
      const ts = dt => Date.parse(`${dt}T03:00:00Z`); // meia-noite de Brasília
      return 'https://www.smiles.com.br/mfe/emissao-passagem/?' + qs({ adults: 1, cabin: exe ? 'BUSINESS' : 'ECONOMIC', children: 0, departureDate: ts(ida),
        infants: 0, isElegible: false, isFlexibleDateChecked: false, searchType: 'g3', segments: 1, tripType: volta ? 1 : 2,
        originAirport: o, originCity: '', originCountry: '', originAirportIsAny: false,
        destinationAirport: d, destinCity: '', destinCountry: '', destinAirportIsAny: false, ...(volta ? { returnDate: ts(volta) } : {}) });
    }],
    [/azul/i, (o, d, ida, volta) => {
      const us = dt => `${dt.slice(5, 7)}/${dt.slice(8, 10)}/${dt.slice(0, 4)}`;
      return 'https://www.voeazul.com.br/br/pt/home/selecao-voo?' + qs({ 'c[0].ds': o, 'c[0].std': us(ida), 'c[0].as': d,
        ...(volta ? { 'c[1].ds': d, 'c[1].std': us(volta), 'c[1].as': o } : {}),
        'p[0].t': 'ADT', 'p[0].c': 1, 'p[0].cp': false, 'f.dl': 3, 'f.dr': 3, cc: 'PTS' });
    }],
    [/\btap\b/i, () => 'https://www.flytap.com/pt_br/passagens-milhas'],
  ];
  const buscaDe = p => (BUSCA.find(([re]) => re.test(`${p.link_nome || ''} ${p.programa || ''}`)) || [])[1];
  const MES3 = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  // "Nov/26" -> "2026-11"
  // Mês das datas -> "2027-03". Aceita "Mar/27" (Telegram) e "março 2027" / "dezembro" (robô e seats.py:
  // o ano só vem quando não é o corrente; sem ano e já passado, é o do ano que vem).
  const MES_NOME = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const isoMes = m => {
    const s = String(m || '').trim(), mm = i => String(i + 1).padStart(2, '0');
    const x = /^([A-Za-z]{3})\/(\d{2})$/.exec(s);
    if (x) { const i = MES3.indexOf(x[1]); return i < 0 ? '' : `20${x[2]}-${mm(i)}`; }
    const y = /^([a-zà-ú]+)(?:\s+(?:de\s+)?(\d{4}))?$/i.exec(s);
    const i = y ? MES_NOME.indexOf(y[1].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')) : -1;
    if (i < 0) return '';
    const hoje = new Date(), ano = y[2] ? +y[2] : hoje.getFullYear() + (i < hoje.getMonth() ? 1 : 0);
    return `${ano}-${mm(i)}`;
  };
  // "16, 17, 20 a 22" ou "9 (1), 10" -> [16, 17, 20, 21, 22] / [9, 10]
  function diasDaLista(txt) {
    const out = [];
    String(txt || '').replace(/\([^)]*\)/g, '').split(/[,;]/).forEach(t => {
      const r = t.match(/(\d{1,2})\s*(?:a|até|-|–)\s*(\d{1,2})/);
      if (r) { for (let i = +r[1]; i <= +r[2] && i - r[1] < 31; i++) out.push(i); return; }
      const n = t.match(/\d{1,2}/);
      if (n) out.push(+n[0]);
    });
    return [...new Set(out)];
  }
  const mesAtual = () => hojeIso().slice(0, 7);
  const mesesDe = p => {
    if (Array.isArray(p.meses)) return p.meses;
    const c = (httpOk(p.link) ? p : (assinatura().alertas || {})[p.id]) || {};
    return [...new Set([...(c.datas_ida || []), ...(c.datas_volta || [])].map(d => isoMes(d.mes)).filter(Boolean))];
  };
  const nomeMesLongo = m => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  function datasHtml(rotulo, lista, k, busca) {
    if (!lista || !lista.length) return '';
    const hoje = hojeIso();
    const linha = d => {
      const mes = isoMes(d.mes);
      const dias = mes ? diasDaLista(d.dias).filter(n => n >= 1 && new Date(`${mes}-${String(n).padStart(2, '0')}T12:00:00Z`).getUTCDate() === n) : [];
      if (!busca || !dias.length) return `<li><b>${esc(d.mes)}</b> ${esc(d.dias)}</li>`;
      return `<li><b>${esc(d.mes)}</b>${dias.map(n => {
        const dt = `${mes}-${String(n).padStart(2, '0')}`;
        return `<button type="button" class="pass-dia" aria-pressed="false" aria-label="${k === 'ida' ? 'Ida' : 'Volta'} ${dt.slice(8, 10)}/${dt.slice(5, 7)}/${dt.slice(0, 4)}" data-k="${k}" data-dt="${dt}"${dt < hoje ? ' disabled' : ''}>${n}</button>`;
      }).join('')}</li>`;
    };
    return `<div class="pass-datas"><span>${rotulo}</span><ul>${lista.map(linha).join('')}</ul></div>`;
  }
  function datasCompactas(rotulo, lista, k, busca) {
    const hoje = hojeIso();
    const grupos = (lista || []).map(d => {
      const mes = isoMes(d.mes);
      const dias = mes ? diasDaLista(d.dias).filter(n => n >= 1 && new Date(`${mes}-${String(n).padStart(2, '0')}T12:00:00Z`).getUTCDate() === n && `${mes}-${String(n).padStart(2, '0')}` >= hoje).sort((a,b)=>a-b) : [];
      return { mes, dias, original: d };
    }).filter(g => g.dias.length).sort((a,b)=>a.mes.localeCompare(b.mes));
    if (!grupos.length) return `<div class="pass-datas-compactas"><b>${rotulo}</b><p>Não há datas futuras reconhecidas neste alerta.</p></div>`;
    return `<div class="pass-datas-compactas"><label>${rotulo}<select data-cal-mes>${grupos.map(g=>`<option value="${g.mes}">${new Date(g.mes+'-15T12:00:00Z').toLocaleDateString('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'})}</option>`).join('')}</select></label>${grupos.map((g,i)=>`<div class="pass-mes-dias" data-cal-grupo="${g.mes}"${i?' hidden':''}>${g.dias.map(n=>{ const dt=`${g.mes}-${String(n).padStart(2,'0')}`; return `<button type="button" class="pass-dia" data-k="${k}" data-dt="${dt}" aria-pressed="false" aria-label="${k==='ida'?'Ida':'Volta'} ${dt.slice(8,10)}/${dt.slice(5,7)}/${dt.slice(0,4)}">${n}</button>`; }).join('')}</div>`).join('')}</div>`;
  }
  // Datas em abas: Ida/Volta, um botão por mês e só os dias que existem, com o dia da semana.
  const SEM3 = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  function gruposDatas(lista) {
    const hoje = hojeIso();
    return (lista || []).map(d => {
      const mes = isoMes(d.mes);
      const dias = mes ? diasDaLista(d.dias).filter(n => n >= 1 && new Date(`${mes}-${String(n).padStart(2, '0')}T12:00:00Z`).getUTCDate() === n && `${mes}-${String(n).padStart(2, '0')}` >= hoje).sort((a, b) => a - b) : [];
      return { mes, dias };
    }).filter(g => g.dias.length).sort((a, b) => a.mes.localeCompare(b.mes));
  }
  // consulta = programa sem busca preenchida (Aeroplan, Avios...): mesmo calendário, dias só para ver.
  function datasAbas(completo, consulta = false, soVolta = false) { // soVolta: alerta só da volta (chega ao Brasil)
    const ida = gruposDatas(completo.datas_ida), volta = gruposDatas(completo.datas_volta);
    if (!ida.length) return '';
    const alvo = filtroPassagem.mes, comeca = gs => Math.max(0, gs.findIndex(g => g.mes === alvo));
    const abaInicial = alvo && !ida.some(g => g.mes === alvo) && volta.some(g => g.mes === alvo) ? 'volta' : 'ida';
    const nomeMes = m => `${MES3[+m.slice(5, 7) - 1]}/${m.slice(2, 4)}`;
    const painel = (k, gs, ini = comeca(gs)) => `<div class="pass-painel" data-painel="${k}"${k !== abaInicial ? ' hidden' : ''}>
          <div class="pass-meses">${gs.map((g, i) => `<button type="button" class="pass-mes${i !== ini ? '' : ' on'}" data-mes="${g.mes}" aria-pressed="${i === ini}">${nomeMes(g.mes)} <small>· ${g.dias.length}</small></button>`).join('')}</div>
          ${gs.map((g, i) => `<div class="pass-grade" data-grade="${g.mes}"${i !== ini ? ' hidden' : ''}>${g.dias.map(n => {
            const dt = `${g.mes}-${String(n).padStart(2, '0')}`, sem = SEM3[new Date(`${dt}T12:00:00Z`).getUTCDay()];
            const rot = `${k === 'ida' && !soVolta ? 'Ida' : 'Volta'} ${sem} ${dt.slice(8, 10)}/${dt.slice(5, 7)}/${dt.slice(0, 4)}`;
            return consulta ? `<span class="pass-dia pass-dia-ver" aria-label="${rot}">${n}<small>${sem}</small></span>`
              : `<button type="button" class="pass-dia" aria-pressed="false" aria-label="${rot}" data-k="${k}" data-dt="${dt}">${n}<small>${sem}</small></button>`;
          }).join('')}</div>`).join('')}
        </div>`;
    return `<div class="pass-datas-abas">
        <div class="pass-abas"><button type="button" class="pass-aba${abaInicial === 'ida' ? ' on' : ''}" data-aba="ida" aria-pressed="${abaInicial === 'ida'}">${soVolta ? 'Volta' : 'Ida'}<span></span></button>${volta.length ? `<button type="button" class="pass-aba${abaInicial === 'volta' ? ' on' : ''}" data-aba="volta" aria-pressed="${abaInicial === 'volta'}">Volta<span></span></button>` : ''}</div>
        ${painel('ida', ida)}${volta.length ? painel('volta', volta) : ''}
      </div>`;
  }
  const abrirAba = (cal, k) => {
    cal.querySelectorAll('.pass-aba').forEach(b => { const on = b.dataset.aba === k; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    cal.querySelectorAll('.pass-painel').forEach(p => { p.hidden = p.dataset.painel !== k; });
  };
  const abrirMes = (painel, mes) => {
    painel.querySelectorAll('.pass-mes').forEach(b => { const on = b.dataset.mes === mes; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    painel.querySelectorAll('.pass-grade').forEach(g => { g.hidden = g.dataset.grade !== mes; });
  };
  document.addEventListener('click', e => {
    const aba = e.target.closest && e.target.closest('.pass-aba');
    if (aba) { abrirAba(aba.closest('.pass-cal'), aba.dataset.aba); return; }
    const mes = e.target.closest && e.target.closest('.pass-mes');
    if (mes) abrirMes(mes.closest('.pass-painel'), mes.dataset.mes);
  });
  function calendarioHtml(p, completo, compacto = false) {
    const busca = buscaDe(p);
    const temVolta = (completo.datas_volta || []).length > 0;
    const nome = p.link_nome || p.programa || '', datas = compacto ? datasCompactas : datasHtml;
    const prog = `${p.programa} ${p.link_nome}`;
    const link = /\btap\b/i.test(prog) ? 'https://www.flytap.com/pt_br/passagens-milhas' : /aeroplan/i.test(prog) ? 'https://www.aircanada.com/aeroplan' : completo.link;
    return `<div class="pass-cal${compacto ? ' pass-cal-compacto' : ''}"${busca || compacto ? ` data-o="${esc(p.origem_iata)}" data-d="${esc(p.destino_iata)}" data-exe="${ehExecutiva(p.cabine) ? 1 : ''}" data-nome="${esc(nome)}" data-prog="${esc(`${p.link_nome || ''} ${p.programa || ''}`)}"${temVolta ? ' data-tem-volta="1"' : ''}${completo.precos_ida ? ` data-pi="${esc(JSON.stringify(completo.precos_ida))}"` : ''}${completo.precos_volta ? ` data-pv="${esc(JSON.stringify(completo.precos_volta))}"` : ''}` : ''}>
        ${(!compacto && datasAbas(completo, !busca, p.sentido_volta)) || `${datas(p.sentido_volta ? 'Datas da volta' : 'Datas de ida', completo.datas_ida, 'ida', busca)}${datas('Datas de volta', completo.datas_volta, 'volta', busca)}`}
        ${!busca && !compacto && (completo.datas_ida || []).length ? `<p class="pass-dica">Datas para consulta: entre na sua conta${nome ? ` na ${esc(nome)}` : ' no programa'} e pesquise essas datas.</p>` : ''}
        ${busca && (completo.datas_ida || []).length ? `<p class="pass-dica">${/\btap\b/i.test(`${p.programa} ${p.link_nome}`) ? 'Escolha as datas. Na TAP, entre na conta e selecione Pagar com milhas.' : 'Toque numa data de ida para abrir a busca já preenchida'}</p>` : ''}
        ${httpOk(link) ? `<a class="cta cta-a pass-link" href="${esc(link)}" data-orig="${esc(link)}" target="_blank" rel="noopener">Pesquisar${nome ? ` na ${esc(nome)}` : ' no programa'} ↗</a>` : '<p class="pass-dica">Este alerta não trouxe um link de pesquisa válido.</p>'}${compacto ? '<button type="button" class="pass-copiar-datas" data-pass-copiar>Copiar rota e datas</button><p class="pass-copia-status" role="status"></p>' : ''}
      </div>`;
  }
  const dm = dt => `${dt.slice(8, 10)}/${dt.slice(5, 7)}`;
  // Preço da data escolhida (Felipe, 14/12/2026): o alerta mostra o menor preço; datas mais caras vêm em
  // precos_ida/precos_volta ({"24250": "20270103 20270104"}). Ao escolher as datas, o cartão mostra o preço
  // de cada trecho e o valor das milhas do que foi escolhido (só ida, ou ida e volta somadas).
  function precoDia(cal, chave, dt, base) {
    if (!dt || !cal.dataset[chave]) return base;
    try {
      const k = dt.replace(/-/g, '');
      for (const [m, ds] of Object.entries(JSON.parse(cal.dataset[chave]))) if (ds.split(' ').includes(k)) return +m;
    } catch (e) { /* sem tabela: fica o preço do alerta */ }
    return base;
  }
  const milBR = n => n.toLocaleString('pt-BR');
  function precoDasDatas(cal, ida, volta) {
    const card = cal.closest('.pass-bilhete');
    if (!card) return;
    const val = {};
    card.querySelectorAll('.pass-val').forEach(s => {
      if (!s.dataset.txt) s.dataset.txt = s.textContent;
      const base = +s.dataset.base, dt = s.dataset.k === 'ida' ? ida : volta;
      const m = base ? precoDia(cal, s.dataset.k === 'ida' ? 'pi' : 'pv', dt, base) : 0;
      val[s.dataset.k] = m;
      s.textContent = base && m !== base ? s.dataset.txt.replace(milBR(base), milBR(m)) : s.dataset.txt;
    });
    const c = card.querySelector('.pass-custo[data-teto]'), b = c && c.querySelector('b'), tipo = c && c.querySelector('.pass-custo-tipo');
    if (!b || !val.ida) return;
    if (!c.dataset.orig) c.dataset.orig = JSON.stringify([b.textContent, tipo ? tipo.textContent : '']);
    const [bOrig, tOrig] = JSON.parse(c.dataset.orig), teto = +c.dataset.teto;
    if (!ida) { b.textContent = bOrig; if (tipo) tipo.textContent = tOrig; return; }
    const comVolta = !!(volta && val.volta);
    b.textContent = `≈ ${brl0(Math.round((val.ida + (comVolta ? val.volta : 0)) / 1000 * teto))}`;
    if (tipo) tipo.textContent = `${comVolta ? 'ida e volta' : 'só ida'} nas datas escolhidas · `;
  }
  function atualizarCal(cal) {
    const ida = cal.dataset.ida || '', volta = cal.dataset.volta || '', hoje = hojeIso();
    cal.querySelectorAll('.pass-dia').forEach(b => {
      const dt = b.dataset.dt, ehIda = b.dataset.k === 'ida';
      b.classList.toggle('on', dt === (ehIda ? ida : volta));
      b.setAttribute('aria-pressed', String(dt === (ehIda ? ida : volta)));
      b.disabled = dt < hoje || (!ehIda && !!ida && dt <= ida);
    });
    cal.querySelectorAll('.pass-aba span').forEach(s => { const v = s.parentElement.dataset.aba === 'ida' ? ida : volta; s.textContent = v ? ` · ${dm(v)}` : ''; });
    const status = cal.querySelector('.pass-copia-status'); if (status) status.textContent = '';
    const caixaVolta = cal.querySelector('[data-k="volta"]')?.closest('.pass-datas-compactas'), seletorVolta = caixaVolta?.querySelector('[data-cal-mes]');
    if (ida && seletorVolta && ![...caixaVolta.querySelectorAll(`[data-cal-grupo="${seletorVolta.value}"] .pass-dia`)].some(b => !b.disabled)) {
      const mes = [...seletorVolta.options].find(o => [...caixaVolta.querySelectorAll(`[data-cal-grupo="${o.value}"] .pass-dia`)].some(b => !b.disabled));
      if (mes) { seletorVolta.value = mes.value; caixaVolta.querySelectorAll('[data-cal-grupo]').forEach(g => { g.hidden = g.dataset.calGrupo !== mes.value; }); }
    }
    precoDasDatas(cal, ida, volta);
    const a = cal.querySelector('.pass-link'), dica = cal.querySelector('.pass-dica');
    if (!a) return;
    const fazer = buscaDe({ programa: cal.dataset.prog });
    if (ida && fazer) {
      a.href = fazer(cal.dataset.o, cal.dataset.d, ida, volta, !!cal.dataset.exe);
      a.textContent = /\btap\b/i.test(cal.dataset.prog) ? 'Abrir busca com milhas na TAP ↗' : `Buscar ${dm(ida)}${volta ? ` → ${dm(volta)}` : ' (só ida)'} na ${cal.dataset.nome} ↗`;
    } else {
      a.href = a.dataset.orig;
      a.textContent = `Ver passagem${cal.dataset.nome ? ` na ${cal.dataset.nome}` : ''} ↗`;
    }
    if (dica && /\btap\b/i.test(cal.dataset.prog)) { dica.textContent = ida ? `${cal.dataset.o} → ${cal.dataset.d} · ida ${diaBR(ida+'T12:00:00Z')}${volta ? ' · volta ' + diaBR(volta+'T12:00:00Z') : ''}. Na TAP, entre na conta, selecione Pagar com milhas e informe estas datas.` : 'Escolha as datas. Na TAP, entre na conta e selecione Pagar com milhas.'; return; }
    if (dica) dica.textContent = !ida ? 'Toque numa data de ida para abrir a busca já preenchida'
      : cal.dataset.temVolta && !volta ? 'Agora toque na volta, ou busque só a ida'
      : 'Pronto: a busca abre com essas datas. No site do programa, entre na sua conta para ver em milhas.';
  }
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.pass-dia');
    if (!b || b.disabled) return;
    const cal = b.closest('.pass-cal');
    if (!cal || !cal.dataset.o) return;
    const k = b.dataset.k, dt = b.dataset.dt;
    if (k === 'ida') {
      cal.dataset.ida = cal.dataset.ida === dt ? '' : dt;
      if (!cal.dataset.ida || (cal.dataset.volta && cal.dataset.volta <= cal.dataset.ida)) cal.dataset.volta = '';
      const pv = cal.querySelector('.pass-painel[data-painel="volta"]');
      if (cal.dataset.ida && pv) {
        atualizarCal(cal); abrirAba(cal, 'volta');
        const g = [...pv.querySelectorAll('.pass-grade')].find(x => [...x.querySelectorAll('.pass-dia')].some(b => !b.disabled));
        if (g) abrirMes(pv, g.dataset.grade);
        return;
      }
    } else {
      if (!cal.dataset.ida) { const dica = cal.querySelector('.pass-dica'); if (dica) dica.textContent = 'Escolha primeiro a data de ida'; return; }
      cal.dataset.volta = cal.dataset.volta === dt ? '' : dt;
    }
    atualizarCal(cal);
  });
  window.oammlCalendarioAlerta = (p, completo) => calendarioHtml(p, completo, true);
  document.addEventListener('change', e => {
    if (!e.target.matches('[data-cal-mes]')) return;
    const caixa = e.target.closest('.pass-datas-compactas');
    caixa.querySelectorAll('[data-cal-grupo]').forEach(g => { g.hidden = g.dataset.calGrupo !== e.target.value; });
  });
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-pass-copiar]'); if (!b) return;
    const cal = b.closest('.pass-cal'), status = cal.querySelector('.pass-copia-status');
    if (!cal.dataset.ida) { status.textContent = 'Escolha uma data de ida antes de copiar a busca.'; return; }
    const texto = `${cal.dataset.o} → ${cal.dataset.d} · ${cal.dataset.nome}${cal.dataset.ida ? ' · Ida: ' + cal.dataset.ida : ''}${cal.dataset.volta ? ' · Volta: ' + cal.dataset.volta : ''}`;
    try { await navigator.clipboard.writeText(texto); status.textContent = 'Rota e datas copiadas.'; }
    catch { status.textContent = texto; }
  });
  // Ícone da companhia ao lado do nome, pelo código IATA (ícones do Google Voos).
  const IATA_CIA = [[/LATAM|\bLAN\b/, 'LA'], [/AZUL/, 'AD'], [/\bGOL\b/, 'G3'], [/TAP/, 'TP'], [/QATAR/, 'QR'], [/AIR FRANCE/, 'AF'],
    [/SOUTH AFRICAN/, 'SA'], [/COPA/, 'CM'], [/ETIHAD/, 'EY'], [/AMERICAN/, 'AA'], [/ROYAL AIR MAROC/, 'AT'], [/AIR CANADA/, 'AC'],
    [/JAPAN AIRLINES/, 'JL'], [/AVIANCA/, 'AV'], [/TURKISH/, 'TK'], [/KOREAN/, 'KE'], [/FINNAIR/, 'AY'], [/SWISS/, 'LX'],
    [/IBERIA/, 'IB'], [/BRITISH/, 'BA'], [/LUFTHANSA/, 'LH'], [/KLM/, 'KL'], [/DELTA/, 'DL'], [/UNITED/, 'UA'], [/EMIRATES/, 'EK'],
    [/AIR EUROPA/, 'UX'], [/AEROLINEAS|AEROLÍNEAS/, 'AR'], [/AEROMEXICO|AEROMÉXICO/, 'AM'], [/ETHIOPIAN/, 'ET'], [/VIRGIN/, 'VS'],
    [/ITA AIRWAYS/, 'AZ'], [/AIR CHINA/, 'CA'], [/SINGAPORE/, 'SQ'], [/QANTAS/, 'QF'], [/CATHAY/, 'CX'], [/\bANA\b|ALL NIPPON/, 'NH'],
    [/SKY AIRLINE/, 'H2'], [/JETSMART/, 'JA'], [/ARAJET/, 'DM'], [/BOLIVIANA/, 'OB'], [/PARANAIR/, 'ZP'],
    [/AIR NEW ZEALAND/, 'NZ'], [/ASIANA/, 'OZ'], [/AUSTRIAN/, 'OS'], [/BRUSSELS/, 'SN'], [/EGYPT/, 'MS'], [/\bLOT\b/, 'LO'],
    [/THAI/, 'TG'], [/\bEVA\b/, 'BR'], [/ROYAL JORDANIAN/, 'RJ'], [/MALAYSIA/, 'MH'], [/SRILANKAN|SRI LANKAN/, 'UL'], [/FIJI/, 'FJ'],
    [/ALASKA/, 'AS'], [/CHINA EASTERN/, 'MU'], [/CHINA AIRLINES/, 'CI'], [/SAUDIA/, 'SV'], [/KENYA/, 'KQ'], [/MIDDLE EAST/, 'ME'],
    [/XIAMEN/, 'MF'], [/AIR INDIA/, 'AI'], [/AEGEAN/, 'A3'], [/OMAN/, 'WY'], [/CROATIA/, 'OU'], [/SHENZHEN/, 'ZH'], [/CZECH/, 'OK'],
    [/AER LINGUS/, 'EI'], [/\bSAS\b|SCANDINAVIAN/, 'SK'], [/ICELANDAIR/, 'FI'], [/AIR TRANSAT/, 'TS'], [/VOLARIS/, 'Y4'], [/WINGO/, 'P5']];
  function logosCia(nome) {
    const t = norm(nome);
    const codigos = [...new Set(t.split('+').map(parte => (IATA_CIA.find(([re]) => re.test(parte)) || [])[1]).filter(Boolean))];
    return codigos.map(c => `<img class="pass-logo" src="https://www.gstatic.com/flights/airline_logos/70px/${c}.png" alt="" width="22" height="22" loading="lazy" onerror="this.remove()">`).join('');
  }
  // Datas e link de emissão são da assinatura (assinatura.js traz do Firestore para quem assina).
  // Quem não assina vê a passagem na hora, com essa parte borrada.
  const assinatura = () => window.oammlAssinatura || {};
  function travaHtml() {
    const ativo = assinatura().ativo;
    return `<a class="pass-trava" href="#assinar">
        <span class="pass-trava-borrao" aria-hidden="true"><b>Abr/27</b> 06, 08, 13 a 15<br><b>Mai/27</b> 02, 05, 19</span>
        <span class="pass-trava-txt">${ativo ? 'Carregando datas e link…' : '🔒 Datas e link de emissão para assinantes · <u>Assinar</u>'}</span>
      </a>`;
  }
  const slugCabine = c => String(c || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '') || 'sem-cabine';
  window.oammlPassagemHtml = p => passagemHtml(p, Date.now());
  function passagemHtml(p, agora) {
    const completo = httpOk(p.link) ? p : (assinatura().alertas || {})[p.id];
    const nivel = nivelPassagem(p);
    // Cartão de embarque: a faixa do topo ganha a cor da nota do Termômetro.
    const FAIXA = { espetacular: ['nv-esp', '🔥 Espetacular'], 'muito bom': ['nv-top', 'Muito bom'], bom: ['nv-bom', 'Preço bom'], normal: ['nv-normal', 'Preço normal'], caro: ['nv-caro', 'Acima do normal'], 'péssimo': ['nv-caro', 'Acima do normal'] };
    const [nvClasse, nvTexto] = p.dinheiro ? ['nv-sem nv-dinheiro', '💵 Em dinheiro'] : FAIXA[nivel] || ['nv-sem', 'Novo alerta'];
    const urlTermo = esc(window.oammlNavegacao.url('termometro', { destino: p.so_volta ? p.origem_iata : p.destino_iata, cabine: ehExecutiva(p.cabine) ? 'exe' : 'eco' }));
    return `<li class="pass-bilhete ${nvClasse}${ehExecutiva(p.cabine) ? ' exe' : ''}">
        <p class="pass-faixa"><span>✈ Cartão de embarque</span>${!p.dinheiro && FAIXA[nivel] && window.oammlDono ? `<a data-viagem href="${urlTermo}" title="Nota pelo Termômetro de milhas">${esc(nvTexto)}</a>` : `<span>${esc(nvTexto)}</span>`}</p>
        <div class="pass-foto" aria-hidden="true">
          <span class="pf-origem" data-cidade="${esc(`${p.origem}|${p.origem_iata}`)}"></span>
          <span class="pf-destino" data-cidade="${esc(`${p.destino}|${p.destino_iata}`)}"></span>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="56" y1="-2" x2="44" y2="102" vector-effect="non-scaling-stroke"/></svg>
        </div>
        <p class="pass-meta"><time datetime="${esc(p.data)}">${haQuanto(agora - new Date(p.data))}</time><span class="pass-escopo">${ehNacional(p) ? 'Nacional' : 'Internacional'}</span>${` · <b class="pass-sovolta">${tipoViagem(p)}</b>`}${p.cabine ? ` · ${esc(p.cabine)}` : ''}</p>
        <h3 class="pass-rota">
          <span><b>${esc(p.origem_iata)}</b>${esc(p.origem)}</span>
          <i aria-label="para">✈</i>
          <span><b>${esc(p.destino_iata)}</b>${esc(p.destino)}</span>
        </h3>
        <p class="pass-cia">${logosCia(p.companhia)}${esc(p.companhia)}${p.programa ? ` · <b>${esc(p.programa)}</b>` : ''}</p>
        <dl class="pass-valores">
          <div><dt>${p.dinheiro ? 'Preço' : p.sentido_volta ? 'Volta' : 'Ida'}</dt><dd><span class="pass-val" data-k="ida" data-base="${milhasTrecho(p.ida) || ''}">${esc(p.ida)}</span>${epocaTxt(p.temporada && p.temporada.ida)}</dd></div>
          ${p.volta ? `<div><dt>Volta</dt><dd><span class="pass-val" data-k="volta" data-base="${milhasTrecho(p.volta) || ''}">${esc(p.volta)}</span>${epocaTxt(p.temporada && p.temporada.volta)}</dd></div>` : ''}
        </dl>${p.dinheiro ? '' : custoHtml(p)}${!p.dinheiro && chaveDinheiro(p) ? `<p class="pass-dinheiro" data-k="${esc(chaveDinheiro(p))}" data-id="${esc(p.id || '')}"></p>` : ''}${milhasTrecho(p.ida) ? `<button type="button" class="pass-comparar" data-prog="${esc(p.programa || '')}" data-milhas="${milhasTrecho(p.ida)}" data-taxa="${taxaReais(p.ida) || ''}">🧮 Comparar com o preço em dinheiro</button>` : ''}
        <p class="pass-carteira" data-prog="${esc(p.programa || '')}" data-milhas="${(milhasTrecho(p.ida) || 0) + (p.volta ? milhasTrecho(p.volta) || 0 : 0)}" data-volta="${p.volta ? 1 : 0}" data-taxas="${Math.round(taxaReais(p.ida) + (p.volta ? taxaReais(p.volta) : 0)) || ''}" data-rota="${esc(`${p.origem_iata} ${p.origem} → ${p.destino_iata} ${p.destino}`)}" data-cabine="${esc(p.cabine || '')}" hidden></p>
        <a class="pass-hist" href="#rota/${esc(p.origem_iata)}-${esc(p.destino_iata)}-${slugCabine(p.cabine)}">📈 Histórico desta rota</a>
        ${p.destino_iata && !p.so_volta ? `<p class="pass-epoca" data-iata="${esc(p.destino_iata)}" data-meses="${esc(mesesDe(p).join(','))}"></p>` : ''}
        <div class="pass-picote" aria-hidden="true"></div>
        ${completo && httpOk(completo.link) ? calendarioHtml(p, completo) : travaHtml()}
      </li>`;
  }
  function promocaoHtml(p, agora) {
    const links = (p.links || []).filter(httpOk);
    const site = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return 'site'; } };
    return `<li class="promo">
        <p class="pass-meta"><time datetime="${esc(p.data)}">${haQuanto(agora - new Date(p.data))}</time>${p.validade ? ` · até ${esc(p.validade)}` : ''}</p>
        ${ultimoDia(p, agora) || p.selo ? `<p class="promo-selos">${ultimoDia(p, agora) ? '<span class="urgente">Último dia</span>' : ''}${p.selo ? `<span>${esc(p.selo)}</span>` : ''}</p>` : ''}
        <h3 class="promo-titulo">${esc(p.titulo)}</h3>
        ${p.resumo ? `<p class="promo-resumo">${esc(p.resumo)}</p>` : ''}
        ${p.detalhes && p.detalhes.length ? `<details class="promo-detalhes"><summary>Como funciona</summary><ul>${p.detalhes.map(d => `<li>${esc(d)}</li>`).join('')}</ul></details>` : ''}
        ${p.parceiros ? `<p class="pass-cia">Parceiros: <b>${esc(p.parceiros)}</b></p>` : ''}
        <div class="promo-links">${links.map((u, i) => `<a class="cta ${i ? 'cta-b' : 'cta-a'} pass-link" href="${esc(u)}" target="_blank" rel="noopener">${links.length > 1 ? `Abrir ${esc(site(u))}` : 'Ver promoção'} ↗</a>`).join('')}</div>
      </li>`;
  }
  // Programa da passagem sem o nome da companhia na frente ("GOL Smiles" → Smiles, "LATAM" → LATAM Pass).
  const programaPassagem = p => {
    const t = (p.programa || '').trim();
    if (window.OAMMLProgramas) return OAMMLProgramas.normalizar(t);
    if (/finnair/i.test(t)) return 'Finnair Plus';
    if (/\bsuma\b|air\s*europa/i.test(t)) return 'SUMA (Air Europa)';
    if (/smiles/i.test(t)) return 'Smiles';
    if (/^latam/i.test(t)) return 'LATAM Pass';
    if (/^azul/i.test(t)) return 'Azul Fidelidade';
    return t;
  };
  // "23.900 milhas + Taxas", "A partir de 14.400 milhas", "55.000 AVIOS" → 23900, 14400, 55000.
  const milhasDe = p => { const m = (p.ida || '').match(/(\d{1,3}(?:\.\d{3})+|\d+)/); return m ? Number(m[1].replace(/\./g, '')) : Infinity; };

  // Fotos da cidade de destino: várias por cidade, da busca do Wikimedia Commons (paisagens
  // horizontais), guardadas no navegador por 30 dias. Nenhuma foto se repete na tela: cada
  // passagem pega a primeira da sua cidade ainda não usada; acabaram as da cidade, fica sem foto.
  const FOTOS_CHAVE = 'oamml-fotos-cidades-5', FOTOS_VALIDADE = 30 * 864e5;
  let fotos = {};
  try { const f = JSON.parse(localStorage.getItem(FOTOS_CHAVE)); if (f && Date.now() - f.em < FOTOS_VALIDADE) fotos = f.fotos; } catch (e) { /* sem cache */ }
  const fotosPedidas = new Set();
  // Uma foto escolhida a dedo para cada aeroporto (dados/fotos-aeroportos.json, a mesma dos stories).
  // Vale antes de qualquer busca e da memória do celular; só aeroporto fora da lista cai na busca automática.
  let fotosFixas = null;
  // Melhor época de cada destino (dados/epocas.json, texto nosso): uma linha no cartão e o calendário na página da rota.
  const MES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const epocas = {}, epocasGuia = {};
  const carregarEpocas = fetch('dados/epocas.json?v=3').then(r => r.json()).then(d => { for (const e of d.destinos || []) for (const i of e.iata) epocas[i] = e; Object.assign(epocasGuia, d.guias || {}); }).catch(() => {});
  const juntarE = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}` : l[0] || '');
  // Três ou mais meses seguidos viram faixa ("dezembro a abril"), dando a volta no ano.
  function faixasMeses(ms) {
    const s = new Set(ms), ant = m => (m === 1 ? 12 : m - 1), prox = m => (m === 12 ? 1 : m + 1);
    if (s.size === 12) return 'o ano todo';
    const partes = [];
    for (let m = 1; m <= 12; m++) {
      if (!s.has(m) || s.has(ant(m))) continue;
      const run = [m];
      while (s.has(prox(run[run.length - 1])) && run.length < 12) run.push(prox(run[run.length - 1]));
      if (run.length >= 3) partes.push([run[0], `${MES_LONGO[run[0] - 1]} a ${MES_LONGO[run[run.length - 1] - 1]}`]);
      else run.forEach(x => partes.push([x, MES_LONGO[x - 1]]));
    }
    return juntarE(partes.sort((a, b) => a[0] - b[0]).map(x => x[1]));
  }
  const mesNum = txt => { const t = String(txt || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().slice(0, 3).toLowerCase(); const i = MES3.findIndex(x => x.toLowerCase() === t); return i < 0 ? 0 : i + 1; };
  const maiuscula = t => t.charAt(0).toUpperCase() + t.slice(1);
  function epocaLinha(iata, meses) {
    const e = epocas[iata];
    if (!e) return null;
    const ns = [...new Set(meses.map(m => +m.slice(5, 7)).filter(Boolean))];
    const boas = ns.filter(m => e.bom.includes(m)).slice(0, 3);
    if (boas.length) return ['bom', `🌤 <b>${maiuscula(juntarE(boas.map(m => MES_LONGO[m - 1])))} ${boas.length > 1 ? 'são' : 'é'} boa época em ${esc(e.nome)}:</b> ${esc(e.porque)}`];
    if (ns.length && ns.every(m => e.ruim.includes(m))) return ['ruim', `⚠️ <b>Não é a melhor época em ${esc(e.nome)}:</b> ${esc(e.atencao)} Melhor época: ${esc(faixasMeses(e.bom))}.`];
    return ['neutro', `📅 <b>Melhor época em ${esc(e.nome)}:</b> ${esc(faixasMeses(e.bom))}.`];
  }
  function pintarEpocas() {
    document.querySelectorAll('.pass-epoca[data-iata]:empty').forEach(el => {
      const r = epocaLinha(el.dataset.iata, (el.dataset.meses || '').split(',').filter(Boolean));
      if (!r) { el.remove(); return; }
      el.classList.add(`pe-${r[0]}`);
      el.innerHTML = r[1];
    });
  }
  window.oammlEpoca = { carregar: () => carregarEpocas.then(() => epocas), faixas: faixasMeses, mesNum, MES_LONGO };
  const carregarFixas = fetch('dados/fotos-aeroportos.json?v=1').then(r => r.json()).then(d => { fotosFixas = d.fotos || {}; }).catch(() => { fotosFixas = {}; });
  const fotoFixa = c => { const f = fotosFixas && fotosFixas[String(c).split('|')[1]]; return f ? f.url : null; };
  const fotosDe = c => { const f = fotoFixa(c); return f ? [f] : fotos[c] || []; };
  function pintarFotos() {
    let alguma = false;
    // Metade da origem e metade do destino; a faixa aparece quando as duas já têm foto.
    // Cada aeroporto tem a sua foto fixa: ela se repete entre cartões, só não nas duas metades do mesmo cartão.
    document.querySelectorAll('#lista-passagens .pass-foto, #inicio-passagens .pass-foto, #inicio-destaque .pass-foto').forEach(faixa => {
      const usadas = new Set();
      let metades = 0;
      faixa.querySelectorAll('[data-cidade]').forEach(el => {
        const url = fotosDe(el.dataset.cidade).find(u => !usadas.has(u));
        el.style.backgroundImage = url ? `url("${url}")` : '';
        if (url) { usadas.add(url); metades++; }
      });
      faixa.classList.toggle('ok', metades === 2);
      if (metades === 2) alguma = true;
    });
    $('#pass-credito').hidden = !alguma;
    const usadasGuias = new Set();
    document.querySelectorAll('#guias-lista [data-foto]').forEach(el => {
      const url = (l => l.find(u => !usadasGuias.has(u)) || l[0])(fotosDe(el.dataset.foto));
      el.style.backgroundImage = url ? `url("${url}")` : '';
      if (url) usadasGuias.add(url);
    });
    const usadasHoje = new Set();
    document.querySelectorAll('#hoje [data-foto]').forEach(el => {
      const url = (l => l.find(u => !usadasHoje.has(u)) || l[0])(fotosDe(el.dataset.foto));
      el.style.backgroundImage = url ? `url("${url}")` : '';
      if (url) usadasHoje.add(url);
    });
  }
  // O Commons cataloga as cidades de fora pelo nome em inglês.
  const CIDADE_EN = { 'Atenas': 'Athens', 'Zurique': 'Zurich', 'Amsterdã': 'Amsterdam', 'Genebra': 'Geneva', 'Londres': 'London',
    'Nova York': 'New York', 'Nova Iorque': 'New York', 'Roma': 'Rome', 'Lisboa': 'Lisbon', 'Munique': 'Munich', 'Milão': 'Milan',
    'Viena': 'Vienna', 'Copenhague': 'Copenhagen', 'Estocolmo': 'Stockholm', 'Varsóvia': 'Warsaw', 'Praga': 'Prague',
    'Bruxelas': 'Brussels', 'Cidade do México': 'Mexico City', 'Cidade do Cabo': 'Cape Town', 'Joanesburgo': 'Johannesburg',
    'Pequim': 'Beijing', 'Xangai': 'Shanghai', 'Tóquio': 'Tokyo', 'Seul': 'Seoul', 'Istambul': 'Istanbul', 'Edimburgo': 'Edinburgh',
    'Dublim': 'Dublin', 'Florença': 'Florence', 'Veneza': 'Venice', 'Nápoles': 'Naples', 'Sevilha': 'Seville', 'Montevidéu': 'Montevideo',
    'Assunção': 'Asunción', 'Cingapura': 'Singapore', 'Filadélfia': 'Philadelphia', 'Frankfurt am Main': 'Frankfurt', 'Marrakech': 'Marrakesh',
    'Cairo': 'Cairo', 'Nova Délhi': 'New Delhi', 'Bancoc': 'Bangkok', 'Banguecoque': 'Bangkok', 'Helsinque': 'Helsinki', 'Moscou': 'Moscow' };
  // No Brasil a busca leva o estado (só o país não separa Palmas, no Tocantins, de Las Palmas).
  const UF_AEROPORTO = {};
  Object.entries({
    'São Paulo': 'GRU CGH VCP SJP RAO PPB MII SJK BAU AQA SOD', 'Rio de Janeiro': 'GIG SDU CAW MEA', 'Minas Gerais': 'CNF PLU UDI MOC IPN GVR VAG JDF',
    'Espírito Santo': 'VIX', 'Bahia': 'SSA BPS IOS LEC VDC BRA FEC', 'Pernambuco': 'REC PNZ', 'Ceará': 'FOR JJD JDO', 'Rio Grande do Norte': 'NAT MVF',
    'Paraíba': 'JPA CPV', 'Alagoas': 'MCZ', 'Sergipe': 'AJU', 'Piauí': 'THE PHB', 'Maranhão': 'SLZ IMP', 'Pará': 'BEL STM MAB ATM CKS',
    'Amazonas': 'MAO TBT', 'Amapá': 'MCP', 'Roraima': 'BVB', 'Acre': 'RBR CZS', 'Rondônia': 'PVH JPR', 'Tocantins': 'PMW', 'Goiás': 'GYN CLV RVD',
    'Distrito Federal': 'BSB', 'Mato Grosso': 'CGB ROO OPS AFL', 'Mato Grosso do Sul': 'CGR CMG DOU', 'Paraná': 'CWB IGU LDB MGF CAC',
    'Santa Catarina': 'FLN NVT JOI XAP CCM', 'Rio Grande do Sul': 'POA CXJ PFB RIA PET URG'
  }).forEach(([uf, codigos]) => codigos.split(' ').forEach(c => { UF_AEROPORTO[c] = uf; }));
  // Nome em inglês da cidade e do país pelo código do aeroporto (Wikidata), para a busca não
  // confundir cidades de mesmo nome.
  async function lugaresDosAeroportos(pedidos) {
    const consulta = `SELECT ?iata ?cidade ?pais WHERE { VALUES ?iata {${pedidos.map(([, iata]) => `"${iata}"`).join(' ')}}
      ?ap wdt:P238 ?iata; wdt:P931 ?c. ?c rdfs:label ?cidade. FILTER(lang(?cidade) = "en")
      OPTIONAL { ?c wdt:P17 ?p. ?p rdfs:label ?pais. FILTER(lang(?pais) = "en") } }`;
    const lugares = {};
    try {
      const d = await (await fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(consulta)}`)).json();
      pedidos.forEach(([nome, iata]) => {
        const opcoes = d.results.bindings.filter(b => b.iata.value === iata);
        const igual = opcoes.find(b => [norm(nome), norm(CIDADE_EN[nome])].includes(norm(b.cidade.value)));
        const b = igual || opcoes[0];
        lugares[iata] = { cidade: igual ? b.cidade.value : CIDADE_EN[nome] || nome, pais: UF_AEROPORTO[iata] || (b && b.pais ? b.pais.value : '') };
      });
    } catch (e) { /* segue só com o nome */ }
    return lugares;
  }
  async function fotosDaCidade(nome, lugar) {
    const cidade = (lugar && lugar.cidade) || CIDADE_EN[nome] || nome;
    const pais = lugar && lugar.pais && norm(lugar.pais) !== norm(cidade) ? lugar.pais : '';
    const buscar = async termo => {
      const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'search', gsrnamespace: '6',
        gsrsearch: `"${cidade}" ${pais} ${termo} filetype:bitmap`.replace(/\s+/g, ' '), gsrlimit: '40', prop: 'imageinfo', iiprop: 'url|size', iiurlwidth: '640' });
      const d = await (await fetch(`https://commons.wikimedia.org/w/api.php?${q}`)).json();
      return Object.values((d.query || {}).pages || {}).sort((a, b) => a.index - b.index)
        .map(p => (p.imageinfo || [])[0]).filter(i => i && i.width >= 1000 && i.width / i.height >= 1.25 && i.width / i.height <= 3.6)
        .map(i => i.thumburl);
    };
    // Primeiro as vistas da cidade; cidade pequena (poucas vistas) completa com outras fotos do lugar.
    let lista = await buscar('skyline');
    if (lista.length < 15) lista = lista.concat(await buscar('panorama'));
    if (lista.length < 15) lista = lista.concat(await buscar(''));
    return [...new Set(lista)];
  }
  // Preço de referência em dinheiro (dados/precos-dinheiro.json, do cache da Aviasales via Travelpayouts):
  // só classe econômica, mesma rota, primeiro mês do alerta e mesmo tipo de viagem. Sem preço, a linha some.
  const MES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  function chaveDinheiro(p) {
    if (!p || p.titulo || !p.origem_iata || !p.destino_iata) return '';
    if (/execut|primeir|premium|first|business/i.test(p.cabine || '')) return '';
    const mes = mesesDe(p).filter(m => m >= mesAtual()).sort()[0];
    if (!mes) return '';
    const [o, d] = p.so_volta ? [p.destino_iata, p.origem_iata] : [p.origem_iata, p.destino_iata];
    return `${o}-${d}|${mes}|${p.volta ? 'iv' : 'so'}`;
  }
  const MARCADOR_AVIASALES = '750663'; // ID de parceiro da Travelpayouts (público; vai no link)
  let precosDinheiro = null;
  const carregarDinheiro = () => precosDinheiro || (precosDinheiro = fetch('dados/precos-dinheiro.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : {}).then(d => d.rotas || {}).catch(() => ({})));
  function pintarDinheiro() {
    if (!document.querySelector('.pass-dinheiro[data-k]:empty')) return;
    carregarDinheiro().then(rotas => document.querySelectorAll('.pass-dinheiro[data-k]:empty').forEach(el => {
      const r = rotas[el.dataset.k];
      if (!r || !r.p) { el.remove(); return; }
      const [, mes, tipo] = el.dataset.k.split('|');
      const quando = `${MES_CURTO[+mes.slice(5, 7) - 1]}/${mes.slice(2, 4)}`;
      // Valor por milheiro só com taxa real do alerta (nada de estimativa).
      const p = passagens.find(x => x.id === el.dataset.id);
      let milheiro = '';
      if (p) {
        const milhas = (milhasTrecho(p.ida) || 0) + (p.volta ? milhasTrecho(p.volta) || 0 : 0);
        const t = taxasDe(p);
        if (milhas && t && !t.est && r.p > t.total) milheiro = ` · suas milhas valem <b>≈ ${esc(brl0((r.p - t.total) / milhas * 1000))}</b> o milheiro aqui`;
      }
      // Sem o ID de parceiro, o link não gera comissão: só aparece quando MARCADOR_AVIASALES estiver preenchido.
      const link = MARCADOR_AVIASALES && /^\/search\//.test(r.link || '') ? `https://www.aviasales.com${r.link}&marker=${MARCADOR_AVIASALES}` : '';
      el.innerHTML = `<span>Em dinheiro</span><b>a partir de ${esc(brl0(r.p))}</b>`
        + `<small>${tipo === 'iv' ? 'ida e volta' : 'só ida'} · ${quando} · econômica${milheiro}</small>`
        + `<small class="pd-nota">Preço visto na Aviasales nas últimas 48 h; pode ter mudado.${link ? ` <a href="${esc(link)}" target="_blank" rel="noopener sponsored">Ver passagens ↗</a> (abre em inglês, preços em dólar).` : ''} Prefira comprar no site da companhia aérea.</small>`;
    }));
  }
  async function buscarFotos() {
    carregarEpocas.then(pintarEpocas);
    pintarDinheiro();
    await carregarFixas;
    pintarFotos();
    const faltam = [...new Set([...document.querySelectorAll('#lista-passagens .pass-foto [data-cidade], #inicio-passagens .pass-foto [data-cidade], #inicio-destaque .pass-foto [data-cidade]')].map(el => el.dataset.cidade)
      .concat([...document.querySelectorAll('#hoje [data-foto], #guias-lista [data-foto]')].map(el => el.dataset.foto)))]
      .filter(c => c && !fotoFixa(c) && !(c in fotos) && !fotosPedidas.has(c));
    if (!faltam.length) return;
    faltam.forEach(c => fotosPedidas.add(c));
    const lugares = await lugaresDosAeroportos(faltam.map(c => c.split('|')));
    for (let i = 0; i < faltam.length; i += 4) {
      await Promise.all(faltam.slice(i, i + 4).map(async c => {
        const [nome, iata] = c.split('|');
        try { fotos[c] = await fotosDaCidade(nome, lugares[iata]); } catch (e) { fotosPedidas.delete(c); }
      }));
      pintarFotos();
    }
    try { localStorage.setItem(FOTOS_CHAVE, JSON.stringify({ em: Date.now(), fotos })); } catch (e) { /* sem espaço */ }
  }

  function mostrarPassagens() {
    const agora = Date.now(), f = filtroPassagem;
    const promo = f.tipo === 'promocao';
    const busca = norm(f.busca);
    const vivas = passagens.filter(p => agora < venceEm(p));
    const doTipo = vivas.filter(p => ehPromocao(p) === promo);
    const destino = norm(f.destino);
    // Ida e volta pela direção que a pessoa pesquisou (Felipe, 16/12/2026): quem busca Madrid → Galeão
    // vê como IDA os voos Madrid → Galeão (até a volta de um alerta Galeão → Madrid ida e volta, que vira
    // ida Madrid → Galeão com volta Galeão → Madrid) e como VOLTA os voos Galeão → Madrid só de ida.
    // Sem pesquisa, vale o sentido da seta: de fora para o Brasil é "Só ida".
    const temO = !!(busca || f.cidade), temD = !!destino;
    const casaO = (iata, nome) => (!busca || norm(`${nome} ${iata}`).includes(busca)) && (!f.cidade || iatasDaCidade(f.cidade).includes(iata));
    const casaD = (iata, nome) => !destino || norm(`${nome} ${iata}`).includes(destino);
    const troca = o => o && { ida: o.volta, volta: o.ida };
    const virar = p => ({ ...p, origem: p.destino, origem_iata: p.destino_iata, destino: p.origem, destino_iata: p.origem_iata,
      ida: p.volta, volta: p.ida, datas_ida: p.datas_volta || [], datas_volta: p.datas_ida || [],
      precos_ida: p.precos_volta, precos_volta: p.precos_ida, temporada: troca(p.temporada), so_volta: false });
    const orientar = p => {
      if (promo) return p;
      if (casaO(p.origem_iata, p.origem) && casaD(p.destino_iata, p.destino)) return p;
      if (!casaO(p.destino_iata, p.destino) || !casaD(p.origem_iata, p.origem)) return null;
      if (p.volta) return virar(p);
      return temO && temD ? { ...p, sentido_volta: true } : null;   // só a volta da viagem pesquisada
    };
    const lista = doTipo.map(orientar).filter(p => p && (promo
      ? (!busca || norm([p.titulo, p.parceiros, p.resumo].join(' ')).includes(busca))
      : (!f.cabine || (f.cabine === 'exe') === ehExecutiva(p.cabine)) &&
        (!f.escopo || (f.escopo === 'nac') === ehNacional(p)) &&
        (!f.programa || programaPassagem(p) === f.programa) &&
        (!f.mes || mesesDe(p).includes(f.mes))));
    if (!promo && f.ordem === 'milhas') lista.sort((a, b) => milhasDe(a) - milhasDe(b));
    if (!promo && temO && temD) lista.sort((a, b) => !!a.sentido_volta - !!b.sentido_volta);   // idas primeiro, voltas depois
    const mostrar = f.todas ? lista : lista.slice(0, POR_VEZ);
    $('#lista-passagens').innerHTML = mostrar.map(p => promo ? promocaoHtml(p, agora) : passagemHtml(p, agora)).join('');
    if (promo) $('#pass-credito').hidden = true;
    else { buscarFotos(); preencherFiltros(doTipo); }
    if (promo) $('#passagens-meses').hidden = true;
    ['#passagens-escopo', '#passagens-cabine', '#passagens-destino', '#passagens-programa', '#passagens-mes', '#passagens-ordem', '#passagens-cidade'].forEach(id => { $(id).hidden = promo; });
    const campo = $('#passagens-busca');
    campo.placeholder = promo ? 'Buscar programa ou loja, ex.: Livelo' : 'Saindo de… ex.: GRU';
    campo.setAttribute('aria-label', campo.placeholder.replace(/, ex\..*/, ''));
    const qtd = t => vivas.filter(p => ehPromocao(p) === (t === 'promocao')).length;
    $('#passagens-tipo').querySelectorAll('button').forEach(x => {
      x.setAttribute('aria-pressed', String(x.dataset.tipo === f.tipo));
      x.querySelector('small').textContent = qtd(x.dataset.tipo);
    });
    const nomeTipo = promo ? 'promoção' : 'passagem';
    const vazio = $('#passagens-vazio');
    vazio.hidden = !!lista.length;
    vazio.textContent = doTipo.length ? `Nenhuma ${nomeTipo} com esse filtro agora. Os alertas desta página são das últimas 72 horas; consulte o Mapa de rotas e o Histórico para registros anteriores ou crie uma Rota Vigiada.` : `Nenhuma ${nomeTipo} nas últimas 72 horas. As próximas aparecem aqui assim que forem publicadas.`;
    const btn = $('#mais-passagens');
    btn.hidden = lista.length <= POR_VEZ;
    btn.textContent = f.todas ? 'Mostrar menos' : `Ver todas as ${lista.length} ${promo ? 'promoções' : 'passagens'}`;
    if (!promo) window.oammlNavegacao?.salvar('passagens', { origem: f.busca, destino: f.destino, cidade: f.cidade, programa: f.programa, ordem: f.ordem, cabine: f.cabine, escopo: f.escopo, mes: f.mes });
  }
  // Opções dos filtros a partir das passagens no ar (cidades para sugerir e programas).
  function preencherFiltros(lista) {
    const cidades = new Map();
    lista.forEach(p => { cidades.set(p.origem_iata, p.origem); cidades.set(p.destino_iata, p.destino); });
    const htmlCidades = [...cidades].sort((a, b) => a[1].localeCompare(b[1], 'pt'))
      .map(([iata, nome]) => `<option value="${esc(iata)}">${esc(nome)}</option>`).join('');
    const multi = CIDADES.filter(([, i]) => i.length > 1).map(([n, i]) => `<option value="${esc(n)} (todos os aeroportos)">${i.join(', ')}</option>`).join('');
    const dl = $('#passagens-cidades');
    if (dl.innerHTML !== multi + htmlCidades) dl.innerHTML = multi + htmlCidades;
    const conta = nome => lista.filter(p => iatasDaCidade(nome).includes(p.origem_iata)).length;
    const htmlCidade = `<option value="">Saindo de todas as cidades</option>${CIDADES.map(([n, i]) => [n, i, conta(n)])
      .filter(([n, , k]) => k || n === filtroPassagem.cidade)
      .map(([n, i, k]) => `<option value="${esc(n)}"${n === filtroPassagem.cidade ? ' selected' : ''}>Saindo de ${esc(n)}${i.length > 1 ? ` (${i.join(', ')})` : ''} · ${k}</option>`).join('')}`;
    const selC = $('#passagens-cidade');
    if (selC.innerHTML !== htmlCidade) selC.innerHTML = htmlCidade;
    selC.classList.toggle('ativo', !!filtroPassagem.cidade);
    const programas = [...new Set([...lista.map(programaPassagem).filter(Boolean), 'Finnair Plus', 'SUMA (Air Europa)', filtroPassagem.programa].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'));
    const htmlProgramas = `<option value="">Todos os programas</option>${programas.map(x => `<option value="${esc(x)}"${x === filtroPassagem.programa ? ' selected' : ''}>${esc(x)}${lista.some(p => programaPassagem(p) === x) ? '' : ' · sem alerta agora'}</option>`).join('')}`;
    const sel = $('#passagens-programa');
    if (sel.innerHTML !== htmlProgramas) sel.innerHTML = htmlProgramas;
    // Meses com passagem agora (ida ou volta), com quantas; o ano só no nome, nunca dois "maio".
    const desde = mesAtual(), porMes = new Map();
    lista.forEach(p => mesesDe(p).filter(m => m >= desde).forEach(m => porMes.set(m, (porMes.get(m) || 0) + 1)));
    if (filtroPassagem.mes && !porMes.has(filtroPassagem.mes)) porMes.set(filtroPassagem.mes, 0);
    const htmlMeses = `<option value="">Qualquer mês</option>${[...porMes].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([m, k]) => `<option value="${m}"${m === filtroPassagem.mes ? ' selected' : ''}>${esc(nomeMesLongo(m))} · ${k}</option>`).join('')}`;
    const selM = $('#passagens-mes');
    if (selM.innerHTML !== htmlMeses) selM.innerHTML = htmlMeses;
    // Faixa rápida: os 6 próximos meses com passagem; tocar de novo no mês ativo limpa o filtro.
    const proximos = [...porMes].filter(([, k]) => k).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 6);
    const htmlFaixa = proximos.length < 2 ? '' : `<span>Viajar em</span>${proximos.map(([m, k]) =>
      `<button type="button" data-mes="${m}" aria-pressed="${m === filtroPassagem.mes}">${MES3[+m.slice(5, 7) - 1]}<small>/${m.slice(2, 4)}</small> <b>${k}</b></button>`).join('')}`;
    const faixa = $('#passagens-meses');
    if (faixa.innerHTML !== htmlFaixa) faixa.innerHTML = htmlFaixa;
    faixa.hidden = !htmlFaixa;
    selM.classList.toggle('ativo', !!filtroPassagem.mes);
  }
  // Página de Promoções: as promoções de pontos dos alertas, por programa e por tipo, com a cor do programa.
  const PROGRAMAS_PROMO = [
    ['Smiles', /SMILES|\bGOL\b|PAGOL/, '#ff7a1a'], ['LATAM Pass', /LATAM/, '#c8174b'], ['Azul', /AZUL/, '#1d5fd1'],
    ['Livelo', /LIVELO/, '#e0127c'], ['Esfera', /ESFERA/, '#d81e1e'], ['TAP', /\bTAP\b/, '#2bb04a'],
    ['ALL Accor', /ACCOR|ALL SIGNATURE|LIMITLESS/, '#2d2f8f'], ['Avios', /IBERIA|AVIOS|BRITISH|QATAR/, '#8a1538'],
    ['Flying Blue', /FLYING BLUE|AIR FRANCE|KLM/, '#0b5cad'], ['C6', /\bC6\b|ATOMOS/, '#4a4f5c'], ['Itaú', /ITAU/, '#ec7000'],
    ['Revolut', /REVOLUT/, '#6b7cff'], ['Premmia', /PREMMIA/, '#00a19a'], ['Inter', /\bINTER\b/, '#ff8a00'], ['Méliuz', /MELIUZ/, '#e5007e']
  ];
  const OUTROS_PROMO = ['Outros', null, '#5b6478'];
  const TIPOS_PROMO = [
    ['Transferência', /TRANSFER|TRANSFIRA|TROQUE PONTOS|TROCA DE PONTOS|RESGATE PONTOS/], ['Compra de pontos', /COMPRA DE (MILHAS|PONTOS)|COMPRE (MILHAS|PONTOS)/], ['Cashback', /CASHBACK/],
    ['Clubes', /CLUBE|ASSINATURA|ASSINE|ADESAO/], ['Compra bonificada', /POR REAL|PONTOS POR R|GANHE ATE|SOLICITAR CARTAO/],
    ['Passagens', /VOOS?\b|PASSAGE|POR TRECHO|CLASSE EXECUTIVA|A PARTIR DE [\d.]+ ?(MIL|MILHAS|PONTOS|AVIOS)/], ['Desconto', /DESCONTO|% OFF/]
  ];
  const programaPromo = p => { const t = norm(`${p.titulo} ${p.parceiros || ''}`); return PROGRAMAS_PROMO.find(([, re]) => re.test(t)) || OUTROS_PROMO; };
  // Pelo título; se o título não disser o tipo (ex.: "25% de bônus"), tenta o resumo ("Transfira pontos...").
  const tipoPromo = p => { const achar = t => (TIPOS_PROMO.find(([, re]) => re.test(norm(t))) || ['Outras'])[0]; const a = achar(p.titulo); return a === 'Outras' && p.resumo ? achar(p.resumo) : a; };
  const filtroPromo = { programa: '', tipo: '', busca: '', ordem: '' };
  // Shopping do dia: o que rende pontos, cashback ou desconto nas compras do dia a dia.
  const SHOPPING = ['Compra bonificada', 'Cashback', 'Desconto'];
  const ehShopping = p => SHOPPING.includes(tipoPromo(p));
  // Os títulos chegam em maiúsculas: primeira letra de cada palavra, siglas como estão.
  const SIGLAS = new Set(['TAP', 'GOL', 'KLM', 'IHG', 'BTG', 'C6', 'ALL', 'LATAM', 'XP', 'BB', 'PAN', 'AA', 'VIP', 'MG', 'UK', 'EUA']);
  const MINUSCULAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'com', 'para', 'por', 'em', 'na', 'no', 'nas', 'nos', 'a', 'o', 'as', 'os', 'ao', 'até', 'sobre', 'ou', 'mais']);
  const quaseTudoMaiusculo = t => (t.match(/\p{Lu}/gu) || []).length > 0.7 * ((t.match(/\p{L}/gu) || []).length || 1);
  const tituloPromo = t => (quaseTudoMaiusculo(t) ? t.split(/(\s+)/).map((w, i) => {
    if (/^\s+$/.test(w) || SIGLAS.has(w.replace(/[^\w]/g, '')) || w !== w.toUpperCase()) return w;
    const l = w.toLowerCase();
    return i && MINUSCULAS.has(l) ? l : l.replace(/(^[^\p{L}]*|-)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  }).join('') : t);
  function chipsPromo(el, itens, atual, chave) {
    el.innerHTML = [['', 'Todas', null, itens.filter(x => x[0] !== 'shopping').reduce((s, x) => s + x[3], 0)], ...itens].map(([v, nome, cor, n]) =>
      `<button type="button" data-${chave}="${esc(v)}" aria-pressed="${v === atual}"${cor ? ` style="--pc:${cor}"` : ''}>${cor ? '<i></i>' : ''}${esc(nome)}<small>${n}</small></button>`).join('');
  }
  // Banner de cada promoção: o número que importa em destaque (70% de bônus, 10.000 milhas, R$ 20 off),
  // tirado do título, ao lado de um "ticket" com o nome do programa.
  function ofertaPromo(t) {
    const n = norm(t), ate = m => (/ATE\s*$/.test(n.slice(0, m.index)) ? 'até' : '');
    let m = /(\d{1,3})\s*%/.exec(n);
    if (m) return { pre: ate(m), num: `${m[1]}%`, legenda: /BONUS|BONIFICA/.test(n) ? 'de bônus' : /DESCONTO|OFF/.test(n) ? 'de desconto' : 'de vantagem' };
    m = /R\$\s?([\d.,]+)/.exec(n);
    if (m) return { pre: ate(m), num: `R$ ${m[1]}`, legenda: /OFF|DESCONTO/.test(n) ? 'de desconto' : /PARTIR/.test(n) ? 'a partir de' : '' };
    m = /([\d.]+)\s*(MIL\b)?\s*(MILHAS|PONTOS|AVIOS)/.exec(n);
    if (m) return { pre: /PARTIR DE\s*$/.test(n.slice(0, m.index)) ? 'a partir de' : ate(m), num: m[2] ? `${m[1]} mil` : m[1], legenda: { MILHAS: 'milhas', PONTOS: 'pontos', AVIOS: 'Avios' }[m[3]] + (/POR REAL/.test(n.slice(m.index)) ? ' por real' : '') };
    return null;
  }
  // Logo do programa no "ticket": os principais ficam em img/programas; parceiro novo usa o ícone
  // do site da promoção (atualiza sozinho conforme surgem ofertas); sem isso, o nome escrito.
  const LOGO_PROGRAMA = { 'Smiles': 'smiles', 'LATAM Pass': 'latam', 'Azul': 'azul', 'Livelo': 'livelo', 'Esfera': 'esfera', 'TAP': 'tap',
    'ALL Accor': 'accor', 'Avios': 'avios', 'Flying Blue': 'flyingblue', 'C6': 'c6', 'Itaú': 'itau', 'Revolut': 'revolut',
    'Premmia': 'premmia', 'Inter': 'inter', 'Méliuz': 'meliuz' };
  const ENCURTADORES = /bit\.ly|tinyurl|t\.co$|l\.ead\.me|linktr\.ee|onelink|app\.link|lnk\.|cutt\.ly|rebrand\.ly|wa\.me|t\.me/;
  function logoPromo(p, prog) {
    const nome = prog === 'Outros' ? (p.parceiros || 'Promoção').split(/,| e /)[0].trim() : prog;
    if (LOGO_PROGRAMA[prog]) return `<img src="img/programas/${LOGO_PROGRAMA[prog]}.webp" alt="${esc(nome)}" loading="lazy">`;
    const host = (() => { try { return new URL((p.links || []).find(httpOk)).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
    const icone = host && !ENCURTADORES.test(host) ? `<img class="pb-icone" src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128" alt="" loading="lazy" onerror="this.remove()">` : '';
    return `${icone}<b>${esc(nome)}</b>`;
  }
  function bannerPromo(p, prog, temData) {
    const o = ofertaPromo(p.titulo);
    const quem = (p.parceiros || '').split(/,\s*/).slice(0, 2).join(' e ');
    return `<div class="promo-banner" aria-hidden="true">
        <div class="pb-topo"><span class="promo-tipo">${esc(tipoPromo(p))}</span>${ultimoDia(p, Date.now()) ? '<span class="pb-ate pb-hoje">Termina hoje</span>' : temData ? `<span class="pb-ate">até ${esc(diaBR(Date.parse(p.ate)).slice(0, 5))}</span>` : ''}</div>
        <div class="pb-meio">
          <span class="pb-ticket">${logoPromo(p, prog)}</span>
          <span class="pb-oferta">
            ${quem ? `<small>${esc(quem.length > 34 ? `${quem.slice(0, 32).trim()}…` : quem)}</small>` : ''}
            ${o ? `${o.pre ? `<i>${esc(o.pre)}</i>` : ''}<strong>${esc(o.num)}</strong>${o.legenda ? `<em>${esc(o.legenda)}</em>` : ''}` : `<strong class="pb-texto">${esc(tipoPromo(p) === 'Outras' ? 'Promoção' : tipoPromo(p))}</strong>`}
          </span>
        </div>
      </div>`;
  }
  // Fontes que nunca aparecem no site (nem como link de "Ver promoção").
  // Quando o único link era de uma fonte proibida, o botão leva ao site oficial do programa.
  const SITE_PROGRAMA = { 'LATAM Pass': 'https://latampass.latam.com/pt_br/', 'Smiles': 'https://www.smiles.com.br/', 'Azul': 'https://www.voeazul.com.br/br/pt/programa-fidelidade',
    'Livelo': 'https://www.livelo.com.br/', 'Esfera': 'https://www.esfera.com.vc/', 'TAP': 'https://www.flytap.com/pt-br/miles-and-go', 'ALL Accor': 'https://all.accor.com/' };
  const FONTES_PROIBIDAS = /passageirodeprimeira|pontospravoar|melhoresdestinos|vaidemilhas|vmm\.|avdm|mundoultra/i;
  // O que importa de cada promoção em até 3 linhas curtas: o preço do milheiro, o valor em milhas
  // ou reais quando é passagem, e como ela se compara com as que já passaram.
  function fatosPromo(p, prog) {
    const texto = [p.titulo, p.resumo, ...(p.detalhes || [])].join(' · ');
    const fatos = [];
    // Milheiro: o menor que o anúncio informa (ex.: mensal R$ 25,70, anual à vista R$ 23,10 → a partir de R$ 23,10).
    const valorBR = v => Number(v.replace(/\./g, '').replace(',', '.'));
    const mils = [...texto.matchAll(/milheiro[^\d·]{0,30}R\$\s?(\d{1,3}(?:\.\d{3})*(?:,\d{2})?)/gi)].map(m => m[1]).filter(v => valorBR(v) > 0);
    const mil = mils.length ? [null, mils.reduce((a, b) => (valorBR(b) < valorBR(a) ? b : a))] : null;
    const tipo = tipoPromo(p);
    if (mil) fatos.push(`<li class="milheiro"><span>Milheiro</span><b>a partir de R$ ${esc(/,/.test(mil[1]) ? mil[1] : `${mil[1]},00`)}</b></li>`);
    else if (/Transfer|Compra de pontos/.test(tipo) || (tipo === 'Clubes' && /CLUB/.test(norm(`${p.titulo} ${p.resumo || ''}`)) && !/SAM.?S|CARTAO|CARTOES|ANUIDADE/.test(norm(p.titulo)))) {
      // Sem milheiro no anúncio: mostra a referência de preço bom do programa que recebe (precos.js), nunca uma conta estimada.
      const bom = (window.PRECO_MILHAS || []).find(x => x.nome === ({ Azul: 'Azul Fidelidade', TAP: 'TAP Miles&Go' }[prog] || prog));
      if (bom) fatos.push(`<li class="milheiro ref"><span>Preço bom</span><b>milheiro ${esc(prog)} ${esc(/ou menos/.test(bom.preco) ? `até ${bom.preco.replace(/\s*ou menos/, '')}` : bom.preco)}</b></li>`);
    }
    // Transferência: a faixa de bônus que o anúncio dá para cada tipo de cliente (ex.: 40% para todos, 80% no Clube).
    if (tipo.startsWith('Transfer')) {
      const pcts = (p.detalhes || []).filter(l => /b[oô]nus/i.test(l) && !/milhas? b[oô]nus|pontos? b[oô]nus|pontos extras/i.test(l))
        .flatMap(l => [...l.matchAll(/(\d{1,3})\s*%/g)].map(m => +m[1])).filter(n => n > 0 && n <= 300);
      if (pcts.length) {
        const min = Math.min(...pcts), max = Math.max(...pcts);
        if (min < max) fatos.splice(mil ? 1 : 0, 0, `<li><span>Bônus</span><b>de ${min}% a ${max}% <small>conforme ${/clube/i.test((p.detalhes || []).join(' ')) ? 'o clube' : 'a categoria'}</small></b></li>`);
      }
    }
    if (tipo === 'Passagens') {
      const milhas = /(?:a partir de|por)\s+([\d.]+)\s*(mil)?\s*milhas/i.exec(texto);
      const o = ofertaPromo(p.titulo) || {};
      // Só quando o banner mostra o preço em reais: aí o valor em milhas é a outra forma de emitir a mesma passagem.
      if (milhas && /R\$/.test(p.titulo) && !String(o.num || '').includes(milhas[1])) fatos.push(`<li><span>Em milhas</span><b>a partir de ${esc(milhas[2] ? `${milhas[1]} mil` : milhas[1])}</b></li>`);
      const per = /per[íi]odos? de viagem:?\s*([^·]+)/i.exec(texto) || /viagens? (entre [^.·]+)/i.exec(texto);
      // Período só quando faz sentido (a fonte às vezes troca o ano: fim antes do começo).
      const datasPer = per ? [...per[1].matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)].map(m => Date.parse(`${m[3]}-${m[2]}-${m[1]}`)) : [];
      if (per && !(datasPer.length === 2 && datasPer[1] < datasPer[0])) fatos.push(`<li><span>Para voar</span><b>${esc(per[1].trim().replace(/\.$/, ''))}</b></li>`);
    }
    // Histórico só onde a porcentagem é comparável (bônus de transferência e desconto na compra de pontos).
    const h = /Transfer|Compra/.test(tipo) ? linhaHistPromo(p, prog) : '';
    if (h) fatos.push(h.replace(/^<p class="promo-hist-linha( boa)?">(.*)<\/p>$/, (m, boa, t) => `<li class="hist${boa ? ' boa' : ''}"><span>Histórico</span><b>${t}</b></li>`));
    return fatos.slice(0, 3);
  }
  // Milheiro de cada plano, quando o anúncio traz (ex.: "Milheiro mensal: R$ 25,70", "Milheiro anual à vista: R$ 23,10").
  function planosPromo(p) {
    const linhas = [p.resumo, ...(p.detalhes || [])].join(' · ');
    const planos = [...linhas.matchAll(/milheiro\s+([a-zà-ú][a-zà-ú ]{1,28}?)\s*:\s*R\$\s?(\d{1,3}(?:\.\d{3})*,\d{2})/gi)]
      .map(m => [m[1].trim().replace(/^./, c => c.toUpperCase()), m[2]]);
    if (planos.length < 2) return '';
    return `<div class="promo-planos"><p>Milheiro por plano</p><dl>${planos.map(([n, v]) => `<div><dt>${esc(n)}</dt><dd>R$ ${esc(v)}</dd></div>`).join('')}</dl></div>`;
  }
  // Transferência sem milheiro no anúncio: atalho para a calculadora "Comprar pontos e transferir", já com destino e bônus.
  function calcPromo(p) {
    if (!/Transfer/.test(tipoPromo(p))) return '';
    const destino = (DESTINO_CAMPANHA.find(([re]) => re.test(norm(p.titulo))) || [])[1], bonus = pctPromo(p.titulo);
    if (!destino || !bonus) return '';
    return `<a class="promo-calc" href="#calculadoras" data-calc-destino="${esc(destino)}" data-calc-bonus="${bonus}">Calcular meu milheiro com ${bonus}% de bônus →</a>`;
  }
  document.addEventListener('click', e => {
    const a = e.target.closest('a.promo-calc');
    if (!a) return;
    const pre = { destino: a.dataset.calcDestino, bonus: +a.dataset.calcBonus };
    // Espera a página de calculadoras montar os destinos e preenche a primeira calculadora.
    let tentativas = 0;
    const preencher = () => {
      const sel = $('#cc-destino'), opcao = sel && [...sel.options].find(o => chaveRef(o.value) === pre.destino);
      if (!opcao) { if (++tentativas < 40) setTimeout(preencher, 150); return; }
      $('#calc-aba-0')?.click();
      sel.value = opcao.value; ajustarProporcao();
      $('#cc-bonus').value = pre.bonus;
      calcCompra();
      $('#calc-0')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    setTimeout(preencher, 100);
  });
  function mostrarPromocoes() {
    const agora = Date.now(), f = filtroPromo;
    const vivas = passagens.filter(p => ehPromocao(p) && agora < venceEm(p));
    const contar = (lista, chaveDe) => { const m = new Map(); lista.forEach(p => { const k = chaveDe(p); m.set(k, (m.get(k) || 0) + 1); }); return m; };
    const porProg = contar(vivas, p => programaPromo(p)[0]);
    chipsPromo($('#promo-programas'), [...PROGRAMAS_PROMO, OUTROS_PROMO].filter(([n]) => porProg.has(n)).map(([n, , cor]) => [n, n, cor, porProg.get(n)])
      .sort((a, b) => b[3] - a[3]), f.programa, 'prog');
    const doProg = vivas.filter(p => !f.programa || programaPromo(p)[0] === f.programa);
    const porTipo = contar(doProg, tipoPromo);
    const nShopping = doProg.filter(ehShopping).length;
    chipsPromo($('#promo-tipos'), [...(nShopping ? [['shopping', '🛒 Shopping do dia', null, nShopping]] : []),
      ...[...TIPOS_PROMO.map(([n]) => n), 'Outras'].filter(n => porTipo.has(n)).map(n => [n, n, null, porTipo.get(n)])], f.tipo, 'tipo');
    const busca = norm(f.busca);
    const passa = p => (!f.programa || programaPromo(p)[0] === f.programa) && (!f.tipo || (f.tipo === 'shopping' ? ehShopping(p) : tipoPromo(p) === f.tipo)) &&
      (!busca || norm([p.titulo, p.parceiros, p.resumo].join(' ')).includes(busca));
    const lista = doProg.filter(passa);
    if (f.ordem === 'vence') lista.sort((a, b) => venceEm(a) - venceEm(b));
    $('#promo-lista').innerHTML = lista.map(p => {
      const [prog, , cor] = programaPromo(p);
      let links = (p.links || []).filter(u => httpOk(u) && !FONTES_PROIBIDAS.test(u));
      if (!links.length && SITE_PROGRAMA[prog]) links = [SITE_PROGRAMA[prog]];
      const site = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return 'site'; } };
      const temData = !isNaN(Date.parse(p.ate));
      const fatos = fatosPromo(p, prog);
      const como = [p.resumo, ...(p.detalhes || [])].filter(Boolean);
      return `<li class="promo-card" style="--pc:${cor}">
        ${bannerPromo(p, prog, temData)}
        <div class="promo-corpo">
          <h3>${esc(tituloPromo(p.titulo))}</h3>
          ${fatos.length ? `<ul class="promo-fatos">${fatos.join('')}</ul>` : ''}
          ${fatos.some(f => f.includes('class="milheiro"')) ? '' : calcPromo(p)}
          ${como.length ? `<details class="promo-detalhes"><summary>Como funciona</summary>${planosPromo(p)}<ul>${como.map(d => `<li>${esc(d)}</li>`).join('')}</ul></details>` : ''}
          <div class="promo-pe">${links.length ? links.map((u, i) => `<a class="cta ${i ? 'cta-b' : 'cta-a'} pass-link" href="${esc(u)}" target="_blank" rel="noopener">${links.length > 1 ? `Abrir ${esc(site(u))}` : 'Ver promoção'} ↗</a>`).join('') : ''}<small>alerta ${esc(haQuanto(agora - new Date(p.data)))}</small></div>
        </div>
      </li>`;
    }).join('');
    $('#promo-vazio').hidden = !!lista.length;
    desenharHistPromo(passa, new Set(vivas.map(p => p.id)));
    $('#promo-nota').textContent = `${vivas.length} promoções no ar agora: bônus de transferência, compra de pontos com desconto, clubes e passagens, conferidos nos grupos de alertas. Cada uma fica aqui até o fim da validade.`;
  }
  /* ---------- Histórico de promoções (dados/promos-historico.json, até 3 anos) ---------- */
  // Cada aviso vira uma "campanha": o mesmo programa, tipo e oferta em até 5 dias é a mesma promoção.
  let histPromo = null, histPromoPedido = false, histPromoMais = false;
  const pctPromo = t => { const m = [...norm(t).matchAll(/(\d{1,3})\s*%/g)].map(x => +x[1]).filter(n => n <= 500); return m.length ? Math.max(...m) : 0; };
  async function carregarHistPromo() {
    if (histPromoPedido) return;
    histPromoPedido = true;
    try {
      const d = await (await fetch('dados/promos-historico.json', { cache: 'no-cache' })).json();
      const brutas = Object.entries(d).map(([id, p]) => ({ id, ...p, t: Date.parse(p.data) })).filter(p => p.t && p.titulo).sort((a, b) => a.t - b.t);
      const camp = [];
      for (const p of brutas) {
        const prog = programaPromo(p)[0], tipo = tipoPromo(p), o = ofertaPromo(p.titulo), oferta = o ? o.num : '';
        const igual = camp.find(c => c.prog === prog && c.tipo === tipo && c.oferta === oferta && p.t - c.fim <= 5 * 864e5);
        if (igual) { igual.fim = p.t; igual.ids.push(p.id); if (p.milheiro) igual.milheiro = p.milheiro; if (p.ate) igual.ate = p.ate; continue; }
        camp.push({ ...p, prog, tipo, oferta, o, pct: pctPromo(p.titulo), ini: p.t, fim: p.t, ids: [p.id] });
      }
      histPromo = camp;
    } catch (e) { histPromo = []; }
    mostrarPromocoes();
  }
  // Na promoção do dia: como ela se compara com as do mesmo programa e tipo que já passaram.
  function linhaHistPromo(p, prog) {
    if (!histPromo) return '';
    const pct = pctPromo(p.titulo), tipo = tipoPromo(p), t = Date.parse(p.data);
    if (!pct || tipo === 'Outras') return '';
    // Só compara com a mesma origem (Caixa → Azul com Caixa → Azul; nunca Porto Bank com Livelo).
    const origemDe = x => norm(`${x.titulo} ${x.parceiros || ''}`).match(/LIVELO|ESFERA|CAIXA|BANRISUL|PORTO|PREMMIA|ITAU|BRADESCO|SANTANDER|INTER|C6|NUBANK|BTG|XP|SICOOB|SICREDI|BB\b|BANCO DO BRASIL|ATOMOS|IUPP|KM DE VANTAGENS|DOTZ/g)?.filter(o => o !== norm(prog)).sort().join('+') || '';
    const minhaOrigem = origemDe(p);
    const antes = histPromo.filter(c => c.prog === prog && c.tipo === tipo && c.pct && !c.ids.includes(p.id) && c.fim < t - 5 * 864e5 && (!/Transfer/.test(tipo) || (minhaOrigem && origemDe(c) === minhaOrigem)));
    if (!antes.length) return '';
    const melhor = antes.reduce((a, b) => (b.pct > a.pct ? b : a));
    const desde = diaBR(antes[0].ini);
    if (pct === melhor.pct) return `<p class="promo-hist-linha boa">Igual à melhor já registrada aqui: ${melhor.pct}% em ${esc(diaBR(melhor.ini))}.</p>`;
    if (pct > melhor.pct) return `<p class="promo-hist-linha boa">A melhor já registrada aqui (desde ${esc(desde)}). Antes, o máximo tinha sido ${melhor.pct}% em ${esc(diaBR(melhor.ini).slice(0, 5))}.</p>`;
    return `<p class="promo-hist-linha">Já teve melhor: ${melhor.pct}% em ${esc(diaBR(melhor.ini))}.</p>`;
  }
  // Histórico com filtro próprio: a logo de cada programa e os tipos daquele programa; cards no estilo das promoções.
  const histFiltro = { prog: '', tipo: '' };
  const logoMini = prog => (LOGO_PROGRAMA[prog] ? `<img src="img/programas/${LOGO_PROGRAMA[prog]}.webp" alt="" loading="lazy">` : `<b>${esc(prog === 'Outros' ? 'Outros' : prog)}</b>`);
  function desenharHistPromo(passa, noAr) {
    const el = $('#promo-hist');
    if (!el) return;
    if (!histPromo) { el.hidden = true; carregarHistPromo(); return; }
    el.hidden = !histPromo.length;
    if (!histPromo.length) return;
    // Programas: por quantidade de promoções no histórico, cada um com a logo.
    const porProg = new Map();
    histPromo.forEach(c => porProg.set(c.prog, (porProg.get(c.prog) || 0) + 1));
    const progs = [...porProg].sort((a, b) => (a[0] === 'Outros') - (b[0] === 'Outros') || b[1] - a[1]);
    if (histFiltro.prog && !porProg.has(histFiltro.prog)) histFiltro.prog = '';
    $('#promo-hist-progs').innerHTML = `<button type="button" data-hprog="" aria-pressed="${!histFiltro.prog}"><span class="ph-logo ph-todos">Todos</span><small>${histPromo.length}</small></button>` +
      progs.map(([n, k]) => { const [, , cor] = PROGRAMAS_PROMO.find(([x]) => x === n) || OUTROS_PROMO;
        return `<button type="button" data-hprog="${esc(n)}" aria-pressed="${histFiltro.prog === n}" style="--pc:${cor}" title="${esc(n)}"><span class="ph-logo">${logoMini(n)}</span><small>${k}</small></button>`; }).join('');
    const doProg = histPromo.filter(c => !histFiltro.prog || c.prog === histFiltro.prog);
    const porTipo = new Map();
    doProg.forEach(c => porTipo.set(c.tipo, (porTipo.get(c.tipo) || 0) + 1));
    if (histFiltro.tipo && !porTipo.has(histFiltro.tipo)) histFiltro.tipo = '';
    $('#promo-hist-tipos').innerHTML = [['', 'Todos os tipos', doProg.length], ...[...porTipo].sort((a, b) => b[1] - a[1]).map(([n, k]) => [n, n, k])]
      .map(([v, n, k]) => `<button type="button" data-htipo="${esc(v)}" aria-pressed="${histFiltro.tipo === v}">${esc(n)}<small>${k}</small></button>`).join('');
    const lista = doProg.filter(c => !histFiltro.tipo || c.tipo === histFiltro.tipo).sort((a, b) => b.ini - a.ini);
    const reais = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const comPct = lista.filter(c => c.pct), melhor = comPct.length ? comPct.reduce((a, b) => (b.pct > a.pct ? b : a)) : null;
    const comMil = lista.filter(c => c.milheiro), barato = comMil.length ? comMil.reduce((a, b) => (b.milheiro < a.milheiro ? b : a)) : null;
    const curto = t => diaBR(t).replace(/\/(\d{2})(\d{2})$/, '/$2');
    $('#promo-hist-resumo').innerHTML = !lista.length ? '' : [
      [`${lista.length}`, lista.length === 1 ? 'promoção registrada' : 'promoções registradas'],
      melhor ? [`${melhor.pct}%`, `a melhor, em ${curto(melhor.ini)}`] : null,
      barato ? [reais(barato.milheiro), `milheiro mais barato, em ${curto(barato.ini)}`] : null,
      [curto(lista[0].ini), 'a mais recente']].filter(Boolean).map(([v, r]) => `<div><b>${esc(v)}</b><small>${esc(r)}</small></div>`).join('');
    const mostrar = histPromoMais ? lista.slice(0, 200) : lista.slice(0, 9);
    $('#promo-hist-lista').innerHTML = mostrar.map(c => {
      const [, , cor] = PROGRAMAS_PROMO.find(([n]) => n === c.prog) || OUTROS_PROMO;
      const ate = c.ate && !isNaN(Date.parse(c.ate)) ? Date.parse(c.ate) : c.fim - c.ini > 864e5 ? c.fim : 0;
      const vivo = c.ids.some(id => noAr.has(id));
      return `<li class="ph-card" style="--pc:${cor}">
        <div class="ph-topo"><span class="promo-tipo">${esc(c.tipo === 'Outras' ? 'Promoção' : c.tipo)}</span><time datetime="${new Date(c.ini).toISOString().slice(0, 10)}">${esc(curto(c.ini))}</time></div>
        <div class="ph-meio"><span class="ph-logo">${logoMini(c.prog)}</span>
          ${c.o ? `<span class="ph-num">${c.o.pre ? `<i>${esc(c.o.pre)}</i>` : ''}<strong>${esc(c.o.num)}</strong>${c.o.legenda ? `<em>${esc(c.o.legenda)}</em>` : ''}</span>` : ''}</div>
        <p class="ph-tit">${esc(tituloPromo(c.titulo))}</p>
        <p class="ph-pe">${vivo ? '<b class="ph-vivo">No ar</b>' : ate ? `Valeu até ${esc(curto(ate))}` : 'Encerrada'}${c.milheiro ? ` · milheiro ${reais(c.milheiro)}` : ''}</p>
      </li>`;
    }).join('') || '<li class="ph-vazio">Nenhuma promoção assim no histórico ainda.</li>';
    $('#promo-hist-mais').hidden = lista.length <= 9;
    $('#promo-hist-mais').textContent = histPromoMais ? 'Mostrar menos' : `Ver todas (${lista.length})`;
  }
  $('#promo-hist').addEventListener('click', e => {
    const p = e.target.closest('[data-hprog]'), tp = e.target.closest('[data-htipo]');
    if (!p && !tp) return;
    if (p) Object.assign(histFiltro, { prog: p.dataset.hprog, tipo: '' });
    else histFiltro.tipo = tp.dataset.htipo;
    histPromoMais = false;
    mostrarPromocoes();
  });
  $('#promo-hist-mais').addEventListener('click', () => { histPromoMais = !histPromoMais; mostrarPromocoes(); });
  $('#promo-programas').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; Object.assign(filtroPromo, { programa: b.dataset.prog, tipo: '' }); mostrarPromocoes(); });
  $('#promo-tipos').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; filtroPromo.tipo = b.dataset.tipo; mostrarPromocoes(); });
  $('#promo-busca').addEventListener('input', e => { filtroPromo.busca = e.target.value; mostrarPromocoes(); });
  $('#promo-ordem').addEventListener('change', e => { filtroPromo.ordem = e.target.value; mostrarPromocoes(); });

  // Quanto valem as milhas do trecho em reais, pelo teto de milheiro do Termômetro.
  // É uma estimativa (o que se pagaria comprando as milhas no preço bom), não o preço da passagem.
  const TETO_PROG = { LATAM: 'LATAM Pass', Smiles: 'Smiles', Azul: 'Azul Fidelidade', Avios: 'Iberia (Avios)', TAP: 'TAP Miles&Go', AA: 'AAdvantage' };
  function tetoDe(nome) {
    if (!termometro || !termometro.milheiro) return null;
    const n = norm(nome || '');
    const chave = /AEROPLAN/.test(n) ? 'Aeroplan' : TETO_PROG[programaTermo(nome)] || (/LIVELO/.test(n) ? 'Livelo' : /ESFERA/.test(n) ? 'Esfera' : '');
    const m = chave && termometro.milheiro.find(x => x.programa === chave && x.moeda === 'BRL');
    return m ? m.teto : (window.MILHEIROS || {})[programaTermo(nome)] || null;
  }
  const milhasTrecho = t => numeroMilhas(t) || numeroMilhas(`${t} milhas`);
  function custoReais(p) {
    // Ida e volta soma os dois trechos (Felipe, 14/12/2026): o valor bate com as taxas, que também são da viagem toda.
    const ida = milhasTrecho(p.ida), volta = p.volta ? milhasTrecho(p.volta) : 0;
    const milhas = ida && (volta || !p.volta) ? ida + volta : ida, teto = tetoDe(p.programa);
    return milhas && teto ? Math.round(milhas / 1000 * teto) : null;
  }
  const brl0 = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  // Taxa em reais quando o alerta traz ("... + R$ 151,07 de taxas").
  // Aceita "R$ 151,07", "R$ 1.151,07" e também sem centavos ("R$ 310", "R$432").
  const taxaReais = t => { const m = String(t || '').match(/R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{2})?|\d+(?:,\d{2})?)(?![\d.,]*\d)/); return m ? +m[1].replace(/\./g, '').replace(',', '.') : 0; };
  // Taxa em dólar ou euro ("US$ 479,10" ou "US$ 114.20"): convertida pela PTAX do Banco Central (dados/cotacao.json).
  let cotacao = null;
  const carregarCotacao = fetch('dados/cotacao.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(d => { cotacao = d; }).catch(() => {});
  function taxaMoeda(t) {
    const m = String(t || '').match(/(US\$|USD|€|EUR)\s*(\d[\d.,]*)/);
    if (!m) return null;
    let n = m[2].replace(/[.,]$/, '');
    n = /[.,]\d{2}$/.test(n) ? n.slice(0, -3).replace(/[.,]/g, '') + '.' + n.slice(-2) : n.replace(/[.,]/g, '');
    const moeda = /US|USD/.test(m[1]) ? 'USD' : 'EUR', c = cotacao && cotacao[moeda];
    return c && +n ? { v: +n * c.venda, orig: m[0], data: c.data } : null;
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('.pass-comparar');
    if (b && window.oammlCompararDinheiro) window.oammlCompararDinheiro(b.dataset.prog, +b.dataset.milhas || 0, +b.dataset.taxa || 0);
  });
  // Taxa de um trecho: a do alerta (R$) ou a típica do histórico (dados/normais.json, chaves taxa|...),
  // da mais parecida para a mais geral: mesma rota, mesma origem, origem no Brasil ou fora; sempre por programa e cabine.
  function taxaTrecho(de, para, texto, p) {
    const real = taxaReais(texto);
    if (real) return { v: real, est: false };
    const fora = taxaMoeda(texto);
    if (fora) return { v: fora.v, est: false, conv: fora };
    if (!historicoPub || !de || !para) return null;
    const cab = ehExecutiva(p.cabine) ? 'exe' : 'eco', prog = programaTermo(p.programa);
    if (!prog) return null;
    const br = new Set(String(historicoPub.taxaBR || '').split(','));
    const tipo = br.has(de) && br.has(para) ? 'nac' : 'int';
    const v = historicoPub[`taxa|${de}-${para}|${cab}|${prog}`] || historicoPub[`taxa|${de}|${cab}|${prog}|${tipo}`]
      || historicoPub[`taxa|${br.has(de) ? 'BR' : 'EX'}|${cab}|${prog}|${tipo}`];
    return v ? { v, est: true } : null;
  }
  function taxasDe(p) {
    const ida = taxaTrecho(p.origem_iata, p.destino_iata, p.ida, p);
    const volta = p.volta ? taxaTrecho(p.destino_iata, p.origem_iata, p.volta, p) : null;
    if (!ida || (p.volta && !volta)) return null;
    return { total: Math.round(ida.v + (volta ? volta.v : 0)), est: ida.est || (volta && volta.est), idaVolta: !!volta, conv: ida.conv || (volta && volta.conv) };
  }
  function taxaHtml(p) {
    const t = taxasDe(p);
    const dolar = !t && String(`${p.ida} ${p.volta || ''}`).match(/(US\$|USD|€|EUR)\s*[\d.,]+/);
    if (!t) return dolar ? `<span class="pass-taxa">Taxas: <b>${esc(dolar[0])}</b> <small>no alerta</small></span>` : '';
    const dataBR = d => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '';
    const origem = t.est ? 'estimativa pelo histórico' : t.conv ? `${t.conv.orig} no alerta, convertido pela cotação do Banco Central de ${dataBR(t.conv.data)} (IOF do cartão à parte)` : 'no alerta';
    return `<span class="pass-taxa"${t.est ? ' title="Estimativa pela mediana das taxas de alertas parecidos (mesmo programa e cabine, saindo do mesmo lugar). O valor real aparece na hora de emitir."' : ''}>Taxas: <b>${t.est || t.conv ? '≈ ' : ''}${esc(brl0(t.total))}</b> <small>${t.idaVolta ? 'ida e volta' : 'só ida'} · ${esc(origem)}</small></span>`;
  }
  // As taxas típicas vêm com as medianas: enquanto não chegam, o cartão guarda o lugar e preenche depois.
  let esperaTaxas = null;
  function preencherTaxas() {
    document.querySelectorAll('.pass-taxa-vaga').forEach(el => {
      const p = passagens.find(x => x.id === el.dataset.id);
      el.outerHTML = p ? taxaHtml(p) : '';
    });
  }
  // Sempre diz o tipo do trecho (Felipe, 14/12/2026). "Só volta" só quando a pessoa pesquisou o sentido contrário
  // (sentido_volta); sem pesquisa vale a seta do cartão (16/12/2026). O so_volta dos dados segue para preço e época.
  function tipoViagem(p) {
    if (p.dinheiro) return /ida e volta/i.test(p.ida) ? 'Ida e volta' : 'Só ida';
    return p.sentido_volta ? 'Só volta' : p.volta ? 'Ida e volta' : 'Só ida';
  }

  // Tabela fixa por época (Qatar/Doha, British/Londres): diz se as datas são de alta ou baixa temporada.
  function epocaTxt(t) {
    if (!t) return '';
    return ` <small class="pass-temporada${t === 'baixa' ? ' baixa' : ''}">${esc(t[0].toUpperCase() + t.slice(1))} temporada</small>`;
  }

  function custoHtml(p) {
    try {
      const v = custoReais(p), teto = tetoDe(p.programa);
      let taxa = taxaHtml(p);
      // Taxa em dólar/euro espera a cotação chegar (vem junto com as medianas) para mostrar já em reais.
      if ((!taxa || (!cotacao && /US\$|USD|€|EUR/.test(`${p.ida} ${p.volta || ''}`))) && !historicoPub && p.id) {
        taxa = `<span class="pass-taxa-vaga" data-id="${esc(p.id)}"></span>`;
        esperaTaxas = esperaTaxas || carregarHistoricoPub().then(() => setTimeout(preencherTaxas));
      }
      if (!v) return taxa ? `<p class="pass-custo">${taxa}</p>` : '';
      return `<p class="pass-custo" data-teto="${teto}" title="Quanto custariam essas milhas se você comprasse cada 1.000 por R$ ${teto} (um bom preço). As taxas são à parte."><span>Valor das milhas</span><b>≈ ${esc(brl0(v))}</b><small><i class="pass-custo-tipo">${p.volta && milhasTrecho(p.volta) ? 'ida e volta · ' : ''}</i>comprando cada 1.000 milhas por R$ ${esc(String(teto))}${taxa ? '' : ' · taxas à parte'}</small>${taxa}</p>`;
    } catch (e) { return ''; }
  }

  // Preço normal da rota: a mediana das milhas dos alertas dos últimos meses (dados/historico.json),
  // por destino, cabine e programa. Só com pelo menos 4 alertas parecidos.
  let historicoPub = null;
  async function carregarHistoricoPub() {
    if (historicoPub) return historicoPub;
    await carregarCotacao;
    try {
      // O robô já publica as medianas prontas (dados/normais.json); a lista inteira fica só com ele.
      const r = await fetch('dados/normais.json', { cache: 'no-cache' });
      if (r.ok) { historicoPub = await r.json(); return historicoPub; }
    } catch (e) { /* tenta o arquivo antigo abaixo */ }
    try {
      const d = await (await fetch('dados/historico.json', { cache: 'no-cache' })).json();
      const grupos = {};
      Object.values(d || {}).forEach(h => {
        const m = milhasTrecho(h.ida); if (!m || !h.destino_iata) return;
        const k = `${h.destino_iata}|${ehExecutiva(h.cabine) ? 'exe' : 'eco'}|${programaTermo(h.programa)}`;
        (grupos[k] = grupos[k] || []).push(m);
      });
      historicoPub = {};
      Object.entries(grupos).forEach(([k, v]) => { if (v.length >= 4) { v.sort((a, b) => a - b); historicoPub[k] = v[Math.floor(v.length / 2)]; } });
    } catch (e) { historicoPub = {}; }
    return historicoPub;
  }
  function abaixoDoNormal(p) {
    if (!historicoPub) return null;
    const normal = historicoPub[`${p.destino_iata}|${ehExecutiva(p.cabine) ? 'exe' : 'eco'}|${programaTermo(p.programa)}`];
    const m = milhasTrecho(p.ida);
    if (!normal || !m || m >= normal) return null;
    const pct = Math.round(100 * (1 - m / normal));
    return pct >= 10 ? { pct, normal } : null;
  }
  const chipAbaixo = a => (a ? `<span class="pass-abaixo" title="O normal desta rota nos alertas é ${esc(inteiro.format(a.normal))} milhas">▼ ${a.pct}% do normal</span>` : '');

  // Dólar e euro do dia (cotação comercial).
  let cambio = null, cambioTentou = false;
  async function buscarCambio() {
    cambioTentou = true;
    try {
      const d = await (await fetch('https://economia.awesomeapi.com.br/json/last/USD-BRL,EUR-BRL', { cache: 'no-store' })).json();
      cambio = { usd: +d.USDBRL.bid, usdVar: +d.USDBRL.pctChange, eur: +d.EURBRL.bid, eurVar: +d.EURBRL.pctChange };
    } catch (e) { cambio = null; }
    return cambio;
  }

  // Painel de partidas: os números do dia em letreiro de aeroporto.
  const letreiro = txt => [...String(txt)].map(c => (/\d/.test(c) ? `<i>${esc(c)}</i>` : `<em>${esc(c)}</em>`)).join('');
  // Início: números dos últimos 30 dias (dados/numeros.json) e as passagens novas das últimas 24 horas, numa faixa só.
  var destaqueInicioId = null; // passagem do topo do Início
  let numeros30 = null, numerosTentou = false;
  function faixaInicio(agora) {
    const el = $('#inicio-numeros'); if (!el) return;
    if (!numerosTentou) {
      numerosTentou = true;
      fetch('dados/numeros.json', { cache: 'no-cache' }).then(r => r.json()).then(n => { numeros30 = n; faixaInicio(Date.now()); }).catch(() => {});
    }
    const n = numeros30 || {};
    const novas = passagens.filter(p => !ehPromocao(p) && agora - Date.parse(p.data) < 24 * 3600e3).length;
    const itens = [[n.passagens, `passagens nos últimos ${n.dias || 30} dias`], [n.destinos, 'destinos diferentes'], [n.executiva, 'em executiva ou primeira'], [novas, 'novas nas <em>últimas 24 horas</em>']]
      .filter(([v]) => Number(v) > 0);
    if (!itens.length) return;
    el.innerHTML = itens.map(([v, t]) => `<div><b>${inteiro.format(v)}</b><span>${t}</span></div>`).join('');
    el.hidden = false;
  }
  function painelPartidas(alvo, agora) {
    const el = $(alvo); if (!el) return;
    const dia = 24 * 3600e3;
    const novasP = passagens.filter(p => !ehPromocao(p) && agora - Date.parse(p.data) < dia).length;
    const novasPr = passagens.filter(p => ehPromocao(p) && agora - Date.parse(p.data) < dia).length;
    const destinos = new Set(passagens.filter(p => !ehPromocao(p) && agora < venceEm(p)).map(p => p.destino_iata)).size;
    const linhas = [['Passagens', 'novas', String(novasP)], ['Promoções', 'novas', String(novasPr)], ['Destinos', 'com alerta', String(destinos)]];
    const moeda = (rot, v, varr) => linhas.push([rot, `${varr >= 0 ? '▲' : '▼'} ${decimal.format(Math.abs(varr || 0))}%`, `R$ ${v.toFixed(2).replace('.', ',')}`]);
    if (cambio && cambio.usd > 0) moeda('Dólar', cambio.usd, cambio.usdVar);
    if (cambio && cambio.eur > 0) moeda('Euro', cambio.eur, cambio.eurVar);
    el.innerHTML = `<div class="partidas-topo"><span class="ao-vivo"></span>Agora, nas últimas 24 horas<small>atualizado às ${new Date(agora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small>${el.tagName === 'A' ? '<em>ver o dia →</em>' : ''}</div>
      <div class="partidas-linhas">${linhas.map(([rot, sub, v]) => `<div class="partida"><span class="p-rot">${esc(rot)}<small>${esc(sub)}</small></span><span class="p-flap">${letreiro(v)}</span></div>`).join('')}</div>`;
    el.hidden = false;
  }

  // Pódio da semana: promoções dos últimos 7 dias com o melhor custo, comparado ao preço bom do programa.
  function forcaPromo(p) {
    const txt = `${p.titulo} ${p.resumo || ''} ${(p.detalhes || []).join(' ')}`;
    const mil = txt.match(/milheiro[^.]{0,40}?R\$\s?(\d{1,3},\d{2})|R\$\s?(\d{1,3},\d{2})\s*(?:o|por|cada)?\s*milheiro/i);
    const teto = tetoDe(programaPromo(p)[0]) || tetoDe(p.titulo);
    let valor = mil ? +(mil[1] || mil[2]).replace(',', '.') : null;
    if (valor && teto && valor < teto * 0.4) valor = null; // valor baixo demais: não é milheiro de verdade (brinde, clube)
    if (valor && teto) return { nota: teto / valor, rotulo: `R$ ${valor.toFixed(2).replace('.', ',')}`, sub: `o milheiro · bom é até R$ ${teto}` };
    // Sem programa conhecido não dá para dizer se o milheiro é bom: não entra no pódio por ele.
    const bon = [...txt.matchAll(/(\d{2,3})\s?%\s*(?:de\s*)?(b[oô]nus|off|desconto)/gi)].map(m => [+m[1], m[2]]).filter(([n]) => n <= 400);
    if (bon.length) {
      const [b, tipo] = bon.sort((x, y) => y[0] - x[0])[0];
      return { nota: 0.5 + b / 400, rotulo: `${b}%`, sub: /b/i.test(tipo[0]) ? 'de bônus' : 'de desconto' };
    }
    return null;
  }
  function podioSemana(agora) {
    const el = $('#hoje-podio'); if (!el) return;
    const vistos = new Set();
    const lista = passagens.filter(p => ehPromocao(p) && agora - Date.parse(p.data) < 7 * 864e5 && agora < venceEm(p))
      .map(p => ({ p, f: forcaPromo(p) })).filter(x => x.f)
      .sort((a, b) => b.f.nota - a.f.nota)
      .filter(x => { const k = norm(tituloPromo(x.p.titulo)).slice(0, 24); if (vistos.has(k)) return false; vistos.add(k); return true; })
      .slice(0, 3);
    el.closest('.hoje-bloco').hidden = lista.length < 2;
    const med = ['ouro', 'prata', 'bronze'];
    el.innerHTML = lista.map(({ p, f }, i) => { const [prog, , cor] = programaPromo(p);
      return `<li class="podio-${med[i]}" style="--pc:${cor}"><span class="podio-pos">${i + 1}º</span>
        <p class="podio-prog">${esc(prog)}</p><p class="podio-num"><b>${esc(f.rotulo)}</b><small>${esc(f.sub)}</small></p>
        <h4>${esc(tituloPromo(p.titulo))}</h4><a href="#promocoes" class="podio-link">Ver a promoção →</a></li>`; }).join('');
  }

  // Contagem regressiva: o pavio encurta conforme o fim da promoção chega (escala de 10 dias).
  function contagemHtml(p, agora) {
    const fim = venceEm(p), dias = Math.round((new Date(fim).setHours(0, 0, 0, 0) - new Date(agora).setHours(0, 0, 0, 0)) / 864e5);
    const txt = dias <= 0 ? 'acaba hoje' : dias === 1 ? 'acaba amanhã' : `faltam ${dias} dias`;
    const pavio = Math.max(4, Math.min(100, (fim - agora) / (10 * 864e5) * 100));
    const [prog, , cor] = programaPromo(p);
    return `<li class="${dias <= 1 ? 'quente' : ''}" style="--pc:${cor}"><a href="#promocoes">
      <span class="cr-topo"><span class="cr-prazo">${esc(txt)}</span><span class="cr-prog">${esc(prog)}</span></span>
      <b>${esc(tituloPromo(p.titulo))}</b><span class="cr-pavio"><span style="width:${pavio.toFixed(0)}%"></span></span></a></li>`;
  }

  // Página Hoje: o destaque do dia, os destinos com mais alertas, o que está abaixo do preço
  // normal (Termômetro) e as promoções que acabam logo.
  const ORDEM_NIVEL = { espetacular: 0, 'muito bom': 1, bom: 2 };
  function mostrarHoje() {
    const agora = Date.now();
    const vivas = passagens.filter(p => !ehPromocao(p) && agora < venceEm(p));
    if (!vivas.length) return;
    const nota = p => ORDEM_NIVEL[nivelPassagem(p)] ?? 9;
    const porNota = [...vivas].sort((a, b) => nota(a) - nota(b) || Date.parse(b.data) - Date.parse(a.data));
    // O destaque é "de hoje": a melhor das últimas 24 horas (se houver alguma).
    const recentes = porNota.filter(p => agora - Date.parse(p.data) < 24 * 3600e3);
    const d = (recentes.length ? recentes : porNota)[0], nivel = nivelPassagem(d);
    $('#hoje-destaque').innerHTML = `<article class="hoje-destaque" data-foto="${esc(`${d.destino}|${d.destino_iata}`)}">
        <p class="hd-selos">${nivel in ORDEM_NIVEL ? `<span class="${CLASSE_NIVEL[nivel] || ''}">${esc(nivel)}</span>` : ''}${d.cabine ? `<span>${esc(d.cabine)}</span>` : ''}</p>
        <p class="hd-rotulo">Embarque do dia</p>
        <h3 class="hd-rota">${esc(d.origem)}<i>✈</i>${esc(d.destino)}</h3>
        <div class="hd-pe">
          <p class="hd-info">${esc([d.companhia, d.programa].filter(Boolean).join(' · '))} · ${haQuanto(agora - new Date(d.data))}</p>
          <div class="hd-valor"><b>${esc(d.ida.replace(/\s*\+\s*taxas?/i, ''))}</b><small>${d.volta ? 'por trecho' : 'só ida'} · ${esc(d.programa || '')}</small></div>
        </div>
        <p><button type="button" class="cta cta-a" data-hoje-destino="${esc(d.destino_iata)}">Ver passagens para ${esc(d.destino)}</button></p>
        ${(() => { const c = custoReais(d), a = abaixoDoNormal(d); return c || a ? `<div class="hd-canhoto">${c ? `<span title="Comprando cada 1.000 milhas por R$ ${tetoDe(d.programa)} · taxas à parte"><small>valor das milhas</small><b>≈ ${esc(brl0(c))}</b></span>` : ''}${a ? `<span><small>abaixo do normal</small><b>▼ ${a.pct}%</b></span>` : ''}</div>` : ''; })()}
      </article>`;
    // Início: a mesma passagem do dia, no cartão de sempre (quem assina vê as datas e o link).
    const iniDestaque = $('#inicio-destaque');
    destaqueInicioId = d.id; // não repete em "Acabaram de aparecer"
    if (iniDestaque) { iniDestaque.innerHTML = `<p class="ini-ao-vivo">Destaque de hoje</p><ul class="passagens">${passagemHtml(d, agora)}</ul>`; iniDestaque.hidden = false; }
    const grupos = new Map();
    vivas.forEach(p => {
      const g = grupos.get(p.destino_iata) || { iata: p.destino_iata, cidade: p.destino, n: 0, min: Infinity, exe: 0 };
      g.n++; if (ehExecutiva(p.cabine)) g.exe++;
      const m = numeroMilhas(p.ida); if (m && m < g.min) g.min = m;
      grupos.set(p.destino_iata, g);
    });
    $('#hoje-destinos').innerHTML = [...grupos.values()].sort((a, b) => b.n - a.n).slice(0, 12).map(g =>
      `<button type="button" class="hoje-dest" data-hoje-destino="${esc(g.iata)}" data-foto="${esc(`${g.cidade}|${g.iata}`)}">
        <span class="hd-n">${g.n} ${g.n === 1 ? 'alerta' : 'alertas'}</span>
        <small>${esc(g.iata)}${g.exe ? ' · executiva' : ''}</small><b>${esc(g.cidade)}</b>
        ${isFinite(g.min) ? `<span>a partir de ${esc(inteiro.format(g.min))} milhas</span>` : ''}
      </button>`).join('');
    const comPct = vivas.filter(p => p !== d).map(p => [p, abaixoDoNormal(p)]).filter(([, a]) => a && a.pct >= 15).sort((x, y) => y[1].pct - x[1].pct);
    const abaixo = comPct.length >= 3 ? comPct.slice(0, 6) : porNota.filter(p => p !== d && nota(p) <= 1).slice(0, 6).map(p => [p, abaixoDoNormal(p)]);
    $('#hoje-abaixo').innerHTML = abaixo.map(([p, a]) => passagemHtml(p, agora).replace('<p class="pass-meta">', `<p class="pass-meta">${chipAbaixo(a)}`)).join('');
    $('#hoje-abaixo-vazio').hidden = !!abaixo.length;
    const vistosCr = new Set();
    const promos = passagens.filter(p => ehPromocao(p) && agora < venceEm(p) && !isNaN(Date.parse(p.ate))).sort((a, b) => venceEm(a) - venceEm(b))
      .filter(p => { const k = `${programaPromo(p)[0]}|${String(p.ate).slice(0, 10)}`; if (vistosCr.has(k)) return false; vistosCr.add(k); return true; }).slice(0, 6);
    $('#hoje-promos').innerHTML = promos.map(p => contagemHtml(p, agora)).join('');
    try { podioSemana(agora); } catch (e) { /* sem pódio */ }
    try { painelPartidas('#hoje-partidas', agora); painelPartidas('#inicio-partidas', agora); } catch (e) { /* sem painel */ }
    try { faixaInicio(agora); } catch (e) { /* sem faixa */ }
    if (!historicoPub) carregarHistoricoPub().then(() => mostrarHoje());
    if (!cambioTentou) buscarCambio().then(c => { if (c) try { painelPartidas('#hoje-partidas', Date.now()); painelPartidas('#inicio-partidas', Date.now()); } catch (e) { /* segue */ } });
    const nShop = passagens.filter(p => ehPromocao(p) && agora < venceEm(p) && ehShopping(p)).length;
    $('#hoje-shopping').hidden = !nShop;
    $('#hoje-shopping-n').textContent = `${nShop} ${nShop === 1 ? 'oferta' : 'ofertas'} para ganhar pontos, cashback ou desconto nas compras`;
    const hora = new Date().getHours();
    $('#hoje-titulo').textContent = `${hora < 12 ? 'Bom dia' : hora < 18 ? 'Boa tarde' : 'Boa noite'}! Veja o que decolou nos alertas`;
    $('#hoje-nota').textContent = `${vivas.length} passagens e ${passagens.filter(p => ehPromocao(p) && agora < venceEm(p)).length} promoções no ar agora. O embarque do dia é escolhido pelo nosso Termômetro de milhas.`;
    buscarFotos();
  }
  $('#hoje').addEventListener('click', e => {
    if (e.target.closest('#hoje-shopping')) { Object.assign(filtroPromo, { programa: '', tipo: 'shopping', busca: '' }); mostrarPromocoes(); return; }
    const b = e.target.closest('[data-hoje-destino]'); if (!b) return;
    window.oammlNavegacao.ir('passagens', { destino: b.dataset.hojeDestino });
  });

  // Guia de destinos (dados/guias.json, montado por ferramentas/guias.py): cartões por tipo e
  // região, e o guia completo numa janela, com as passagens no ar para o destino.
  let guias = [];
  // Foto escolhida a dedo para cada destino (dados/fotos-guias.json, Wikimedia Commons); sem ela, a busca automática.
  let fotosGuia = {};
  const filtroDestino = { tipo: 'nacional', busca: '', regiao: '' };
  const passagensPara = iata => passagens.filter(p => !ehPromocao(p) && p.destino_iata === iata && Date.now() < venceEm(p));
  function mostrarGuias() {
    const vazio = $('#guias-vazio');
    if (!guias.length) { $('#guias-lista').innerHTML = ''; vazio.hidden = false; vazio.textContent = 'Os guias estão sendo preparados. Volte em breve.'; return; }
    const f = filtroDestino, busca = norm(f.busca);
    $('#guias-tipo').querySelectorAll('button').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.tipo === f.tipo));
      b.querySelector('small').textContent = guias.filter(g => g.tipo === b.dataset.tipo).length;
    });
    const doTipo = guias.filter(g => g.tipo === f.tipo);
    const regioes = [...new Set(doTipo.map(g => g.regiao).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'));
    $('#guias-regiao').innerHTML = `<option value="">Todas as regiões</option>${regioes.map(r => `<option${r === f.regiao ? ' selected' : ''}>${esc(r)}</option>`).join('')}`;
    const lista = doTipo.filter(g => (!f.regiao || g.regiao === f.regiao) && (!busca || norm([g.nome, g.pais, g.regiao, g.aeroporto_iata].join(' ')).includes(busca)))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt'));
    $('#guias-lista').innerHTML = lista.map(g => {
      const n = g.aeroporto_iata ? passagensPara(g.aeroporto_iata).length : 0;
      return `<li><button type="button" class="guia-card" data-guia="${esc(g.slug)}">
        <span class="guia-foto"${fotosGuia[g.slug] ? ` style="background-image:url('${esc(fotosGuia[g.slug].url)}')"` : ` data-foto="${esc(`${g.nome}|${g.aeroporto_iata || ''}`)}"`}><small>${esc([g.regiao, g.tipo === 'internacional' ? g.pais : ''].filter(Boolean).join(' · '))}</small>${n ? `<em>${n} ${n === 1 ? 'passagem' : 'passagens'} no ar</em>` : ''}</span>
        <span class="guia-texto"><b>${esc(g.nome)}</b>${(epocasGuia[g.slug.replace(/\.html?$/, '')] || { bom: [] }).bom.includes(new Date().getMonth() + 1) ? `<em class="guia-agora">🌤 Boa época em ${MES_LONGO[new Date().getMonth()]}</em>` : ''}<span>${esc(g.resumo)}</span></span>
      </button></li>`;
    }).join('');
    vazio.hidden = !!lista.length;
    vazio.textContent = 'Nenhum destino com esse filtro.';
    buscarFotos();
  }
  // Calendário mês a mês do guia (meses marcados a partir do próprio texto de "Melhor época").
  // Pontinho dourado: mês com passagem no ar para o aeroporto do destino.
  function calendarioGuia(g) {
    const ep = epocasGuia[g.slug.replace(/\.html?$/, '')];
    if (!ep) return '';
    const tem = new Set(g.aeroporto_iata ? passagensPara(g.aeroporto_iata).flatMap(p => mesesDe(p)).map(m => +m.slice(5, 7)) : []);
    const agora = new Date().getMonth() + 1;
    return `<div class="epoca epoca-guia"><div class="epoca-cab"><b>Mês a mês</b>${ep.bom.includes(agora) ? `<span>🌤 ${maiuscula(MES_LONGO[agora - 1])} é boa época</span>` : ''}</div>
      <div class="epoca-meses">${MES3.map((m, i) => { const n = i + 1, c = ep.bom.includes(n) ? 'bom' : ep.ruim.includes(n) ? 'ruim' : '';
        return `<i class="${c}${tem.has(n) ? ' tem' : ''}${n === agora ? ' agora' : ''}" title="${MES_LONGO[i]}${c === 'bom' ? ': boa época' : c === 'ruim' ? ': evite, se puder' : ''}${tem.has(n) ? ' · tem passagem no ar' : ''}">${m}</i>`; }).join('')}</div>
      <div class="epoca-leg"><em class="l-bom">Boa época</em>${ep.ruim.length ? '<em class="l-ruim">Evite, se puder</em>' : ''}${tem.size ? '<em class="l-tem">Tem passagem no ar</em>' : ''}</div></div>`;
  }
  function abrirGuia(slug) {
    const g = guias.find(x => x.slug === slug); if (!g) return;
    const n = g.aeroporto_iata ? passagensPara(g.aeroporto_iata).length : 0;
    const fatos = [['Melhor época', g.melhor_epoca], ['Quantos dias', g.quantos_dias], ['Aeroporto', g.aeroporto_iata],
      ['Moeda', g.moeda], ['Idioma', g.idioma], ['Documentos', g.documentos]].filter(([, v]) => v);
    const foto = (fotos[`${g.nome}|${g.aeroporto_iata || ''}`] || [])[0];
    // Abas: visão geral e as seções que o guia tiver (quando ir, como chegar, onde ficar...).
    const ROTULO_SECAO = { quando_ir: 'Quando ir', como_chegar: 'Como chegar', onde_ficar: 'Onde ficar', o_que_fazer: 'O que fazer',
      passeios: 'Passeios', praias: 'Praias', pontos_turisticos: 'Pontos turísticos', onde_comer: 'Onde comer', dicas: 'Dicas' };
    const abas = [['geral', 'Visão geral'], ...Object.entries(ROTULO_SECAO).filter(([k]) => g.secoes && g.secoes[k] && (g.secoes[k].resumo || g.secoes[k].itens.length))];
    const d = $('#guia-detalhe');
    d.innerHTML = `<div class="gd-topo" ${foto ? `style="background-image:url('${esc(foto)}')"` : ''}>
        <button type="button" class="gd-fechar" data-fechar aria-label="Fechar">✕</button>
        <small>${esc([g.regiao, g.pais].filter(Boolean).join(' · '))}</small><h3 id="gd-nome">${esc(g.nome)}</h3>
      </div>
      ${abas.length > 1 ? `<nav class="gd-abas" role="tablist">${abas.map(([k, rot], i) => `<button type="button" role="tab" data-secao="${k}" aria-selected="${i === 0}">${esc(rot)}</button>`).join('')}</nav>` : ''}
      <div class="gd-corpo">
        <div class="gd-painel" data-painel="geral">
          <p>${esc(g.resumo)}</p>
          <dl class="gd-fatos">${fatos.map(([a, b]) => `<div${b.length > 60 ? ' class="longo"' : ''}><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
          ${calendarioGuia(g)}
          ${g.destaques && g.destaques.length ? `<div><h4>Não deixe de ver</h4><ul>${g.destaques.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
          ${g.dicas && g.dicas.length ? `<div><h4>Dicas</h4><ul>${g.dicas.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        </div>
        ${abas.slice(1).map(([k]) => { const sec = g.secoes[k]; return `<div class="gd-painel" data-painel="${k}" hidden>
          ${sec.resumo ? `<p>${esc(sec.resumo)}</p>` : ''}
          ${sec.itens.length ? `<ul class="gd-itens">${sec.itens.map(i => `<li><b>${esc(i.nome)}</b><span>${esc(i.texto)}</span></li>`).join('')}</ul>` : ''}
        </div>`; }).join('')}
        <div class="gd-acoes">
          ${n ? `<button type="button" class="cta cta-a" data-guia-passagens="${esc(g.aeroporto_iata)}">Ver ${n} ${n === 1 ? 'passagem' : 'passagens'} para ${esc(g.nome)}</button>` : ''}
          ${g.aeroporto_iata ? `<a class="cta cta-b" href="#radar" data-guia-radar="${esc(g.aeroporto_iata)}">Avisar quando aparecer passagem</a>` : ''}
          <a class="cta cta-b" href="destinos/${esc(g.slug.replace(/\.html?$/, ''))}/">Página completa do destino</a>
        </div>
      </div>`;
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  }
  $('#guias-tipo').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; Object.assign(filtroDestino, { tipo: b.dataset.tipo, regiao: '' }); mostrarGuias(); });
  $('#guias-busca').addEventListener('input', e => { filtroDestino.busca = e.target.value; mostrarGuias(); });
  $('#guias-regiao').addEventListener('change', e => { filtroDestino.regiao = e.target.value; mostrarGuias(); });
  $('#guias-lista').addEventListener('click', e => { const b = e.target.closest('[data-guia]'); if (b) abrirGuia(b.dataset.guia); });
  $('#guia-detalhe').addEventListener('click', e => {
    const d = $('#guia-detalhe');
    if (e.target === d || e.target.closest('[data-fechar]')) { d.close(); return; }
    const aba = e.target.closest('[data-secao]');
    if (aba) {
      d.querySelectorAll('[data-secao]').forEach(b => b.setAttribute('aria-selected', String(b === aba)));
      d.querySelectorAll('[data-painel]').forEach(p => { p.hidden = p.dataset.painel !== aba.dataset.secao; });
      return;
    }
    const p = e.target.closest('[data-guia-passagens]');
    if (p) {
      d.close();
      window.oammlNavegacao.ir('passagens', { destino: p.dataset.guiaPassagens });
    }
    const r = e.target.closest('[data-guia-radar]');
    if (r) { e.preventDefault(); d.close(); window.oammlNavegacao.ir('radar', { destino: r.dataset.guiaRadar }); }
  });
  (async () => {
    try { guias = ((await (await fetch('dados/guias.json', { cache: 'no-store' })).json()).destinos || []); } catch (e) { guias = []; }
    try { fotosGuia = (await (await fetch('dados/fotos-guias.json')).json()).fotos || {}; } catch (e) { fotosGuia = {}; }
    await carregarEpocas;
    mostrarGuias();
  })();

  // Busca de disponibilidade em milhas (seats.aero, pelo servidor da assinatura): só para assinantes.
  const SERVIDOR_ASSINATURA = 'https://oamml-assinatura.ondeasmilhasmelevam.workers.dev';
  const PROGRAMA_SEATS = { smiles: 'Smiles', azul: 'Azul Fidelidade', aeroplan: 'Aeroplan', united: 'United MileagePlus', american: 'AAdvantage',
    alaska: 'Alaska Atmos', delta: 'Delta SkyMiles', virginatlantic: 'Virgin Flying Club', flyingblue: 'Flying Blue', emirates: 'Emirates Skywards',
    etihad: 'Etihad Guest', qatar: 'Qatar Privilege Club', eurobonus: 'SAS EuroBonus', lifemiles: 'LifeMiles', qantas: 'Qantas', velocity: 'Velocity',
    turkish: 'Turkish Miles&Smiles', connectmiles: 'Copa ConnectMiles', aeromexico: 'Aeroméxico', jetblue: 'JetBlue', singapore: 'KrisFlyer',
    ethiopian: 'Ethiopian ShebaMiles', saudia: 'Saudia', finnair: 'Finnair Plus', lufthansa: 'Miles & More', iberia: 'Iberia Club', tap: 'TAP Miles&Go', latam: 'LATAM Pass' };
  const nomeSeats = s => PROGRAMA_SEATS[s] || String(s || '').replace(/^./, c => c.toUpperCase());
  const msgSeats = t => { $('#seats-msg').textContent = t; $('#seats-msg').hidden = !t; };
  // Aceita até 5 aeroportos separados por vírgula ou espaço (o seats.aero busca todos de uma vez).
  const iataDe = t => [...new Set(String(t).toUpperCase().match(/\b[A-Z]{3}\b/g) || [])].slice(0, 5).join(',');
  const listaIata = t => t.replace(/,/g, ', ');
  (() => { // datas iniciais: de hoje a 30 dias
    const hoje = new Date(), d = n => new Date(hoje.getTime() + n * 864e5).toISOString().slice(0, 10);
    $('#seats-de').value = d(7); $('#seats-ate').value = d(37);
  })();
  $('#seats-form').addEventListener('submit', async e => {
    e.preventDefault();
    const ass = window.oammlAssinatura || {};
    if (!ass.ativo) { msgSeats('A busca de disponibilidade é para assinantes. Assine ou entre com o e-mail da assinatura.'); return; }
    const origem = iataDe($('#seats-origem').value), destino = iataDe($('#seats-destino').value);
    if (!origem || !destino) { msgSeats('Use o código do aeroporto, por exemplo GRU, GIG, LIS.'); return; }
    const botao = e.target.querySelector('button'); botao.disabled = true;
    msgSeats('Buscando…'); $('#seats-res').innerHTML = '';
    try {
      const token = window.oammlToken ? await window.oammlToken() : null;
      const q = new URLSearchParams({ origem, destino, de: $('#seats-de').value, ate: $('#seats-ate').value, cabine: $('#seats-cabine').value });
      const r = await fetch(`${SERVIDOR_ASSINATURA}/voos?${q}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.erro || 'Não deu para buscar agora.');
      ultimaBuscaSeats = { voos: (d.voos || []).sort((a, b) => a.data.localeCompare(b.data) || nomeSeats(a.programa).localeCompare(nomeSeats(b.programa))), origem, destino };
      desenharSeats();
    } catch (er) { msgSeats(er.message); } finally { botao.disabled = false; }
  });
  // Só as boas, por padrão: voo direto, faixa "bom" para cima no Termômetro, ou Iberia na tabela de baixa temporada.
  // Tabela de Avios da Iberia (baixa temporada, só ida), pela distância em milhas: econômica básica, premium e executiva.
  const IBERIA_FAIXAS = [650, 1150, 2000, 3000, 4000, 5500, 6500, 7000, Infinity];
  const IBERIA_TABELA = { eco: [3500, 6500, 9500, 10500, 16000, 20000, 24000, 28250, 41000],
    premium: [null, null, null, null, 29500, 36750, 44000, 51000, 71000], exe: [9750, 16500, 22000, 23000, 40500, 50500, 60500, 70500, 97000] };
  const CABINE_SEATS = { eco: 'Econômica', premium: 'Premium', exe: 'Executiva', primeira: 'Primeira' };
  let ultimaBuscaSeats = null;
  function selosSeats(v, cab, c) {
    const selos = [];
    if (c.direto) selos.push(['direto', 'Direto']);
    const nivel = c.milhas ? nivelPassagem({ origem_iata: v.origem, destino_iata: v.destino, cabine: CABINE_SEATS[cab], programa: nomeSeats(v.programa), ida: `${c.milhas} milhas` }) : '';
    if (['espetacular', 'muito bom', 'bom'].includes(nivel)) selos.push(['termo', nivel.replace(/^./, x => x.toUpperCase())]);
    if (v.programa === 'iberia' && v.distancia && c.milhas && IBERIA_TABELA[cab]) {
      const teto = IBERIA_TABELA[cab][IBERIA_FAIXAS.findIndex(f => v.distancia <= f)];
      if (teto && c.milhas <= teto) selos.push(['tabela', 'Tabela Iberia']);
    }
    return selos;
  }
  function desenharSeats() {
    if (!ultimaBuscaSeats) return;
    const { voos, origem, destino } = ultimaBuscaSeats, todas = $('#seats-todas').checked;
    const linhas = voos.map(v => {
      const cabs = Object.fromEntries(['eco', 'premium', 'exe', 'primeira'].map(cab => {
        const c = v.cabines[cab]; if (!c) return [cab, null];
        const selos = selosSeats(v, cab, c);
        return [cab, todas || selos.length ? { ...c, selos } : null];
      }));
      return { v, cabs, boa: Object.values(cabs).some(Boolean) };
    }).filter(l => l.boa);
    if (!voos.length) { msgSeats(`Nenhuma disponibilidade em milhas de ${listaIata(origem)} para ${listaIata(destino)} nessas datas.`); $('#seats-res').innerHTML = ''; return; }
    msgSeats(todas ? `${voos.length} ${voos.length === 1 ? 'opção' : 'opções'} de ${listaIata(origem)} para ${listaIata(destino)}. Milhas por trecho (só ida), por pessoa.`
      : linhas.length ? `${linhas.length} ${linhas.length === 1 ? "boa opção" : "boas opções"} de ${listaIata(origem)} para ${listaIata(destino)} (de ${voos.length} ${voos.length === 1 ? "encontrada" : "encontradas"}): voo direto ou preço bom no Termômetro. Milhas por trecho (só ida), por pessoa.`
        : `Nenhuma opção boa de ${listaIata(origem)} para ${listaIata(destino)} nessas datas (${voos.length} encontradas). Marque "Mostrar todas" para ver as demais.`);
    const cel = c => (c ? `<td><b>${c.milhas ? esc(inteiro.format(c.milhas)) : '—'}</b>${c.selos.length ? `<span class="seats-selos">${c.selos.map(([t, n]) => `<em class="s-${t}">${esc(n)}</em>`).join('')}</span>` : ''}<small>${[c.direto ? '' : 'com conexão', c.assentos ? `${c.assentos} ${c.assentos === 1 ? 'assento' : 'assentos'}` : '', c.cias].filter(Boolean).map(esc).join(' · ')}</small></td>` : '<td class="vazio">—</td>');
    $('#seats-res').innerHTML = linhas.length ? `<table class="seats-tab"><thead><tr><th>Data</th><th>Programa</th><th>Econômica</th><th>Premium</th><th>Executiva</th><th>Primeira</th></tr></thead><tbody>${linhas.slice(0, 300).map(({ v, cabs }) => `<tr>
      <td>${esc(new Date(v.data + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }))}</td>
      <td><b>${esc(nomeSeats(v.programa))}</b><small>${esc(`${v.origem || ''} → ${v.destino || ''}`)}</small></td>
      ${cel(cabs.eco)}${cel(cabs.premium)}${cel(cabs.exe)}${cel(cabs.primeira)}</tr>`).join('')}</tbody></table>` : '';
  }
  $('#seats-todas').addEventListener('change', desenharSeats);

  // Vitrine: os melhores achados no ar saindo do Brasil (espetacular e muito bom), um por destino,
  // ida e volta primeiro. Tocar leva ao alerta completo na lista (filtra a rota).
  const milhasVitrine = t => {
    const n = numeroMilhas(t); if (!n) return String(t || '').replace(/\s*\+\s*taxas/i, '');
    return `${n.toLocaleString('pt-BR')} ${/avios/i.test(t) ? 'Avios' : /pontos/i.test(t) ? 'pontos' : 'milhas'}`;
  };
  function mostrarVitrine() {
    const caixa = $('#vitrine'); if (!caixa) return;
    const agora = Date.now(), ordem = { espetacular: 0, 'muito bom': 1 };
    const boas = passagens.filter(p => !ehPromocao(p) && agora < venceEm(p) && BR.has(p.origem_iata))
      .map(p => ({ p, nv: nivelPassagem(p) })).filter(x => x.nv in ordem)
      .sort((a, b) => ordem[a.nv] - ordem[b.nv] || (Date.parse(b.p.data) || 0) - (Date.parse(a.p.data) || 0) || (!!b.p.volta - !!a.p.volta) || milhasDe(a.p) - milhasDe(b.p)); // mesmo nível: o mais novo primeiro
    const vistos = new Set(), escolhidas = [];
    for (const x of boas) {
      const k = x.p.destino_iata; if (vistos.has(k)) continue;
      vistos.add(k); escolhidas.push(x); if (escolhidas.length >= 8) break;
    }
    caixa.hidden = escolhidas.length < 3;
    const SELO = { espetacular: ['nv-esp', '🔥 Espetacular'], 'muito bom': ['nv-top', 'Muito bom'] };
    $('#vitrine-trilho').innerHTML = escolhidas.map(({ p, nv }) => `<button type="button" role="listitem" class="vit-cartao ${SELO[nv][0]}${ehExecutiva(p.cabine) ? ' exe' : ''}" data-vit-o="${esc(p.origem_iata)}" data-vit-d="${esc(p.destino_iata)}">
        <span class="vit-selo"><span>${SELO[nv][1]}</span><time datetime="${esc(p.data)}">${haQuanto(agora - new Date(p.data)).replace(' dias', ' d').replace(' min', 'min')}</time></span>
        <span class="vit-rota"><b>${esc(p.origem_iata)}</b><i aria-hidden="true">✈</i><b>${esc(p.destino_iata)}</b></span>
        <span class="vit-cidades">${esc(String(p.origem || '').split(/[,(]/)[0].trim())} → ${esc(String(p.destino || '').split(/[,(]/)[0].trim())}</span>
        <span class="vit-milhas">${esc(milhasVitrine(p.ida))}</span>
        <span class="vit-info">${esc(p.programa || '')}${p.cabine ? ` · ${esc(p.cabine)}` : ''}</span>
        <span class="vit-tag">${tipoViagem(p)}${ehNacional(p) ? ' · Nacional' : ''}</span>
      </button>`).join('');
  }
  document.addEventListener('termometro-pronto', () => mostrarVitrine()); // o nível depende do Termômetro
  $('#vitrine-trilho')?.addEventListener('click', e => {
    const b = e.target.closest('[data-vit-o]'); if (!b) return;
    Object.assign(filtroPassagem, { tipo: 'passagem', busca: b.dataset.vitO, destino: b.dataset.vitD, cidade: '', programa: '', mes: '', escopo: '', cabine: '', todas: false });
    $('#passagens-busca').value = b.dataset.vitO; $('#passagens-destino').value = b.dataset.vitD;
    $('#passagens-cidade').value = ''; $('#passagens-programa').value = ''; $('#passagens-mes').value = '';
    ['#passagens-escopo', '#passagens-cabine'].forEach(id => $(id).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(!x.dataset.escopo && !x.dataset.cabine))));
    mostrarPassagens();
    $('#lista-passagens').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  async function desenharPassagens() {
    try {
      const r = await fetch('dados/alertas.json', { cache: 'no-store' });
      const lista = r.ok ? await r.json() : [];
      if (Array.isArray(lista)) {
        passagens = lista.filter(p => p && !isNaN(Date.parse(p.data)) &&
          (ehPromocao(p) ? p.titulo && (p.links || []).some(httpOk) : p.origem_iata));
      }
    } catch (e) { /* mantém os que já estavam na tela */ }
    mostrarPassagens();
    mostrarVitrine();
    mostrarPromocoes();
    mostrarHoje();
    if (guias.length) mostrarGuias(); // contagem de passagens no ar por destino
    // Meu Radar (assinatura.js) usa a mesma lista e o mesmo cartão de passagem.
    window.oammlPassagens = passagens.filter(p => !ehPromocao(p) && Date.now() < venceEm(p));
    // Início: as 4 passagens mais recentes
    const recentes = [...window.oammlPassagens].sort((a, b) => b.data.localeCompare(a.data));
    $('#inicio-passagens').innerHTML = recentes.filter(p => p.id !== destaqueInicioId).slice(0, 3).map(p => passagemHtml(p, Date.now())).join('');
    $('#inicio-todas').textContent = recentes.length > 3 ? `Ver todas as ${recentes.length} passagens` : 'Ver todas as passagens';
    buscarFotos();
    document.dispatchEvent(new Event('passagens'));
  }
  $('#passagens-busca').addEventListener('input', e => { filtroPassagem.busca = e.target.value; mostrarPassagens(); });
  $('#passagens-cidade').addEventListener('change', e => {
    filtroPassagem.cidade = e.target.value;
    try { if (e.target.value) localStorage.setItem(CIDADE_CHAVE, e.target.value); else localStorage.removeItem(CIDADE_CHAVE); } catch (er) { /* só nesta visita */ }
    mostrarPassagens();
  });
  $('#passagens-destino').addEventListener('input', e => { filtroPassagem.destino = e.target.value; mostrarPassagens(); });
  $('#passagens-programa').addEventListener('change', e => { filtroPassagem.programa = e.target.value; mostrarPassagens(); });
  $('#passagens-ordem').addEventListener('change', e => { filtroPassagem.ordem = e.target.value; mostrarPassagens(); });
  $('#passagens-mes').addEventListener('change', e => { filtroPassagem.mes = e.target.value; mostrarPassagens(); });
  $('#passagens-meses').addEventListener('click', e => {
    const b = e.target.closest('button[data-mes]');
    if (!b) return;
    filtroPassagem.mes = filtroPassagem.mes === b.dataset.mes ? '' : b.dataset.mes;
    filtroPassagem.todas = false;
    mostrarPassagens();
  });
  $('#passagens-tipo').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tipo === 'promocao') { location.hash = 'promocoes'; return; } // as promoções têm página própria
    Object.assign(filtroPassagem, { tipo: b.dataset.tipo, busca: '', todas: false });
    $('#passagens-busca').value = '';
    mostrarPassagens();
  });
  $('#passagens-escopo').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    filtroPassagem.escopo = b.dataset.escopo;
    $('#passagens-escopo').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    mostrarPassagens();
  });
  $('#passagens-cabine').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    filtroPassagem.cabine = b.dataset.cabine;
    $('#passagens-cabine').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    mostrarPassagens();
  });
  document.addEventListener('assinatura', mostrarPassagens);
  document.addEventListener('assinatura', () => { if (typeof mostrarHoje === 'function') mostrarHoje(); }); // "Abaixo do preço" também libera as datas
  document.addEventListener('assinatura', () => { // Início: os 3 cartões também liberam as datas quando o login termina depois
    const recentes = [...(window.oammlPassagens || [])].sort((a, b) => b.data.localeCompare(a.data));
    if (!recentes.length) return;
    $('#inicio-passagens').innerHTML = recentes.filter(p => p.id !== destaqueInicioId).slice(0, 3).map(p => passagemHtml(p, Date.now())).join('');
    buscarFotos();
  });
  $('#mais-passagens').addEventListener('click', () => { filtroPassagem.todas = !filtroPassagem.todas; mostrarPassagens(); });

  // Meus cadastros (dados/programas.json): lista de programas com o site oficial; o que a pessoa
  // marca como feito fica no navegador dela.
  const CAD_CHAVE = 'oamml-cadastros';
  let cadFeitos = new Set();
  try { cadFeitos = new Set(JSON.parse(localStorage.getItem(CAD_CHAVE)) || []); } catch (e) { /* começa vazio */ }
  let cadDados = null;
  function iconeLojaCadastro(url) {
    if (url.startsWith('https://play.google.com/')) return '<svg class="cad-loja-icone android" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6 8h12v9a1 1 0 0 1-1 1h-1v3a1 1 0 0 1-2 0v-3h-4v3a1 1 0 0 1-2 0v-3H7a1 1 0 0 1-1-1V8ZM3.5 8a1 1 0 0 1 1 1v7a1 1 0 0 1-2 0V9a1 1 0 0 1 1-1Zm17 0a1 1 0 0 1 1 1v7a1 1 0 0 1-2 0V9a1 1 0 0 1 1-1ZM6 7a6 6 0 0 1 2.2-4.1L7 1.1l.8-.5 1.2 1.8a6.3 6.3 0 0 1 6 0L16.2.6l.8.5-1.2 1.8A6 6 0 0 1 18 7H6Z"/><circle cx="9" cy="5" r=".6" fill="var(--ink-2)"/><circle cx="15" cy="5" r=".6" fill="var(--ink-2)"/></svg>';
    if (url.startsWith('https://apps.apple.com/')) return '<svg class="cad-loja-icone apple" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M17.05 12.54c.03 3.24 2.84 4.32 2.87 4.33-.02.08-.45 1.54-1.48 3.05-.89 1.3-1.81 2.59-3.27 2.62-1.43.03-1.89-.85-3.53-.85-1.63 0-2.14.82-3.5.88-1.4.05-2.46-1.4-3.36-2.69-1.84-2.64-3.24-7.47-1.35-10.73.94-1.62 2.62-2.65 4.44-2.68 1.39-.03 2.7.94 3.55.94.85 0 2.45-1.16 4.13-.99.7.03 2.66.28 3.92 2.12-.1.06-2.34 1.36-2.32 4ZM14.37 4.71c.75-.91 1.26-2.18 1.12-3.45-1.08.04-2.39.72-3.17 1.63-.69.79-1.29 2.07-1.13 3.29 1.2.09 2.42-.61 3.18-1.47Z"/></svg>';
    return '';
  }
  // Marca no canhoto do cartão de embarque: ícone do app (já no site), logo da companhia pelo código IATA
  // ou o ícone do site oficial; se a imagem falhar, fica o código de 3 letras.
  const CAD_APP = { latam: 'latam', smiles: 'smiles', azul: 'azul', tap: 'tap', qatar: 'qatar', livelo: 'livelo', esfera: 'esfera', aa: 'aadvantage', flyingblue: 'flyingblue', aeroplan: 'aeroplan', lifemiles: 'avianca', skywards: 'emirates', turkish: 'turkish', copa: 'copa', united: 'united', virgin: 'virgin', milesmore: 'lufthansa', suma: 'aireuropa', accor: 'accor', c6: 'c6', bb: 'bb', itaushop: 'itaushop', paodeacucar: 'paodeacucar', portoplus: 'portoplus', bvmerece: 'bvmerece', uau: 'uau', coopera: 'coopera', meliuz: 'meliuz', dotz: 'dotz', kmv: 'kmv', premmia: 'premmia', shellbox: 'shellbox', surpreenda: 'surpreenda', stix: 'stix', marriott: 'marriott', hilton: 'hilton', hyatt: 'hyatt', ihg: 'ihg', wyndham: 'wyndham', melia: 'melia', choice: 'choice', onekey: 'onekey', movida: 'movida', hertz: 'hertz', sixt: 'sixt' };
  const CAD_IATA = { iberia: 'IB', ba: 'BA', krisflyer: 'SQ', finnair: 'AY', atmos: 'AS' };
  function cadMarca(p) {
    const bandeira = (p.id.match(/^(?:app|seguro)-(visa|mastercard)/) || [])[1];
    if (bandeira === 'visa') return '<span class="cad-logo cad-logo-claro cad-visa" role="img" aria-label="Visa">VISA</span>';
    if (bandeira) return `<span class="cad-logo cad-logo-claro"><img src="https://www.google.com/s2/favicons?domain=${bandeira === 'visa' ? 'www.visa.com.br' : 'www.mastercard.com.br'}&sz=128" alt="${bandeira === 'visa' ? 'Visa' : 'Mastercard'}" width="44" height="44" loading="lazy" onerror="this.parentNode.classList.add('sem');this.remove()"><b class="cad-codigo cad-bandeira">${bandeira === 'visa' ? 'Visa' : 'Mastercard'}</b></span>`;
    const cod = esc((p.codigo || p.id).replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase());
    let src = '', cls = 'cad-logo';
    if (CAD_APP[p.id]) src = `img/programas/app/${CAD_APP[p.id]}.webp`;
    else if (CAD_IATA[p.id]) { src = `https://www.gstatic.com/flights/airline_logos/70px/${CAD_IATA[p.id]}.png`; cls += ' cad-logo-claro'; }
    else { try { src = `https://www.google.com/s2/favicons?domain=${new URL(p.link).hostname}&sz=128`; cls += ' cad-logo-claro'; } catch (e) { /* sem logo */ } }
    return src ? `<span class="${cls}"><img src="${src}" alt="" width="44" height="44" loading="lazy" onerror="this.parentNode.classList.add('sem');this.remove()"><b class="cad-codigo">${cod}</b></span>` : `<b class="cad-codigo">${cod}</b>`;
  }
  // Assinante: as marcações ficam na conta (servidor), então valem no celular e no computador.
  // Junta o que está neste aparelho, o que está na conta e os programas em que a carteira já tem saldo.
  const cadConta = () => (window.oammlAssinatura && window.oammlAssinatura.ativo && window.oammlConta && window.oammlConta.dados()) || null;
  function cadSincronizar() {
    const c = cadConta();
    if (!c || !cadDados) return;
    const nome = window.oammlConta.nome, antes = [...(c.cadastros || [])].sort().join();
    const comSaldo = new Set(Object.entries(c.saldos || {}).filter(([, q]) => q > 0).map(([k]) => nome(k)));
    (c.cadastros || []).forEach(id => cadFeitos.add(id));
    cadDados.grupos.flatMap(g => g.programas).forEach(p => { if (comSaldo.has(nome(p.nome))) cadFeitos.add(p.id); });
    try { localStorage.setItem(CAD_CHAVE, JSON.stringify([...cadFeitos])); } catch (er) { /* só nesta visita */ }
    c.cadastros = [...cadFeitos];
    if ([...c.cadastros].sort().join() !== antes) window.oammlConta.salvar('Cadastros salvos na sua conta');
  }
  // Resumo dos cadastros dentro da Minha carteira.
  function cadCarteira() {
    const el = document.querySelector('#ct-cadastros');
    if (!el || !cadDados) return;
    const todos = cadDados.grupos.flatMap(g => g.programas), feitos = todos.filter(p => cadFeitos.has(p.id)).length, faltam = todos.length - feitos;
    const prox = cadDados.grupos.flatMap(g => g.programas).filter(p => !cadFeitos.has(p.id) && !/^(app|seguro)-/.test(p.id)).slice(0, 4).map(p => p.nome);
    el.innerHTML = `<div class="cad-progresso"><span>${feitos} de ${todos.length} feitos</span><span class="barra"><i style="width:${(feitos / todos.length * 100).toFixed(1)}%"></i></span></div>
      <p class="ct-nota">${faltam ? `Faltam ${faltam}.${prox.length ? ` Comece por ${esc(prox.join(', '))}.` : ''}` : 'Todos os cadastros feitos. ✈'} Programa com saldo aqui na carteira já conta como cadastrado.</p>
      <a class="cta cta-b" href="#cadastros">Ver meus cadastros</a>`;
  }
  document.addEventListener('conta-pronta', () => { cadSincronizar(); mostrarCadastros(); cadCarteira(); });
  window.addEventListener('hashchange', () => { if (location.hash === '#cadastros' || location.hash === '#carteira') { cadSincronizar(); mostrarCadastros(); cadCarteira(); } });
  function mostrarCadastros() {
    if (!cadDados) return;
    const salvaConta = document.querySelector('#cad-onde');
    if (salvaConta) salvaConta.textContent = cadConta() ? '✓ Salvo na sua conta: vale no celular e no computador.' : 'Fica salvo neste aparelho. Assinantes guardam na conta e veem em qualquer aparelho.';
    const todos = cadDados.grupos.flatMap(g => g.programas);
    const feitos = todos.filter(p => cadFeitos.has(p.id)).length;
    $('#cad-progresso-txt').textContent = `${feitos} de ${todos.length} feitos`;
    $('#cad-progresso-barra').style.width = `${(feitos / todos.length * 100).toFixed(1)}%`;
    $('#cad-grupos').innerHTML = cadDados.grupos.map(g => {
      const n = g.programas.filter(p => cadFeitos.has(p.id)).length;
      return `<section class="cad-grupo">
        <h3>${esc(g.titulo)}<small>${n} de ${g.programas.length}</small></h3>
        ${g.nota ? `<p>${esc(g.nota)}</p>` : ''}
        <ul class="cad-lista cad-bilhetes">${g.programas.map(p => { const ok = cadFeitos.has(p.id); return `<li class="cad-bilhete${ok ? ' feito' : ''}">
          <div class="cad-corpo">
          <p class="cad-faixa"><span>✈ <em>Cartão de embarque</em></span><span>${ok ? '✓ Cadastro feito' : 'Falta cadastrar'}</span></p>
          <div class="cad-miolo">
          <p class="cad-nome">${esc(p.nome)}</p>
          <p class="cad-sobre">${esc(p.sobre)}</p>
          <div class="cad-links"><a href="${esc(p.link)}" target="_blank" rel="noopener" data-link-oficial>${esc(p.acao || 'Abrir cadastro')} ↗</a>${(p.links || []).filter(l => httpOk(l.url)).map(l => `<a href="${esc(l.url)}" target="_blank" rel="noopener" data-link-oficial>${iconeLojaCadastro(l.url)}<span>${esc(l.rotulo)}</span><span aria-hidden="true">↗</span></a>`).join('')}</div>
          </div></div>
          <label class="cad-canhoto"><span class="cad-canhoto-topo">Embarque</span>${cadMarca(p)}<span class="cad-barras" aria-hidden="true"></span><input type="checkbox" data-cad="${esc(p.id)}" ${ok ? 'checked' : ''} aria-label="Já me cadastrei no ${esc(p.nome)}"><span class="cad-canhoto-txt">${ok ? 'Embarcado' : 'Já fiz?'}</span></label>
        </li>`; }).join('')}</ul>
      </section>`;
    }).join('');
  }
  $('#cad-grupos').addEventListener('change', e => {
    const id = e.target.dataset.cad; if (!id) return;
    if (e.target.checked) cadFeitos.add(id); else cadFeitos.delete(id);
    try { localStorage.setItem(CAD_CHAVE, JSON.stringify([...cadFeitos])); } catch (er) { /* só nesta visita */ }
    const c = cadConta();
    if (c) { c.cadastros = [...cadFeitos]; window.oammlConta.salvar(e.target.checked ? 'Cadastro salvo na sua conta' : 'Cadastro desmarcado'); }
    mostrarCadastros(); cadCarteira();
  });
  (async () => {
    try {
      cadDados = await (await fetch('dados/programas.json')).json();
      $('#cad-dica').textContent = cadDados.dica;
      const [ano, mes, dia] = cadDados.conferido.split('-');
      $('#cad-conferido').textContent = `Links conferidos nos sites oficiais em ${dia}/${mes}/${ano}.`;
      cadSincronizar();
      mostrarCadastros();
    } catch (e) { $('#cad-grupos').textContent = ''; erroFonte('#cadastros'); }
  })();

  // Salas VIP dos principais aeroportos (dados/salas.json): busca por aeroporto, cidade ou sala
  // e filtro pela forma de entrar.
  const ACESSO_SALA = { LK: 'LoungeKey', PP: 'Priority Pass', DP: 'DragonPass', AB: 'App do banco', AV: 'Pagando na hora', CE: 'Cartão específico', CA: 'Companhia aérea' };
  const filtroSala = { busca: '', acesso: '', aero: '' };
  let salas = null;
  // Quando emitir: dias de antecedência com que cada programa abre a venda (conferido em out/2026).
  const ABERTURA = [
    ['Smiles', 329, 'dinâmico'], ['LATAM Pass', 330, 'dinâmico'], ['Azul Fidelidade', 331, 'dinâmico'], ['AAdvantage (American)', 331, 'dinâmico'],
    ['Delta SkyMiles', 331, 'dinâmico'], ['United MileagePlus', 337, 'dinâmico'], ['British Airways Club', 355, 'tabela fixa'], ['ANA Mileage Club', 355, 'tabela fixa'],
    ['KrisFlyer (Singapore)', 355, 'tabela fixa'], ['Iberia Club', 359, 'tabela fixa'], ['Flying Blue', 359, 'dinâmico'], ['JAL Mileage Bank', 360, 'tabela fixa'],
    ['Finnair Plus', 360, 'tabela fixa'], ['Emirates Skywards', 360, 'dinâmico'], ['Miles & More (Lufthansa)', 360, 'dinâmico'], ['Asia Miles (Cathay)', 360, 'tabela fixa'],
    ['TAP Miles&Go', 361, 'dinâmico'], ['Privilege Club (Qatar)', 361, 'tabela fixa']
  ];
  const diaIso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const deIso = t => { const [a, m, d] = t.split('-').map(Number); return new Date(a, m - 1, d); };
  const somaDias = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  function pascoa(a) { // algoritmo de Meeus
    const b = a % 19, c = Math.floor(a / 100), d = a % 100, e = Math.floor(c / 4), f = c % 4, g = Math.floor((c + 8) / 25), h = Math.floor((c - g + 1) / 3);
    const i = (19 * b + c - e - h + 15) % 30, k = Math.floor(d / 4), l = d % 4;
    const L = (32 + 2 * f + 2 * k - i - l) % 7, M = Math.floor((b + 11 * i + 22 * L) / 451);
    const mes = Math.floor((i + L - 7 * M + 114) / 31), dia = ((i + L - 7 * M + 114) % 31) + 1;
    return new Date(a, mes - 1, dia);
  }
  // Viagens comuns: [rótulo, ida, volta] da próxima que ainda não abriu em todos os programas
  // (a Smiles, a última a abrir, ainda não chegou na data).
  function viagensComuns() {
    const hoje = new Date(), ano = hoje.getFullYear(), menor = Math.min(...ABERTURA.map(p => p[1]));
    const proxima = f => { for (let a = ano; ; a++) { const d = f(a); if (somaDias(d, -menor) >= hoje) return [d, f]; } };
    const fixa = (m, d) => a => new Date(a, m - 1, d);
    const lista = [
      ['Férias de janeiro', fixa(1, 8), 14], ['Carnaval', a => somaDias(pascoa(a), -50), 6], ['Semana Santa', a => somaDias(pascoa(a), -3), 4],
      ['Corpus Christi', a => somaDias(pascoa(a), 59), 4], ['Férias de julho', fixa(7, 10), 14], ['7 de Setembro', fixa(9, 5), 4],
      ['12 de Outubro', fixa(10, 10), 4], ['Feriados de novembro', fixa(11, 14), 4], ['Natal', fixa(12, 20), 8], ['Réveillon', fixa(12, 28), 7]
    ];
    return lista.map(([nome, f, dias]) => { const [ida] = proxima(f); return [nome, ida, somaDias(ida, dias)]; })
      .sort((x, y) => x[1] - y[1]);
  }
  const fmtDia = d => d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  function linkAgenda(prog, abre, trecho) {
    const fim = somaDias(abre, 1), f = d => diaIso(d).replace(/-/g, '');
    const q = new URLSearchParams({ action: 'TEMPLATE', text: `Abre a ${trecho} no ${prog}`, dates: `${f(abre)}/${f(fim)}`,
      details: 'Dia em que a data abre para emissão com milhas. Procure só a ida, para um passageiro, e depois para todos. Onde as Milhas Me Levam.' });
    return `https://calendar.google.com/calendar/render?${q}`;
  }
  function mostrarAbertura() {
    const ida = $('#ab-ida').value, volta = $('#ab-volta').value;
    $('#ab-atalhos').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.ida === ida && b.dataset.volta === volta)));
    if (!ida) { $('#ab-resumo').textContent = 'Escolha uma viagem acima ou digite a data.'; $('#ab-lista').innerHTML = ''; return; }
    const hoje = deIso(diaIso(new Date())), dIda = deIso(ida), dVolta = volta && volta > ida ? deIso(volta) : null;
    const estado = abre => {
      const n = Math.round((abre - hoje) / 864e5);
      if (n < 0) return '<span class="ab-st aberto">Já abriu</span>';
      if (n === 0) return '<span class="ab-st hoje">Abre hoje</span>';
      return `<span class="ab-st ${n <= 30 ? 'breve' : 'longe'}">Faltam ${n} ${n === 1 ? 'dia' : 'dias'}</span>`;
    };
    const cel = (prog, dias, d, trecho) => {
      const abre = somaDias(d, -dias);
      return `<td><b>${esc(fmtDia(abre))}</b><small>${estado(abre)} <a class="ab-agenda" href="${esc(linkAgenda(prog, abre, trecho))}" target="_blank" rel="noopener">+ agenda</a></small></td>`;
    };
    const linhas = [...ABERTURA].sort((a, b) => b[1] - a[1]);
    const abertos = linhas.filter(l => somaDias(dIda, -l[1]) <= hoje), faltam = linhas.filter(l => somaDias(dIda, -l[1]) > hoje);
    const primeira = faltam.length && somaDias(dIda, -faltam[0][1]), ultima = faltam.length && somaDias(dIda, -faltam.at(-1)[1]);
    $('#ab-resumo').textContent = !faltam.length
      ? `Ida em ${fmtDia(dIda)}: a data já abriu em todos os programas. Procure agora e emita se o preço estiver bom.`
      : !abertos.length
        ? `Ida em ${fmtDia(dIda)}: a primeira abertura é em ${fmtDia(primeira)} (${faltam[0][0]}) e a última em ${fmtDia(ultima)} (${faltam.at(-1)[0]}). Anote na agenda.`
        : `Ida em ${fmtDia(dIda)}: já abriu em ${abertos.length} ${abertos.length === 1 ? 'programa' : 'programas'}. Nos outros ${faltam.length}, abre entre ${fmtDia(primeira)} e ${fmtDia(ultima)}.`;
    $('#ab-lista').innerHTML = `<table class="ab-tab"><thead><tr><th>Programa</th><th>Abre a ida</th>${dVolta ? '<th>Abre a volta</th>' : ''}</tr></thead><tbody>${linhas.map(([prog, dias, tipo]) => `<tr>
        <td><b>${esc(prog)}</b><small>${dias} dias antes · <span class="ab-tipo">${tipo === 'tabela fixa' ? 'tabela fixa: emita logo' : 'preço dinâmico: compare'}</span></small></td>
        ${cel(prog, dias, dIda, 'ida')}${dVolta ? cel(prog, dias, dVolta, 'volta') : ''}</tr>`).join('')}</tbody></table>`;
  }
  (() => {
    $('#ab-atalhos').innerHTML = viagensComuns().map(([nome, ida, volta]) =>
      `<button type="button" data-ida="${diaIso(ida)}" data-volta="${diaIso(volta)}" aria-pressed="false">${esc(nome)} ${ida.getFullYear()}</button>`).join('');
    const primeiro = $('#ab-atalhos button');
    if (primeiro) { $('#ab-ida').value = primeiro.dataset.ida; $('#ab-volta').value = primeiro.dataset.volta; }
    mostrarAbertura();
  })();
  $('#ab-atalhos').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    $('#ab-ida').value = b.dataset.ida; $('#ab-volta').value = b.dataset.volta; mostrarAbertura();
  });
  $('#ab-ida').addEventListener('input', mostrarAbertura);
  $('#ab-volta').addEventListener('input', mostrarAbertura);
  $('#ab-form').addEventListener('submit', e => e.preventDefault());

  // Guias de salas VIP e de programas de fidelidade (robô ferramentas/guias_milhas.py).
  let guiasMilhas = null, programaAtual = '';
  const listaHtml = (xs, cls = '') => (xs && xs.length ? `<ul${cls ? ` class="${cls}"` : ''}>${xs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
  const secoesHtml = secs => (secs && secs.length ? `<div class="pg-secs">${secs.map(s => `<div class="pg-sec"><b>${esc(s.titulo)}</b>${s.texto ? `<p>${esc(s.texto)}</p>` : ''}${listaHtml(s.itens)}</div>`).join('')}</div>` : '');
  function guiaDaSala(iata) {
    const g = guiasMilhas && guiasMilhas.salas.find(x => x.iata === iata);
    if (!g) return '';
    return `<details class="sala-guia"><summary>Guia das salas VIP de ${esc(g.assunto || iata)}</summary><div>
        <p>${esc(g.resumo)}</p>${secoesHtml(g.secoes)}
        ${g.dicas.length ? `<div><p class="pg-tit">Dicas</p>${listaHtml(g.dicas, 'pg-dicas')}</div>` : ''}
      </div></details>`;
  }
  function mostrarPrograma() {
    const lista = (guiasMilhas && guiasMilhas.programas) || [];
    if (!lista.length) return;
    const g = lista.find(x => x.url === programaAtual) || lista[0];
    programaAtual = g.url;
    $('#pg-atalhos').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === g.url)));
    $('#pg-guia').innerHTML = `<div class="pg-cab"><small>${esc(g.assunto)}</small><h3>${esc(g.titulo)}</h3><p>${esc(g.resumo)}</p></div>
      ${g.categorias.length ? `<p class="pg-tit">Categorias</p><div class="pg-cats">${g.categorias.map(c => `<article><b>${esc(c.nome)}</b>${c.requisito ? `<em>${esc(c.requisito)}</em>` : ''}${listaHtml(c.beneficios)}</article>`).join('')}</div>` : ''}
      ${g.secoes.length ? `<p class="pg-tit">Como funciona</p>${secoesHtml(g.secoes)}` : ''}
      ${g.dicas.length ? `<p class="pg-tit">Dicas</p>${listaHtml(g.dicas, 'pg-dicas')}` : ''}`;
    const [ano, mes, dia] = (g.atualizado || '').split('-');
    $('#pg-conferido').textContent = ano ? `Atualizado em ${dia}/${mes}/${ano}. Regras mudam: confira no site do programa.` : '';
  }
  (async () => {
    try {
      guiasMilhas = await (await fetch('dados/guias-milhas.json', { cache: 'no-cache' })).json();
    } catch (e) { return; } // ainda sem o arquivo: a página mostra o aviso
    const lista = guiasMilhas.programas || [];
    $('#pg-atalhos').innerHTML = lista.map(g => `<button type="button" data-v="${esc(g.url)}" aria-pressed="false">${esc(g.assunto)}</button>`).join('');
    mostrarPrograma();
    mostrarSalas();
  })();
  $('#pg-atalhos').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    programaAtual = b.dataset.v; mostrarPrograma();
  });

  function mostrarSalas() {
    if (!salas) return;
    const busca = norm(filtroSala.busca);
    const aeros = salas.aeroportos.map(a => ({ ...a, salas: a.salas.filter(s =>
      (!filtroSala.aero || a.iata === filtroSala.aero) &&
      (!filtroSala.acesso || s.acessos.includes(filtroSala.acesso)) &&
      (!busca || norm([a.iata, a.cidade, s.nome, s.terminal].join(' ')).includes(busca))) })).filter(a => a.salas.length);
    $('#salas-lista').innerHTML = aeros.map(a => `<section class="salas-aero">
        <h3><b>${esc(a.iata)}</b>${esc(a.cidade)}<small>${a.salas.length} ${a.salas.length === 1 ? 'sala' : 'salas'}</small></h3>
        ${guiaDaSala(a.iata)}
        <ul class="salas-grade">${a.salas.map(s => `<li class="${s.fechada ? 'fechada' : ''}">
          <p class="sala-term">${esc(s.terminal)}${s.fechada ? ' · fechada agora' : s.aviso ? ` · ${esc(s.aviso)}` : ''}</p>
          <p class="sala-nome">${esc(s.nome)}</p>
          ${s.onde ? `<p class="sala-onde">${esc(s.onde)}</p>` : ''}
          ${s.horario ? `<p class="sala-hora">🕒 ${esc(s.horario)}</p>` : ''}
          ${(s.itens || []).length ? `<p class="sala-itens">${s.itens.map(x => `<span>${esc(x)}</span>`).join('')}</p>` : ''}
          ${s.preco ? `<p class="sala-preco">Avulso: ${esc(s.preco)}</p>` : ''}
          ${s.acessos.length ? `<p class="sala-acessos">${s.acessos.map(c => `<span class="ac-${esc(c)}">${esc(ACESSO_SALA[c] || c)}</span>`).join('')}</p>` : ''}
        </li>`).join('')}</ul>
      </section>`).join('');
    $('#salas-vazio').hidden = !!aeros.length || !!salasConvite(busca);
    $('#salas-mais').innerHTML = salasConvite(busca);
    if (aeros.length) $('#salas-vazio').hidden = true;
    $('#salas-aeroportos').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === filtroSala.aero)));
  }
  // Visitante vê os aeroportos do Brasil; a lista completa (~180 aeroportos no mundo) vem do servidor só para assinante.
  let salasPublicas = null, salasCompletas = false;
  function salasConvite(busca) {
    if (salasCompletas || !salasPublicas || !salasPublicas.totalAssinantes) return '';
    const mais = Object.entries(salasPublicas.maisAssinantes || {});
    const achou = busca ? mais.filter(([i, [c]]) => norm(i + ' ' + c).includes(busca)) : [];
    const [na, ns] = salasPublicas.totalAssinantes;
    const txt = achou.length
      ? `${achou.slice(0, 3).map(([i, [c, n]]) => `<b>${esc(i)}</b> ${esc(c)}: ${n} ${n === 1 ? 'sala' : 'salas'}`).join(' · ')}${achou.length > 3 ? ` e mais ${achou.length - 3} aeroportos` : ''}. A lista completa é para assinantes.`
      : `Assinantes veem <b>${ns.toLocaleString('pt-BR')} salas em ${na} aeroportos</b> pelo mundo, com horário, onde fica, como entrar e o que tem em cada uma.`;
    return `<div class="salas-convite"><p>${txt}</p><a class="cta cta-a" href="#assinar">Assinar</a></div>`;
  }
  async function salasDoAssinante() {
    if (salasCompletas || !(window.oammlAssinatura && window.oammlAssinatura.ativo) || !window.oammlToken) return;
    try {
      const r = await fetch(`${SERVIDOR_ASSINATURA}/salas`, { headers: { authorization: `Bearer ${await window.oammlToken()}` } });
      if (!r.ok) return;
      const d = await r.json();
      if (!d.aeroportos || !d.aeroportos.length) return;
      salasCompletas = true;
      salas = { ...salasPublicas, aeroportos: d.aeroportos };
      mostrarSalas();
    } catch (e) { /* fica com a lista pública */ }
  }
  document.addEventListener('assinatura', salasDoAssinante);
  async function desenharSalas() {
    try {
      salas = salasPublicas = await (await fetch('dados/salas.json')).json();
      $('#salas-aeroportos').innerHTML = `<button type="button" data-v="" aria-pressed="true">Todos</button>` +
        salas.aeroportos.map(a => `<button type="button" data-v="${esc(a.iata)}" aria-pressed="false" title="${esc(a.cidade)}">${esc(a.iata)}</button>`).join('');
      const [ano, mes, dia] = salas.conferido.split('-');
      $('#salas-conferido').textContent = `Conferido em ${dia}/${mes}/${ano}.`;
      mostrarSalas();
      salasDoAssinante();
    } catch (e) { erroFonte('#salas'); }
  }
  $('#salas-busca').addEventListener('input', e => { filtroSala.busca = e.target.value; mostrarSalas(); });
  $('#salas-acesso').addEventListener('change', e => { filtroSala.acesso = e.target.value; mostrarSalas(); });
  $('#salas-aeroportos').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    filtroSala.aero = b.dataset.v; mostrarSalas();
  });
  desenharSalas();

  // Telefones das companhias e programas: planilha do Felipe (Nome, Telefone),
  // lida ao vivo; se o Google não responder, vale a cópia em dados/contatos.csv.
  const URL_CONTATOS = 'https://docs.google.com/spreadsheets/d/1i6xbxNXBqKnGIJCXnQpQpRY0n2BQdjZDnP82fECtirs/export?format=csv&gid=0';
  let contatos = [];
  function lerCsv(txt) {
    const linhas = [];
    let campo = '', linha = [], aspas = false;
    for (let i = 0; i < txt.length; i++) {
      const c = txt[i];
      if (aspas) {
        if (c === '"' && txt[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c;
      } else if (c === '"') aspas = true;
      else if (c === ',') { linha.push(campo); campo = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
      else campo += c;
    }
    if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
    return linhas;
  }
  // Link de ligar (ou de WhatsApp) a partir do número como está na planilha.
  function linkTelefone(nome, tel) {
    const d = tel.replace(/\D/g, '');
    if (/whats/i.test(nome)) return { href: `https://wa.me/${d}`, zap: true };
    // DDD + número (10 ou 11 dígitos, sem 0800/0300/4003...) ganha o +55.
    const ddd = /^[1-9][1-9]\d{8,9}$/.test(d) && !/^(300|400|800)/.test(d);
    return { href: `tel:${ddd ? '+55' + d : d}`, zap: false };
  }
  function montarContatos(txt) {
    const linhas = lerCsv(txt).slice(1).filter(l => (l[0] || '').trim() && (l[1] || '').trim());
    const grupos = new Map();
    for (const [nomeBruto, tel] of linhas) {
      // "TAP - SAC para..." e "Iberia (WhatsApp)" ficam junto da TAP e da Iberia.
      const nomeLimpo = nomeBruto.trim();
      const [base, ...resto] = nomeLimpo.split(/\s+-\s+|\s*\(/);
      const chave = norm(base.replace(/\s+Brasil$/i, ''));
      if (!grupos.has(chave)) grupos.set(chave, { nome: base.replace(/\s+Brasil$/i, '').trim(), numeros: [] });
      const digitos = tel.replace(/\D/g, '').replace(/^0+/, '');
      if (grupos.get(chave).numeros.some(n => n.tel.replace(/\D/g, '').replace(/^0+/, '') === digitos)) continue; // já veio da planilha
      grupos.get(chave).numeros.push({ tel: tel.trim(), rotulo: resto.join(' ').replace(/\)$/, '').trim(), ...linkTelefone(nomeLimpo, tel) });
    }
    return [...grupos.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }
  // Ícone de app de cada empresa (os mesmos dos stories); sem ícone, as iniciais num quadradinho.
  const ICONE_CONTATO = [[/latam/, 'latam'], [/smiles/, 'smiles'], [/azul/, 'azul'], [/^tap\b/, 'tap'], [/air canada|aeroplan/, 'aeroplan'],
    [/american|aadvantage/, 'aadvantage'], [/air france|klm|flying blue/, 'flyingblue'], [/british|iberia|avios/, 'avios'],
    [/livelo/, 'livelo'], [/esfera/, 'esfera'], [/^gol\b/, 'gol'], [/aerolineas/, 'aerolineas'], [/aeromexico/, 'aeromexico'],
    [/air europa/, 'aireuropa'], [/avianca/, 'avianca'], [/^copa\b/, 'copa'], [/^delta\b/, 'delta'], [/emirates/, 'emirates'],
    [/lufthansa/, 'lufthansa'], [/qatar/, 'qatar'], [/turkish/, 'turkish'], [/^united\b/, 'united'], [/virgin/, 'virgin'], [/accor/, 'accor']];
  const TOPO_CONTATOS = ['latam', 'smiles', 'azul', 'tap', 'livelo', 'esfera', 'gol'];
  const GRUPOS_CONTATOS = [['top', 'Mais procurados'], ['aerea', 'Companhias aéreas'], ['pontos', 'Programas de pontos'], ['vip', 'Atendimento VIP']];
  const tipoContato = n => /diamante|platinum|black|elite|executive club/.test(n) ? 'vip'
    : /^(all accor|esfera|livelo|pagol|smiles|azul fidelidade|latam pass|iupp|km de vantagens|dotz|meliuz)/.test(n) ? 'pontos' : 'aerea';
  function iconeContato(nome) {
    const n = norm(nome).toLowerCase();
    const i = ICONE_CONTATO.find(([re]) => re.test(n));
    if (i) return `<img class="ct-ico" src="img/programas/app/${i[1]}.webp" alt="" width="40" height="40" loading="lazy">`;
    const ini = nome.replace(/[^A-Za-zÀ-ú ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase();
    return `<span class="ct-ico ct-ini" aria-hidden="true">${esc(ini)}</span>`;
  }
  // Número no mesmo formato para todos, o link certo e a etiqueta do tipo de linha.
  function formatarTel(n) {
    let d = n.tel.replace(/\D/g, '');
    if (n.zap) {
      return { texto: `+${n.tel.replace(/^\+/, '').trim()}`, href: n.href, tags: ['WhatsApp'] };
    }
    if (/^(800|300|500)\d{7}$/.test(d)) d = '0' + d; // "8006432800" na planilha = 0800 643 2800
    if (/^0(800|300|500)\d{7}$/.test(d)) return { texto: `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`, href: `tel:${d}`, tags: [d.startsWith('0800') ? 'grátis' : ''].filter(Boolean) };
    if (/^[34]00\d{5}$/.test(d)) return { texto: `${d.slice(0, 4)}-${d.slice(4)}`, href: `tel:${d}`, tags: ['capitais'] };
    if (/^[1-9][1-9]\d{8,9}$/.test(d)) {
      const r = d.slice(2);
      return { texto: `(${d.slice(0, 2)}) ${r.slice(0, r.length - 4)}-${r.slice(-4)}`, href: `tel:+55${d}`, tags: /^[34]00\d{5}$/.test(r) ? ['capitais'] : [] };
    }
    return { texto: n.tel, href: n.href, tags: [] }; // formato diferente: mostra como está na planilha
  }
  const minus = s => norm(s).toLowerCase();
  let grupoContatos = 'todos';
  function mostrarContatos() {
    const busca = norm($('#contatos-busca').value);
    const lista = contatos.filter(c => !busca || norm(c.nome + ' ' + c.numeros.map(n => n.rotulo).join(' ')).includes(busca));
    const cartao = c => `<li>
        <div class="ct-topo">${iconeContato(c.nome)}<h3>${esc(c.nome)}</h3></div>
        <ul>${c.numeros.map(n => { const f = formatarTel(n); return `<li><a class="${n.zap ? 'zap' : ''}" href="${esc(f.href)}" data-tel="${esc(f.texto)}"${n.zap ? ' target="_blank" rel="noopener"' : ''}><span class="ct-num">${esc(f.texto)}</span>${f.tags.map(t => `<em class="ct-tag${t === 'grátis' ? ' gratis' : ''}">${esc(t)}</em>`).join('')}</a>${n.rotulo && !/^whats/i.test(n.rotulo) ? `<small>${esc(n.rotulo)}</small>` : ''}</li>`; }).join('')}</ul>
      </li>`;
    const blocos = [];
    if (busca) blocos.push(['', lista]);
    else {
      const topo = TOPO_CONTATOS.map(t => lista.find(c => minus(c.nome) === t)).filter(Boolean);
      for (const [id, titulo] of GRUPOS_CONTATOS) {
        if (grupoContatos !== 'todos' && grupoContatos !== id) continue;
        const itens = id === 'top' ? topo : lista.filter(c => tipoContato(minus(c.nome)) === id && (grupoContatos === id || !topo.includes(c)));
        if (itens.length) blocos.push([titulo, itens]);
      }
    }
    $('#lista-contatos').innerHTML = blocos.map(([titulo, itens]) =>
      `${titulo ? `<li class="ct-grupo"><h3>${esc(titulo)}</h3></li>` : ''}${itens.map(cartao).join('')}`).join('');
    $('#contatos-vazio').hidden = !!lista.length || !contatos.length;
  }
  $('#contatos-filtros').addEventListener('click', e => {
    const b = e.target.closest('button[data-grupo]');
    if (!b) return;
    grupoContatos = b.dataset.grupo;
    document.querySelectorAll('#contatos-filtros button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    mostrarContatos();
  });
  // No computador o "tel:" não liga: o clique copia o número e avisa.
  $('#lista-contatos').addEventListener('click', async e => {
    const a = e.target.closest('a[data-tel]');
    if (!a || a.classList.contains('zap') || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    e.preventDefault();
    try { await navigator.clipboard.writeText(a.dataset.tel); } catch (er) { return; }
    a.classList.add('copiado');
    setTimeout(() => a.classList.remove('copiado'), 1600);
  });
  async function desenharContatos() {
    // Números que ainda não estão na planilha (dados/contatos-extra.csv): entram junto, sem repetir os que já estão lá.
    let extra = '';
    try { const r = await fetch('dados/contatos-extra.csv', { cache: 'no-store' }); if (r.ok) extra = (await r.text()).replace(/^[^\n]*\n/, ''); } catch (e) { /* sem extras */ }
    for (const url of [URL_CONTATOS, 'dados/contatos.csv']) {
      try {
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) continue;
        const txt = await r.text();
        if (!montarContatos(txt).length) continue;
        contatos = montarContatos(`${txt.replace(/\s*$/, '')}\n${extra}`);
        break;
      } catch (e) { /* tenta a cópia */ }
    }
    $('#contatos').hidden = !contatos.length;
    mostrarContatos();
  }
  $('#contatos-busca').addEventListener('input', mostrarContatos);

  // Calendário de oportunidades: planilha do Felipe em grade (nome do mês e,
  // logo abaixo, as datas do mês numa célula, separadas por linha em branco).
  const URL_DATAS = 'https://docs.google.com/spreadsheets/d/1AYr5xj9Ydud3Y5onEEEb-k6QfwEU7JZyZyLszyn-iOA/export?format=csv&gid=0';
  const MESES = ['JANEIRO', 'FEVEREIRO', 'MARCO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO'];
  function montarCalendario(txt) {
    const g = lerCsv(txt), meses = MESES.map(() => []);
    g.forEach((linha, i) => linha.forEach((cel, j) => {
      const m = MESES.indexOf(norm(cel));
      if (m < 0) return;
      // As datas ficam na primeira célula preenchida abaixo do nome do mês.
      for (let k = i + 1; k < Math.min(g.length, i + 6); k++) {
        const v = (g[k][j] || '').trim();
        if (MESES.includes(norm(v))) break;
        if (v) { meses[m] = v.split(/\n\s*\n/).map(t => t.replace(/\s+/g, ' ').trim()).filter(Boolean); break; }
      }
    }));
    return meses.map(itens => itens.map(t => {
      const d = t.match(/^Dias?\s+(\d{1,2}(?:\s*(?:e|a|,)\s*\d{1,2})*)\s*[-–]\s*(.+)$/i);
      return d ? { dia: d[1].replace(/\s+/g, ' '), texto: d[2], primeiro: +d[1].match(/\d+/)[0] } : { dia: '', texto: t, primeiro: 0 };
    }));
  }
  // Feriados nacionais calculados para o ano (os móveis a partir da Páscoa). Sexta ou segunda = feriadão;
  // terça ou quinta = dá para emendar (ponte). Carnaval e Corpus Christi são ponto facultativo na maior parte do país.
  // (usa a pascoa() de "Quando emitir")
  function feriadosDoMes(ano, mes) {
    const p = pascoa(ano), mais = n => new Date(p.getFullYear(), p.getMonth(), p.getDate() + n);
    const lista = [[new Date(ano, 0, 1), 'Confraternização Universal'], [mais(-48), 'Carnaval (segunda)', 'ponto facultativo'], [mais(-47), 'Carnaval (terça)', 'ponto facultativo'],
      [mais(-2), 'Sexta-feira Santa'], [new Date(ano, 3, 21), 'Tiradentes'], [new Date(ano, 4, 1), 'Dia do Trabalho'], [mais(60), 'Corpus Christi', 'ponto facultativo'],
      [new Date(ano, 8, 7), 'Independência do Brasil'], [new Date(ano, 9, 12), 'Nossa Senhora Aparecida'], [new Date(ano, 10, 2), 'Finados'],
      [new Date(ano, 10, 15), 'Proclamação da República'], [new Date(ano, 10, 20), 'Dia da Consciência Negra'], [new Date(ano, 11, 25), 'Natal']];
    const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
    return lista.filter(([d]) => d.getMonth() === mes).map(([d, nome, tipo]) => {
      const s = d.getDay(), carnaval = /Carnaval/.test(nome);
      return { dia: d.getDate(), nome, tipo: tipo || '', semana: SEMANA[s],
        selo: carnaval ? (nome.includes('segunda') ? 'feriadão' : '') : s === 1 || s === 5 ? 'feriadão' : s === 2 || s === 4 ? 'dá ponte' : '' };
    }).sort((a, b) => a.dia - b.dia);
  }
  async function desenharCalendario() {
    let meses = null;
    for (const url of [URL_DATAS, 'dados/datas.csv']) {
      try {
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) continue;
        const m = montarCalendario(await r.text());
        if (m.some(x => x.length)) { meses = m; break; }
      } catch (e) { /* tenta a cópia */ }
    }
    if (!meses) return;
    const hoje = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    const mesAtual = hoje.getMonth(), diaHoje = hoje.getDate();
    const nomeMes = m => new Date(2000, m, 1).toLocaleDateString('pt-BR', { month: 'long' });
    const anoAtual = hoje.getFullYear();
    $('#lista-calendario').innerHTML = MESES.map((_, n) => (mesAtual + n) % 12).map(m => {
      const agora = m === mesAtual;
      const feriados = feriadosDoMes(m < mesAtual ? anoAtual + 1 : anoAtual, m).map(f => {
        const passou = agora && f.dia < diaHoje;
        return `<li class="feriado${passou ? ' passou' : ''}"><b>${f.dia}</b><span>${esc(f.nome)} <small>${esc(f.semana)}${f.tipo ? ` · ${esc(f.tipo)}` : ''}</small>${f.selo ? `<em class="${f.selo === 'feriadão' ? 'longo' : 'ponte'}">${f.selo}</em>` : ''}</span></li>`;
      }).join('');
      const itens = feriados + meses[m].map(x => {
        const passou = agora && x.primeiro && x.primeiro < diaHoje;
        const falta = agora && x.primeiro ? x.primeiro - diaHoje : -1;
        const aviso = falta === 0 ? 'hoje' : falta > 0 && falta <= 7 ? `em ${falta} dia${falta > 1 ? 's' : ''}` : '';
        return `<li class="${passou ? 'passou' : ''}"><b>${x.dia ? esc(x.dia) : 'mês'}</b><span>${esc(x.texto)}${aviso ? `<em>${aviso}</em>` : ''}</span></li>`;
      }).join('');
      return `<li class="${agora ? 'agora' : ''}">
          <h4>${esc(nomeMes(m))}${agora ? '<span>Este mês</span>' : ''}</h4>
          ${itens ? `<ul>${itens}</ul>` : '<p class="sem">Sem data marcada.</p>'}
        </li>`;
    }).join('');
    $('#calendario').hidden = false;
  }

  // Quanto pagar numa passagem: planilha do Felipe, aba em reais (gid=0) e aba MILHAS.
  const ID_QUANTO = '1UVCaLldcH1CfOJNFmZPlXzCmijKxePTPArduYoKscW8';
  const FONTES_QUANTO = {
    // Reais: desde 26/11/2026 a tabela do site vem primeiro (valores novos por região); a planilha fica de reserva.
    reais: ['dados/precos-reais.csv', `https://docs.google.com/spreadsheets/d/${ID_QUANTO}/export?format=csv&gid=0`],
    milhas: [`https://docs.google.com/spreadsheets/d/${ID_QUANTO}/gviz/tq?tqx=out:csv&headers=0&sheet=MILHAS`, 'dados/precos-milhas.csv'],
  };
  const NIVEIS = { TOP: 'top', OTIMO: 'otimo', BOM: 'bom', NORMAL: 'normal', ACIMA: 'acima', CARO: 'caro', 'NAO COMPRE': 'nao', 'CARO DEMAIS': 'nao' };
  const quanto = { tipo: 'reais', reais: [], reaisExe: [], eco: [], exe: [] };
  const limpa = t => String(t || '').replace(/\s+/g, ' ').trim();
  async function lerFonte(urls) {
    for (const url of urls) {
      try {
        const r = await fetch(url, { cache: 'no-store' });
        if (r.ok) { const g = lerCsv(await r.text()); if (g.length > 2) return g; }
      } catch (e) { /* tenta a cópia */ }
    }
    return [];
  }
  // Acha a linha "CONTINENTE ..." e lê as colunas de nível (TOP, ÓTIMO, NORMAL, CARO) de cada bloco.
  function lerTabela(g, inicioCol, padrao) {
    const h = g.findIndex(l => norm(l[0]) === 'CONTINENTE');
    if (h < 0) return [];
    const cab = g[h].map(c => NIVEIS[norm(c)]);
    const cols = padrao.map((nivel, i) => ({ col: inicioCol + i, nivel: cab[inicioCol + i] || nivel }));
    const vistos = new Set();
    return g.slice(h + 1).filter(l => limpa(l[0]) && limpa(l[1])).map(l => ({
      continente: limpa(l[0]), linha: l,
    })).filter(x => { const k = x.linha.join('|'); if (vistos.has(k)) return false; vistos.add(k); return true; })
      .map(x => ({ continente: x.continente, linha: x.linha, cols }));
  }
  function montarQuanto(reais, milhas) {
    quanto.reais = lerTabela(reais, 3, ['top', 'otimo', 'bom', 'normal', 'acima', 'nao']).map(({ continente, linha, cols }) => {
      const pais = limpa(linha[1]), cidade = limpa(linha[2]);
      const temCidade = cidade && cidade !== '-';
      return { continente, destino: temCidade ? cidade : pais, sub: temCidade && pais !== cidade ? pais : '',
        valores: cols.map(c => ({ nivel: c.nivel, itens: [limpa(linha[c.col])] })) };
    });
    const vezes = x => ([x.sub, x.destino].some(n => /^(EUA|Canadá)$/.test(n)) ? 3 : 2.5);
    const multiplicar = (t, k) => { const m = /R\$\s?([\d.]+)(?:,\d+)?(\+?)/.exec(t || ''); if (!m) return t;
      const v = Math.round(Number(m[1].replace(/\./g, '')) * k / 50) * 50; return `R$ ${v.toLocaleString('pt-BR')}${m[2]}`; };
    quanto.reaisExe = quanto.reais.map(x => ({ ...x, valores: x.valores.map(v => ({ nivel: v.nivel, itens: v.itens.map(i => multiplicar(i, vezes(x))) })) }));
    const programas = t => String(t || '').split('\n').map(limpa).filter(x => x && x !== '-').map(x => {
      const m = x.match(/^([^:]+):\s*(.+)$/);
      return m ? { prog: m[1].trim(), valor: m[2].trim() } : { prog: '', valor: x };
    });
    const linhasMilhas = lerTabela(milhas, 2, ['top', 'otimo', 'normal', 'caro', 'top', 'normal', 'caro']);
    const destinoMilhas = linha => { const partes = String(linha[1]).split('\n').map(limpa).filter(Boolean); return partes.length > 1 ? { destino: partes.slice(1).join(' '), sub: partes[0] } : { destino: partes[0], sub: '' }; };
    quanto.eco = linhasMilhas.map(({ continente, linha, cols }) => ({ continente, ...destinoMilhas(linha),
      valores: cols.slice(0, 4).map(c => ({ nivel: c.nivel, itens: programas(linha[c.col]) })) }));
    quanto.exe = linhasMilhas.map(({ continente, linha, cols }) => ({ continente, ...destinoMilhas(linha),
      valores: cols.slice(4).map(c => ({ nivel: c.nivel, itens: programas(linha[c.col]) })) }))
      .filter(x => x.valores.some(v => v.itens.length));
  }
  const NOME_NIVEL = { top: 'Top', otimo: 'Ótimo', bom: 'Bom', normal: 'Normal', acima: 'Acima do normal', caro: 'Caro', nao: 'Caro demais' };
  // Sigla do aeroporto principal de cada cidade da planilha (países e regiões do Brasil ficam sem).
  const IATA_CIDADE = Object.fromEntries(Object.entries({
    'Londres': 'LHR', 'Amsterdã': 'AMS', 'Paris': 'CDG', 'Milão': 'MXP', 'Roma': 'FCO', 'Barcelona': 'BCN', 'Madri': 'MAD',
    'Lisboa': 'LIS', 'Frankfurt': 'FRA', 'Munique': 'MUC', 'Dubai': 'DXB', 'Pequim': 'PEK', 'Xangai': 'PVG', 'Hong Kong': 'HKG',
    'Nova Delhi': 'DEL', 'Bangkok': 'BKK', 'Tóquio': 'NRT', 'Singapura': 'SIN', 'Kuala Lumpur': 'KUL', 'La Paz': 'LPB',
    'Lima': 'LIM', 'Quito': 'UIO', 'Bogotá': 'BOG', 'Santiago': 'SCL', 'Buenos Aires': 'EZE', 'Punta del Este': 'PDP',
    'Montevidéu': 'MVD', 'Cidade do México': 'MEX', 'São Francisco': 'SFO', 'Los Angeles': 'LAX', 'Houston': 'IAH',
    'Atlanta': 'ATL', 'Fort Lauderdale': 'FLL', 'Miami': 'MIA', 'Orlando': 'MCO', 'Washington': 'IAD', 'Nova York': 'JFK',
    'Chicago': 'ORD', 'Dallas': 'DFW', 'Toronto': 'YYZ', 'San Juan': 'SJU', 'Cidade do Panamá': 'PTY', 'San José': 'SJO',
    'São Salvador': 'SAL', 'Santo Domingo': 'SDQ', 'Montego Bay': 'MBJ', 'Havana': 'HAV', 'Johanesburgo': 'JNB',
    'Joanesburgo': 'JNB', 'Cidade do Cabo': 'CPT', 'Fernando de Noronha': 'FEN',
  }).map(([c, i]) => [norm(c), i]));
  function mostrarQuanto() {
    const lista = quanto[quanto.tipo] || [];
    const busca = norm($('#quanto-busca').value);
    const vis = lista.filter(x => !busca || norm([x.destino, x.sub, x.continente, IATA_CIDADE[norm(x.destino)] || ''].join(' ')).includes(busca));
    const grupos = [];
    vis.forEach(x => { let g = grupos.find(y => y.nome === x.continente); if (!g) grupos.push(g = { nome: x.continente, itens: [] }); g.itens.push(x); });
    const niveis = lista[0] ? lista[0].valores.map(v => v.nivel) : [];
    const celula = v => {
      if (!v.itens.length || !v.itens[0]) return `<td class="c-${v.nivel}">–</td>`;
      if (quanto.tipo.startsWith('reais')) return `<td class="c-${v.nivel}">${esc(v.itens[0].replace(/,00$/, ''))}</td>`;
      return `<td class="c-${v.nivel}"><ul>${v.itens.map(i => `<li>${i.prog ? `<b>${esc(i.prog)}</b>` : ''}${esc(i.valor)}</li>`).join('')}</ul></td>`;
    };
    $('#quanto-tabelas').innerHTML = grupos.map(g => `<div class="quanto-grupo">
        <h3>${esc(g.nome)}</h3>
        <div class="quanto-rolar"><table class="quanto-tab">
          <thead><tr><th>Destino</th>${niveis.map(n => `<th><span class="n-${n}">${NOME_NIVEL[n]}</span></th>`).join('')}</tr></thead>
          <tbody>${g.itens.map(x => `<tr><th>${IATA_CIDADE[norm(x.destino)] ? `<b class="quanto-iata">${IATA_CIDADE[norm(x.destino)]}</b>` : ''}${esc(x.destino)}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</th>${x.valores.map(celula).join('')}</tr>`).join('')}</tbody>
        </table></div>
      </div>`).join('');
    $('#quanto-vazio').hidden = !!vis.length || !lista.length;
    $('#quanto-tipo').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tipo === quanto.tipo)));
    document.querySelectorAll('.quanto-legenda[data-legenda]').forEach(l => { l.hidden = l.dataset.legenda !== (quanto.tipo.startsWith('reais') ? 'reais' : 'milhas'); });
    const notaExe = $('#quanto-nota-exe'); if (notaExe) notaExe.hidden = quanto.tipo !== 'reaisExe';
  }
  async function desenharQuanto() {
    const [reais, milhas] = await Promise.all([lerFonte(FONTES_QUANTO.reais), lerFonte(FONTES_QUANTO.milhas)]);
    montarQuanto(reais, milhas);
    if (!quanto.reais.length && !quanto.eco.length) { erroFonte('#quanto'); return; }
    if (!quanto.reais.length) quanto.tipo = 'eco';
    mostrarQuanto();
    aplicarContextoViagem('quanto');
  }
  $('#quanto-tipo').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { quanto.tipo = b.dataset.tipo; mostrarQuanto(); } });
  $('#quanto-busca').addEventListener('input', mostrarQuanto);

  function desenharPrecos() {
    const P = window.PRECO_MILHAS;
    if (!P || !P.length) { erroFonte('#comprar'); return; }
    // Do milheiro mais barato ao mais caro; a régua mostra onde cada preço fica entre R$ 0 e o maior da lista.
    const faixa = t => { const n = String(t).match(/\d+/g) || []; return n.length ? [+n[0], +(n[1] || n[0])] : [0, 0]; };
    const lista = P.map(p => ({ ...p, f: faixa(p.preco) })).sort((a, b) => (/^R\$/.test(b.preco.trim()) - /^R\$/.test(a.preco.trim())) || a.f[0] - b.f[0] || a.f[1] - b.f[1]);
    const emReais = p => /^R\$/.test(p.preco.trim());
    const teto = Math.max(...lista.filter(emReais).map(p => p.f[1])) * 1.05 || 1;
    const aberto = p => /ou menos/i.test(p.preco);
    if ($('#precos-data') && window.PRECO_MILHAS_DATA) $('#precos-data').textContent = `Preços revisados em ${window.PRECO_MILHAS_DATA.split('-').reverse().join('/')}. Promoções mudam toda semana: compare sempre com o preço da loja na hora da compra.`;
    $('#precos').innerHTML = lista.map(p => {
      const ini = aberto(p) ? 0 : p.f[0], fim = p.f[1];
      return `<li style="--ini:${(ini / teto * 100).toFixed(1)}%;--fim:${(fim / teto * 100).toFixed(1)}%">
        ${p.icone ? `<img class="preco-ico" src="img/programas/app/${esc(p.icone)}.webp" alt="" width="52" height="52" loading="lazy">`
          : `<span class="preco-ico preco-ini" style="background:${esc(p.fundo)};color:${esc(p.tinta)}">${esc(p.nome.slice(0, 2))}</span>`}
        <div class="preco-nome"><b>${esc(p.nome)}</b><small>${esc(p.tipo || '')}</small>${refDe(p.nome) ? `<a data-viagem href="${esc(window.oammlNavegacao.url('calculadoras', { programa: p.nome }))}">Avaliar uma compra →</a>` : ''}</div>
        <div class="preco-valor"><b>${esc(aberto(p) ? `até R$ ${p.f[1]}` : p.preco.replace(/^R\$\s*/, 'R$ '))}</b><small>por 1.000</small></div>
        ${emReais(p) ? '<span class="preco-regua" aria-hidden="true"><i></i></span>' : '<span class="preco-regua sem" aria-hidden="true"></span>'}
      </li>`;
    }).join('');
  }

  function desenharParametros() {
    const calc = calculadora(estado.gasto);
    const val = ref => { try { return calc.valor(modelo.aba, ref); } catch (e) { return null; } };
    const linha = (a, b, sub) => `<div><dt>${esc(a)}${sub ? `<small>${esc(sub)}</small>` : ''}</dt><dd>${esc(b)}</dd></div>`;
    const titulo = (t, nota) => `<div class="grupo"><dt>${esc(t)}${nota ? `<small>${esc(nota)}</small>` : ''}</dt></div>`;
    let html = '';
    const dolar = modelo.refDolar && val(modelo.refDolar);
    if (ehNum(dolar)) html += linha(dolarAoVivo ? 'Dólar comercial (agora)' : 'Dólar', brl2.format(dolar));
    html += linha('Cartões comparados', inteiro.format(modelo.cartoes.length));

    const progs = modelo.milheiros.map(m => ({ nome: m.nome, v: val(m.ref), b: m.bonusRef ? val(m.bonusRef) : null })).filter(p => ehNum(p.v));
    html += titulo('Quanto vale o milheiro', 'Valor de 1.000 milhas usado para passar as milhas para reais.');
    for (const p of progs) html += linha(p.nome, brl2.format(p.v));

    html += titulo('Bônus de transferência na conta', 'Quando o cartão dá pontos (Livelo, Esfera…), a conta considera a transferência com este bônus.');
    const BC = window.BONUS_CONTA || {};
    for (const p of progs) {
      const chave = Object.keys(BC).find(k => norm(k) === norm(p.nome));
      if (chave && BC[chave] === null) continue; // programa que não precisa aparecer
      const b = chave ? BC[chave] : p.b;
      const bonus = ehNum(b) && b > 0 ? b : 0;
      const avios = /AVIOS/.test(norm(p.nome));
      const recebe = Math.round(10000 * (avios ? 0.5 : 1) * (1 + bonus));
      const exemplo = avios
        ? `Santander: 2 pontos = 1 Avios · 10 mil pontos = ${inteiro.format(recebe)} Avios`
        : `10 mil pontos = ${inteiro.format(recebe)} milhas`;
      html += linha(p.nome, bonus ? `${inteiro.format(bonus * 100)}%` : 'sem bônus', exemplo);
    }
    $('#parametros').innerHTML = html;
  }

  /* ---------- controles ---------- */

  const campo = $('#gasto'), faixa = $('#gasto-faixa'), campoRenda = $('#renda'), campoInvest = $('#investido');
  const passoMaisPerto = g => PASSOS.reduce((m, v, i) => Math.abs(v - g) < Math.abs(PASSOS[m] - g) ? i : m, 0);
  faixa.max = PASSOS.length - 1;

  function sincronizarControles(origem) {
    if (origem !== 'campo') campo.value = inteiro.format(estado.gasto);
    if (origem !== 'faixa') faixa.value = passoMaisPerto(estado.gasto);
    faixa.setAttribute('aria-valuetext', brl.format(estado.gasto));
    document.querySelectorAll('#atalhos button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === estado.gasto)));
    document.querySelectorAll('#recompensa button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === estado.recompensa)));
    $('#restritos').checked = estado.esconderRestritos;
    $('#sem-anuidade').checked = estado.semAnuidade;
    if (document.activeElement !== campoRenda) campoRenda.value = estado.renda ? inteiro.format(estado.renda) : '';
    if (document.activeElement !== campoInvest) campoInvest.value = estado.investido ? inteiro.format(estado.investido) : '';
  }

  let espera;
  function mudou(origem) {
    estado.limite = POR_PAGINA;
    sincronizarControles(origem);
    clearTimeout(espera);
    espera = setTimeout(() => { desenhar(); desenharParametros(); guardarPrefs(); }, 60);
  }

  const soDigitos = s => +String(s).replace(/\D/g, '') || 0;
  campo.addEventListener('input', () => {
    const g = Math.min(soDigitos(campo.value), 1e7);
    const fim = campo.selectionStart === campo.value.length;
    campo.value = g ? inteiro.format(g) : '';
    if (fim) campo.setSelectionRange(campo.value.length, campo.value.length);
    if (g > 0) { estado.gasto = g; mudou('campo'); }
  });
  campo.addEventListener('blur', () => { campo.value = inteiro.format(estado.gasto); });
  campo.addEventListener('focus', () => campo.select());
  faixa.addEventListener('input', () => { estado.gasto = PASSOS[+faixa.value]; mudou('faixa'); });
  $('#atalhos').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { estado.gasto = +b.dataset.v; mudou(); } });
  $('#recompensa').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { estado.recompensa = b.dataset.v; mudou(); } });
  $('#recompensa').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const bs = [...document.querySelectorAll('#recompensa button')];
    const i = (bs.findIndex(b => b.dataset.v === estado.recompensa) + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length;
    estado.recompensa = bs[i].dataset.v; bs[i].focus(); mudou();
  });
  campoRenda.addEventListener('input', () => {
    const v = soDigitos(campoRenda.value);
    campoRenda.value = v ? inteiro.format(v) : '';
    estado.renda = v || null; estado.verRestritos = estado.verAcimaRenda = false; mudou();
  });
  campoInvest.addEventListener('input', () => {
    const v = soDigitos(campoInvest.value);
    campoInvest.value = v ? inteiro.format(v) : '';
    estado.investido = v || null; mudou();
  });
  $('#ranking-mais').addEventListener('click', e => {
    if (e.target.dataset.acao === 'menos') {
      estado.limite = POR_PAGINA; desenhar();
      $('#ranking-sec').scrollIntoView({ block: 'start' });
    } else { estado.limite += POR_PAGINA; desenhar(); }
  });
  $('#restritos').addEventListener('change', e => { estado.esconderRestritos = e.target.checked; mudou(); });
  $('#sem-anuidade').addEventListener('change', e => { estado.semAnuidade = e.target.checked; mudou(); });

  // Barra do ranking: gasto (o mesmo do simulador), busca e filtros.
  const campoRk = $('#rk-gasto');
  campoRk.addEventListener('input', () => {
    const g = Math.min(soDigitos(campoRk.value), 1e7);
    campoRk.value = g ? inteiro.format(g) : '';
    if (g > 0) { estado.gasto = g; mudou(); }
  });
  campoRk.addEventListener('blur', () => { campoRk.value = inteiro.format(estado.gasto); });
  campoRk.addEventListener('focus', () => campoRk.select());
  $('#rk-busca').addEventListener('input', e => { filtroRk.busca = e.target.value; estado.limite = POR_PAGINA; desenhar(); });
  $('#rk-banco').addEventListener('change', e => { filtroRk.banco = e.target.value; estado.limite = POR_PAGINA; desenhar(); });
  $('#rk-bandeira').addEventListener('change', e => { filtroRk.bandeira = e.target.value; estado.limite = POR_PAGINA; desenhar(); });
  [['#rk-vip', 'vip'], ['#rk-cashback', 'cashback'], ['#rk-acelerador', 'acelerador']].forEach(([id, chave]) =>
    $(id).addEventListener('change', e => { filtroRk[chave] = e.target.checked; estado.limite = POR_PAGINA; desenhar(); }));
  $('#rk-sem-anuidade').addEventListener('change', e => { estado.semAnuidade = e.target.checked; mudou(); });
  $('#rk-filtros-btn').addEventListener('click', e => {
    const abrir = $('#rk-filtros').hidden;
    $('#rk-filtros').hidden = !abrir;
    e.currentTarget.setAttribute('aria-expanded', String(abrir));
  });

  /* ---------- cartões com isenção vitalícia ---------- */

  function desenharIsencao() {
    if (!modelo) return;
    const marcados = modelo.cartoes.filter(ehIsento);
    $('#isencao-resumo').textContent = marcados.length
      ? `${marcados.length} ${marcados.length === 1 ? 'cartão marcado' : 'cartões marcados'} · anuidade conta como zero`
      : 'Marque e veja se ainda vale usar ele';
    $('#isencao-chips').innerHTML = marcados.map(k =>
      `<button type="button" class="chip-isento" data-tirar="${esc(k.chave)}" aria-label="Tirar ${esc(k.nome)}">${esc(k.nome)} <span aria-hidden="true">×</span></button>`).join('');
    if ($('#isencao-painel').hidden) return;
    const busca = norm($('#isencao-busca').value);
    const lista = [...modelo.cartoes]
      .filter((k, i, a) => a.findIndex(o => o.chave === k.chave) === i)
      .filter(k => !busca || norm([k.nome, k.banco, k.programa, k.bandeira, k.tipo].join(' ')).includes(busca))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    $('#isencao-lista').innerHTML = lista.length ? lista.map(k => `<li><label>
        <input type="checkbox" data-isento="${esc(k.chave)}" ${ehIsento(k) ? 'checked' : ''}>
        ${cartaoVisual(k, 'mini')}
        <span><b>${esc(k.nome)}</b><small>${esc([[k.bandeira, k.tipo].filter(x => x && x !== '-').join(' '), k.acelerador && k.acelerador !== '-' ? k.acelerador : ''].filter(Boolean).join(' · '))}</small></span>
      </label></li>`).join('') : '<li class="nada">Nenhum cartão com esse nome.</li>';
  }
  function marcarIsento(chave, sim) {
    if (sim) estado.isentos.add(chave); else estado.isentos.delete(chave);
    desenharIsencao();
    mudou();
  }
  $('#isencao-abrir').addEventListener('click', () => {
    const painel = $('#isencao-painel');
    painel.hidden = !painel.hidden;
    $('#isencao-abrir').setAttribute('aria-expanded', String(!painel.hidden));
    desenharIsencao();
    if (!painel.hidden) $('#isencao-busca').focus();
  });
  $('#isencao-busca').addEventListener('input', desenharIsencao);
  document.addEventListener('change', e => {
    const c = e.target.closest('[data-isento]');
    if (c) marcarIsento(c.dataset.isento, c.checked);
  });

  function abrirCartao(id, rolar) {
    // Cartão que está depois dos que aparecem: abre a lista até ele.
    const pos = listaVisivel.findIndex(x => x.cartao.id === id);
    if (!document.getElementById(id) && pos >= estado.limite) { estado.limite = Math.ceil((pos + 1) / POR_PAGINA) * POR_PAGINA; desenhar(); }
    const li = document.getElementById(id);
    if (!li) return;
    const r = resultados.find(x => x.cartao.id === id);
    const abrir = !estado.abertos.has(id) || rolar;
    if (abrir) estado.abertos.add(id); else estado.abertos.delete(id);
    li.classList.toggle('aberto', abrir);
    li.querySelector('.item-linha').setAttribute('aria-expanded', String(abrir));
    const d = li.querySelector('.detalhe');
    d.hidden = !abrir;
    if (abrir && r) d.innerHTML = detalheHtml(r);
    if (rolar && paginaDe(li) !== paginaAtual) {
      history.pushState(null, '', '#ranking-sec');
      mostrarPagina('ranking-sec', false);
    }
    if (rolar) li.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  document.addEventListener('click', e => {
    const linha = e.target.closest('.item-linha');
    if (linha) { abrirCartao(linha.closest('.item').id); return; }
    const ab = e.target.closest('[data-abrir]');
    if (ab) { abrirCartao(ab.dataset.abrir, true); return; }
    const copiar = e.target.closest('[data-copiar]');
    if (copiar) {
      const ok = () => { const em = copiar.querySelector('em'); if (em) { em.textContent = 'copiado!'; setTimeout(() => { em.textContent = 'copiar'; }, 2000); } };
      navigator.clipboard?.writeText(copiar.dataset.copiar).then(ok, () => {
        const r = document.createRange(); r.selectNodeContents(copiar.querySelector('strong')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      });
      return;
    }
    const tirar = e.target.closest('[data-tirar]');
    if (tirar) { marcarIsento(tirar.dataset.tirar, false); return; }
    if (e.target.closest('[data-mostrar-restritos]')) { estado.esconderRestritos = false; estado.verRestritos = true; mudou(); return; }
    if (e.target.closest('[data-ver-acima]')) { estado.verAcimaRenda = true; mudou(); return; }
    if (e.target.id === 'mais-novidades') {
      const btn = e.target;
      btn.dataset.todas = btn.dataset.todas === '1' ? '0' : '1';
      desenharNovidades();
    }
  });

  function aplicarContextoViagem(pagina) {
    const c = window.oammlNavegacao?.contexto(pagina);
    if (!c) return;
    if (pagina === 'passagens') {
      Object.assign(filtroPassagem, { tipo: 'passagem', busca: c.origem, destino: c.destino, cidade: c.cidade, programa: programaPassagem({ programa: c.programa }), ordem: c.ordem === 'milhas' ? 'milhas' : '', cabine: ['eco','exe'].includes(c.cabine) ? c.cabine : '', escopo: ['nac','int'].includes(c.escopo) ? c.escopo : '', mes: /^\d{4}-\d{2}$/.test(c.mes || '') ? c.mes : '', todas: false });
      [['#passagens-busca','busca'],['#passagens-destino','destino'],['#passagens-cidade','cidade'],['#passagens-programa','programa'],['#passagens-ordem','ordem']].forEach(([id,k]) => { $(id).value = filtroPassagem[k]; });
      [['#passagens-escopo','escopo'],['#passagens-cabine','cabine']].forEach(([id,k]) => $(id).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset[k] === filtroPassagem[k]))));
      mostrarPassagens();
    }
    if (pagina === 'calculadoras' && (c.programa || c.origem)) {
      if (['Livelo','Esfera'].includes(c.origem)) { $('#cc-origem').value = c.origem; montarDestinosCompra(); }
      const chave = chaveRef(c.programa);
      ['#cc-destino','#ca-destino','#dm-programa'].forEach(id => {
        const campo = $(id); const opcao = [...campo.options].find(o => chaveRef(o.value) === chave);
        if (opcao) { campo.value = opcao.value; campo.dispatchEvent(new Event('change', { bubbles: true })); }
      });
    }
    if (pagina === 'radar') {
      $('#radar-origem').value = c.origem; $('#radar-destino').value = c.destino;
      $('#radar-cabine').value = ['eco','exe'].includes(c.cabine) ? c.cabine : '';
      $('#radar-programa').value = [...$('#radar-programa').options].find(o => OAMMLProgramas.normalizar(o.value) === OAMMLProgramas.normalizar(c.programa))?.value || '';
    }
    if (pagina === 'quanto') { $('#quanto-busca').value = c.destino || c.busca; mostrarQuanto(); }
    if (pagina === 'historico') { $('#hist-busca').value = [c.origem,c.destino].filter(Boolean).join(' '); $('#hist-cabine').value = c.cabine; }
    if (pagina === 'termometro' && termometro?.regioes?.length) {
      const destino = IATA_CIDADE[norm(c.destino)] || c.destino;
      const r = termometro.regioes.find(r => r.aeroportos.includes(destino));
      if (r) termo.regiao = r.id;
      if (['eco','exe'].includes(c.cabine)) termo.cabine = c.cabine;
      mostrarTermometro();
    }
  }

  document.addEventListener('transf', () => { if (location.hash === '#calculadoras') aplicarContextoViagem('calculadoras'); });

  // Cada aba do topo é uma página: mostra só as seções dela (data-pagina).
  // O endereço continua o mesmo; o #da-aba diz qual página abrir (dá para mandar o link).
  const abas = [...document.querySelectorAll('.tabs .menu-sub a')];
  new MutationObserver(() => { if (document.body.classList.contains('menu-recolhido')) document.querySelectorAll('details.menu-grupo').forEach(d => { d.open = true; }); })
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
  const paginas = [...document.querySelectorAll('[data-pagina]')];
  const TITULO = document.title;
  let paginaAtual = '';
  const paginaDe = el => (el && el.closest('[data-pagina]') || {}).dataset?.pagina;
  function mostrarPagina(alvo, rolar = true) {
    if (alvo && alvo.startsWith('rota/')) alvo = 'rota'; // #rota/GRU-MIA-economica: a página da rota
    if (alvo && alvo.startsWith('mapa/')) alvo = 'mapa'; // #mapa/GRU-LIS: mapa com origem e destino escolhidos
    const el = alvo && document.getElementById(alvo);
    const pagina = paginaDe(el) || 'inicio';
    paginaAtual = pagina;
    aplicarContextoViagem(pagina);
    // Páginas que juntam duas seções (ex.: Termômetro + Tabela de preços): o contexto também vale para a seção pedida.
    if (el && el.id && el.id !== pagina && el.hasAttribute('data-pagina')) aplicarContextoViagem(el.id);
    paginas.forEach(p => p.classList.toggle('fora', p.dataset.pagina !== pagina));
    let ativa = null;
    abas.forEach(a => {
      const ok = paginaDe(document.getElementById(a.getAttribute('href').slice(1))) === pagina;
      a.setAttribute('aria-current', String(ok));
      if (ok) ativa = a;
    });
    // página fora do menu (ex.: termos) usa o título dela
    const nome = ativa ? (ativa.querySelector('span') || ativa).textContent : (el && (el.closest('[data-pagina]').querySelector('h2') || {}).textContent);
    document.title = pagina === 'inicio' || !nome ? TITULO : `${nome} · Onde as Milhas Me Levam`;
    if (ativa) { const grupo = ativa.closest('details'); if (grupo) grupo.open = true; } // abre o grupo da página atual
    // Barra superior: grupo do menu / página atual.
    const grupoEl = ativa && ativa.closest('.menu-grupo');
    const grupoNome = grupoEl && !grupoEl.classList.contains('principal') ? (grupoEl.querySelector('.menu-grupo-btn') || {}).textContent || '' : '';
    if ($('#topo-pagina')) {
      $('#topo-grupo').textContent = pagina === 'inicio' ? '' : grupoNome.trim();
      $('#topo-barra').hidden = pagina === 'inicio' || !grupoNome.trim();
      $('#topo-pagina').textContent = pagina === 'inicio' ? 'Início' : (nome || '').trim();
    }
    abrirMenu(false);
    mostrarAtualizado(pagina);
    if (!rolar) return;
    const primeira = paginas.find(p => p.dataset.pagina === pagina);
    if (el && el !== primeira && el.id !== 'topo' && el.id !== pagina) el.scrollIntoView({ block: 'start' });
    else scrollTo(0, 0);
  }
  // "Atualizado ..." de cada página: a data do arquivo de dados dela no site.
  const ARQUIVO_DA_PAGINA = {
    passagens: 'dados/alertas.json', inicio: 'dados/alertas.json', guias: 'dados/guias.json', promocoes: 'dados/alertas.json', radar: 'dados/alertas.json', termometro: 'dados/termometro.json', guia: 'dados/guia.json',
    transferencias: 'dados/transferencias.json', novidades: 'dados/noticias.json',
    salas: 'dados/salas.json', programas: 'dados/guias-milhas.json', cadastros: 'dados/programas.json', bonus: 'dados/alertas.json', contatos: 'dados/contatos.csv'
  };
  const datasArquivo = {};
  function quandoTxt(d) {
    const dia = x => x.toLocaleDateString('pt-BR');
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');
    const ontem = new Date(Date.now() - 864e5);
    if (dia(d) === dia(new Date())) return `hoje às ${hora}`;
    if (dia(d) === dia(ontem)) return `ontem às ${hora}`;
    return `em ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`;
  }
  async function mostrarAtualizado(pagina) {
    const el = $('#atualizado');
    let d = null;
    if (pagina === 'simulador' || pagina === 'ranking' || pagina === 'como') d = planilhaLidaEm;
    else if (ARQUIVO_DA_PAGINA[pagina]) {
      const arq = ARQUIVO_DA_PAGINA[pagina];
      if (!(arq in datasArquivo)) {
        try {
          const r = await fetch(arq, { method: 'HEAD', cache: 'no-store' });
          const lm = r.headers.get('last-modified');
          datasArquivo[arq] = lm ? new Date(lm) : null;
        } catch (e) { datasArquivo[arq] = null; }
      }
      d = datasArquivo[arq];
    }
    if (pagina !== paginaAtual) return;
    el.hidden = !d || isNaN(d);
    if (!el.hidden) el.textContent = `${['simulador','ranking','como'].includes(pagina) ? 'Dados consultados' : 'Arquivo atualizado'} ${quandoTxt(d)}`;
    const em = $('#menu-atualizado');
    em.hidden = el.hidden;
    if (!el.hidden) em.textContent = el.textContent;
    const tp = $('#topo-atualizado');
    if (tp) { tp.hidden = el.hidden; if (!el.hidden) tp.textContent = el.textContent; }
  }

  // Calculadoras: contas simples com o valor de referência do milheiro (milheiros.js).
  const NOMES_MILHEIRO = { 'Smiles': 'Smiles', 'LATAM Pass': 'LATAM Pass', 'Azul Fidelidade': 'Azul Fidelidade', 'TAP': 'TAP Miles&Go', 'AA': 'AAdvantage', 'Avios': 'Avios (Iberia, British, Qatar)' };
  // Lê número no jeito brasileiro: "100.000" (ponto de milhar), "1.800,50" e "25,5" (vírgula decimal).
  // Sem vírgula, um ponto só é decimal quando não parece milhar ("1.5" da proporção, "25.50").
  function lerNumero(texto) {
    let s = String(texto || '').replace(/R\$|\s/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    const v = parseFloat(s);
    return isFinite(v) ? v : null;
  }
  const numCampo = id => lerNumero($(id).value);
  // Campos de pontos ganham o ponto de milhar enquanto a pessoa digita; os de reais ficam com centavos ao sair do campo.
  function formatarCampo(campo, final) {
    if (campo.dataset.num === 'milhar') {
      const digitos = campo.value.replace(/\D/g, '');
      const antes = campo.value.slice(0, campo.selectionStart ?? campo.value.length).replace(/\D/g, '').length;
      const novo = digitos ? inteiro.format(Number(digitos)) : '';
      if (novo === campo.value) return;
      campo.value = novo;
      if (document.activeElement === campo) {
        let pos = 0, vistos = 0;
        while (pos < novo.length && vistos < antes) { if (/\d/.test(novo[pos])) vistos++; pos++; }
        campo.setSelectionRange(pos, pos);
      }
    } else if (campo.dataset.num === 'reais' && final) {
      const v = lerNumero(campo.value);
      campo.value = v === null ? '' : v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
  }
  const emReais = v => brl2.format(v);
  // Resposta das calculadoras: números em cartões, veredito contra a nossa referência e a conta passo a passo.
  function respostaCalc(el, { numeros = [], veredito = null, texto = '', passos = [] }) {
    el.className = 'termo-resposta' + (veredito ? ` ${veredito.classe === 'barato' ? 'ok' : veredito.classe === 'caro' ? 'espera' : ''}` : '');
    el.innerHTML = `${veredito ? `<p class="cr-veredito ${veredito.classe}"><strong>${esc(veredito.selo)}</strong><span>${veredito.html}</span></p>` : ''}
      <div class="cr-numeros">${numeros.map(([rot, val, nota, classe]) => `<div class="${classe || ''}"><small>${esc(rot)}</small><b>${esc(val)}</b>${nota ? `<i>${esc(nota)}</i>` : ''}</div>`).join('')}</div>
      ${texto ? `<p class="cr-texto">${texto}</p>` : ''}
      ${passos.length ? `<details class="cr-passos"><summary>Ver a conta passo a passo</summary><ol>${passos.map(([a, b]) => `<li><span>${esc(a)}<b>${esc(b)}</b></span></li>`).join('')}</ol></details>` : ''}`;
  }
  // Barato (10% ou mais abaixo da referência), no preço (até 10% de diferença) ou caro.
  // Para quem paga (custo do milheiro), abaixo é bom; para quem usa milhas (quanto valem), acima é bom.
  function vereditoMilheiro(valor, ref, programa, usar = false) {
    if (!ref) return null;
    const dif = (valor - ref) / ref * 100, bom = usar ? dif >= 10 : dif <= -10, ruim = usar ? dif <= -10 : dif >= 10;
    const pct = `${decimal.format(Math.abs(dif))}% ${dif < 0 ? 'abaixo' : 'acima'} da nossa referência de ${emReais(ref)} para ${programa}`;
    return bom ? { classe: 'barato', selo: usar ? 'Use as milhas' : 'Barato', html: `${esc(pct)}.` }
      : ruim ? { classe: 'caro', selo: usar ? 'Pague em dinheiro' : 'Caro', html: `${esc(pct)}.` }
        : { classe: 'preco', selo: 'No preço', html: `${esc(pct)}: nem pechincha, nem roubada.` };
  }
  // Referência do milheiro (milheiros.js) pelo nome do programa de destino.
  const REF_PROGRAMA = [[/SMILES/, 'Smiles'], [/LATAM/, 'LATAM Pass'], [/AZUL/, 'Azul Fidelidade'], [/\bTAP\b/, 'TAP'], [/AADVANTAGE|AMERICAN/, 'AA'], [/IBERIA|BRITISH|QATAR|AVIOS/, 'Avios']];
  const chaveRef = nome => (REF_PROGRAMA.find(([re]) => re.test(norm(nome))) || [])[1];
  const refDe = nome => (window.MILHEIROS || {})[chaveRef(nome)];
  const proporcaoDe = t => { const m = /^\s*(\d+(?:,\d+)?)\s*:\s*1/.exec(t || ''); return m ? Number(m[1].replace(',', '.')) : null; };

  // Origens e destinos da página Transferências; enquanto ela não carrega, os programas da referência.
  function destinosDaOrigem() {
    const o = transf && transf.origens.find(x => x.nome === $('#cc-origem').value);
    // Fica de fora o destino restrito a um cartão ("1:1 só Centurion Bradesco"): a pessoa comum não consegue transferir.
    return o ? o.destinos.filter(d => proporcaoDe(d.proporcao) && !/(^|\s)só(\s|$)/i.test(d.proporcao)) : Object.keys(window.MILHEIROS || {}).map(k => ({ programa: NOMES_MILHEIRO[k] || k, proporcao: '1:1', bonus: '' }));
  }
  function montarDestinosCompra() {
    const atual = $('#cc-destino').value;
    const lista = destinosDaOrigem();
    $('#cc-destino').innerHTML = lista.map(d => `<option value="${esc(d.programa)}">${esc(d.programa)} · ${esc(d.proporcao.split(' ')[0])}${refDe(d.programa) ? '' : ' (sem referência)'}</option>`).join('');
    if (lista.some(d => d.programa === atual)) $('#cc-destino').value = atual;
    ajustarProporcao();
  }
  function ajustarProporcao() {
    const d = destinosDaOrigem().find(x => x.programa === $('#cc-destino').value);
    if (!d) return;
    $('#cc-prop').value = proporcaoDe(d.proporcao) || 1;
    $('#cc-prop-nota').textContent = [`${$('#cc-origem').value} → ${d.programa}: ${d.proporcao}`, d.bonus ? `bônus costuma ser ${d.bonus}` : ''].filter(Boolean).join(' · ');
  }
  function montarOrigensCompra() {
    if (!transf || !transf.origens) return;
    const atual = $('#cc-origem').value;
    $('#cc-origem').innerHTML = transf.origens.filter(o => o.destinos.some(d => proporcaoDe(d.proporcao)))
      .map(o => `<option${o.nome === atual ? ' selected' : ''}>${esc(o.nome)}</option>`).join('');
    montarDestinosCompra();
    calcCompra();
  }

  function calcCompra() {
    const destino = $('#cc-destino').value, ref = refDe(destino);
    const qtd = numCampo('#cc-qtd') || 10000, tabela = numCampo('#cc-preco'), desc = Math.min(100, numCampo('#cc-desc') || 0);
    const prop = numCampo('#cc-prop') || 1, bonus = numCampo('#cc-bonus') || 0;
    const el = $('#cc-resposta');
    if (!tabela) { el.className = 'termo-resposta'; el.textContent = 'Informe o preço de 1.000 pontos (sem desconto) e, se tiver, o desconto da promoção.'; return; }
    const pago = tabela * (1 - desc / 100), pedido = qtd / 1000 * pago;
    const base = qtd / prop, milhas = Math.round(base * (1 + bonus / 100));
    const final = pedido / milhas * 1000;
    respostaCalc(el, {
      veredito: vereditoMilheiro(final, ref, destino),
      numeros: [['Milheiro pago', emReais(pago), desc ? `${decimal.format(desc)}% de desconto` : 'sem desconto'], ['Valor do pedido', emReais(pedido), `${inteiro.format(qtd)} pontos`],
        ['Milhas no fim', inteiro.format(milhas), bonus ? `com ${decimal.format(bonus)}% de bônus` : 'sem bônus'], ['Milheiro final', emReais(final), 'cada 1.000 milhas, já com o bônus', 'final']],
      texto: ref ? '' : 'Ainda não temos referência de preço para esse programa: compare com o valor da passagem que você quer emitir.',
      passos: [['Preço de 1.000 pontos', emReais(tabela)], ...(desc ? [[`Menos ${decimal.format(desc)}% de desconto`, emReais(pago)]] : []),
        [`× ${inteiro.format(qtd)} pontos ÷ 1.000`, emReais(pedido)], [`${inteiro.format(qtd)} pontos ÷ ${decimal.format(prop)} (proporção)`, `${inteiro.format(Math.floor(base))} milhas`],
        ...(bonus ? [[`+ ${decimal.format(bonus)}% de bônus`, `${inteiro.format(milhas)} milhas`]] : []), [`${emReais(pedido)} ÷ ${inteiro.format(milhas)} milhas × 1.000`, emReais(final)]]
    });
  }
  function calcDinheiro() {
    const prog = $('#dm-programa').value, ref = (window.MILHEIROS || {})[prog], nome = NOMES_MILHEIRO[prog] || prog;
    const r = numCampo('#dm-reais'), m = numCampo('#dm-milhas'), t = numCampo('#dm-taxas') || 0;
    const meu = numCampo('#dm-meu'), n = Math.max(1, Math.min(9, Math.round(numCampo('#dm-pessoas') || 1)));
    const el = $('#dm-resposta');
    if (!r || !m) { el.className = 'termo-resposta'; el.textContent = 'Informe o preço em dinheiro e as milhas pedidas.'; return; }
    // Quanto cada 1.000 milhas "vale" nessa emissão; a decisão usa o que a pessoa pagou (ou a nossa referência).
    const vale = Math.max(0, (r - t) / m * 1000);
    const milheiro = meu || ref;
    const comMilhas = milheiro ? m / 1000 * milheiro + t : null;
    const dif = comMilhas != null ? (r - comMilhas) * n : null;
    const vez = n > 1 ? ` (${n} passageiros)` : '';
    const veredito = meu
      ? (vale >= meu ? { classe: 'barato', selo: 'Use as milhas', html: `Suas milhas custaram ${esc(emReais(meu))} o milheiro e aqui cada 1.000 vale ${esc(emReais(vale))}.` }
        : { classe: 'caro', selo: 'Pague em dinheiro', html: `Suas milhas custaram ${esc(emReais(meu))} o milheiro, mais do que os ${esc(emReais(vale))} que elas valem aqui.` })
      : vereditoMilheiro(vale, ref, nome, true);
    respostaCalc(el, {
      veredito,
      numeros: [['Cada 1.000 milhas valem', emReais(vale), 'nessa emissão'], ['Pagando em dinheiro', emReais(r * n), vez.trim()],
        ['Com milhas', comMilhas != null ? emReais(comMilhas * n) : `${inteiro.format(m)} + ${emReais(t)}`, milheiro ? `milheiro de ${emReais(milheiro)}${meu ? ' (o seu)' : ' (referência)'} + taxas` : ''],
        ...(dif != null ? [[dif >= 0 ? 'Você economiza usando milhas' : 'Você economiza pagando em dinheiro', emReais(Math.abs(dif)), vez.trim(), 'final']] : [])],
      texto: dif == null ? '' : dif >= 0
        ? `Usar as milhas sai ${esc(emReais(Math.abs(dif)))} mais barato${esc(vez)}. Confira se há assento em milhas para todos na mesma data.`
        : `Pagar em dinheiro sai ${esc(emReais(Math.abs(dif)))} mais barato${esc(vez)}: guarde as milhas para uma emissão que renda mais.`,
      passos: [['Preço em dinheiro', emReais(r)], ['Menos as taxas da emissão com milhas', emReais(r - t)], [`÷ ${inteiro.format(m)} milhas × 1.000`, emReais(vale)],
        ...(milheiro ? [[`Milhas a ${emReais(milheiro)} o milheiro + taxas`, emReais(comMilhas)], ['Diferença por pessoa', emReais(r - comMilhas)]] : []),
        ...(n > 1 && dif != null ? [[`× ${n} passageiros`, emReais(Math.abs(dif))]] : []),
        ...(ref && !meu ? [[`Nossa referência para ${nome}`, emReais(ref)]] : [])]
    });
  }
  // Atalho dos cartões de passagem: abre esta calculadora com o programa, as milhas e a taxa (quando houver) preenchidos;
  // a pessoa só digita o preço em dinheiro do mesmo voo, no mesmo dia.
  window.oammlCompararDinheiro = (programa, milhas, taxa) => {
    const chave = chaveRef(programa);
    if (chave && [...$('#dm-programa').options].some(o => o.value === chave)) $('#dm-programa').value = chave;
    $('#dm-milhas').value = milhas ? inteiro.format(milhas) : '';
    $('#dm-taxas').value = taxa ? taxa.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
    $('#dm-reais').value = '';
    location.hash = '#calculadoras';
    const aba = $(`#calc-aba-${($('#dm-reais').closest('.calc-card').id || '').replace('calc-', '')}`);
    if (aba) aba.click();
    calcDinheiro();
    setTimeout(() => { $('#dm-reais').closest('.calc-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#dm-reais').focus({ preventScroll: true }); }, 250);
  };
  function calcPontos() {
    const p = numCampo('#pm-pontos'), prop = numCampo('#pm-prop') || 1, bonus = numCampo('#pm-bonus') || 0;
    const el = $('#pm-resposta');
    if (!p) { el.className = 'termo-resposta'; el.textContent = 'Informe quantos pontos você tem.'; return; }
    const base = Math.floor(p / prop), total = Math.floor(base * (1 + bonus / 100));
    respostaCalc(el, {
      numeros: [['Da transferência', inteiro.format(base), `proporção ${decimal.format(prop)}:1`], ['De bônus', inteiro.format(total - base), `${decimal.format(bonus)}%`],
        ['Milhas no fim', inteiro.format(total), '', 'final']],
      passos: [[`${inteiro.format(p)} pontos ÷ ${decimal.format(prop)}`, `${inteiro.format(base)} milhas`], ...(bonus ? [[`+ ${decimal.format(bonus)}% de bônus`, `${inteiro.format(total)} milhas`]] : [])]
    });
  }
  // Preço médio pago por 1.000 pontos nos últimos 12 meses (compras com desconto da comunidade).
  const PRECO_MEDIO_PONTOS = { Livelo: 23.39, Esfera: 29.84 };
  const PROPORCAO_DESTINO = { 'Smiles': 1, 'LATAM Pass': 1, 'Azul Fidelidade': 1, 'TAP': 1, 'AA': 1, 'Avios': 1 };

  // Compra no carrinho: os pontos comprados + os que já estavam na conta (a Livelo pede ao menos 1% da conta).
  function calcCarrinho() {
    const ref = (window.MILHEIROS || {})[$('#ca-destino').value];
    const total = numCampo('#ca-total'), conta = numCampo('#ca-conta') || 0, preco = numCampo('#ca-preco'), bonus = numCampo('#ca-bonus') || 0;
    const precoConta = numCampo('#ca-preco-conta') ?? PRECO_MEDIO_PONTOS[$('#ca-origem').value];
    const el = $('#ca-resposta');
    if (!total || !preco) { el.className = 'termo-resposta'; el.textContent = 'Informe o total de pontos e o preço do carrinho.'; return; }
    const comprados = Math.max(0, total - conta);
    const pago = comprados / 1000 * preco, jaTinha = Math.min(conta, total) / 1000 * precoConta;
    const milhas = Math.floor(total * (1 + bonus / 100));
    const final = (pago + jaTinha) / milhas * 1000;
    const nome = NOMES_MILHEIRO[$('#ca-destino').value] || $('#ca-destino').value;
    respostaCalc(el, {
      veredito: vereditoMilheiro(final, ref, nome),
      numeros: [['Você paga agora', emReais(pago), `${inteiro.format(comprados)} pontos comprados`], ['Pontos que já tinha', emReais(jaTinha), `${inteiro.format(Math.min(conta, total))} pontos`],
        ['Milhas no fim', inteiro.format(milhas), bonus ? `com ${decimal.format(bonus)}% de bônus` : ''], ['Milheiro final', emReais(final), 'contando os dois', 'final']],
      texto: conta < total * 0.01 ? `Atenção: a Livelo pede pelo menos 1% dos pontos já na conta (${esc(inteiro.format(Math.ceil(total * 0.01)))} aqui).` : '',
      passos: [[`${inteiro.format(comprados)} pontos × ${emReais(preco)} ÷ 1.000`, emReais(pago)], [`${inteiro.format(Math.min(conta, total))} pontos da conta × ${emReais(precoConta)} ÷ 1.000`, emReais(jaTinha)],
        [`${inteiro.format(total)} pontos + ${decimal.format(bonus)}% de bônus`, `${inteiro.format(milhas)} milhas`], [`(${emReais(pago)} + ${emReais(jaTinha)}) ÷ ${inteiro.format(milhas)} × 1.000`, emReais(final)]]
    });
  }

  // Hotel Accor: 1.000 pontos ALL = € 20 na diária; euro do dia pela AwesomeAPI.
  let euroHoje = null;
  async function lerEuro() {
    try {
      const d = await (await fetch('https://economia.awesomeapi.com.br/json/last/EUR-BRL')).json();
      euroHoje = Number(d.EURBRL.bid) || null;
    } catch (e) { euroHoje = null; }
    calcAccor();
  }
  function calcAccor() {
    const all = numCampo('#ac-pontos'), bonus = numCampo('#ac-bonus') || 0;
    const preco = numCampo('#ac-preco') ?? PRECO_MEDIO_PONTOS[$('#ac-origem').value];
    const el = $('#ac-resposta');
    if (!all) { el.className = 'termo-resposta'; el.textContent = 'Informe quantos pontos ALL quer juntar.'; return; }
    const euros = all / 1000 * 20;
    const pontos = Math.ceil(all * 3.5 / (1 + bonus / 100));
    const custo = pontos / 1000 * preco;
    const emReal = euroHoje ? euros * euroHoje : null;
    const bom = emReal && custo < emReal;
    el.className = 'termo-resposta ' + (emReal ? (bom ? 'ok' : 'espera') : '');
    el.innerHTML = `${esc(inteiro.format(all))} pontos ALL valem <b>€ ${esc(inteiro.format(euros))}</b> em diárias` +
      (emReal ? ` (${esc(emReais(emReal))} com o euro a ${esc(emReais(euroHoje))}).` : '.') +
      `<ul><li>Transfere <b>${esc(inteiro.format(pontos))} pontos ${esc($('#ac-origem').value)}</b>${bonus ? ` com ${esc(inteiro.format(bonus))}% de bônus` : ''}.</li>` +
      `<li>Custo desses pontos: <b>${esc(emReais(custo))}</b>.</li>` +
      (emReal ? `<li>${bom ? `Economia de <b>${esc(emReais(emReal - custo))}</b> contra pagar a diária em dinheiro.` : `Sai <b>${esc(emReais(custo - emReal))}</b> mais caro que pagar a diária em dinheiro.`} Cada euro sai por ${esc(emReais(custo / euros))}.</li>` : '') +
      '</ul>';
  }

  // Campanhas de bônus na transferência que estão no ar (das promoções de pontos dos alertas).
  const DESTINO_CAMPANHA = [[/SMILES/, 'Smiles'], [/LATAM/, 'LATAM Pass'], [/AZUL/, 'Azul Fidelidade'], [/TAP/, 'TAP'], [/AADVANTAGE|AMERICAN/, 'AA'], [/AVIOS|IBERIA|BRITISH|QATAR/, 'Avios']];
  async function campanhasNoAr() {
    try {
      const lista = await (await fetch('dados/alertas.json', { cache: 'no-store' })).json();
      const agora = Date.now();
      const campanhas = lista.filter(p => p.tipo === 'promocao' && /B[OÔ]NUS/i.test(p.titulo) && /TRANSFER/i.test(p.titulo) &&
        !isNaN(Date.parse(p.ate)) && Date.parse(p.ate) > agora && /(\d{2,3})\s*%/.test(p.titulo) && !/ENTRE CONTAS/.test(norm(p.titulo)))
        .map(p => ({ titulo: p.parceiros || p.titulo, bonus: Number(p.titulo.match(/(\d{2,3})\s*%/)[1]), ate: diaBR(Date.parse(p.ate)).slice(0, 5),
          destino: (DESTINO_CAMPANHA.find(([re]) => re.test(norm(p.titulo))) || [])[1] }))
        .filter(c => c.destino && (window.MILHEIROS || {})[c.destino]);
      const caixa = $('#cc-campanhas');
      caixa.hidden = !campanhas.length;
      const curto = t => (t.length > 40 ? `${t.slice(0, 38).trim()}…` : t);
      caixa.querySelector('div').innerHTML = campanhas.map((c, i) => `<button type="button" data-i="${i}" aria-pressed="false" title="${esc(c.titulo)}">${esc(curto(c.titulo))} · ${c.bonus}%<small>até ${esc(c.ate)}</small></button>`).join('');
      caixa.querySelector('div').onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        const c = campanhas[b.dataset.i];
        caixa.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        const opcao = [...$('#cc-destino').options].find(o => chaveRef(o.value) === c.destino);
        if (opcao) { $('#cc-destino').value = opcao.value; ajustarProporcao(); }
        $('#cc-bonus').value = c.bonus;
        calcCompra();
      };
    } catch (e) { /* sem campanhas na tela */ }
  }

  // Uma calculadora por vez, escolhida nas abas; a escolhida fica guardada no navegador.
  const RESUMO_CALC = ['vale comprar e transferir?', 'Livelo ou Esfera', 'qual compensa?', 'pontos em milhas', 'diárias com pontos ALL'];
  function montarAbasCalc() {
    const cards = [...document.querySelectorAll('#calc-grade .calc-card')];
    let atual = 0;
    try { atual = Math.min(cards.length - 1, +localStorage.getItem('oamml-calc') || 0); } catch (e) { /* primeira */ }
    $('#calc-abas').innerHTML = cards.map((c, i) => `<button type="button" role="tab" id="calc-aba-${i}" aria-controls="calc-${i}" aria-selected="false" data-i="${i}">
      <b>${esc(c.querySelector('h3').textContent.replace(/\s*\(.*\)$/, '').replace(/\?$/, ''))}</b><small>${esc(RESUMO_CALC[i] || '')}</small></button>`).join('');
    cards.forEach((c, i) => {
      c.id = `calc-${i}`; c.setAttribute('role', 'tabpanel'); c.setAttribute('aria-labelledby', `calc-aba-${i}`);
      // a resposta ocupa a coluna da direita só na altura do conteúdo (título, texto, campanhas e campos em duas colunas)
      const linhas = c.querySelectorAll(':scope > h3, :scope > .sec-note, :scope > .calc-campanhas').length + Math.ceil(c.querySelectorAll(':scope > label').length / 2);
      c.querySelector(':scope > .termo-resposta').style.setProperty('--linhas', linhas);
    });
    $('#calc-grade').classList.add('em-abas');
    const abrir = i => {
      cards.forEach((c, j) => { c.hidden = j !== i; });
      document.querySelectorAll('#calc-abas button').forEach((b, j) => b.setAttribute('aria-selected', String(j === i)));
      try { localStorage.setItem('oamml-calc', i); } catch (e) { /* só nesta visita */ }
    };
    $('#calc-abas').addEventListener('click', e => { const b = e.target.closest('button'); if (b) abrir(+b.dataset.i); });
    abrir(atual);
    travarCalc();
    vigiarCalculos();
    document.addEventListener('assinatura', travarCalc);
  }
  // Quem não assina tem 5 cálculos grátis a cada 30 dias, nas 5 calculadoras. Quem conta é o servidor (GET/POST /calc),
  // pela rede e pelo navegador, para não renovar trocando de navegador ou de aparelho na mesma rede.
  // Um cálculo conta no clique em "Calcular" (só aparece para quem não assina); repetir a mesma conta não gasta.
  // Se o servidor não responder, a calculadora fica aberta. Atalhos de campanhas: só assinantes.
  const SERVIDOR_CALC = 'https://oamml-assinatura.ondeasmilhasmelevam.workers.dev';
  const CALC_GRATIS = 5;
  const calcUso = { restantes: null, renovaEm: null, pedido: null, acabouAgora: false };
  const assinanteCalc = () => !!(window.oammlAssinatura && window.oammlAssinatura.ativo);
  function idNavegador() {
    try {
      let id = localStorage.getItem('oamml-nav');
      if (!/^[a-z0-9]{24}$/.test(id || '')) { id = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join(''); localStorage.setItem('oamml-nav', id); }
      return id;
    } catch (e) { return ''; }
  }
  function guardarUso(d) {
    if (!d || typeof d.restantes !== 'number') return;
    calcUso.restantes = d.restantes;
    calcUso.renovaEm = d.renovaEm ? new Date(d.renovaEm) : null;
  }
  function consultarUsoCalc() {
    if (assinanteCalc() || calcUso.pedido) return calcUso.pedido;
    calcUso.pedido = fetch(`${SERVIDOR_CALC}/calc?nav=${idNavegador()}`).then(r => r.json()).then(d => { guardarUso(d); travarCalc(); })
      .catch(() => { calcUso.pedido = null; });
    return calcUso.pedido;
  }
  // Quem não assina vê o resultado só ao clicar em "Calcular" (gasta 1); mexeu num campo, o resultado volta a esconder.
  // A mesma conta de novo não gasta. Assinante não tem botão: o resultado aparece enquanto digita.
  const contasFeitas = () => { try { return JSON.parse(localStorage.getItem('oamml-calc-feitos')) || []; } catch (e) { return []; } };
  const contaDoCard = (card, i) => `${i}|${[...card.querySelectorAll('input, select')].map(e => e.value.trim()).join('|')}`;
  const contaMostrada = {};
  function esconderSeMudou(card, i) {
    card.classList.toggle('pede-calcular', !assinanteCalc() && contaMostrada[i] !== contaDoCard(card, i));
  }
  async function calcularGratis(card, i, botao) {
    const res = card.querySelector('.termo-resposta'), aviso = card.querySelector('.calc-acao small');
    aviso.textContent = '';
    if (!res.querySelector('.cr-numeros, b')) { aviso.textContent = res.textContent.trim(); return; } // falta preencher: não gasta
    const conta = contaDoCard(card, i), feitas = contasFeitas();
    const mostrar = () => { contaMostrada[i] = conta; esconderSeMudou(card, i); };
    if (feitas.includes(conta)) return mostrar();
    if (calcUso.restantes === 0) return travarCalc();
    botao.disabled = true;
    try {
      const r = await fetch(`${SERVIDOR_CALC}/calc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nav: idNavegador() }) });
      const d = await r.json();
      if (r.ok && typeof d.restantes === 'number') {
        const antes = calcUso.restantes;
        if (d.restantes === 0 && antes === 0) { guardarUso(d); return travarCalc(); } // já tinha acabado
        guardarUso(d);
        if (calcUso.restantes === 0) calcUso.acabouAgora = true; // vê o resultado do 5º; fecha na próxima mexida
        try { localStorage.setItem('oamml-calc-feitos', JSON.stringify([...feitas, conta].slice(-40))); } catch (e) { /* só nesta visita */ }
      }
    } catch (e) { /* servidor fora: calcula sem contar */ }
    finally { botao.disabled = false; }
    mostrar();
    travarCalc();
  }
  function vigiarCalculos() {
    document.querySelectorAll('#calc-grade .calc-card').forEach((card, i) => {
      const res = card.querySelector(':scope > .termo-resposta');
      res.insertAdjacentHTML('beforebegin', '<div class="calc-acao" hidden><button type="button" class="cta cta-a">Calcular</button><small role="status"></small></div>');
      const botao = card.querySelector('.calc-acao button');
      botao.addEventListener('click', () => { consultarUsoCalc(); calcularGratis(card, i, botao); });
      const mexeu = e => {
        esconderSeMudou(card, i);
        if (!e.isTrusted || assinanteCalc()) return;
        consultarUsoCalc();
        card.querySelector('.calc-acao small').textContent = '';
        if (calcUso.acabouAgora) { calcUso.acabouAgora = false; travarCalc(); }
      };
      card.addEventListener('input', mexeu);
      card.addEventListener('change', mexeu);
      esconderSeMudou(card, i);
    });
    if (location.hash === '#calculadoras') consultarUsoCalc();
    addEventListener('hashchange', () => { if (location.hash === '#calculadoras') consultarUsoCalc(); });
    travarCalc();
  }
  function travarCalc() {
    const livre = assinanteCalc();
    const aviso = (txt, extra = '') => `<div class="calc-trava"><p>🔒 ${txt}</p>${extra}<a class="cta cta-a" href="#assinar">Assinar</a><small>Já assina? <a href="#assinar">Entre aqui</a></small></div>`;
    const dia = calcUso.renovaEm ? calcUso.renovaEm.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }) : '';
    const fechado = !livre && calcUso.restantes === 0 && !calcUso.acabouAgora;
    document.querySelectorAll('#calc-grade .calc-card').forEach((c, i) => {
      const b = $(`#calc-aba-${i}`);
      const acao = c.querySelector(':scope > .calc-acao');
      if (acao) {
        acao.hidden = livre;
        const n = calcUso.restantes;
        acao.querySelector('button').textContent = n > 0 ? `Calcular · usa 1 dos seus ${n} grátis` : 'Calcular';
        esconderSeMudou(c, i);
      }
      c.classList.toggle('travada', fechado);
      if (b) b.classList.toggle('trava', fechado);
      const velho = c.querySelector(':scope > .calc-trava');
      if (velho) velho.remove();
      if (fechado) c.insertAdjacentHTML('beforeend', aviso(`Seus ${CALC_GRATIS} cálculos grátis acabaram.`,
        `<small>Assine para usar as ${CALC_GRATIS} calculadoras sem limite${dia ? `, ou volte em ${esc(dia)}, quando os grátis renovam` : ''}.</small>`));
    });
    // Faixa com os cálculos que restam (só para quem não assina, depois que o servidor responde).
    let faixa = $('#calc-gratis');
    if (!faixa && $('#calc-abas')) { $('#calc-abas').insertAdjacentHTML('afterend', '<div class="calc-gratis" id="calc-gratis" hidden></div>'); faixa = $('#calc-gratis'); }
    if (faixa) {
      const n = calcUso.restantes;
      faixa.hidden = livre || n === null;
      if (!faixa.hidden) {
        const pontos = Array.from({ length: CALC_GRATIS }, (_, k) => `<i${k < n ? '' : ' class="off"'}></i>`).join('');
        const txt = n === 0 ? (calcUso.acabouAgora ? 'Este foi o seu último cálculo grátis' : `Seus ${CALC_GRATIS} cálculos grátis acabaram${dia ? ` · voltam em ${esc(dia)}` : ''}`)
          : n === CALC_GRATIS ? `Você tem <b>${n} cálculos grátis</b>` : n === 1 ? 'Resta <b>1 cálculo grátis</b>' : `Restam <b>${n} cálculos grátis</b>`;
        faixa.className = `calc-gratis${n <= 1 ? ' ultimo' : ''}`;
        faixa.innerHTML = `<span class="calc-gratis-pontos" aria-hidden="true">${pontos}</span><span>${txt}</span><a href="#assinar">Assinar sem limite</a>`;
      }
    }
    const camp = $('#cc-campanhas');
    camp.classList.toggle('travada', !livre);
    if (!livre && !camp.querySelector('.calc-trava')) camp.insertAdjacentHTML('beforeend', aviso('As campanhas no ar, com um clique para preencher, são para assinantes.'));
  }

  function montarCalculadoras() {
    const opcoes = Object.keys(window.MILHEIROS || {}).map(k => `<option value="${esc(k)}">${esc(NOMES_MILHEIRO[k] || k)}</option>`).join('');
    montarDestinosCompra();
    $('#cc-origem').addEventListener('change', () => { montarDestinosCompra(); calcCompra(); });
    $('#cc-destino').addEventListener('change', () => { ajustarProporcao(); calcCompra(); });
    document.addEventListener('transf', montarOrigensCompra);
    montarOrigensCompra();
    $('#dm-programa').innerHTML = opcoes;
    $('#ca-destino').innerHTML = opcoes;
    const placeholderMedio = (origem, campo) => { $(campo).placeholder = `média de ${emReais(PRECO_MEDIO_PONTOS[$(origem).value])}`; };
    placeholderMedio('#ca-origem', '#ca-preco-conta');
    placeholderMedio('#ac-origem', '#ac-preco');
    $('#ca-origem').addEventListener('input', () => placeholderMedio('#ca-origem', '#ca-preco-conta'));
    $('#ac-origem').addEventListener('input', () => placeholderMedio('#ac-origem', '#ac-preco'));
    document.querySelectorAll('#calc-grade input[data-num]').forEach(c => {
      c.addEventListener('input', () => formatarCampo(c, false));
      c.addEventListener('blur', () => formatarCampo(c, true));
      formatarCampo(c, true);
    });
    ['#cc-qtd', '#cc-preco', '#cc-desc', '#cc-prop', '#cc-bonus'].forEach(id => $(id).addEventListener('input', calcCompra));
    ['#ca-origem', '#ca-destino', '#ca-total', '#ca-conta', '#ca-preco', '#ca-preco-conta', '#ca-bonus'].forEach(id => $(id).addEventListener('input', calcCarrinho));
    ['#dm-programa', '#dm-reais', '#dm-milhas', '#dm-taxas', '#dm-meu', '#dm-pessoas'].forEach(id => $(id).addEventListener('input', calcDinheiro));
    ['#pm-pontos', '#pm-prop', '#pm-bonus'].forEach(id => $(id).addEventListener('input', calcPontos));
    ['#ac-pontos', '#ac-origem', '#ac-preco', '#ac-bonus'].forEach(id => $(id).addEventListener('input', calcAccor));
    calcCompra(); calcCarrinho(); calcDinheiro(); calcPontos(); calcAccor();
    montarAbasCalc();
    campanhasNoAr();
    lerEuro();
  }
  montarCalculadoras();

  // Menu recolhido (só ícones) no computador; a escolha fica guardada neste navegador.
  const CHAVE_RECOLHIDO = 'oamml-menu-recolhido';
  function recolherMenu(sim) {
    document.body.classList.toggle('menu-recolhido', sim);
    $('#menu-recolher').setAttribute('aria-pressed', String(sim));
    $('#menu-recolher span').textContent = sim ? 'Abrir menu' : 'Recolher menu';
    // Só o ícone aparece; o texto fica para leitor de tela e para a dica ao passar o mouse.
    $('#menu-recolher').setAttribute('aria-label', sim ? 'Abrir menu' : 'Recolher menu');
    $('#menu-recolher').title = sim ? 'Abrir menu' : 'Recolher menu';
    try { localStorage.setItem(CHAVE_RECOLHIDO, sim ? '1' : ''); } catch (e) { /* sem armazenamento */ }
  }
  $('#menu-recolher').setAttribute('aria-label', 'Recolher menu');
  $('#menu-recolher').title = 'Recolher menu';
  try { if (localStorage.getItem(CHAVE_RECOLHIDO)) recolherMenu(true); } catch (e) { /* sem armazenamento */ }
  $('#menu-recolher').addEventListener('click', () => recolherMenu(!document.body.classList.contains('menu-recolhido')));

  // Tema claro ou escuro.
  function aplicarTema(claro) {
    document.documentElement.dataset.theme = claro ? 'light' : 'dark';
    $('#menu-tema span').textContent = claro ? 'Tema escuro' : 'Tema claro';
    $('#topo-tema span').textContent = claro ? 'Tema escuro' : 'Tema claro';
    $('#topo-tema').setAttribute('aria-label', claro ? 'Mudar para o tema escuro' : 'Mudar para o tema claro');
    try { localStorage.setItem('oamml-tema', claro ? 'light' : 'dark'); } catch (e) { /* sem armazenamento */ }
  }
  aplicarTema(document.documentElement.dataset.theme === 'light');
  $('#menu-tema').addEventListener('click', () => aplicarTema(document.documentElement.dataset.theme !== 'light'));
  $('#topo-tema').addEventListener('click', () => aplicarTema(document.documentElement.dataset.theme !== 'light'));

  // Internet no exterior: pacote da operadora (ano) x eSIM por viagem.
  (function () {
    const f = document.getElementById('net-conta'), out = document.getElementById('net-resultado');
    if (!f || !out) return;
    const brl = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const conta = () => {
      const n = Math.max(0, Math.round(+f.elements.viagens.value || 0));
      const pac = +f.elements.pacote.value || 0, esim = Math.max(0, +f.elements.esim.value || 0);
      const totalEsim = n * esim;
      if (!n) { out.innerHTML = 'Sem viagem no ano, o pacote da operadora não compensa.'; return; }
      const dif = Math.abs(pac - totalEsim);
      out.innerHTML = `Pacote da operadora: <b>${brl(pac)}</b> no ano · eSIM: <b>${brl(totalEsim)}</b> (${n} ${n > 1 ? 'viagens' : 'viagem'}).<br>` +
        (dif < 1 ? 'Dá praticamente o mesmo: escolha pela franquia de internet que você precisa.'
          : pac < totalEsim ? `O pacote da operadora sai <b>${brl(dif)}</b> mais barato no ano.`
          : `O eSIM sai <b>${brl(dif)}</b> mais barato no ano.`);
    };
    f.addEventListener('input', conta); f.addEventListener('change', conta); conta();
  })();

  // Compartilhar a página atual: janela do celular; no computador, copia o link.
  $('#topo-partilhar').addEventListener('click', async () => {
    const b = $('#topo-partilhar');
    const pag = ($('#topo-pagina') || {}).textContent || '';
    const url = `${location.origin}${location.pathname}?utm_source=compartilhar${location.hash}`;
    const nome = 'Onde as Milhas Me Levam';
    const dados = { title: pag && pag !== 'Início' ? `${pag} · ${nome}` : nome, text: pag && pag !== 'Início' ? `Olha isso no ${nome}: ${pag}` : `Olha esse site de milhas: ${nome}`, url };
    const avisar = t => { b.dataset.aviso = t; clearTimeout(b._t); b._t = setTimeout(() => delete b.dataset.aviso, 1800); };
    if (navigator.share) { try { await navigator.share(dados); } catch (e) { /* cancelou */ } return; }
    try { await navigator.clipboard.writeText(url); avisar('Link copiado!'); } catch (e) { window.prompt('Copie o link:', url); }
  });

  // Barra superior: quem entrou (iniciais, nome, selo da assinatura) e o menu da conta.
  function desenharTopoConta(e) {
    const s = e || window.oammlAssinatura || {};
    const logado = !!s.email;
    $('#topo-entrar').hidden = logado;
    $('#topo-assinar').hidden = logado;
    $('#topo-conta').hidden = !logado;
    if (!logado) { $('#topo-conta-menu').hidden = true; return; }
    // Sem nome (entrou pelo código do e-mail): usa o começo do e-mail, com as palavras em maiúscula.
    const doEmail = s.email.split('@')[0].replace(/[^\p{L}]+/gu, ' ').trim().split(/\s+/).map(p => p[0].toUpperCase() + p.slice(1)).join(' ');
    const nome = (s.nome || '').trim() || doEmail || s.email;
    const partes = nome.replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    $('#topo-av').textContent = ((partes[0] || nome)[0] + (partes.length > 1 ? partes[partes.length - 1][0] : (partes[0] || '')[1] || '')).toUpperCase();
    $('#topo-nome').textContent = nome;
    const dono = s.plano === 'dono';
    const selo = $('#topo-selo');
    selo.className = dono ? 'dono' : s.ativo ? '' : 'sem';
    selo.textContent = dono ? 'Dono' : s.ativo ? 'Assinante' : 'Sem assinatura';
    const ate = s.validoAte instanceof Date ? s.validoAte : (s.validoAte ? new Date(s.validoAte) : null);
    $('#topo-validade').textContent = !dono && s.ativo && ate ? `até ${ate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : '';
    $('#topo-conta-email').textContent = `Entrou com ${s.email}`;
    $('#topo-painel').hidden = !dono;
    $('#topo-indique').hidden = !s.ativo || dono;
    avisoVencimento(s, ate, dono);
    avisoOpiniao(s);
  }
  // Linha discreta pedindo a opinião: só depois do e-mail de opinião (10 dias de quem paga, 15 da cortesia),
  // enquanto a pessoa não respondeu nem fechou. Nunca junto com o aviso de vencimento.
  function avisoOpiniao(s) {
    const el = $('#aviso-opiniao');
    if (!el) return;
    let visto = '';
    try { visto = localStorage.getItem('oamml-opiniao') || ''; } catch (e) { /* sem armazenamento */ }
    el.hidden = !(s.email && s.ativo && s.opiniao && s.opiniao.pedida && !s.opiniao.dada && !visto && $('#aviso-vence').hidden);
  }
  {
    const fechar = () => { $('#aviso-opiniao').hidden = true; try { localStorage.setItem('oamml-opiniao', 'fechou'); } catch (e) { /* ignora */ } };
    $('#aviso-opiniao-fechar').addEventListener('click', fechar);
    $('#aviso-opiniao a').addEventListener('click', fechar);
    document.addEventListener('opiniao-dada', () => { $('#aviso-opiniao').hidden = true; });
  }
  // Faixa abaixo do topo: a assinatura não renova sozinha, então avisa nos 7 dias antes e nos 15 depois de vencer.
  // "Fechar" esconde só até o dia seguinte (o aviso volta no outro dia, e no fim do prazo de novo).
  function avisoVencimento(s, ate, dono) {
    const faixa = $('#aviso-vence');
    if (!faixa) return;
    const dias = ate ? Math.ceil((ate - Date.now()) / 864e5) : NaN;
    const mostra = !!s.email && !dono && s.plano !== 'dono' && Number.isFinite(dias) && dias <= 7 && dias >= -15;
    let fechado = '';
    try { fechado = localStorage.getItem('oamml-aviso-vence') || ''; } catch (e) { /* sem armazenamento: sempre mostra */ }
    const hoje = new Date().toLocaleDateString('sv', { timeZone: 'America/Sao_Paulo' });
    faixa.hidden = !mostra || fechado === `${hoje}|${dias}`;
    if (!mostra) return;
    const cortesia = s.plano === 'cortesia', oQue = cortesia ? 'Sua cortesia' : 'Sua assinatura';
    const data = ate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    $('#aviso-vence-txt').innerHTML = !s.ativo
      ? `<b>${oQue} venceu em ${data}.</b> As datas e os links das passagens estão fechados para você.`
      : dias <= 0 ? `<b>${oQue} vence hoje.</b>${cortesia ? '' : ' Ela não renova sozinha.'}`
      : `<b>${oQue} vence em ${dias} ${dias === 1 ? 'dia' : 'dias'}</b> (${data}).${cortesia ? '' : ' Ela não renova sozinha.'}`;
    $('#aviso-vence-ir').textContent = cortesia || !s.ativo ? 'Assinar' : 'Renovar';
    faixa.classList.toggle('vencida', !s.ativo);
    $('#aviso-vence-fechar').onclick = () => {
      faixa.hidden = true;
      try { localStorage.setItem('oamml-aviso-vence', `${hoje}|${dias}`); } catch (e) { /* ignora */ }
    };
  }
  document.addEventListener('assinatura', ev => desenharTopoConta(ev.detail));
  desenharTopoConta();
  const menuConta = aberto => { $('#topo-conta-menu').hidden = !aberto; $('#topo-conta-btn').setAttribute('aria-expanded', String(aberto)); };
  $('#topo-conta-btn').addEventListener('click', () => menuConta($('#topo-conta-menu').hidden));
  $('#topo-conta-menu').addEventListener('click', ev => { if (ev.target.closest('a')) menuConta(false); });
  document.addEventListener('click', ev => { if (!ev.target.closest('#topo-conta')) menuConta(false); });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') menuConta(false); });
  $('#topo-sair').addEventListener('click', () => { menuConta(false); const b = $('#ass-sair'); if (b) b.click(); });

  // Menu: o botão abre e fecha a lista; clicar fora, apertar Esc ou escolher a página fecha.
  function abrirMenu(abrir) {
    $('#menu').classList.toggle('aberto', abrir);
    $('#menu-btn').setAttribute('aria-expanded', String(abrir));
  }
  $('#menu-btn').addEventListener('click', () => abrirMenu(!$('#menu').classList.contains('aberto')));
  $('#menu-fechar').addEventListener('click', () => abrirMenu(false));
  document.addEventListener('click', e => { if (!e.target.closest('#menu, #menu-btn')) abrirMenu(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') abrirMenu(false); });
  addEventListener('hashchange', () => mostrarPagina(location.hash.slice(1)));
  // Clicar na aba da página em que já está volta ao topo dela.
  abas.forEach(a => a.addEventListener('click', () => { abrirMenu(false); if (a.getAttribute('href') === location.hash) scrollTo({ top: 0, behavior: 'smooth' }); }));
  mostrarPagina(location.hash.slice(1));

  function erroFonte(seletor) {
    const sec = $(seletor); sec.hidden = false;
    if (sec.querySelector('.fonte-erro')) return;
    const el = document.createElement('p'); el.className = 'fonte-erro'; el.setAttribute('role','status');
    el.append('Não foi possível carregar estes dados agora. ');
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Tentar novamente'; b.addEventListener('click', () => location.reload()); el.append(b);
    (sec.querySelector('.sec-head') || sec).after(el);
  }

  /* ---------- início ---------- */

  async function iniciar() {
    sincronizarControles();
    desenharRestaurantes();
    restDoAssinante();
    desenharPrecos();
    desenharNoticias();
    desenharPassagens();
    desenharContatos();
    desenharCalendario();
    desenharQuanto();
    desenharTermometro();
    desenharGuia();
    desenharTransferencias();
    desenharCombos();
    setInterval(() => { if (!document.hidden) desenharPassagens(); else mostrarPassagens(); }, 3 * 60e3);
    desenharAvisos();
    desenharMudancasCartoes();
    const [ok] = await Promise.all([carregar(), buscarDolar()]);
    if (!ok) {
      $('#carregando').innerHTML = 'Não foi possível ler a planilha de cartões agora. Tente de novo em alguns minutos.';
      return;
    }
    desenhar(); desenharNovidades(); desenharParametros(); desenharIsencao();
    setInterval(async () => {
      if (document.hidden) return;
      const [ok2] = await Promise.all([carregar(), buscarDolar()]);
      if (ok2) { desenhar(); desenharNovidades(); desenharParametros(); }
    }, RELER_A_CADA);
  }
  iniciar();
})();
// A aba Combos saiu do menu: quem chegar por um link antigo vai para o Início.
(() => {
  const tirarCombos = () => { if (location.hash === '#combos') location.replace('#inicio'); };
  tirarCombos();
  addEventListener('hashchange', tirarCombos);
})();
