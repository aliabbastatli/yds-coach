# YDS Coach

Kişisel YDS çalışma uygulaması: 115 günlük plan (4 Aralık 2026 → YDS/1, 28 Mart 2027), günlük kelime, kalıp, tekrar, gramer ve okuma testleri, tamamlanan günlerin işaretlenmesi ve her gün mail hatırlatması.

## Yapı

| Yol | Ne işe yarar |
|---|---|
| `index.html`, `app.js`, `style.css` | GitHub Pages'te çalışan uygulama (derleme gerekmez) |
| `data/plan.json` | 115 günlük plan: konu, kelime seti, tekrar günleri |
| `data/sets.json` | 85 kelime seti, toplam 1500 kelime (kelime, tür, kalıp, Türkçe) |
| `data/questions.json` | Günlere göre gramer ve okuma soruları (gün gün eklenecek) |
| `config.js` | Supabase Project URL + publishable key (herkese açık olabilir) |
| `progress/progress.json` | Eski yedek ilerleme dosyası; Supabase ayarlı değilse mail bunu okur |
| `scripts/send_mail.py` | Günlük mail (sabah planı, akşam gün bitmediyse hatırlatma) |
| `.github/workflows/daily-mail.yml` | Maili 08:47 ve 20:43'te (İstanbul) çalıştırır |

## Kurulum

1. **Yayınlama:** Settings → Pages → *Deploy from a branch* → `main` / `/ (root)`. Ücretsiz hesapta Pages için repo public olmalı (Settings → General → Change visibility).
2. **Mail sırları:** Settings → Secrets and variables → Actions → *New repository secret*:
   - `MAIL_USER` = gönderen Yandex adresi
   - `YANDEX_PASS` = Yandex **uygulama şifresi** (normal şifre değil)
   - `MAIL_TO` = mailin gideceği adres (isteğe bağlı; yoksa `MAIL_USER` adresine gider)
3. **Mail testi:** Actions → *Günlük YDS maili* → *Run workflow*.
4. **Giriş ve senkron (Supabase):** `progress` tablosu RLS ile yalnızca sahibine açık. Kullanıcı Supabase panelinden eklenir, yeni kayıtlar kapalıdır. `config.js` içine Project URL ve publishable key yazılır. Sabah maili ilerlemeyi okumak için `SUPABASE_URL` ve `SUPABASE_SECRET_KEY` secret'larını kullanır.

## Yerelde çalıştırma

```bash
python3 -m http.server 8000   # http://localhost:8000
python3 scripts/send_mail.py morning --dry-run
```
