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
| `scripts/send_mail.py` | Hatırlatma mailleri: her kullanıcının seçtiği saat ve günlerde, Brevo ile |
| `.github/workflows/daily-mail.yml` | 15 dakikada bir çalışır, saati gelen kullanıcılara gönderir |

## Kurulum

1. **Yayınlama:** Settings → Pages → *Deploy from a branch* → `main` / `/ (root)`. Ücretsiz hesapta Pages için repo public olmalı (Settings → General → Change visibility).
2. **Mail sırları:** Settings → Secrets and variables → Actions → *New repository secret*:
   - `MAIL_USER` = gönderen Yandex adresi
   - `YANDEX_PASS` = Yandex **uygulama şifresi** (normal şifre değil)
   - `MAIL_TO` = mailin gideceği adres (isteğe bağlı; yoksa `MAIL_USER` adresine gider)
3. **Mail testi:** Actions → *Hatırlatma mailleri* → *Run workflow* → `test_email` alanına bir adres yaz.
4. **Giriş ve senkron (Supabase):** Şifresiz giriş: e-postaya gelen kod ya da bağlantı. İlk girişte hesap kendiliğinden açılır. `progress` tablosu RLS ile her kullanıcıya yalnızca kendi satırını gösterir. `config.js` içine Project URL ve publishable key yazılır. E-posta şablonlarında (Magic Link ve Confirm signup) `{{ .Token }}` bulunmalı. Supabase'in yerleşik mail servisi yalnızca proje ekibindeki adreslere gönderir; başkalarının giriş yapabilmesi için Supabase'e özel SMTP tanımlanmalıdır. Sabah maili `MAIL_TO` adresli kullanıcının ilerlemesini `SUPABASE_URL` ve `SUPABASE_SECRET_KEY` ile okur.

## Yerelde çalıştırma

```bash
python3 -m http.server 8000   # http://localhost:8000
python3 scripts/send_mail.py morning --dry-run
```
