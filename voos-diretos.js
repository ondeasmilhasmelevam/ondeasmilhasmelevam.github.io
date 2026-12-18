/* Voos diretos pelo mundo (Mapa de rotas → Voos diretos): só assinante; os dados vêm do servidor da assinatura. */
(() => {
  const $ = s => document.querySelector(s);
  const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  let D = null, chegam = null, carregando = null;
  const nome = i => { const a = D.a[i] || []; return [a[0], a[1]].filter(Boolean).join(' · ') || i; };
  const dur = m => m ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : '';
  function carregar() {
    if (D || carregando) return carregando || Promise.resolve();
    $('#diretos-info').textContent = 'Carregando…';
    carregando = (async () => {
      const r = await fetch('https://oamml-assinatura.ondeasmilhasmelevam.workers.dev/diretos', { headers: { authorization: `Bearer ${await window.oammlToken()}` } });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Error(d.erro || 'Não deu para carregar agora.');
      D = d; chegam = {};
      for (const [o, L] of Object.entries(D.r)) for (const [de, cia, m] of L) (chegam[de] = chegam[de] || []).push([o, cia, m]);
      Object.values(chegam).forEach(L => L.sort((a, b) => (a[2] || 9999) - (b[2] || 9999)));
      $('#diretos-lista').innerHTML = Object.keys(D.a).filter(i => D.r[i] || chegam[i]).sort((a, b) => nome(a).localeCompare(nome(b), 'pt'))
        .map(i => `<option value="${esc(i)}">${esc(nome(i))}</option>`).join('');
      $('#diretos-info').textContent = `${Object.keys(D.r).length.toLocaleString('pt-BR')} aeroportos de origem e ${Object.values(D.r).reduce((s, L) => s + L.length, 0).toLocaleString('pt-BR')} voos diretos. Digite um aeroporto ou cidade.`;
      mostrar();
    })().catch(e => { $('#diretos-info').textContent = e.message; }).finally(() => { carregando = null; });
    return carregando;
  }
  function achar(t) {
    const T = t.trim().toUpperCase();
    if (D.a[T]) return [T];
    const n = norm(t);
    if (n.length < 3) return [];
    return Object.keys(D.a).filter(i => norm(D.a[i][0]) === n || (n.length >= 4 && norm(nome(i)).startsWith(n)));
  }
  function mostrar() {
    if (!D) return;
    const t = $('#diretos-aero').value, sai = $('#diretos-sentido').value === 'sai', cia = norm($('#diretos-cia').value);
    if (!t.trim()) { $('#diretos-res').innerHTML = ''; return; }
    const aeros = achar(t).filter(i => (sai ? D.r : chegam)[i]);
    if (!aeros.length) { $('#diretos-res').innerHTML = ''; $('#diretos-info').textContent = 'Não achei voos diretos para esse aeroporto ou cidade. Tente o código de 3 letras, como LIS ou MIA.'; return; }
    let total = 0;
    $('#diretos-res').innerHTML = aeros.map(i => {
      const L = ((sai ? D.r : chegam)[i] || []).filter(x => !cia || norm(x[1]).includes(cia));
      total += L.length;
      if (!L.length) return '';
      const parcial = sai && (D.parcial || []).includes(i) ? '<small> · lista parcial: pode haver mais destinos</small>' : '';
      return `<li class="diretos-aero"><h4><b>${esc(i)}</b> ${esc(nome(i))} <span>${sai ? 'para' : 'chegando de'} ${L.length} ${L.length === 1 ? 'aeroporto' : 'aeroportos'}</span>${parcial}</h4>
        <ul>${L.map(([x, c, m]) => `<li><b>${esc(x)}</b><span class="d-cid">${esc(nome(x))}</span><span class="d-cia">${esc(c)}</span><span class="d-dur">${esc(dur(m))}</span></li>`).join('')}</ul></li>`;
    }).join('');
    $('#diretos-info').textContent = total ? `${total} voos diretos${cia ? ' dessa companhia' : ''}, do mais curto ao mais longo.` : 'Nenhum voo direto dessa companhia.';
  }
  document.addEventListener('voos-diretos', () => { carregar(); });
  ['#diretos-aero', '#diretos-cia'].forEach(s => $(s) && $(s).addEventListener('input', mostrar));
  $('#diretos-sentido') && $('#diretos-sentido').addEventListener('change', mostrar);
  $('#diretos-form') && $('#diretos-form').addEventListener('submit', e => { e.preventDefault(); mostrar(); });
})();
