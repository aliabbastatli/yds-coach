/* YDS Coach — kişisel YDS çalışma uygulaması (GitHub Pages + Supabase giriş ve senkron) */
(() => {
  'use strict';

  const CFG = window.YDS_CONFIG || {};
  const LS = {
    get progress() { return `ydsc.progress.${user ? user.id : 'local'}`; },
    get dirty() { return `ydsc.dirty.${user ? user.id : 'local'}`; },
  };
  const EMPTY = () => ({ version: 1, days: {}, wrong: {} });
  const TZ = 'Europe/Istanbul';

  let PLAN = null, SETS = null, QUESTIONS = {};
  let progress = { version: 1, days: {}, wrong: {} };
  let saveTimer = null;
  let sb = null;          // Supabase istemcisi
  let user = null;        // oturum açan kullanıcı

  const $app = document.getElementById('app');
  const $sync = document.getElementById('sync');

  // ---------- storage helpers ----------
  const ls = {
    get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };

  function setSync(msg) { $sync.textContent = msg || ''; }

  // ---------- theme ----------
  const THEME_KEY = 'ydsc.theme';
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const themePref = () => ls.get(THEME_KEY, 'system');
  function applyTheme() {
    const pref = themePref();
    const t = pref === 'light' || pref === 'dark' ? pref : (mq.matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = t;
    document.querySelector('meta[name="theme-color"]').setAttribute('content', t === 'dark' ? '#172554' : '#1d4ed8');
    const b = document.getElementById('themeBtn');
    if (b) { b.textContent = t === 'dark' ? '☀' : '☾'; b.setAttribute('aria-label', t === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç'); }
  }
  function setTheme(pref) { pref === 'system' ? ls.del(THEME_KEY) : ls.set(THEME_KEY, pref); applyTheme(); }
  mq.addEventListener?.('change', () => { if (themePref() === 'system') applyTheme(); });
  document.getElementById('themeBtn')?.addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    if (location.hash.startsWith('#/settings')) route();
  });
  applyTheme();

  // ---------- senkron (Supabase) ----------
  const cloudReady = () => !!(CFG.supabaseUrl && CFG.supabaseKey && window.supabase);

  // Her gün kaydı "u" (son değişiklik zamanı) taşır; birleştirmede yeni olan kazanır.
  function mergeProgress(a, b) {
    const out = { version: 1, days: { ...(a.days || {}) }, wrong: { ...(a.wrong || {}) } };
    for (const [d, v] of Object.entries(b.days || {})) {
      const cur = out.days[d];
      if (!cur || (v.u || 0) > (cur.u || 0)) out.days[d] = v;
    }
    for (const [w, n] of Object.entries(b.wrong || {})) out.wrong[w] = Math.max(out.wrong[w] || 0, n);
    return out;
  }

  async function fetchRemote() {
    const { data, error } = await sb.from('progress').select('data').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    return data ? data.data : null;
  }

  async function loadRemote() {
    if (!sb || !user) { setSync(cloudReady() ? '' : 'Sadece bu cihazda kaydediliyor.'); return; }
    setSync('Senkronize ediliyor…');
    try {
      const remote = await fetchRemote();
      if (remote) progress = mergeProgress(remote, progress);
      saveLocal();
      if (ls.get(LS.dirty) || !remote) scheduleSave(0);
      setSync('Senkron ✓');
    } catch (e) {
      setSync(`Senkron hatası: ${e.message || e}. Değişiklikler cihazda tutuluyor.`);
    }
  }

  function saveLocal() { ls.set(LS.progress, JSON.stringify(progress)); }
  function loadLocal() {
    try { progress = JSON.parse(ls.get(LS.progress, '')) || EMPTY(); } catch { progress = EMPTY(); }
  }
  async function onSignedIn(u) {
    user = u;
    loadLocal();
    // Girişten önce bu cihazda çalışılmışsa o ilerlemeyi hesaba aktar (bir kez).
    const anon = ls.get('ydsc.progress.local');
    if (anon) {
      try { progress = mergeProgress(progress, JSON.parse(anon)); } catch { /* ignore */ }
      ls.del('ydsc.progress.local'); ls.del('ydsc.dirty.local');
      scheduleSave(0);
    }
    await loadRemote();
  }

  function scheduleSave(delay = 800) {
    saveLocal();
    ls.set(LS.dirty, '1');
    if (!sb || !user) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(pushRemote, delay);
  }

  async function pushRemote() {
    setSync('Kaydediliyor…');
    try {
      const remote = await fetchRemote();
      if (remote) progress = mergeProgress(progress, remote);
      const { error } = await sb.from('progress')
        .upsert({ user_id: user.id, data: progress, updated_at: new Date().toISOString() });
      if (error) throw error;
      saveLocal();
      ls.del(LS.dirty);
      setSync('Kaydedildi ✓');
    } catch (e) {
      setSync(`Kaydedilemedi (${e.message || e}). Cihazda duruyor, sonra tekrar denenecek.`);
    }
  }

  // ---------- dates ----------
  function todayISO() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
  function todayDayNo() {
    const n = daysBetween(PLAN.start, todayISO()) + 1;
    return Math.min(Math.max(n, 1), PLAN.days.length);
  }
  const GUN = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
  function fmtDate(iso) {
    const d = new Date(iso + 'T12:00:00');
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()} ${GUN[d.getDay()]}`;
  }

  // ---------- helpers ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dayInfo = n => PLAN.days[n - 1];
  const dayProg = n => (progress.days[n] ||= { done: false, scores: {} });
  const shuffle = arr => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const sample = (arr, k) => shuffle(arr).slice(0, k);
  const allWords = () => Object.values(SETS).flatMap(s => s.words);
  function setWords(no) { return no ? (SETS[String(no)]?.words || []) : []; }

  function streak() {
    let s = 0;
    for (let n = todayDayNo(); n >= 1; n--) {
      if (progress.days[n]?.done) s++;
      else if (n === todayDayNo()) continue;
      else break;
    }
    return s;
  }
  function doneCount() { return Object.values(progress.days).filter(d => d.done).length; }
  function missedCount() {
    let m = 0;
    for (let n = 1; n < todayDayNo(); n++) if (!progress.days[n]?.done) m++;
    return m;
  }

  // ---------- quiz builders ----------
  function mcqMeaning(word, pool) {
    const others = sample(pool.filter(x => x.m !== word.m && x.w !== word.w), 4).map(x => x.m);
    const opts = shuffle([word.m, ...others]);
    return { q: `"${word.w}" (${word.t}) ne demek?`, o: opts, a: opts.indexOf(word.m), e: `${word.w} = ${word.m} · kalıp: ${word.k}`, word: word.w };
  }
  function mcqWord(word, pool) {
    const same = pool.filter(x => x.t === word.t && x.w !== word.w);
    const others = sample(same.length >= 4 ? same : pool.filter(x => x.w !== word.w), 4).map(x => x.w);
    const opts = shuffle([word.w, ...others]);
    return { q: `İngilizcesi hangisi? "${word.m}"`, o: opts, a: opts.indexOf(word.w), e: `${word.m} = ${word.w} · kalıp: ${word.k}`, word: word.w };
  }
  function blankPattern(word) {
    const base = word.w.split(' ')[0].toLowerCase();
    const stem = base.length > 4 ? base.slice(0, base.length - (base.endsWith('e') ? 1 : 0)) : base;
    const re = new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z]*`, 'i');
    if (word.t === 'phr v' || word.t === 'conj' || word.t === 'prep') return null;
    if (!re.test(word.k)) return null;
    return word.k.replace(re, '______');
  }
  function mcqPattern(word, pool) {
    const blank = blankPattern(word);
    if (!blank) return null;
    const same = pool.filter(x => x.t === word.t && x.w !== word.w);
    const others = sample(same.length >= 4 ? same : pool.filter(x => x.w !== word.w), 4).map(x => x.w);
    const opts = shuffle([word.w, ...others]);
    return { q: `Kalıbı tamamla: "${blank}"`, o: opts, a: opts.indexOf(word.w), e: `${word.k} → ${word.m}`, word: word.w };
  }

  function buildQuiz(n, type) {
    const info = dayInfo(n);
    const pool = allWords();
    const own = setWords(info.set);
    if (type === 'kelime') return shuffle(own).map((w, i) => (i % 2 ? mcqWord(w, pool) : mcqMeaning(w, pool)));
    if (type === 'kalip') return shuffle(own).map(w => mcqPattern(w, pool)).filter(Boolean);
    if (type === 'tekrar') {
      const rev = info.reviewDays.flatMap(d => setWords(dayInfo(d).set));
      const wrong = Object.entries(progress.wrong).sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([w]) => pool.find(x => x.w === w)).filter(Boolean);
      const learned = PLAN.days.slice(0, n - 1).flatMap(d => setWords(d.set));
      let items = [...new Map([...wrong, ...sample(rev, 14)].map(w => [w.w, w])).values()];
      if (items.length < 10) items = [...items, ...sample(learned.filter(w => !items.includes(w)), 15 - items.length)];
      return shuffle(items).slice(0, 20).map((w, i) => (i % 2 ? mcqMeaning(w, pool) : mcqWord(w, pool)));
    }
    if (type === 'gramer') return (QUESTIONS[n]?.grammar || []).slice();
    if (type === 'okuma') return (QUESTIONS[n]?.reading?.questions || []).slice();
    return [];
  }

  function tasksFor(n) {
    const info = dayInfo(n);
    const t = [];
    if (info.set) t.push({ type: 'kelime', title: `Yeni kelimeler (Set ${info.set})`, sub: `${setWords(info.set).length} kelime · ${info.setLabel}` });
    if (info.set) t.push({ type: 'kalip', title: 'Kalıp testi', sub: 'Kelimeyi kalıbın içinde bul' });
    if (n > 1) t.push({ type: 'tekrar', title: 'Tekrar testi', sub: info.reviewDays.length ? `Gün ${info.reviewDays.join(', ')} + hatalı kelimeler` : 'Önceki kelimeler + hatalı kelimeler' });
    if (QUESTIONS[n]?.grammar?.length) t.push({ type: 'gramer', title: 'Gramer & kelime soruları', sub: `${QUESTIONS[n].grammar.length} YDS tipi soru` });
    if (QUESTIONS[n]?.reading) t.push({ type: 'okuma', title: `Okuma: ${QUESTIONS[n].reading.title}`, sub: `${QUESTIONS[n].reading.questions.length} soru` });
    return t;
  }

  // ---------- views ----------
  function viewHome() {
    const n = todayDayNo();
    const before = daysBetween(PLAN.start, todayISO()) < 0;
    const examLeft = daysBetween(todayISO(), PLAN.exam);
    $app.innerHTML = `
      ${before ? `<div class="warn">Program ${fmtDate(PLAN.start)} günü başlıyor.</div>` : ''}
      <div class="stats" style="margin-top:8px">
        <div class="stat"><b>${doneCount()}</b><span>tamamlanan gün</span></div>
        <div class="stat"><b>${streak()}</b><span>seri (gün)</span></div>
        <div class="stat"><b>${Math.max(examLeft, 0)}</b><span>sınava gün</span></div>
      </div>
      ${missedCount() ? `<p class="warn" style="margin-top:10px">${missedCount()} geçmiş gün tamamlanmamış. Plan sayfasından kırmızı günlere bakabilirsin.</p>` : ''}
      ${dayCard(n, true)}`;
    bindDayCard(n);
  }

  function dayCard(n, hero = false) {
    const info = dayInfo(n);
    const p = progress.days[n] || { scores: {} };
    const tasks = tasksFor(n);
    const tlist = tasks.map(t => {
      const s = p.scores?.[t.type];
      return `<a class="task ${s ? 'ok' : ''}" href="#/quiz/${n}/${t.type}">
        <div><div class="t-title">${s ? '✓ ' : ''}${esc(t.title)}</div><div class="t-sub">${esc(t.sub)}</div></div>
        <span class="pill ${s ? 'green' : ''}">${s ? `${s.c}/${s.t}` : 'Başla'}</span></a>`;
    }).join('');
    return `<section class="card ${hero ? 'hero' : ''}">
      <div class="row"><span class="pill">Gün ${n}</span><span class="pill ${info.phase.startsWith('3') ? 'orange' : info.phase.startsWith('2') ? 'green' : ''}">Faz ${esc(info.phase)}</span><span class="muted">${fmtDate(info.date)}</span></div>
      <div class="topic">${esc(info.topic)}</div>
      ${info.note ? `<p class="pill red">★ ${esc(info.note)}</p>` : ''}
      <p class="muted">${info.set ? `Kelime: Set ${info.set} · ${esc(info.setLabel)}` : 'Yeni kelime yok, tekrar günü'}${info.reviewDays.length ? ` · Tekrar: Gün ${info.reviewDays.join(', ')}` : ''}${info.questionCount ? ` · Hedef soru: ${info.questionCount}` : ''}</p>
      ${info.set ? `<p><a class="btn" href="#/day/${n}/words">Kelime listesini aç</a></p>` : ''}
      <h2>Bugünün antrenmanı</h2>
      <div class="tasks">${tlist || '<p class="muted">Bu gün için uygulama içi test yok. Plandaki çalışmayı kitabından/denemenden yap.</p>'}</div>
      ${!QUESTIONS[n] && info.questionCount ? `<p class="note">Bu günün gramer/soru tipi soruları henüz eklenmedi. Konuyu kaynağından çalış, doğru sayını aşağıya yaz.</p>
        <label for="manual">Kitap/deneme doğru sayısı (hedef ${info.questionCount})</label>
        <div class="row"><input id="manual" type="text" inputmode="numeric" style="max-width:120px" value="${esc(p.scores?.manual?.c ?? '')}"><span class="muted">/ ${info.questionCount}</span><button class="btn" id="saveManual">Kaydet</button></div>` : ''}
      <div class="row" style="margin-top:16px">
        <button class="btn ${p.done ? 'done' : 'primary'}" id="toggleDone">${p.done ? '✓ Gün tamamlandı' : 'Günü tamamladım'}</button>
        ${n > 1 ? `<a class="btn" href="#/day/${n - 1}">← Gün ${n - 1}</a>` : ''}
        ${n < PLAN.days.length ? `<a class="btn" href="#/day/${n + 1}">Gün ${n + 1} →</a>` : ''}
      </div>
    </section>`;
  }

  function bindDayCard(n) {
    document.getElementById('toggleDone')?.addEventListener('click', () => {
      const p = dayProg(n);
      p.done = !p.done;
      p.doneAt = p.done ? new Date().toISOString() : null;
      p.u = Date.now();
      scheduleSave(); route();
    });
    document.getElementById('saveManual')?.addEventListener('click', () => {
      const v = parseInt(document.getElementById('manual').value, 10);
      if (Number.isNaN(v)) return;
      dayProg(n).scores.manual = { c: v, t: dayInfo(n).questionCount, at: new Date().toISOString() };
      dayProg(n).u = Date.now();
      scheduleSave(); route();
    });
  }

  function viewDay(n) {
    $app.innerHTML = `<p><a href="#/plan">← Plan</a></p>${dayCard(n, n === todayDayNo())}`;
    bindDayCard(n);
  }

  function viewWordsOfDay(n) {
    const info = dayInfo(n);
    const ws = setWords(info.set);
    $app.innerHTML = `<p><a href="#/day/${n}">← Gün ${n}</a></p>
      <h1>Set ${info.set} · ${esc(info.setLabel)}</h1>
      <p class="muted">Türkçeleri gizleyip kendini test et. Gizliyken bir satıra dokununca anlamı açılır.</p>
      <div class="row"><button class="btn" id="hide">Türkçeyi gizle / göster</button></div>
      <table class="words" id="wt"><thead><tr><th>#</th><th>Kelime</th><th>Kalıp</th><th>Türkçesi</th></tr></thead><tbody>
      ${ws.map((w, i) => `<tr><td class="muted">${i + 1}</td><td><span class="w">${esc(w.w)}</span> <span class="ty">(${esc(w.t)})</span></td><td>${esc(w.k)}</td><td class="tr">${esc(w.m)}</td></tr>`).join('')}
      </tbody></table>`;
    const wt = document.getElementById('wt');
    document.getElementById('hide').addEventListener('click', () => { wt.classList.toggle('hide-tr'); wt.querySelectorAll('td.tr').forEach(td => td.classList.remove('show')); });
    wt.addEventListener('click', e => { const td = e.target.closest('td.tr'); if (td && wt.classList.contains('hide-tr')) td.classList.toggle('show'); });
  }

  function viewPlan() {
    const today = todayDayNo();
    let html = `<h1>115 günlük plan</h1><p class="muted">Yeşil: tamamlandı · Kırmızı: geçmiş ve yapılmamış · Mavi çerçeve: bugün. Bir güne dokunarak aç.</p>`;
    for (let w = 0; w < Math.ceil(PLAN.days.length / 7); w++) {
      html += `<div class="weekrow">${w + 1}. hafta · Faz ${esc(PLAN.days[w * 7].phase)}</div><div class="grid">`;
      for (const d of PLAN.days.slice(w * 7, w * 7 + 7)) {
        const done = progress.days[d.day]?.done;
        const cls = ['cell', done ? 'done' : '', d.day === today ? 'today' : '', !done && d.day < today ? 'missed' : '', /DENEME|SINAV|TEKRAR|FAZ/.test(d.topic) ? 'special' : ''].join(' ');
        html += `<a class="${cls}" href="#/day/${d.day}" title="${esc(d.topic)}">${done ? '✓' : d.day}<small>${d.date.slice(8, 10)}.${d.date.slice(5, 7)}</small></a>`;
      }
      html += `</div>`;
    }
    $app.innerHTML = html;
  }

  function viewAllWords() {
    const upto = todayDayNo();
    const learned = PLAN.days.slice(0, upto).filter(d => d.set).map(d => ({ day: d.day, set: d.set }));
    const rows = learned.flatMap(({ day, set }) => setWords(set).map(w => ({ ...w, day })));
    const wrongList = Object.entries(progress.wrong).sort((a, b) => b[1] - a[1]).slice(0, 30);
    $app.innerHTML = `<h1>Kelimelerim</h1>
      <p class="muted">Bugüne kadar ${rows.length} kelime. Yanlış yaptıkların tekrar testinde öncelikli çıkar.</p>
      ${wrongList.length ? `<h2>En çok yanlış yaptıkların</h2><p>${wrongList.map(([w, c]) => `<span class="pill red" style="margin:2px">${esc(w)} ×${c}</span>`).join(' ')}</p>` : ''}
      <label for="q">Ara</label><input id="q" type="search" placeholder="kelime ya da Türkçe">
      <table class="words"><thead><tr><th>Kelime</th><th>Türkçesi</th><th>Gün</th></tr></thead><tbody id="tb"></tbody></table>`;
    const tb = document.getElementById('tb');
    const render = (f = '') => {
      const s = f.toLowerCase();
      tb.innerHTML = rows.filter(r => !s || r.w.toLowerCase().includes(s) || r.m.toLowerCase().includes(s))
        .map(r => `<tr><td><span class="w">${esc(r.w)}</span> <span class="ty">(${esc(r.t)})</span><br><span class="muted">${esc(r.k)}</span></td><td>${esc(r.m)}</td><td class="muted">${r.day}</td></tr>`).join('');
    };
    render();
    document.getElementById('q').addEventListener('input', e => render(e.target.value));
  }

  function viewQuiz(n, type) {
    const qs = buildQuiz(n, type);
    if (!qs.length) { $app.innerHTML = `<p>Bu test için soru yok.</p><a class="btn" href="#/day/${n}">Geri</a>`; return; }
    const title = tasksFor(n).find(t => t.type === type)?.title || 'Test';
    const reading = type === 'okuma' ? QUESTIONS[n].reading : null;
    let i = 0, correct = 0, answered = false;
    const wrongHere = [];

    const draw = () => {
      const q = qs[i];
      $app.innerHTML = `<p><a href="#/day/${n}">← Gün ${n}</a></p>
        <section class="card quiz">
          <div class="row" style="justify-content:space-between"><b>${esc(title)}</b><span class="muted">${i + 1} / ${qs.length}</span></div>
          <div class="progressbar" aria-hidden="true"><div style="width:${(i / qs.length) * 100}%"></div></div>
          ${reading ? `<details ${i === 0 ? 'open' : ''} style="margin-top:12px"><summary><b>Metni göster</b></summary><p class="reading">${esc(reading.text)}</p></details>` : ''}
          <div class="q">${esc(q.q)}</div>
          <div class="opts">${q.o.map((o, k) => `<button class="opt" data-k="${k}">${String.fromCharCode(65 + k)}) ${esc(o)}</button>`).join('')}</div>
          <div id="fb"></div>
        </section>`;
      answered = false;
      $app.querySelectorAll('.opt').forEach(b => b.addEventListener('click', () => pick(+b.dataset.k)));
    };

    const pick = k => {
      if (answered) return;
      answered = true;
      const q = qs[i];
      const ok = k === q.a;
      if (ok) correct++; else if (q.word) { wrongHere.push(q.word); progress.wrong[q.word] = (progress.wrong[q.word] || 0) + 1; }
      $app.querySelectorAll('.opt').forEach(b => {
        const kk = +b.dataset.k; b.disabled = true;
        if (kk === q.a) b.classList.add('correct'); else if (kk === k) b.classList.add('wrong');
      });
      document.getElementById('fb').innerHTML = `<div class="feedback"><b>${ok ? 'Doğru!' : 'Yanlış.'}</b> ${esc(q.e || '')}</div>
        <div class="row" style="margin-top:12px"><button class="btn primary" id="next">${i + 1 < qs.length ? 'Sonraki' : 'Bitir'}</button></div>`;
      document.getElementById('next').addEventListener('click', () => { i++; i < qs.length ? draw() : finish(); });
      document.getElementById('next').focus();
    };

    const finish = () => {
      const p = dayProg(n);
      const prev = p.scores[type];
      p.scores[type] = { c: correct, t: qs.length, at: new Date().toISOString(), best: Math.max(correct, prev?.best || 0) };
      if (tasksFor(n).every(t => p.scores[t.type]) && !p.done) { p.done = true; p.doneAt = new Date().toISOString(); }
      p.u = Date.now();
      scheduleSave();
      $app.innerHTML = `<section class="card">
        <h1>${correct} / ${qs.length}</h1>
        <p class="muted">${esc(title)} · Gün ${n}</p>
        ${wrongHere.length ? `<p>Tekrar listesine eklenenler: ${[...new Set(wrongHere)].map(w => `<span class="pill red" style="margin:2px">${esc(w)}</span>`).join(' ')}</p>` : '<p>Hepsi doğru, harika!</p>'}
        ${p.done ? '<p class="pill green">Günün tüm testleri bitti, gün tamamlandı olarak işaretlendi ✓</p>' : ''}
        <div class="row"><a class="btn primary" href="#/day/${n}">Güne dön</a><a class="btn" href="#/quiz/${n}/${type}?r=${Date.now()}">Tekrar çöz</a></div>
      </section>`;
    };
    draw();
  }

  function viewSettings() {
    const tp = themePref();
    $app.innerHTML = `<h1>Ayarlar</h1>
      <section class="card">
        <h2 style="margin-top:0">Tema</h2>
        <div class="seg" role="group" aria-label="Tema">
          <button type="button" data-theme-pref="light" aria-pressed="${tp === 'light'}">Açık</button>
          <button type="button" data-theme-pref="dark" aria-pressed="${tp === 'dark'}">Koyu</button>
          <button type="button" data-theme-pref="system" aria-pressed="${tp === 'system'}">Sistem</button>
        </div>
        <p class="note">“Sistem” telefonun/bilgisayarın ayarını takip eder.</p>
      </section>
      <section class="card">
        <h2 style="margin-top:0">Hesap</h2>
        ${user ? `<p>Giriş yapıldı: <b>${esc(user.email)}</b></p><p class="note">İlerlemen Supabase’te saklanıyor. Hangi cihazdan girersen gir aynı veriyi görürsün.</p>
          <div class="row"><button class="btn" id="syncNow">Şimdi senkronla</button><button class="btn" id="logout">Çıkış yap</button></div>`
        : cloudReady() ? `<p class="note">Giriş yapmadın. İlerleme sadece bu cihazda.</p><a class="btn primary" href="#/login">Giriş yap</a>`
        : `<p class="note">Supabase ayarı henüz yapılmadı (config.js). İlerleme sadece bu cihazda tutuluyor.</p>`}
      </section>
      <section class="card"><h2 style="margin-top:0">Yedek</h2>
        <div class="row"><button class="btn" id="export">İlerlemeyi indir (.json)</button></div></section>`;
    document.getElementById('syncNow')?.addEventListener('click', async () => { await loadRemote(); scheduleSave(0); });
    document.getElementById('logout')?.addEventListener('click', async () => { await sb.auth.signOut(); user = null; loadLocal(); location.hash = '#/login'; });
    $app.querySelectorAll('[data-theme-pref]').forEach(b => b.addEventListener('click', () => { setTheme(b.dataset.themePref); route(); }));
    document.getElementById('export').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(progress, null, 1)], { type: 'application/json' }));
      a.download = `yds-progress-${todayISO()}.json`; a.click();
    });
  }

  function viewLogin() {
    if (!cloudReady()) { location.hash = '#/'; return; }
    if (user) { location.hash = '#/'; return; }
    let email = ls.get('ydsc.lastEmail', '');
    const step1 = () => {
      $app.innerHTML = `<section class="card" style="max-width:440px;margin:24px auto">
        <h1>Giriş yap</h1>
        <p class="muted">Şifre yok. E-postanı yaz, gelen <b>kodu</b> gir ya da maildeki bağlantıya dokun. İlk girişte hesabın kendiliğinden açılır.</p>
        <form id="f1">
          <label for="em">E-posta</label>
          <input id="em" type="email" inputmode="email" autocomplete="email" required value="${esc(email)}">
          <div class="row" style="margin-top:16px"><button class="btn primary" type="submit" id="b1">Giriş kodu gönder</button></div>
          <p id="m1" class="note" role="alert"></p>
        </form>
        <p class="note">Senin ilerlemeni sadece sen görürsün; her hesabın verisi ayrı tutulur.</p></section>`;
      document.getElementById('f1').addEventListener('submit', async ev => {
        ev.preventDefault();
        email = document.getElementById('em').value.trim().toLowerCase();
        const btn = document.getElementById('b1'), msg = document.getElementById('m1');
        btn.disabled = true; msg.textContent = 'Gönderiliyor…';
        const { error } = await sb.auth.signInWithOtp({
          email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname },
        });
        btn.disabled = false;
        if (error) {
          msg.textContent = /rate limit|seconds/i.test(error.message) ? 'Çok sık kod istendi. Biraz bekleyip tekrar dene.'
            : /not authorized/i.test(error.message) ? 'Bu adrese şu an giriş maili gönderilemiyor (mail servisi henüz herkese açık değil).'
            : `Gönderilemedi: ${error.message}`;
          return;
        }
        ls.set('ydsc.lastEmail', email);
        step2();
      });
    };
    const step2 = () => {
      $app.innerHTML = `<section class="card" style="max-width:440px;margin:24px auto">
        <h1>Kodu gir</h1>
        <p class="muted"><b>${esc(email)}</b> adresine giriş maili gönderildi. Gelen kutunu ve spam klasörünü kontrol et.</p>
        <form id="f2">
          <label for="code">Giriş kodu</label>
          <input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" maxlength="10" required>
          <div class="row" style="margin-top:16px"><button class="btn primary" type="submit" id="b2">Giriş yap</button>
          <button class="btn" type="button" id="back">E-postayı değiştir</button></div>
          <p id="m2" class="note" role="alert"></p>
        </form>
        <p class="note">Mailde kod yerine sadece bağlantı varsa bağlantıya dokunman yeterli.</p></section>`;
      document.getElementById('code').focus();
      document.getElementById('back').addEventListener('click', step1);
      document.getElementById('f2').addEventListener('submit', async ev => {
        ev.preventDefault();
        const btn = document.getElementById('b2'), msg = document.getElementById('m2');
        btn.disabled = true; msg.textContent = 'Kontrol ediliyor…';
        const { data, error } = await sb.auth.verifyOtp({ email, token: document.getElementById('code').value.trim(), type: 'email' });
        btn.disabled = false;
        if (error) { msg.textContent = /expired|invalid/i.test(error.message) ? 'Kod hatalı ya da süresi dolmuş. Yeni kod iste.' : `Giriş başarısız: ${error.message}`; return; }
        await onSignedIn(data.user);
        location.hash = '#/';
      });
    };
    step1();
  }

  // ---------- router ----------
  function route() {
    const h = location.hash.replace(/^#/, '').split('?')[0] || '/';
    const parts = h.split('/').filter(Boolean);
    document.querySelectorAll('.topbar nav a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#/' + (parts[0] || '')));
    const num = x => Math.min(Math.max(parseInt(x, 10) || 1, 1), PLAN.days.length);
    if (!parts.length) viewHome();
    else if (parts[0] === 'plan') viewPlan();
    else if (parts[0] === 'words') viewAllWords();
    else if (parts[0] === 'settings') viewSettings();
    else if (parts[0] === 'login') viewLogin();
    else if (parts[0] === 'day' && parts[2] === 'words') viewWordsOfDay(num(parts[1]));
    else if (parts[0] === 'day') viewDay(num(parts[1]));
    else if (parts[0] === 'quiz') viewQuiz(num(parts[1]), parts[2]);
    else viewHome();
    window.scrollTo(0, 0);
  }

  async function init() {
    const [plan, sets, questions] = await Promise.all(['data/plan.json', 'data/sets.json', 'data/questions.json']
      .map(u => fetch(u, { cache: 'no-cache' }).then(r => r.json())));
    PLAN = plan; SETS = sets; QUESTIONS = questions;
    if (cloudReady()) {
      sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });
      const { data } = await sb.auth.getSession();   // maildeki bağlantıdan dönüşte oturumu da burada alır
      user = data.session?.user || null;
      sb.auth.onAuthStateChange((_e, session) => {
        const was = user?.id;
        user = session?.user || null;
        if (user && user.id !== was) { loadLocal(); loadRemote().then(() => { if (!location.hash.startsWith('#/quiz/')) route(); }); }
      });
      if (/access_token=|error_description=/.test(location.hash)) history.replaceState(null, '', location.pathname + '#/');
      if (!user && !location.hash.startsWith('#/login')) location.hash = '#/login';
    }
    loadLocal();
    window.addEventListener('hashchange', route);
    route();
    const inQuiz = () => location.hash.startsWith('#/quiz/');
    await loadRemote();
    if (!inQuiz()) route();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') loadRemote().then(() => { if (!inQuiz()) route(); });
    });
  }
  init().catch(e => { $app.innerHTML = `<p class="warn">Uygulama yüklenemedi: ${esc(e.message)}</p>`; });
})();
