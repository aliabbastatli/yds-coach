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

  let PLAN = null, SETS = null, QUESTIONS = {}, TACTICS = [];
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

  // Kısa bildirim balonu: senkron durumu ve küçük onaylar burada görünür.
  let toastTimer = null;
  function toast(msg, kind = 'info', ms = 1800) {
    if (!msg) return;
    $sync.textContent = msg;
    $sync.dataset.kind = kind;
    $sync.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $sync.classList.remove('show'), ms);
  }
  function setSync(msg) {
    if (!msg) return;
    if (/hata|Kaydedilemedi/i.test(msg)) toast(msg, 'error', 5000);
    else if (/✓/.test(msg)) toast(msg.replace(' ✓', ''), 'ok', 1400);
  }
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const buzz = ms => { try { navigator.vibrate?.(ms); } catch { /* ignore */ } };

  // ---------- theme ----------
  const THEME_KEY = 'ydsc.theme';
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const themePref = () => ls.get(THEME_KEY, 'system');
  function applyTheme() {
    const pref = themePref();
    const t = pref === 'light' || pref === 'dark' ? pref : (mq.matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = t;
    document.querySelector('meta[name="theme-color"]').setAttribute('content', t === 'dark' ? '#15171c' : '#f6f7f9');
    const b = document.getElementById('themeBtn');
    if (b) { b.innerHTML = t === 'dark' ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/></svg>'; b.setAttribute('aria-label', t === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç'); }
  }
  function setTheme(pref) { pref === 'system' ? ls.del(THEME_KEY) : ls.set(THEME_KEY, pref); applyTheme(); }
  mq.addEventListener?.('change', () => { if (themePref() === 'system') applyTheme(); });
  // Tema değişimi: düğmeden başlayıp ekrana yayılan daire (View Transitions API).
  function switchTheme(pref, x, y) {
    const root = document.documentElement;
    const apply = () => { setTheme(pref); if (location.hash.startsWith('#/settings')) route(); };
    if (!document.startViewTransition || reducedMotion()) {
      root.classList.add('theme-fade'); apply();
      setTimeout(() => root.classList.remove('theme-fade'), 350);
      return;
    }
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.classList.add('theme-vt');
    const vt = document.startViewTransition(apply);
    vt.ready.then(() => root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 620, easing: 'cubic-bezier(.22,.8,.24,1)', pseudoElement: '::view-transition-new(root)' },
    )).catch(() => {});
    vt.finished.finally(() => root.classList.remove('theme-vt'));
  }
  document.getElementById('themeBtn')?.addEventListener('click', e => {
    const b = e.currentTarget.getBoundingClientRect();
    switchTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', b.left + b.width / 2, b.top + b.height / 2);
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
    // Her kullanıcının programı kendi başlangıç gününden sayılır; iki kayıt varsa erken olanı geçerli.
    const starts = [a.start, b.start].filter(Boolean).sort();
    if (starts.length) out.start = starts[0];
    // Sınav tarihi: en son değiştirilen geçerli.
    const ex = [a, b].filter(x => x.exam).sort((x, y) => (y.examU || 0) - (x.examU || 0))[0];
    if (ex) { out.exam = ex.exam; out.examU = ex.examU || 0; }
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
      const startAdded = ensureStart();
      if (ls.get(LS.dirty) || !remote || startAdded) scheduleSave(0);
      setSync('Senkron ✓');
      ensureReminder();
    } catch (e) {
      setSync(`Senkron hatası: ${e.message || e}. Değişiklikler cihazda tutuluyor.`);
    }
  }

  // İlk girişte hatırlatma otomatik açılır (08:30 ve 20:30, her gün). Kullanıcı Ayarlar'dan değiştirebilir ya da kapatabilir.
  // Satır zaten varsa (kullanıcı ayarı değiştirmiş ya da kapatmışsa) dokunulmaz.
  let reminderChecked = null;
  async function ensureReminder() {
    if (!sb || !user || reminderChecked === user.id) return;
    reminderChecked = user.id;
    try {
      const { data, error } = await sb.from('reminders').select('user_id').eq('user_id', user.id).maybeSingle();
      if (error || data) return;
      await sb.from('reminders').insert({
        user_id: user.id, email: user.email, enabled: true, morning: '08:30', evening: '20:30',
        weekdays: [1, 2, 3, 4, 5, 6, 7], tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Istanbul',
      });
    } catch { reminderChecked = null; }
  }

  function saveLocal() { ls.set(LS.progress, JSON.stringify(progress)); }
  // Başlangıç günü yoksa hesabın açıldığı gün (İstanbul saatiyle) yazılır. Yeni kullanıcı Gün 1'den başlar.
  function ensureStart() {
    if (progress.start) return false;
    const created = user?.created_at ? new Date(user.created_at) : new Date();
    progress.start = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(created);
    return true;
  }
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
  const userStart = () => progress.start || todayISO();
  const examDate = () => progress.exam || PLAN.exam;
  function todayDayNo() {
    const n = daysBetween(userStart(), todayISO()) + 1;
    return Math.min(Math.max(n, 1), PLAN.days.length);
  }
  // Gün n'in bu kullanıcı için tarihi
  function dayDate(n) {
    const d = new Date(userStart() + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n - 1);
    return d.toISOString().slice(0, 10);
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
    if (type === 'gramer') return shuffle(grammarFor(n).qs);
    if (type === 'okuma') return (QUESTIONS[n]?.reading?.questions || []).slice();
    return [];
  }

  // Günün gramer soruları. Tekrar günlerinde önceki günlerin sorularından karışık bir test kurulur.
  function grammarFor(n) {
    const own = QUESTIONS[n]?.grammar;
    if (own?.length) return { qs: own, review: false };
    const topic = dayInfo(n).topic;
    let from = 0, count = 0;
    if (/^HAFTALIK TEKRAR/.test(topic)) { from = Math.max(1, n - 6); count = 15; }
    else if (/^Gramer genel tekrar/.test(topic)) { from = 1; count = 20; }
    else if (/^FAZ 1 BİTİŞ/.test(topic)) { from = 1; count = 40; }
    else if (/^MİNİ DENEME|^YARIM DENEME/.test(topic)) { from = 1; count = 30; }
    if (!count) return { qs: [], review: false };
    const pool = [];
    for (let d = from; d < n; d++) pool.push(...(QUESTIONS[d]?.grammar || []));
    return { qs: sample(pool, Math.min(count, pool.length)), review: true };
  }
  function notesFor(n) { return QUESTIONS[n]?.notes || null; }
  function tacticFor(n) {
    const topic = dayInfo(n).topic;
    return TACTICS.find(t => topic.includes(t.match)) || null;
  }

  function tasksFor(n) {
    const info = dayInfo(n);
    const t = [];
    if (info.set) t.push({ type: 'kelime', title: `Yeni kelimeler (Set ${info.set})`, sub: `${setWords(info.set).length} kelime · ${info.setLabel}` });
    if (info.set) t.push({ type: 'kalip', title: 'Kalıp testi', sub: 'Kelimeyi kalıbın içinde bul' });
    if (n > 1) t.push({ type: 'tekrar', title: 'Tekrar testi', sub: info.reviewDays.length ? `Gün ${info.reviewDays.join(', ')} + hatalı kelimeler` : 'Önceki kelimeler + hatalı kelimeler' });
    const g = grammarFor(n);
    if (g.qs.length) t.push({ type: 'gramer', title: g.review ? 'Gramer tekrar testi' : 'Gramer soruları', sub: g.review ? `${g.qs.length} soru, önceki günlerin konularından` : `${g.qs.length} YDS tipi soru` });
    if (QUESTIONS[n]?.reading) t.push({ type: 'okuma', title: `Okuma: ${QUESTIONS[n].reading.title}`, sub: `${QUESTIONS[n].reading.questions.length} soru` });
    return t;
  }

  // ---------- views ----------
  const LETTERS = 'ABCDE';
  function phaseName(ph) { return ph.replace(/^\d\s*·\s*/, ''); }

  function viewHome() {
    const n = todayDayNo();
    const examLeft = Math.max(daysBetween(todayISO(), examDate()), 0);
    const total = PLAN.days.length;
    const pct = Math.round((doneCount() / total) * 100);
    $app.innerHTML = `
      <section class="hero">
        <div class="hero-day"><span class="hero-label">Gün</span><span class="hero-num">${n}</span><span class="hero-of">/ ${total}</span></div>
        <dl class="hero-facts">
          <div><dt>Sınava</dt><dd>${examLeft} gün</dd></div>
          <div><dt>Seri</dt><dd>${streak()} gün</dd></div>
          <div><dt>Biten gün</dt><dd>${doneCount()}</dd></div>
        </dl>
        <div class="meter" role="img" aria-label="Programın yüzde ${pct}'i tamamlandı"><span style="width:${pct}%"></span></div>
      </section>
      ${onboardCard()}
      ${missedCount() ? `<p class="notice">${missedCount()} gün tamamlanmadan geçti. Geçmiş günler tekrar açılmaz; bugüne odaklan, tekrar testleri eksikleri kapatır.</p>` : ''}
      ${dayCard(n)}`;
    bindDayCard(n);
    document.getElementById('onboardOk')?.addEventListener('click', () => {
      ls.set(`ydsc.onboarded.${user?.id || 'local'}`, '1');
      document.getElementById('onboard')?.remove();
    });
  }

  function onboardCard() {
    if (ls.get(`ydsc.onboarded.${user?.id || 'local'}`)) return '';
    return `<section class="onboard" id="onboard">
      <h2 class="card-title">YDS Coach nasıl çalışır?</h2>
      <ol class="steps">
        <li><b>Her gün bir gün açılır.</b> Sadece bugünün konusu ve testleri açık; geçmiş ya da gelecek günlere geçilmez.</li>
        <li><b>Önce konu özetini oku, sonra testleri çöz.</b> Bütün testler bitince gün kendiliğinden tamamlanır.</li>
        <li><b>Yanlışların kaybolmaz.</b> Yanlış yaptığın kelimeler tekrar testlerinde ve Kelimelerim sayfasında yeniden çıkar.</li>
        <li><b>Hatırlatmalar açık.</b> Her sabah 08:30'da günün planı, akşam 20:30'da gün bitmediyse hatırlatma gelir; Ayarlar'dan değiştirebilirsin.</li>
      </ol>
      <button class="btn primary" id="onboardOk" type="button">Anladım, başlayalım</button>
    </section>`;
  }

  function dayCard(n) {
    const info = dayInfo(n);
    const p = progress.days[n] || { scores: {} };
    const tasks = tasksFor(n);
    const tlist = tasks.map((t, i) => {
      const s = p.scores?.[t.type];
      return `<a class="task ${s ? 'is-done' : ''}" href="#/quiz/${n}/${t.type}">
        <span class="bubble ${s ? 'filled' : ''}" aria-hidden="true">${s ? '' : LETTERS[i] || ''}</span>
        <span class="task-text"><span class="task-title">${esc(t.title)}</span><span class="task-sub">${esc(t.sub)}</span></span>
        <span class="task-score">${s ? `${s.c}/${s.t}` : 'Başla'}</span></a>`;
    }).join('');
    const facts = [
      info.set ? `Set ${info.set}, ${esc(info.setLabel)}` : 'Yeni kelime yok, tekrar günü',
      info.reviewDays.length ? `Tekrar: Gün ${info.reviewDays.join(', ')}` : '',
      info.questionCount ? `Hedef ${info.questionCount} soru` : '',
    ].filter(Boolean);
    return `<section class="day">
      <header class="day-head">
        <p class="day-meta"><span class="phase phase-${info.phase[0]}">${esc(phaseName(info.phase))}</span>${fmtDate(dayDate(n))}</p>
        <h1 class="day-topic">${esc(info.topic)}</h1>
        ${info.note ? `<p class="flag">${esc(info.note)}</p>` : ''}
        <ul class="day-facts">${facts.map(f => `<li>${f}</li>`).join('')}</ul>
        ${info.set ? `<a class="btn ghost" href="#/day/${n}/words">Kelime listesini aç</a>` : ''}
      </header>
      ${studyCard(n)}
      <h2 class="section-title">Antrenman</h2>
      <div class="tasks">${tlist || '<p class="muted">Bu gün için uygulama içi test yok. Plandaki çalışmayı kitabından ya da denemenden yap.</p>'}</div>
      ${!grammarFor(n).qs.length && info.questionCount ? `<div class="manual">
        <label for="manual">Kitap ya da denemede kaç doğru yaptın?</label>
        <div class="row"><input id="manual" type="text" inputmode="numeric" value="${esc(p.scores?.manual?.c ?? '')}"><span class="muted">/ ${info.questionCount}</span><button class="btn ghost" id="saveManual">Kaydet</button></div></div>` : ''}
      <div class="day-actions">
        <button class="btn ${p.done ? 'done' : 'primary'}" id="toggleDone" aria-pressed="${!!p.done}">${p.done ? 'Gün tamamlandı' : 'Günü tamamladım'}</button>
        ${n < PLAN.days.length ? `<span class="muted">Gün ${n + 1} yarın açılır.</span>` : ''}
      </div>
    </section>`;
  }

  // Konu özeti (Faz 1) ya da soru tipi taktikleri (Faz 2-3). Testten önce okunacak kısa not.
  function studyCard(n) {
    const notes = notesFor(n);
    if (notes) {
      return `<details class="study" open>
        <summary><span>Konu özeti</span><span class="muted">2 dk</span></summary>
        <dl class="study-list">
          <div><dt>Kural</dt><dd>${esc(notes.kural)}</dd></div>
          <div><dt>Sinyal</dt><dd>${esc(notes.sinyal)}</dd></div>
          <div><dt>Tuzak</dt><dd>${esc(notes.tuzak)}</dd></div>
          <div><dt>Örnek</dt><dd>${notes.ornek.map(o => `<span class="ex">${esc(o)}<button type="button" class="say" data-say="${esc(o)}" aria-label="Sesli oku">${SPEAK_ICON}</button></span>`).join('')}</dd></div>
        </dl>
        <p class="note">Bu özeti defterindeki gramer bölümüne de yaz.</p>
      </details>`;
    }
    const t = tacticFor(n);
    if (t) {
      return `<details class="study" open>
        <summary><span>${esc(t.title)}: taktikler</span><span class="muted">1 dk</span></summary>
        <ol class="tips">${t.tips.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
      </details>`;
    }
    return '';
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
    $app.innerHTML = dayCard(n);
    bindDayCard(n);
  }

  function viewWordsOfDay(n, mode = 'list') {
    const info = dayInfo(n);
    const ws = setWords(info.set);
    const head = `<a class="back" href="#/">Bugün</a>
      <h1 class="page-title">Set ${info.set}, ${esc(info.setLabel)}</h1>
      <div class="seg" role="tablist" aria-label="Görünüm">
        <button type="button" role="tab" data-mode="list" aria-pressed="${mode === 'list'}">Liste</button>
        <button type="button" role="tab" data-mode="cards" aria-pressed="${mode === 'cards'}">Kartlar</button>
      </div>`;
    if (mode === 'cards') {
      let i = 0;
      const deck = shuffle(ws);
      $app.innerHTML = `${head}
        <div class="flash-wrap">
          <button class="flash" id="card" type="button" aria-live="polite">
            <span class="flash-inner">
              <span class="flash-face flash-front"><b id="fw"></b><span id="fk" class="muted"></span><span class="say big" id="fsay" role="button" tabindex="0" aria-label="Sesli oku">${SPEAK_ICON}</span></span>
              <span class="flash-face flash-back"><b id="fm"></b><span id="ft" class="muted"></span></span>
            </span>
          </button>
          <p class="flash-hint muted">Kartı çevirmek için dokun · kaydırarak geç</p>
          <div class="flash-nav">
            <button class="btn ghost round" id="prev" aria-label="Önceki kart">‹</button>
            <span id="fc" class="flash-count"></span>
            <button class="btn ghost round" id="nextc" aria-label="Sonraki kart">›</button>
          </div>
        </div>`;
      const card = document.getElementById('card');
      const show = () => {
        const w = deck[i];
        card.classList.remove('flipped');
        document.getElementById('fw').textContent = w.w;
        document.getElementById('fk').textContent = w.k;
        document.getElementById('fm').textContent = w.m;
        document.getElementById('ft').textContent = `${w.w} (${w.t})`;
        document.getElementById('fc').textContent = `${i + 1} / ${deck.length}`;
        document.getElementById('fsay').dataset.say = w.w;
      };
      const go = d => { i = (i + d + deck.length) % deck.length; card.classList.add('swap'); setTimeout(() => { show(); card.classList.remove('swap'); }, 140); };
      card.addEventListener('click', () => card.classList.toggle('flipped'));
      document.getElementById('prev').addEventListener('click', () => go(-1));
      document.getElementById('nextc').addEventListener('click', () => go(1));
      let sx = null;
      card.addEventListener('pointerdown', e => { sx = e.clientX; });
      card.addEventListener('pointerup', e => { if (sx !== null && Math.abs(e.clientX - sx) > 50) { e.preventDefault(); go(e.clientX < sx ? 1 : -1); } sx = null; });
      show();
    } else {
      $app.innerHTML = `${head}
        <div class="row" style="margin-top:12px"><button class="btn ghost" id="hide">Türkçeyi gizle</button></div>
        <table class="words" id="wt"><thead><tr><th>#</th><th>Kelime</th><th>Kalıp</th><th>Türkçesi</th></tr></thead><tbody>
        ${ws.map((w, i) => `<tr><td class="muted">${i + 1}</td><td><span class="w">${esc(w.w)}</span> <span class="ty">(${esc(w.t)})</span> <button type="button" class="say" data-say="${esc(w.w)}" aria-label="${esc(w.w)} sesli oku">${SPEAK_ICON}</button></td><td>${esc(w.k)}</td><td class="tr">${esc(w.m)}</td></tr>`).join('')}
        </tbody></table>`;
      const wt = document.getElementById('wt');
      document.getElementById('hide').addEventListener('click', e => { wt.classList.toggle('hide-tr'); e.currentTarget.textContent = wt.classList.contains('hide-tr') ? 'Türkçeyi göster' : 'Türkçeyi gizle'; wt.querySelectorAll('td.tr').forEach(td => td.classList.remove('show')); });
      wt.addEventListener('click', e => { const td = e.target.closest('td.tr'); if (td && wt.classList.contains('hide-tr')) td.classList.toggle('show'); });
    }
    $app.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => viewWordsOfDay(n, b.dataset.mode)));
  }

  function viewPlan() {
    const today = todayDayNo();
    let html = `<h1 class="page-title">Plan</h1>
      <p class="muted" style="margin-bottom:10px">Her gün sadece o günün çalışması açılır. Geçmiş ve gelecek günler burada yalnızca durumunu gösterir.</p>
      <p class="legend"><span><i class="bubble filled sm"></i>tamamlandı</span><span><i class="bubble missed sm"></i>yarım kaldı</span><span><i class="bubble today sm"></i>bugün</span><span><i class="bubble special sm"></i>tekrar / deneme</span></p>`;
    for (let w = 0; w < Math.ceil(PLAN.days.length / 7); w++) {
      const days = PLAN.days.slice(w * 7, w * 7 + 7);
      html += `<section class="week ${days.some(d => d.day === today) ? 'current' : ''}"><h2 class="week-title">${w + 1}. hafta <span>${esc(phaseName(days[0].phase))}</span></h2><div class="sheet">`;
      for (const d of days) {
        const done = progress.days[d.day]?.done;
        const cls = ['bubble', 'day-bubble', done ? 'filled' : '', d.day === today ? 'today' : '', !done && d.day < today ? 'missed' : '', /DENEME|SINAV|TEKRAR|FAZ/.test(d.topic) ? 'special' : ''].join(' ');
        // Sadece bugün açılabilir; diğer günler yalnızca durum gösterir.
        const date = dayDate(d.day);
        const label = `Gün ${d.day}, ${esc(d.topic)}${done ? ', tamamlandı' : ''}`;
        const inner = `<b>${d.day}</b><small>${date.slice(8, 10)}.${date.slice(5, 7)}</small>`;
        html += d.day === today
          ? `<a class="${cls}" href="#/" aria-label="${label}, bugün">${inner}</a>`
          : `<span class="${cls} locked-day" role="img" aria-label="${label}" title="${esc(d.topic)}">${inner}</span>`;
      }
      html += `</div></section>`;
    }
    $app.innerHTML = html;
    requestAnimationFrame(() => {
      const cur = $app.querySelector('.week.current');
      if (cur && cur.getBoundingClientRect().top > innerHeight * 0.6) cur.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    });
  }

  // ---------- Kelimelerim: arama, filtre, sıralama, sayfalama ----------
  const WORD_TYPES = [['all', 'Tümü'], ['wrong', 'Hatalılar'], ['v', 'Fiil'], ['n', 'İsim'], ['adj', 'Sıfat'], ['adv', 'Zarf'], ['phr v', 'Phrasal'], ['other', 'Bağlaç']];
  const PAGE_SIZE = 20;
  const TYPE_TR = { v: 'fiil', n: 'isim', adj: 'sıfat', adv: 'zarf', 'phr v': 'phrasal', conj: 'bağlaç', prep: 'edat' };
  const wordsState = { q: '', type: 'all', sort: 'new', page: 1, hide: false };

  function viewAllWords() {
    const upto = todayDayNo();
    const rows = PLAN.days.slice(0, upto).filter(d => d.set)
      .flatMap(d => setWords(d.set).map(w => ({ ...w, day: d.day, wrong: progress.wrong[w.w] || 0 })));
    const wrongCount = rows.filter(r => r.wrong).length;
    const counts = {
      all: rows.length, wrong: wrongCount,
      other: rows.filter(r => !['v', 'n', 'adj', 'adv', 'phr v'].includes(r.t)).length,
    };
    ['v', 'n', 'adj', 'adv', 'phr v'].forEach(t => { counts[t] = rows.filter(r => r.t === t).length; });
    const st = wordsState;

    $app.innerHTML = `<h1 class="page-title">Kelimelerim</h1>
      <div class="w-stats">
        <div><b>${rows.length}</b><span>öğrenilen</span></div>
        <div><b>${wrongCount}</b><span>hatalı</span></div>
        <div><b>${PLAN.days.filter(d => d.set).reduce((s, d) => s + setWords(d.set).length, 0)}</b><span>programda</span></div>
      </div>
      ${wrongCount ? `<a class="btn primary block" href="#/practice">Hatalarımı çalış</a>` : ''}
      <div class="w-tools">
        <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
          <input id="q" type="search" placeholder="Kelime ya da Türkçesi" value="${esc(st.q)}" aria-label="Kelimelerde ara" autocomplete="off"></div>
        <div class="chips scroll" role="group" aria-label="Kelime türü">
          ${WORD_TYPES.filter(([k]) => k === 'all' || counts[k]).map(([k, l]) => `<button type="button" class="chip" data-type="${k}" aria-pressed="${st.type === k}">${l}<small>${counts[k]}</small></button>`).join('')}
        </div>
        <div class="w-bar">
          <label class="w-sort">Sırala
            <select id="sort">
              <option value="new" ${st.sort === 'new' ? 'selected' : ''}>En yeni</option>
              <option value="old" ${st.sort === 'old' ? 'selected' : ''}>En eski</option>
              <option value="az" ${st.sort === 'az' ? 'selected' : ''}>A → Z</option>
              <option value="wrong" ${st.sort === 'wrong' ? 'selected' : ''}>En çok hata</option>
            </select>
          </label>
          <label class="w-hide"><input type="checkbox" id="hideTr" ${st.hide ? 'checked' : ''}> Türkçeyi gizle</label>
        </div>
      </div>
      <p class="w-count muted" id="wcount" aria-live="polite"></p>
      <ul class="w-list" id="wl"></ul>
      <nav class="pager" id="pager" aria-label="Sayfalar"></nav>`;

    const $list = document.getElementById('wl'), $pager = document.getElementById('pager'), $count = document.getElementById('wcount');
    const norm = s => s.toLocaleLowerCase('tr');

    const filtered = () => {
      const s = norm(st.q.trim());
      let out = rows.filter(r =>
        (st.type === 'all' || (st.type === 'wrong' ? r.wrong : st.type === 'other' ? !['v', 'n', 'adj', 'adv', 'phr v'].includes(r.t) : r.t === st.type)) &&
        (!s || norm(r.w).includes(s) || norm(r.m).includes(s) || norm(r.k).includes(s)));
      const by = {
        new: (x, y) => y.day - x.day, old: (x, y) => x.day - y.day,
        az: (x, y) => x.w.localeCompare(y.w, 'en'), wrong: (x, y) => y.wrong - x.wrong || y.day - x.day,
      }[st.sort];
      return out.sort(by);
    };

    const pageList = (cur, total) => {
      if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
      const set = new Set([1, total, cur, cur - 1, cur + 1]);
      if (cur <= 3) [2, 3, 4].forEach(x => set.add(x));
      if (cur >= total - 2) [total - 1, total - 2, total - 3].forEach(x => set.add(x));
      const arr = [...set].filter(x => x >= 1 && x <= total).sort((x, y) => x - y);
      const out = [];
      arr.forEach((x, i) => { if (i && x - arr[i - 1] > 1) out.push('…'); out.push(x); });
      return out;
    };

    const render = (scroll = false) => {
      const list = filtered();
      const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
      st.page = Math.min(Math.max(st.page, 1), pages);
      const from = (st.page - 1) * PAGE_SIZE;
      const slice = list.slice(from, from + PAGE_SIZE);
      $count.textContent = list.length ? `${from + 1}–${from + slice.length} / ${list.length} kelime` : '';
      $list.classList.toggle('hide-tr', st.hide);
      $list.innerHTML = slice.length ? slice.map(r => `<li class="w-item">
          <div class="w-main">
            <div class="w-word"><b>${esc(r.w)}</b><span class="w-type">${esc(TYPE_TR[r.t] || r.t)}</span>${r.wrong ? `<span class="w-wrong" title="${r.wrong} kez yanlış">${r.wrong}×</span>` : ''}</div>
            <div class="w-k">${esc(r.k)}</div>
          </div>
          <div class="w-side">
            <span class="w-tr" tabindex="0">${esc(r.m)}</span>
            <span class="w-day">Gün ${r.day}</span>
          </div>
          <button type="button" class="say" data-say="${esc(r.w)}" aria-label="${esc(r.w)} sesli oku">${SPEAK_ICON}</button>
        </li>`).join('')
        : `<li class="w-empty">${st.q ? `“${esc(st.q)}” için sonuç yok. Aramayı kısaltmayı ya da başka bir türü seçmeyi dene.` : 'Bu filtrede kelime yok.'}</li>`;
      $pager.innerHTML = pages > 1 ? `
        <button type="button" class="pg nav" data-p="${st.page - 1}" ${st.page === 1 ? 'disabled' : ''} aria-label="Önceki sayfa">‹</button>
        ${pageList(st.page, pages).map(x => x === '…' ? '<span class="pg gap" aria-hidden="true">…</span>'
          : `<button type="button" class="pg" data-p="${x}" ${x === st.page ? 'aria-current="page"' : ''} aria-label="Sayfa ${x}">${x}</button>`).join('')}
        <button type="button" class="pg nav" data-p="${st.page + 1}" ${st.page === pages ? 'disabled' : ''} aria-label="Sonraki sayfa">›</button>` : '';
      if (scroll) document.querySelector('.w-tools').scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    };

    let t = null;
    document.getElementById('q').addEventListener('input', e => {
      clearTimeout(t);
      t = setTimeout(() => { st.q = e.target.value; st.page = 1; render(); }, 120);
    });
    $app.querySelectorAll('.chip[data-type]').forEach(c => c.addEventListener('click', () => {
      st.type = c.dataset.type; st.page = 1;
      $app.querySelectorAll('.chip[data-type]').forEach(x => x.setAttribute('aria-pressed', String(x === c)));
      render();
    }));
    document.getElementById('sort').addEventListener('change', e => { st.sort = e.target.value; st.page = 1; render(); });
    document.getElementById('hideTr').addEventListener('change', e => { st.hide = e.target.checked; render(); });
    $pager.addEventListener('click', e => {
      const b = e.target.closest('button[data-p]');
      if (!b || b.disabled) return;
      st.page = +b.dataset.p; render(true);
    });
    $list.addEventListener('click', e => { const tr = e.target.closest('.w-tr'); if (tr && st.hide) tr.classList.toggle('show'); });
    render();
  }

  // ---------- sesli okuma ----------
  const SPEAK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
  let enVoice = null;
  function pickVoice() {
    const vs = window.speechSynthesis?.getVoices() || [];
    enVoice = vs.find(v => /en[-_]US/i.test(v.lang) && /Google|Samantha|Microsoft/i.test(v.name)) || vs.find(v => /^en/i.test(v.lang)) || null;
  }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function speak(text) {
    if (!('speechSynthesis' in window)) { toast('Bu tarayıcı sesli okumayı desteklemiyor', 'error', 2500); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US'; u.rate = 0.92; if (enVoice) u.voice = enVoice;
    speechSynthesis.speak(u);
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-say]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    speak(b.dataset.say);
  }, true);

  // ---------- test motoru (gün testleri ve hata alıştırması ortak) ----------
  function runQuiz({ qs, title, backHref, backLabel, routePrefix, reading = null, onFinish }) {
    let i = 0, correct = 0, answered = false;
    const missed = [];   // sonuç ekranında gösterilecek yanlışlar

    const draw = () => {
      const q = qs[i];
      $app.innerHTML = `<a class="back" href="${backHref}">${esc(backLabel)}</a>
        <section class="card quiz">
          <div class="quiz-head"><b>${esc(title)}</b><span class="muted">${i + 1} / ${qs.length}</span></div>
          <div class="progressbar" aria-hidden="true"><div style="width:${(i / qs.length) * 100}%"></div></div>
          ${reading ? `<details ${i === 0 ? 'open' : ''} style="margin-top:12px"><summary><b>Metni göster</b></summary><p class="reading">${esc(reading.text)}</p></details>` : ''}
          <div class="q">${esc(q.q)}${q.word ? ` <button type="button" class="say inline" data-say="${esc(q.word)}" aria-label="${esc(q.word)} kelimesini sesli oku">${SPEAK_ICON}</button>` : ''}</div>
          <div class="opts">${q.o.map((o, k) => `<button class="opt" data-k="${k}"><span class="bubble">${LETTERS[k]}</span><span class="opt-text">${esc(o)}</span></button>`).join('')}</div>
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
      buzz(ok ? 12 : [20, 40, 20]);
      if (ok) {
        correct++;
        // Hata alıştırmasında doğru bilinen kelimenin hata sayısı azalır.
        if (q.word && routePrefix === '#/practice' && progress.wrong[q.word]) {
          progress.wrong[q.word] -= 1;
          if (progress.wrong[q.word] <= 0) delete progress.wrong[q.word];
        }
      } else {
        missed.push({ q: q.q, right: q.o[q.a], mine: q.o[k], e: q.e });
        if (q.word) progress.wrong[q.word] = (progress.wrong[q.word] || 0) + 1;
      }
      $app.querySelectorAll('.opt').forEach(b => {
        const kk = +b.dataset.k; b.disabled = true;
        if (kk === q.a) b.classList.add('correct'); else if (kk === k) b.classList.add('wrong');
      });
      document.getElementById('fb').innerHTML = `<div class="feedback ${ok ? 'ok' : 'bad'}"><b>${ok ? 'Doğru' : 'Yanlış'}</b> ${esc(q.e || '')}</div>
        <div class="row" style="margin-top:12px"><button class="btn primary" id="next">${i + 1 < qs.length ? 'Sonraki' : 'Bitir'}</button></div>`;
      document.getElementById('next').addEventListener('click', () => { i++; i < qs.length ? draw() : finish(); });
      document.getElementById('next').focus();
    };

    const finish = () => {
      const extra = onFinish(correct, qs.length) || '';
      scheduleSave();
      const pct = Math.round((correct / qs.length) * 100);
      $app.innerHTML = `<section class="card">
        <p class="result"><b>${correct}</b><span>/ ${qs.length}</span></p>
        <p class="muted">${esc(title)} · %${pct} doğru</p>
        <div class="meter" style="margin:12px 0 4px"><span style="width:${pct}%"></span></div>
        ${extra}
        ${missed.length ? `<h2 class="section-title">Yanlışların</h2>
          <ol class="review">${missed.map(m => `<li><p class="rq">${esc(m.q)}</p>
            <p><span class="pill-ok">${esc(m.right)}</span>${m.mine ? ` <span class="pill-bad">${esc(m.mine)}</span>` : ''}</p>
            ${m.e ? `<p class="muted">${esc(m.e)}</p>` : ''}</li>`).join('')}</ol>
          <p class="note">Yanlış yaptığın kelimeler tekrar testlerinde ve Kelimelerim sayfasındaki hata alıştırmasında yeniden çıkar.</p>`
        : '<p class="flag ok">Hepsi doğru.</p>'}
        <div class="row" style="margin-top:16px"><a class="btn primary" href="${backHref}">${esc(backLabel)}</a><a class="btn ghost" href="${routePrefix}?r=${Date.now()}">Tekrar çöz</a></div>
      </section>`;
    };

    // Klavye: A–E ya da 1–5 ile işaretle, Enter ile devam et.
    const onKey = e => {
      if (!location.hash.startsWith(routePrefix)) { document.removeEventListener('keydown', onKey); return; }
      if (e.target.closest('input, textarea')) return;
      const lk = e.key.toLowerCase();
      const k = 'abcde'.includes(lk) && lk.length === 1 ? 'abcde'.indexOf(lk) : '12345'.indexOf(e.key);
      if (!answered && k >= 0 && k < qs[i].o.length) { e.preventDefault(); pick(k); }
      else if (answered && e.key === 'Enter' && document.activeElement?.id !== 'next') { e.preventDefault(); document.getElementById('next')?.click(); }
    };
    document.addEventListener('keydown', onKey);
    draw();
  }

  function viewQuiz(n, type) {
    const qs = buildQuiz(n, type);
    if (!qs.length) { $app.innerHTML = `<p>Bu test için soru yok.</p><a class="btn" href="#/">Bugün</a>`; return; }
    runQuiz({
      qs, title: tasksFor(n).find(t => t.type === type)?.title || 'Test',
      backHref: '#/', backLabel: `Gün ${n}`, routePrefix: `#/quiz/${n}/${type}`,
      reading: type === 'okuma' ? QUESTIONS[n].reading : null,
      onFinish: (correct, total) => {
        const p = dayProg(n);
        const prev = p.scores[type];
        p.scores[type] = { c: correct, t: total, at: new Date().toISOString(), best: Math.max(correct, prev?.best || 0) };
        if (tasksFor(n).every(t => p.scores[t.type]) && !p.done) { p.done = true; p.doneAt = new Date().toISOString(); }
        p.u = Date.now();
        return p.done ? '<p class="flag ok">Günün bütün testleri bitti, gün tamamlandı.</p>' : '';
      },
    });
  }

  // Kelimelerim > hata alıştırması: en çok yanlış yapılan kelimelerden 15 soru.
  function viewPractice() {
    const pool = allWords();
    const words = Object.entries(progress.wrong).sort((x, y) => y[1] - x[1]).slice(0, 15)
      .map(([w]) => pool.find(x => x.w === w)).filter(Boolean);
    if (!words.length) {
      $app.innerHTML = `<a class="back" href="#/words">Kelimelerim</a><section class="card"><h1 class="page-title">Hata alıştırması</h1>
        <p class="muted">Henüz yanlış yaptığın kelime yok. Testlerde yanlış yaptığın kelimeler burada birikir.</p></section>`;
      return;
    }
    const qs = shuffle(words).map((w, i) => (i % 2 ? mcqMeaning(w, pool) : mcqWord(w, pool)));
    runQuiz({
      qs, title: 'Hata alıştırması', backHref: '#/words', backLabel: 'Kelimelerim', routePrefix: '#/practice',
      onFinish: () => '<p class="note">Doğru bildiğin kelimelerin hata sayısı azaldı.</p>',
    });
  }

  function viewSettings() {
    const tp = themePref();
    $app.innerHTML = `<h1 class="page-title">Ayarlar</h1>
      <section class="card">
        <h2 class="card-title">Tema</h2>
        <div class="seg" role="group" aria-label="Tema">
          <button type="button" data-theme-pref="light" aria-pressed="${tp === 'light'}">Açık</button>
          <button type="button" data-theme-pref="dark" aria-pressed="${tp === 'dark'}">Koyu</button>
          <button type="button" data-theme-pref="system" aria-pressed="${tp === 'system'}">Sistem</button>
        </div>
        <p class="note">“Sistem” telefonun/bilgisayarın ayarını takip eder.</p>
      </section>
      <section class="card" id="remCard">
        <h2 class="card-title">Hatırlatmalar</h2>
        <p class="note" style="margin-top:0">Yükleniyor…</p>
      </section>
      <section class="card">
        <h2 class="card-title">Sınav tarihi</h2>
        <p class="note" style="margin-top:0">Ana sayfadaki ve maillerdeki geri sayım bu tarihe göre hesaplanır.</p>
        <div class="row" style="margin-top:10px">
          <input type="date" id="examAt" value="${esc(examDate())}" min="${todayISO()}" aria-label="Sınav tarihi">
          <button class="btn ghost" id="examSave" type="button">Kaydet</button>
        </div>
        <p class="note">Varsayılan: YDS/1, 28 Mart 2027.</p>
      </section>
      <section class="card">
        <h2 class="card-title">Hesap</h2>
        ${user ? `<p>Giriş yapıldı: <b>${esc(user.email)}</b></p><p class="note">İlerlemen Supabase’te saklanıyor. Hangi cihazdan girersen gir aynı veriyi görürsün.</p>
          <div class="row"><button class="btn ghost" id="syncNow">Şimdi senkronla</button><button class="btn danger" id="logout">Çıkış yap</button></div>`
        : cloudReady() ? `<p class="note">Giriş yapmadın. İlerleme sadece bu cihazda.</p><a class="btn primary" href="#/login">Giriş yap</a>`
        : `<p class="note">Supabase ayarı henüz yapılmadı (config.js). İlerleme sadece bu cihazda tutuluyor.</p>`}
      </section>
      <section class="card"><h2 class="card-title">Yedek</h2>
        <div class="row"><button class="btn" id="export">İlerlemeyi indir (.json)</button></div></section>`;
    document.getElementById('syncNow')?.addEventListener('click', async () => { await loadRemote(); scheduleSave(0); });
    document.getElementById('logout')?.addEventListener('click', logout);
    $app.querySelectorAll('[data-theme-pref]').forEach(b => b.addEventListener('click', e => { const r = b.getBoundingClientRect(); switchTheme(b.dataset.themePref, r.left + r.width / 2, r.top + r.height / 2); }));
    renderReminders();
    document.getElementById('examSave')?.addEventListener('click', () => {
      const v = document.getElementById('examAt').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { toast('Geçerli bir tarih seç', 'error', 2200); return; }
      progress.exam = v; progress.examU = Date.now();
      scheduleSave(0);
      toast(`Sınav tarihi kaydedildi: ${fmtDate(v)}`, 'ok', 2000);
    });
    document.getElementById('export').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(progress, null, 1)], { type: 'application/json' }));
      a.download = `yds-progress-${todayISO()}.json`; a.click();
    });
  }

  // ---------- hatırlatma ayarları (Supabase `reminders` tablosu) ----------
  const WEEKDAYS = [[1, 'Pzt'], [2, 'Sal'], [3, 'Çar'], [4, 'Per'], [5, 'Cum'], [6, 'Cmt'], [7, 'Paz']];
  const REM_DEFAULT = { enabled: true, morning: '08:30', evening: '20:30', weekdays: [1, 2, 3, 4, 5, 6, 7] };

  async function renderReminders() {
    const card = document.getElementById('remCard');
    if (!card || !sb || !user) return;
    let rem = { ...REM_DEFAULT }, saved = false;
    const { data, error } = await sb.from('reminders').select('enabled,morning,evening,weekdays').eq('user_id', user.id).maybeSingle();
    if (error) {
      card.innerHTML = `<h2 class="card-title">Hatırlatmalar</h2><p class="note">Hatırlatma ayarları okunamadı (${esc(error.message)}). Supabase’te reminders tablosu kurulu olmayabilir.</p>`;
      return;
    }
    if (data) { saved = true; rem = { ...rem, ...data, morning: data.morning?.slice(0, 5) || '', evening: data.evening?.slice(0, 5) || '' }; }
    const draw = () => {
      card.innerHTML = `<div class="rem-head"><h2 class="card-title" style="margin:0">Hatırlatmalar</h2>
          <label class="switch"><input type="checkbox" id="remOn" ${rem.enabled ? 'checked' : ''}><span aria-hidden="true"></span><span class="sr-only">Hatırlatmalar açık</span></label></div>
        <p class="note" style="margin-top:6px">Günlük mailler <b>${esc(user.email)}</b> adresine gelir.</p>
        <fieldset class="rem-body" ${rem.enabled ? '' : 'disabled'}>
          <div class="rem-row">
            <label class="rem-check"><input type="checkbox" id="mOn" ${rem.morning ? 'checked' : ''}><span><b>Günün planı</b><small>O günün konusu ve kelimeleri</small></span></label>
            <input type="time" id="mAt" value="${rem.morning || '08:30'}" ${rem.morning ? '' : 'disabled'} aria-label="Günün planı saati">
          </div>
          <div class="rem-row">
            <label class="rem-check"><input type="checkbox" id="eOn" ${rem.evening ? 'checked' : ''}><span><b>Akşam hatırlatması</b><small>Sadece gün tamamlanmadıysa</small></span></label>
            <input type="time" id="eAt" value="${rem.evening || '20:30'}" ${rem.evening ? '' : 'disabled'} aria-label="Akşam hatırlatması saati">
          </div>
          <p class="rem-label">Günler</p>
          <div class="chips">${WEEKDAYS.map(([d, l]) => `<button type="button" class="chip" data-wd="${d}" aria-pressed="${rem.weekdays.includes(d)}">${l}</button>`).join('')}</div>
        </fieldset>
        <div class="row" style="margin-top:16px"><button class="btn primary" id="remSave">${saved ? 'Kaydet' : 'Hatırlatmaları aç'}</button></div>
        <p class="note">Mailler seçtiğin saatten sonraki 15 dakika içinde gelir (Türkiye saati).</p>`;
      const q = id => document.getElementById(id);
      q('remOn').addEventListener('change', e => { rem.enabled = e.target.checked; card.querySelector('.rem-body').disabled = !rem.enabled; });
      q('mOn').addEventListener('change', e => { q('mAt').disabled = !e.target.checked; });
      q('eOn').addEventListener('change', e => { q('eAt').disabled = !e.target.checked; });
      card.querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
        const on = c.getAttribute('aria-pressed') !== 'true';
        c.setAttribute('aria-pressed', String(on));
      }));
      q('remSave').addEventListener('click', async () => {
        const weekdays = [...card.querySelectorAll('.chip[aria-pressed="true"]')].map(c => +c.dataset.wd);
        const morning = q('mOn').checked ? q('mAt').value : null;
        const evening = q('eOn').checked ? q('eAt').value : null;
        if (rem.enabled && !weekdays.length) { toast('En az bir gün seç', 'error', 2500); return; }
        if (rem.enabled && !morning && !evening) { toast('En az bir hatırlatma saati seç', 'error', 2500); return; }
        const btn = q('remSave'); btn.disabled = true;
        const row = { user_id: user.id, email: user.email, enabled: rem.enabled, morning, evening, weekdays,
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Istanbul', updated_at: new Date().toISOString() };
        const { error: e2 } = await sb.from('reminders').upsert(row);
        btn.disabled = false;
        if (e2) { toast(`Kaydedilemedi: ${e2.message}`, 'error', 5000); return; }
        Object.assign(rem, { morning, evening, weekdays }); saved = true;
        toast(rem.enabled ? 'Hatırlatmalar kaydedildi' : 'Hatırlatmalar kapatıldı', 'ok', 1800);
        draw();
      });
    };
    draw();
  }

  // Giriş ekranının yanındaki süs: doldurulmuş bir optik form parçası.
  function answerSheet() {
    const picks = [2, 0, 3, 1, 4, 2, 1, 3, 0, 2];
    return `<div class="sheet-art" aria-hidden="true">
      <div class="sheet-art-head"><span>YDS</span><span>İngilizce</span></div>
      ${picks.map((p, i) => `<div class="sheet-art-row"><span class="sheet-art-no">${i + 1}</span>${
        LETTERS.split('').map((L, k) => `<span class="bubble ${k === p && i < 7 ? 'filled' : ''}">${L}</span>`).join('')}</div>`).join('')}
    </div>`;
  }

  function viewLogin() {
    if (!cloudReady()) {
      $app.innerHTML = `<section class="auth"><div class="auth-panel"><h1 class="auth-title">Bağlantı ayarı eksik</h1>
        <p class="auth-lead">config.js içinde Supabase adresi ve anahtarı yok, bu yüzden giriş yapılamıyor.</p></div></section>`;
      return;
    }
    if (user) { location.hash = '#/'; return; }
    let email = ls.get('ydsc.lastEmail', '');
    let timer = null;
    const shell = inner => { clearInterval(timer); $app.innerHTML = `<section class="auth">${answerSheet()}<div class="auth-panel">${inner}</div></section>`; };

    const sendCode = async () => {
      const { error } = await sb.auth.signInWithOtp({
        email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname },
      });
      if (!error) return null;
      return /rate limit|seconds|security purposes/i.test(error.message) ? 'Kısa süre önce kod istendi. Bir dakika sonra tekrar dene.'
        : /not authorized/i.test(error.message) ? 'Bu adrese giriş maili gönderilemedi. Mail ayarı tamamlanmamış olabilir.'
        : /invalid/i.test(error.message) ? 'E-posta adresi geçersiz görünüyor.'
        : `Kod gönderilemedi: ${error.message}`;
    };

    const step1 = () => {
      shell(`
        <h1 class="auth-title">YDS’ye her gün bir adım</h1>
        <p class="auth-lead">E-postanı yaz, sana giriş kodu gönderelim. Şifre yok; ilk girişte hesabın açılır.</p>
        <form id="f1" class="auth-form" novalidate>
          <label for="em">E-posta</label>
          <input id="em" type="email" inputmode="email" autocomplete="email" placeholder="ornek@mail.com" required value="${esc(email)}">
          <button class="btn primary block" type="submit" id="b1">Kod gönder</button>
          <p id="m1" class="auth-msg" role="alert"></p>
        </form>
        <p class="auth-foot">İlerlemeni yalnızca sen görürsün. Her hesabın verisi ayrı tutulur.</p>`);
      const em = document.getElementById('em');
      if (!email) em.focus();
      document.getElementById('f1').addEventListener('submit', async ev => {
        ev.preventDefault();
        const btn = document.getElementById('b1'), msg = document.getElementById('m1');
        email = em.value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg.textContent = 'Geçerli bir e-posta adresi yaz.'; em.focus(); return; }
        btn.disabled = true; btn.textContent = 'Gönderiliyor…'; msg.textContent = '';
        const err = await sendCode();
        btn.disabled = false; btn.textContent = 'Kod gönder';
        if (err) { msg.textContent = err; return; }
        ls.set('ydsc.lastEmail', email);
        step2();
      });
    };

    const step2 = () => {
      shell(`
        <h1 class="auth-title">Mailine gelen kodu yaz</h1>
        <p class="auth-lead"><b>${esc(email)}</b> adresine gönderdik. Göremiyorsan spam klasörüne bak.
          <button type="button" class="linkish" id="back">Adresi değiştir</button></p>
        <form id="f2" class="auth-form" novalidate>
          <label for="code">Giriş kodu</label>
          <input id="code" class="code-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="••••••" required>
          <button class="btn primary block" type="submit" id="b2">Giriş yap</button>
          <p id="m2" class="auth-msg" role="alert"></p>
        </form>
        <p class="auth-foot"><button type="button" class="linkish" id="resend" disabled>Yeni kod gönder</button>
          Maildeki bağlantıya bu cihazda dokunarak da girebilirsin.</p>`);
      const code = document.getElementById('code'), resend = document.getElementById('resend');
      code.focus();
      code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, ''); });
      document.getElementById('back').addEventListener('click', step1);
      let left = 60;
      const tick = () => { resend.disabled = left > 0; resend.textContent = left > 0 ? `Yeni kod (${left} sn)` : 'Yeni kod gönder'; left--; if (left < -1) clearInterval(timer); };
      tick(); timer = setInterval(tick, 1000);
      resend.addEventListener('click', async () => {
        const m = document.getElementById('m2');
        resend.disabled = true; m.textContent = 'Gönderiliyor…';
        const err = await sendCode();
        m.textContent = err || 'Yeni kod gönderildi.';
        left = 60; clearInterval(timer); tick(); timer = setInterval(tick, 1000);
      });
      document.getElementById('f2').addEventListener('submit', async ev => {
        ev.preventDefault();
        const btn = document.getElementById('b2'), msg = document.getElementById('m2');
        const token = code.value.trim();
        if (token.length < 6) { msg.textContent = 'Kod en az 6 haneli olmalı.'; code.focus(); return; }
        btn.disabled = true; btn.textContent = 'Kontrol ediliyor…'; msg.textContent = '';
        const { data, error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
        btn.disabled = false; btn.textContent = 'Giriş yap';
        if (error) { msg.textContent = /expired|invalid/i.test(error.message) ? 'Kod hatalı ya da süresi dolmuş. Yeni kod iste.' : `Giriş yapılamadı: ${error.message}`; code.select(); return; }
        clearInterval(timer);
        await onSignedIn(data.user);
        location.hash = '#/';
        route();
      });
    };
    step1();
  }

  // ---------- hesap menüsü + çıkış ----------
  async function logout() {
    closeMenu();
    try { await sb?.auth.signOut(); } catch { /* ağ yoksa da yerelde çık */ }
    user = null; loadLocal();
    toast('Çıkış yapıldı', 'ok', 1600);
    location.hash = '#/login'; route();
  }
  const $menu = document.getElementById('accountMenu');
  const $avatar = document.getElementById('avatarBtn');
  function closeMenu() { if ($menu && !$menu.hidden) { $menu.hidden = true; $avatar.setAttribute('aria-expanded', 'false'); } }
  function updateAccount() {
    const box = document.getElementById('account');
    if (!box) return;
    box.hidden = !user;
    if (!user) { closeMenu(); return; }
    $avatar.textContent = (user.email || '?')[0].toUpperCase();
    document.getElementById('menuEmail').textContent = user.email;
  }
  $avatar?.addEventListener('click', e => {
    e.stopPropagation();
    const open = $menu.hidden;
    $menu.hidden = !open; $avatar.setAttribute('aria-expanded', String(open));
    if (open) $menu.querySelector('.menu-item')?.focus();
  });
  document.getElementById('menuLogout')?.addEventListener('click', logout);
  $menu?.addEventListener('click', e => { if (e.target.closest('a')) closeMenu(); });
  document.addEventListener('click', e => { if (!e.target.closest('#account')) closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $menu && !$menu.hidden) { closeMenu(); $avatar.focus(); } });

  // ---------- router ----------
  function route() {
    const h = location.hash.replace(/^#/, '').split('?')[0] || '/';
    const parts = h.split('/').filter(Boolean);
    document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#/' + (parts[0] || '')));
    const num = x => Math.min(Math.max(parseInt(x, 10) || 1, 1), PLAN.days.length);
    const locked = !user;   // giriş yapmadan hiçbir sayfa açılmaz
    document.body.classList.toggle('locked', locked);
    updateAccount();
    if (locked) { if (parts[0] !== 'login') history.replaceState(null, '', location.pathname + '#/login'); viewLogin(); window.scrollTo(0, 0); return; }
    // Günler arasında gezinme yok: gün, kelime listesi ve testler yalnızca bugün için açılır.
    if ((parts[0] === 'day' || parts[0] === 'quiz') && num(parts[1]) !== todayDayNo()) {
      history.replaceState(null, '', location.pathname + '#/');
      toast('Sadece bugünün çalışması açılır', 'info', 2200);
      viewHome(); window.scrollTo(0, 0); return;
    }
    if (!parts.length) viewHome();
    else if (parts[0] === 'plan') viewPlan();
    else if (parts[0] === 'words') viewAllWords();
    else if (parts[0] === 'settings') viewSettings();
    else if (parts[0] === 'login') viewLogin();
    else if (parts[0] === 'day' && parts[2] === 'words') viewWordsOfDay(num(parts[1]));
    else if (parts[0] === 'day') viewDay(num(parts[1]));
    else if (parts[0] === 'quiz') viewQuiz(num(parts[1]), parts[2]);
    else if (parts[0] === 'practice') viewPractice();
    else viewHome();
    window.scrollTo(0, 0);
  }

  async function init() {
    const [plan, sets, questions, tactics] = await Promise.all(['data/plan.json', 'data/sets.json', 'data/questions.json', 'data/tactics.json']
      .map(u => fetch(u, { cache: 'no-cache' }).then(r => r.json())));
    PLAN = plan; SETS = sets; QUESTIONS = questions; TACTICS = tactics;
    if (cloudReady()) {
      sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });
      const { data } = await sb.auth.getSession();   // maildeki bağlantıdan dönüşte oturumu da burada alır
      user = data.session?.user || null;
      sb.auth.onAuthStateChange((_e, session) => {
        const was = user?.id;
        user = session?.user || null;
        if (user && user.id !== was) { loadLocal(); loadRemote().then(() => { if (!/^#\/(quiz|practice)/.test(location.hash)) route(); }); }
        if (!user && was) { loadLocal(); route(); }
      });
      if (/access_token=|error_description=/.test(location.hash)) history.replaceState(null, '', location.pathname + '#/');
      if (!user && !location.hash.startsWith('#/login')) location.hash = '#/login';
    }
    loadLocal();
    // Sayfalar arası kısa geçiş; tema geçişiyle çakışmaz.
    window.addEventListener('hashchange', () => {
      if (!document.startViewTransition || reducedMotion() || document.documentElement.classList.contains('theme-vt')) { route(); return; }
      document.documentElement.classList.add('nav-vt');
      document.startViewTransition(route).finished.finally(() => document.documentElement.classList.remove('nav-vt'));
    });
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
    route();
    const inQuiz = () => /^#\/(quiz|practice)/.test(location.hash);
    await loadRemote();
    if (!inQuiz()) route();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') loadRemote().then(() => { if (!inQuiz()) route(); });
    });
  }
  init().catch(e => { $app.innerHTML = `<p class="warn">Uygulama yüklenemedi: ${esc(e.message)}</p>`; });
})();
