/* Meu perfil (prévia): cadastros, cartões e pontos num lugar só, em 3 passos, e o que muda no site com isso.
   Não guarda nada novo no servidor: os cadastros usam as mesmas caixinhas de "Meus cadastros" (que já salvam
   na conta do assinante), os saldos do assinante vão para a Minha carteira e o resto fica neste aparelho. */
(() => {
  const $ = s => document.querySelector(s);
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n || 0).toLocaleString('pt-BR');
  const ler = (k, padrao) => { try { return JSON.parse(localStorage.getItem(k)) ?? padrao; } catch (e) { return padrao; } };
  const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* só nesta visita */ } };
  const CARTOES = 'oamml-meus-cartoes', SALDOS = 'oamml-saldos', FECHADO = 'oamml-perfil-fechado';
  const PONTOS = ['Livelo', 'Esfera', 'Smiles', 'LATAM Pass', 'Azul Fidelidade', 'TAP Miles&Go', 'Pontos Itaú', 'C6 Átomos'];
  const AEREOS_PASSAGEM = { 'Smiles': 'Smiles', 'LATAM Pass': 'LATAM Pass', 'Azul Fidelidade': 'Azul', 'TAP Miles&Go': 'TAP' };
  let programas = null;

  const assinante = () => !!(window.oammlAssinatura && window.oammlAssinatura.ativo);
  const conta = () => (assinante() && window.oammlConta && window.oammlConta.dados()) || null;
  const caixas = () => [...document.querySelectorAll('#cad-grupos input[data-cad]')];
  const feitos = () => new Set(caixas().length ? caixas().filter(c => c.checked).map(c => c.dataset.cad) : ler('oamml-cadastros', []));
  const meusCartoes = () => ler(CARTOES, []);
  const saldos = () => {
    const c = conta();
    if (!c) return ler(SALDOS, {});
    const nome = window.oammlConta.nome;
    const base = Object.fromEntries(PONTOS.map(p => [p, Object.entries(c.saldos || {}).find(([k]) => nome(k) === nome(p))?.[1] || 0]));
    Object.entries(c.saldos || {}).forEach(([k, v]) => { if (!PONTOS.some(p => nome(p) === nome(k))) base[k] = v; });
    return base;
  };
  // Outros programas (Iberia, Aegean, Qatar...): a lista é a mesma da página Transferências.
  const EXTRAS = 'oamml-saldos-extras';
  let todosProgramas = [];
  fetch('dados/transferencias.json').then(r => r.json()).then(t => {
    const bancos = t.origens.map(o => o.nome), aereos = [...new Set(t.origens.flatMap(o => o.destinos.map(d => d.programa)))].filter(n => !bancos.includes(n));
    todosProgramas = [['Bancos e cartões', bancos], ['Companhias aéreas e hotéis', aereos.sort((a, b) => a.localeCompare(b, 'pt'))]];
    desenharPontos();
  }).catch(() => {});
  const mesmo = (a, b) => (window.oammlConta ? window.oammlConta.nome(a) === window.oammlConta.nome(b) : a === b);
  const naTela = s => {
    const lista = [...PONTOS];
    [...ler(EXTRAS, []), ...Object.keys(s).filter(k => s[k] > 0)].forEach(n => { if (!lista.some(p => mesmo(p, n))) lista.push(n); });
    return lista;
  };
  function guardarSaldo(prog, valor) {
    const c = conta();
    if (c) {
      const nome = window.oammlConta.nome, chave = Object.keys(c.saldos || {}).find(k => nome(k) === nome(prog)) || nome(prog);
      c.saldos = c.saldos || {};
      if (valor > 0) c.saldos[chave] = valor; else delete c.saldos[chave];
      window.oammlConta.salvar('Saldo salvo na sua conta');
    } else {
      const s = ler(SALDOS, {});
      if (valor > 0) s[prog] = valor; else delete s[prog];
      gravar(SALDOS, s);
    }
  }
  const valorReais = (prog, qtd) => {
    const ref = window.oammlConta && window.oammlConta.referencia(prog);
    return ref ? qtd / 1000 * ref : 0;
  };

  // Passo 1: os programas principais (a lista completa, com os links oficiais, continua em Meus cadastros).
  const principais = () => programas ? programas.grupos.filter(g => /Comece|Bancos/i.test(g.titulo)).flatMap(g => g.programas) : [];
  function passos() {
    const f = feitos(), cad = principais().filter(p => f.has(p.id)).length;
    const s = saldos(), comPontos = Object.values(s).filter(v => v > 0).length;
    return [
      { id: 'pf-cadastros', ok: cad > 0, t: 'Onde você já tem cadastro', d: cad ? `${cad} programa${cad > 1 ? 's' : ''} marcado${cad > 1 ? 's' : ''}` : 'Marque os programas em que você já tem conta' },
      { id: 'pf-cartoes', ok: meusCartoes().length > 0, t: 'Seus cartões de crédito', d: meusCartoes().length ? `${meusCartoes().length} cartão${meusCartoes().length > 1 ? 'ões' : ''}` : 'Diga quais cartões você usa' },
      { id: 'pf-pontos', ok: comPontos > 0, t: 'Quantos pontos você tem', d: comPontos ? `${comPontos} programa${comPontos > 1 ? 's' : ''} com saldo` : 'O saldo de hoje em cada programa' }
    ];
  }

  function desenharCadastros() {
    const el = $('#pf-cadastros-lista'); if (!el || !programas) return;
    const f = feitos();
    el.innerHTML = principais().map(p => `<button type="button" class="pf-chip${f.has(p.id) ? ' on' : ''}" data-pf-cad="${esc(p.id)}" aria-pressed="${f.has(p.id)}">${f.has(p.id) ? '✓ ' : ''}${esc(p.nome)}</button>`).join('');
  }
  const sobreCartao = k => k.recompensa === 'cashback' ? 'Devolve em cashback'
    : k.programa && k.programa !== '-' ? `Junta pontos ${k.programa.replace(/®/g, '')}` : `Junta pontos ${k.banco}`;
  function desenharCartoes() {
    const el = $('#pf-cartoes-lista'); if (!el) return;
    const todos = window.cartoesDaPlanilha ? window.cartoesDaPlanilha() : [];
    const meus = meusCartoes().map(id => todos.find(k => k.id === id)).filter(Boolean);
    el.innerHTML = meus.length ? meus.map(k => `<li><span class="pf-mini">${window.desenharCartao ? window.desenharCartao(k, 'mini') : ''}</span>
        <div><b>${esc(k.nome)}</b><small>${esc(sobreCartao(k))}</small></div>
        <button type="button" class="pf-tirar" data-pf-tirar="${esc(k.id)}" aria-label="Tirar ${esc(k.nome)}">✕</button></li>`).join('')
      : '<li class="pf-vazio">Nenhum cartão ainda. Busque pelo nome do banco ou do cartão.</li>';
    const busca = $('#pf-cartao-busca');
    if (busca && !busca.dataset.pronto && todos.length) {
      busca.dataset.pronto = '1';
      $('#pf-cartao-opcoes').innerHTML = todos.map(k => `<option value="${esc(k.nome)}">`).join('');
    }
  }
  function desenharPontos() {
    const el = $('#pf-pontos-lista'); if (!el) return;
    const s = saldos();
    const lista = naTela(s);
    el.innerHTML = lista.map(p => `<label class="pf-ponto"><span>${esc(p)}</span>
      <input type="text" inputmode="numeric" placeholder="0" value="${s[p] ? fmt(s[p]) : ''}" data-pf-saldo="${esc(p)}" aria-label="Pontos no ${esc(p)}"></label>`).join('');
    const add = $('#pf-pontos-add');
    if (add) add.innerHTML = '<option value="">+ Adicionar outro programa</option>' +
      todosProgramas.map(([g, ns]) => `<optgroup label="${esc(g)}">${ns.filter(n => !lista.some(p => mesmo(p, n))).map(n => `<option>${esc(n)}</option>`).join('')}</optgroup>`).join('');
    desenharTotal();
  }
  function desenharTotal() {
    const s = saldos(), total = Object.values(s).reduce((a, b) => a + (+b || 0), 0);
    const reais = Object.entries(s).reduce((a, [p, q]) => a + valorReais(p, +q || 0), 0);
    const semRef = Object.entries(s).filter(([p, q]) => q > 0 && !valorReais(p, q)).map(([p]) => p);
    $('#pf-pontos-total').innerHTML = total ? `<b>${fmt(total)}</b> pontos e milhas${reais ? ` · valem cerca de <b>R$ ${fmt(Math.round(reais))}</b>` : ''}` +
      (reais && semRef.length ? `<small>Fora da conta do valor, por ainda não termos preço de referência: ${esc(semRef.join(', '))}.</small>` : '') : '';
    $('#pf-pontos-onde').textContent = conta() ? '✓ Salvo na sua conta: também aparece na Minha carteira.' : 'Fica salvo neste aparelho. Assinantes guardam na conta, e cada passagem mostra se já dá para emitir.';
  }

  // O que muda no site com o perfil: atalhos feitos com o que a pessoa marcou.
  function desenharParaVoce() {
    const el = $('#pf-para-voce'); if (!el) return;
    const s = saldos(), f = feitos(), passagens = window.oammlPassagens || [];
    const temCad = nome => principais().some(p => f.has(p.id) && new RegExp(nome.split(' ')[0], 'i').test(p.nome));
    const itens = [];
    Object.entries(AEREOS_PASSAGEM).forEach(([prog, filtro]) => {
      if (!(s[prog] > 0) && !temCad(prog)) return;
      const n = passagens.filter(p => new RegExp(filtro, 'i').test(p.programa || '')).length;
      if (!n) return;
      const url = window.oammlNavegacao ? window.oammlNavegacao.url('passagens', { programa: filtro }) : '#passagens';
      itens.push(`<a href="${esc(url)}" class="pf-atalho"><b>${n} passage${n > 1 ? 'ns' : 'm'} no ${esc(prog)}</b><small>${s[prog] > 0 ? `você tem ${fmt(s[prog])} milhas lá` : 'você já tem cadastro'}</small></a>`);
    });
    const bancos = ['Livelo', 'Esfera', 'Pontos Itaú', 'C6 Átomos'].filter(b => s[b] > 0);
    if (bancos.length) itens.push(`<a href="#transferencias" class="pf-atalho"><b>Para onde levar seus pontos ${esc(bancos[0])}</b><small>transferências e bônus de agora</small></a>`);
    if (meusCartoes().length) itens.push(`<a href="#simulador" class="pf-atalho"><b>Seu cartão rende bem?</b><small>compare com os outros ${(window.cartoesDaPlanilha ? window.cartoesDaPlanilha().length : 50) - 1} cartões</small></a>`);
    if (!assinante() && Object.values(s).some(v => v > 0)) itens.push(`<a href="#assinar" class="pf-atalho pf-ouro"><b>Ver em cada passagem se já dá para emitir</b><small>com a assinatura, seus saldos entram em cada alerta</small></a>`);
    el.innerHTML = itens.length ? itens.join('') : '<p class="pf-vazio">Marque seus programas e pontos para ver aqui as passagens e promoções que servem para você.</p>';
  }

  function desenharResumo() {
    const ps = passos(), n = ps.filter(p => p.ok).length;
    const topo = $('#pf-progresso');
    if (topo) topo.innerHTML = `<div class="pf-prog-txt"><b>${n === 3 ? 'Perfil completo ✈' : `Seu perfil está ${Math.round(n / 3 * 100)}% pronto`}</b><small>${n === 3 ? 'O site já mostra o que serve para você.' : 'Leva uns 2 minutos.'}</small></div>
      <div class="pp-barra" aria-hidden="true"><i style="width:${n / 3 * 100}%"></i></div>
      <ol class="pf-passos">${ps.map((p, i) => `<li class="${p.ok ? 'ok' : ''}"><a href="#${p.id}"><span class="pp-check" aria-hidden="true">${p.ok ? '✓' : i + 1}</span><span><b>${esc(p.t)}</b><small>${esc(p.d)}</small></span></a></li>`).join('')}</ol>`;
    // Chamada no Início para quem ainda não montou o perfil (o assinante já tem os "Primeiros passos").
    const ini = $('#pf-inicio');
    if (ini) {
      ini.hidden = n === 3 || assinante() || ler(FECHADO, false);
      ini.innerHTML = `<div><p class="eyebrow">Meu perfil</p><b>Veja só as passagens e promoções que servem para você</b><small>Conte onde tem cadastro, seus cartões e seus pontos. Leva 2 minutos.</small></div>
        <div class="pf-inicio-acoes"><a class="cta cta-a" href="#perfil">${n ? `Continuar (${n} de 3)` : 'Montar meu perfil'}</a><button type="button" class="pp-fechar" id="pf-inicio-fechar">Agora não</button></div>`;
    }
  }
  function tudo() { desenharCadastros(); desenharCartoes(); desenharPontos(); desenharParaVoce(); desenharResumo(); marcarComparador(); }

  // Selo "Seu cartão" no Comparador.
  function marcarComparador() {
    const meus = new Set(meusCartoes());
    // Faixa "Seus cartões" acima da lista: o botão leva até o cartão mesmo fora dos 10 primeiros (data-abrir é do app.js).
    const rk = $('#ranking');
    if (rk) {
      let faixa = $('#pf-meus-rk');
      const todos = window.cartoesDaPlanilha ? window.cartoesDaPlanilha() : [];
      const lista = [...meus].map(id => todos.find(k => k.id === id)).filter(Boolean);
      if (!faixa) { faixa = document.createElement('div'); faixa.id = 'pf-meus-rk'; faixa.className = 'pf-meus-rk'; rk.before(faixa); }
      faixa.hidden = !lista.length;
      const html = lista.length ? `<span>Seus cartões:</span>${lista.map(k => `<button type="button" data-abrir="${esc(k.id)}">${esc(k.nome)} →</button>`).join('')}<a href="#perfil">editar</a>` : '';
      if (faixa.innerHTML !== html) faixa.innerHTML = html;
    }
    document.querySelectorAll('#ranking li.item').forEach(li => {
      const tem = meus.has(li.id), selo = li.querySelector('.pf-selo');
      if (tem && !selo) li.querySelector('.item-nome')?.insertAdjacentHTML('beforeend', ' <span class="pf-selo">Seu cartão</span>');
      if (!tem && selo) selo.remove();
    });
  }

  document.addEventListener('click', e => {
    const cad = e.target.closest('[data-pf-cad]');
    if (cad) {
      const caixa = caixas().find(c => c.dataset.cad === cad.dataset.pfCad);
      if (caixa) { caixa.checked = !caixa.checked; caixa.dispatchEvent(new Event('change', { bubbles: true })); }
      else { const f = feitos(); f.has(cad.dataset.pfCad) ? f.delete(cad.dataset.pfCad) : f.add(cad.dataset.pfCad); gravar('oamml-cadastros', [...f]); }
      tudo();
    }
    const tirar = e.target.closest('[data-pf-tirar]');
    if (tirar) { gravar(CARTOES, meusCartoes().filter(id => id !== tirar.dataset.pfTirar)); tudo(); marcarComparador(); }
    if (e.target.id === 'pf-inicio-fechar') { gravar(FECHADO, true); desenharResumo(); }
  });
  document.addEventListener('change', e => {
    if (e.target.id === 'pf-cartao-busca') {
      const k = (window.cartoesDaPlanilha ? window.cartoesDaPlanilha() : []).find(x => x.nome.toLowerCase() === e.target.value.trim().toLowerCase());
      if (k) { gravar(CARTOES, [...new Set([...meusCartoes(), k.id])]); e.target.value = ''; tudo(); marcarComparador(); }
    }
    if (e.target.id === 'pf-pontos-add' && e.target.value) {
      const n = e.target.value;
      gravar(EXTRAS, [...new Set([...ler(EXTRAS, []), n])]);
      desenharPontos();
      $(`[data-pf-saldo="${CSS.escape(n)}"]`)?.focus();
    }
    if (e.target.dataset && e.target.dataset.pfSaldo) {
      const v = +e.target.value.replace(/\D/g, '') || 0;
      guardarSaldo(e.target.dataset.pfSaldo, v);
      e.target.value = v ? fmt(v) : '';
      desenharTotal(); desenharParaVoce(); desenharResumo();
    }
    if (e.target.matches && e.target.matches('#cad-grupos input[data-cad]')) setTimeout(tudo, 0);
  });

  const ranking = $('#ranking');
  if (ranking) new MutationObserver(marcarComparador).observe(ranking, { childList: true, subtree: true });
  ['conta-pronta', 'assinatura', 'passagens'].forEach(ev => document.addEventListener(ev, tudo));
  addEventListener('hashchange', () => { if (['#perfil', '#inicio', '#simulador', ''].includes(location.hash) || location.hash.startsWith('#pf-')) tudo(); });
  fetch('dados/programas.json').then(r => r.json()).then(d => { programas = d; tudo(); }).catch(() => {});
  setTimeout(tudo, 1500); // cartões da planilha e passagens chegam depois
})();
