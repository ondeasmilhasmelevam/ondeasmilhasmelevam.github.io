/* Páginas só do dono (Termômetro de milhas): somem para o visitante; o sistema continua usando os dados.
   Para ver: abrir o site uma vez com ?dono=<código> (fica guardado neste navegador). ?dono=sair desliga. */
(() => {
  let conferindo = false;
  const HASH = '80ca62f02c3fde0e4a29155a254834bb0fc1a99dcfcf60de9849b63ed6991c63', CHAVE = 'oamml-dono';
  const marcar = sim => { window.oammlDono = sim; document.documentElement.classList.toggle('dono', sim); };
  marcar(localStorage.getItem(CHAVE) === HASH);
  const q = new URLSearchParams(location.search), cod = q.get('dono');
  const limpar = () => { q.delete('dono'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); };
  if (cod === 'sair') { localStorage.removeItem(CHAVE); marcar(false); limpar(); }
  else if (cod && crypto.subtle) {
    conferindo = true;
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(cod)).then(b => {
      const h = [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
      if (h === HASH) { localStorage.setItem(CHAVE, h); marcar(true); }
      conferindo = false; limpar(); desviar();
    });
  }
  // Visitante que cai no Termômetro (link antigo) vai para a Tabela de preços.
  const desviar = () => {
    if (conferindo || window.oammlDono || location.hash !== '#termometro') return;
    const u = new URLSearchParams(location.search);
    ['viagem', 'destino', 'cabine', 'origem', 'programa'].forEach(k => u.delete(k));
    history.replaceState(null, '', location.pathname + (u.toString() ? '?' + u : '') + '#quanto');
    dispatchEvent(new HashChangeEvent('hashchange'));
  };
  if (!cod || cod === 'sair') desviar();
  addEventListener('hashchange', desviar);
})();
