# YDS Coach

YDS'ye hazırlık için kişisel çalışma uygulaması: 115 günlük plan, günlük kelime, kalıp, tekrar ve gramer testleri, konu özetleri, sesli telaffuz, hata alıştırması ve e-posta hatırlatmaları.

Site: https://aliabbastatli.github.io/yds-coach/

## Nasıl çalışır

- Giriş şifresizdir: e-postaya gelen kodla ya da bağlantıyla girilir. İlk girişte hesap açılır.
- Her kullanıcının programı kendi başlangıç gününden (hesabın açıldığı gün) sayılır.
- Her gün sadece o günün çalışması açılır; günler arasında geçiş yoktur.
- Günün bütün testleri bitince gün tamamlanmış sayılır.
- İlk girişte hatırlatmalar 08:30 ve 20:30 olarak açılır; kullanıcı Ayarlar'dan değiştirir.

## Yapı

| Yol | Ne işe yarar |
|---|---|
| `index.html`, `app.js`, `style.css` | Uygulama (derleme gerekmez, GitHub Pages'te çalışır) |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | Çevrimdışı çalışma ve ana ekrana ekleme |
| `config.js` | Supabase Project URL ve publishable key (herkese açık olabilir) |
| `data/plan.json` | 115 günlük plan: konu, kelime seti, tekrar günleri |
| `data/sets.json` | 85 kelime seti, 1500 kelime (kelime, tür, kalıp, Türkçe) |
| `data/questions.json` | Gramer konu özetleri ve soruları (Faz 1), Gün 1 okuma metni |
| `data/tactics.json` | Faz 2-3 soru tipleri için taktik notları |
| `scripts/send_mail.py` | Hatırlatma mailleri (Brevo) |
| `.github/workflows/daily-mail.yml` | Hatırlatma işini çalıştırır; dışarıdan da tetiklenebilir |

## Supabase

- `progress` (ilerleme, JSON) ve `reminders` (hatırlatma ayarları) tabloları; RLS ile herkes yalnızca kendi satırını görür.
- Giriş mailleri Brevo SMTP üzerinden gider (Authentication > Emails > SMTP Settings).
- Zamanlayıcı: `pg_cron` + `pg_net` ile 10 dakikada bir GitHub'daki hatırlatma işini tetikler (token `private.secrets` tablosunda).

## GitHub secret'ları

| Secret | Açıklama |
|---|---|
| `SUPABASE_URL` | Supabase proje adresi |
| `SUPABASE_SECRET_KEY` | Supabase secret key (`sb_secret_…`) |
| `BREVO_API_KEY` | Brevo API anahtarı (`xkeysib-…`) |
| `MAIL_FROM` | Brevo'da doğrulanmış gönderen adres |

Deneme maili: Actions > Hatırlatma mailleri > Run workflow > `test_email`.

## Yerelde

```bash
python3 -m http.server 8000
SUPABASE_URL=… SUPABASE_SECRET_KEY=… python3 scripts/send_mail.py run --dry-run
```
