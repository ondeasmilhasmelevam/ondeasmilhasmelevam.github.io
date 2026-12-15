/* Roteiros prontos: lista com filtros e o dia a dia de cada roteiro (dados/roteiros-prontos.json, feito por ferramentas/roteiros.py).
   Só baixa os dados quando a página é aberta. */
(function () {
  const sec = document.getElementById('roteiros-prontos');
  if (!sec) return;
  const $ = s => sec.querySelector(s);
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const semAcento = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const MESES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const REGIOES = ['Brasil', 'América do Sul', 'América do Norte e Caribe', 'Europa', 'África e Oriente Médio', 'Ásia e Oceania'];
  const DURACAO = { curta: [1, 5], media: [6, 9], longa: [10, 14], extra: [15, 99] };
  let lista = null, carregando = null;
  const filtro = { busca: '', regiao: '', duracao: '', mes: '', publico: '', estilo: '' };

  const listaMeses = ms => { const n = ms.map(m => MESES_LONGO[m - 1]); return n.length > 1 ? `${n.slice(0, -1).join(', ')} e ${n.at(-1)}` : (n[0] || ''); };
  const dias = n => `${n} ${n === 1 ? 'dia' : 'dias'}`;

  function carregar() {
    if (lista || carregando) return carregando;
    $('#rp-vazio').hidden = false; $('#rp-vazio').textContent = 'Carregando os roteiros...';
    carregando = fetch('dados/roteiros-prontos.json?v=5').then(r => r.json()).then(d => {
      lista = d.roteiros || [];
      lista.forEach(r => { r._busca = semAcento([r.titulo, r.resumo, r.paises, r.cidades.join(' '), r.bases.map(b => b.nome).join(' '), r.estilos.join(' ')].join(' ')); });
      const sel = $('#rp-regiao');
      REGIOES.forEach(reg => { const n = lista.filter(r => r.regiao === reg).length; if (n) sel.insertAdjacentHTML('beforeend', `<option value="${esc(reg)}">${esc(reg)} (${n})</option>`); });
      mostrar();
    }).catch(() => { $('#rp-vazio').textContent = 'Não conseguimos carregar os roteiros agora. Tente de novo em instantes.'; carregando = null; });
    return carregando;
  }

  function filtrados() {
    const q = semAcento(filtro.busca).trim().split(/\s+/).filter(Boolean);
    const [min, max] = DURACAO[filtro.duracao] || [0, 999];
    return lista.filter(r => (!filtro.regiao || r.regiao === filtro.regiao)
      && r.dias >= min && r.dias <= max
      && (!filtro.mes || r.meses.includes(+filtro.mes))
      && (!filtro.publico || (filtro.publico === 'crianca') === r.crianca)
      && (!filtro.estilo || r.estilos.includes(filtro.estilo))
      && q.every(p => r._busca.includes(p)));
  }

  function cartao(r) {
    const foto = r.foto && r.foto.url;
    const bases = r.bases.filter(b => b.dias > 1 || r.bases.length <= 4).slice(0, 5);
    return `<li><button type="button" class="guia-card rp-card" data-roteiro="${esc(r.slug)}">
      <span class="guia-foto${foto ? '' : ' rp-sem-foto'}" ${foto ? `style="background-image:url('${esc(foto)}')"` : ''}>
        ${foto ? '' : `<strong>${esc(r.paises)}</strong>`}
        <small>${esc(r.regiao)}</small><em>${dias(r.dias)}</em>
      </span>
      <span class="guia-texto">
        <span class="rp-tags">${r.estilos.map(x => `<i>${esc(x)}</i>`).join('')}</span>
        <b>${esc(r.titulo)}</b>
        <span>${esc(r.resumo)}</span>
        <span class="rp-bases">${bases.map(b => `<i>${esc(b.nome)} <small>${b.dias}</small></i>`).join('')}</span>
        <span class="rp-rodape">Melhor época: ${esc(r.meses.map(m => MESES[m - 1]).join(', '))}${r.crianca ? ' · <b>com criança pequena</b>' : ''}</span>
      </span>
    </button></li>`;
  }

  function mostrar() {
    if (!lista) return;
    const rs = filtrados().sort((a, b) => a.dias - b.dias || a.titulo.localeCompare(b.titulo, 'pt'));
    $('#rp-lista').innerHTML = rs.map(cartao).join('');
    $('#rp-total').textContent = rs.length === lista.length ? `${lista.length} roteiros` : `${rs.length} de ${lista.length} roteiros`;
    $('#rp-limpar').hidden = !Object.values(filtro).some(Boolean);
    sec.querySelectorAll('.passagens-filtros select').forEach(s => s.classList.toggle('ativo', !!s.value));
    sec.querySelectorAll('[data-estilo]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.estilo === filtro.estilo)));
    const v = $('#rp-vazio');
    v.hidden = rs.length > 0;
    v.textContent = 'Nenhum roteiro com esses filtros. Tente tirar um deles.';
  }

  function abrir(slug) {
    const r = lista && lista.find(x => x.slug === slug); if (!r) return;
    const d = $('#rp-detalhe');
    const foto = r.foto && r.foto.url;
    const fatos = [['Duração', dias(r.dias)], ['Países', r.paises], ['Estilo', r.estilos.join(', ')],
      ['Chegada', r.iata ? `${r.bases[0].nome} (${r.iata})` : '']].filter(([, v]) => v);
    const meses = `<div class="epoca-meses" aria-label="Melhores meses">${MESES.map((m, i) => `<i class="${r.meses.includes(i + 1) ? 'bom' : ''}">${m}</i>`).join('')}</div>`;
    const trilha = r.bases.map(b => `<li><b>${esc(b.nome)}</b><small>${dias(b.dias)}</small></li>`).join('');
    const diaHtml = r.dia_a_dia.map((x, i) => {
      const novaBase = i === 0 || r.dia_a_dia[i - 1].base !== x.base;
      return `${novaBase ? `<li class="rp-base-titulo" aria-hidden="true">${esc(x.base)}</li>` : ''}
      <li class="rp-dia">
        <details${i < 2 ? ' open' : ''}>
          <summary><span class="rp-n">Dia ${x.d}</span><span class="rp-dia-tit">${esc(x.titulo)}</span></summary>
          <ul>${x.lugares.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
          ${x.dica ? `<p class="rp-dica"><b>Dica</b> ${esc(x.dica)}</p>` : ''}
        </details>
      </li>`;
    }).join('');
    const passagens = r.iata ? `/?viagem=passagens&destino=${encodeURIComponent(r.iata)}#passagens` : '';
    d.innerHTML = `<div class="gd-topo" ${foto ? `style="background-image:url('${esc(foto)}')"` : ''}>
        <button type="button" class="gd-fechar" data-fechar aria-label="Fechar">✕</button>
        <small>${esc(r.regiao)} · ${dias(r.dias)}${r.crianca ? ' · com criança pequena' : ''}</small><h3 id="rp-nome">${esc(r.titulo)}</h3>
      </div>
      <div class="gd-corpo">
        <p>${esc(r.resumo)}</p>
        <dl class="gd-fatos">${fatos.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
        <div><h4>Melhor época: ${esc(listaMeses(r.meses))}</h4>${meses}</div>
        <div><h4>Onde dormir, cidade por cidade</h4><ol class="rp-trilha">${trilha}</ol></div>
        <div class="rp-dias-topo"><h4>Dia a dia</h4><button type="button" class="rp-abrir-todos" data-todos>Abrir todos os dias</button></div>
        <ol class="rp-dias">${diaHtml}</ol>
        <div class="rp-milhas">
          <h4>Como chegar com milhas</h4>
          <p>${r.iata ? `A porta de entrada deste roteiro é <b>${esc(r.bases[0].nome)} (${esc(r.iata)})</b>. Veja as passagens com milhas que o nosso robô encontrou para lá e quanto é um preço bom no Termômetro.` : 'Veja as passagens com milhas que o nosso robô encontrou.'}</p>
          <div class="gd-acoes">
            ${passagens ? `<a class="cta cta-a" href="${esc(passagens)}">Ver passagens com milhas</a>` : ''}
            ${r.iata ? `<a class="cta cta-b" href="/?viagem=radar&destino=${encodeURIComponent(r.iata)}#radar">Avisar quando aparecer</a>` : ''}
          </div>
        </div>
        ${r.guias.length ? `<div><h4>Guias dos destinos</h4><p class="rp-guias">${r.guias.map(g => `<a href="${esc(g.url)}">${esc(g.nome)}</a>`).join('')}</p></div>` : ''}
        <div class="gd-acoes">
          <a class="cta cta-b" href="roteiros/${esc(r.slug)}/">Página deste roteiro (para salvar ou enviar)</a>
          <button type="button" class="cta cta-b" data-compartilhar>Compartilhar</button>
        </div>
      </div>`;
    d.dataset.slug = r.slug;
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
    d.scrollTop = 0;
  }

  $('#rp-busca').addEventListener('input', e => { filtro.busca = e.target.value; mostrar(); });
  [['#rp-regiao', 'regiao'], ['#rp-duracao', 'duracao'], ['#rp-mes', 'mes'], ['#rp-publico', 'publico']].forEach(([s, k]) =>
    $(s).addEventListener('change', e => { filtro[k] = e.target.value; mostrar(); }));
  $('#rp-limpar').addEventListener('click', () => {
    Object.keys(filtro).forEach(k => { filtro[k] = ''; });
    $('#rp-busca').value = ''; sec.querySelectorAll('.passagens-filtros select').forEach(s => { s.value = ''; });
    mostrar();
  });
  $('#rp-estilos').addEventListener('click', e => { const b = e.target.closest('[data-estilo]'); if (b) { filtro.estilo = b.dataset.estilo; mostrar(); } });
  $('#rp-lista').addEventListener('click', e => { const b = e.target.closest('[data-roteiro]'); if (b) abrir(b.dataset.roteiro); });
  $('#rp-detalhe').addEventListener('click', e => {
    const d = $('#rp-detalhe');
    if (e.target === d || e.target.closest('[data-fechar]')) { d.close(); return; }
    const t = e.target.closest('[data-todos]');
    if (t) {
      const todos = [...d.querySelectorAll('.rp-dia details')], abrirTodos = todos.some(x => !x.open);
      todos.forEach(x => { x.open = abrirTodos; });
      t.textContent = abrirTodos ? 'Fechar todos os dias' : 'Abrir todos os dias';
      return;
    }
    if (e.target.closest('[data-compartilhar]')) {
      const url = `${location.origin}/roteiros/${d.dataset.slug}/`, titulo = d.querySelector('h3').textContent;
      if (navigator.share) navigator.share({ title: titulo, url }).catch(() => {});
      else navigator.clipboard?.writeText(url).then(() => { e.target.textContent = 'Link copiado'; });
    }
  });

  // Mês atual já sugerido no filtro de mês (sem aplicar).
  const agora = new Date().getMonth() + 1;
  $('#rp-mes').insertAdjacentHTML('beforeend', MESES_LONGO.map((m, i) => `<option value="${i + 1}">${m[0].toUpperCase() + m.slice(1)}${i + 1 === agora ? ' (este mês)' : ''}</option>`).join(''));

  const ver = () => { if (location.hash === '#roteiros-prontos') carregar(); };
  addEventListener('hashchange', ver);
  ver();
})();
