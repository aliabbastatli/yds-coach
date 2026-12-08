"""YDS Coach hatırlatma mailleri.

Her kullanıcı uygulamadaki Ayarlar > Hatırlatmalar bölümünden sabah ve akşam saatini, hangi
günlerde mail alacağını seçer. Ayarlar Supabase'teki `reminders` tablosunda durur. Bu script
GitHub Actions ile 15 dakikada bir çalışır, saati gelmiş ve o gün henüz mail almamış
kullanıcılara Brevo üzerinden gönderir.

Kullanım:
  python scripts/send_mail.py run               # zamanı gelenlere gönder (cron)
  python scripts/send_mail.py test <e-posta>    # o adrese hemen bir deneme maili
  python scripts/send_mail.py run --dry-run     # göndermeden ne yapacağını yazdır

Ortam değişkenleri:
  SUPABASE_URL, SUPABASE_SECRET_KEY   ayarları ve ilerlemeyi okumak için
  BREVO_API_KEY                       mail göndermek için (xkeysib-…)
  MAIL_FROM                           gönderen adres (Brevo'da doğrulanmış), MAIL_FROM_NAME
  SITE_URL                            uygulamanın adresi
"""
import datetime as dt
import html
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent

SB_URL = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
SB_KEY = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
SITE = os.environ.get("SITE_URL", "https://aliabbastatli.github.io/yds-coach/").rstrip("/") + "/"


def load(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


PLAN = load("data/plan.json")
SETS = load("data/sets.json")


# ---------- Supabase ----------
def sb(method, path, body=None, prefer=None):
    headers = {"apikey": SB_KEY, "Accept": "application/json", "Content-Type": "application/json",
               "User-Agent": "yds-coach/1.0"}
    if SB_KEY.startswith("eyJ"):  # eski tip service_role JWT anahtarı
        headers["Authorization"] = f"Bearer {SB_KEY}"
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{SB_URL}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        detail = e.read().decode()[:400]
        hint = ""
        if e.code in (401, 403):
            hint = (" -> SUPABASE_SECRET_KEY secret'ı 'sb_secret_…' (ya da eski 'service_role') anahtarı mı, "
                    "publishable key değil mi? 'permission denied' yazıyorsa tablo yetkileri (GRANT) eksik.")
        sys.exit(f"Supabase {method} {path.split('?')[0]} -> HTTP {e.code}: {detail}{hint}")


def progress_of(user_ids):
    if not user_ids:
        return {}
    ids = ",".join(user_ids)
    rows = sb("GET", f"/rest/v1/progress?select=user_id,data&user_id=in.({ids})")
    return {r["user_id"]: r["data"] for r in rows}


def mark_sent(user_id, slot, day):
    sb("PATCH", f"/rest/v1/reminders?user_id=eq.{user_id}", {f"last_{slot}": day.isoformat()}, prefer="return=minimal")


# ---------- mail içeriği ----------
# Mail renkleri uygulamadaki optik form temasıyla aynı.
C = {"paper": "#f6f7f9", "surface": "#ffffff", "ink": "#1c2030", "muted": "#5b6172", "line": "#e3e5ec",
     "form": "#c92a62", "soft": "#fbe6ee", "pencil": "#2b2f3a", "ok": "#1d7f54"}
FONT = "Manrope,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
GUN = ["Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar"]


def bubble(label, state, size=30):
    """Optik form baloncuğu: filled (dolu), today (bugün), missed (yarım), empty."""
    base = f"width:{size}px;height:{size}px;border-radius:50%;text-align:center;vertical-align:middle;font:800 11px/1 {FONT};"
    if state == "filled":
        return f'<td style="{base}background:{C["pencil"]};border:2px solid {C["pencil"]};color:{C["pencil"]};">{label}</td>'
    if state == "today":
        return f'<td style="{base}background:{C["form"]};border:2px solid {C["form"]};color:#ffffff;">{label}</td>'
    if state == "missed":
        return f'<td style="{base}background:{C["soft"]};border:2px solid {C["form"]};color:{C["form"]};opacity:.75;">{label}</td>'
    return f'<td style="{base}background:{C["surface"]};border:2px solid {C["form"]};color:{C["form"]};">{label}</td>'


def build(slot, today, progress):
    days = PLAN["days"]
    # Her kullanıcının programı kendi başlangıç gününden sayılır (uygulama ilk girişte yazar).
    start = dt.date.fromisoformat((progress or {}).get("start") or PLAN["start"])
    exam = dt.date.fromisoformat((progress or {}).get("exam") or PLAN["exam"])
    n = (today - start).days + 1
    if n < 1 or n > len(days):
        return None
    info = days[n - 1]
    done = lambda d: bool((progress or {}).get("days", {}).get(str(d), {}).get("done"))
    if slot == "evening" and done(n):
        return None
    missed = sum(1 for d in range(1, n) if not done(d))
    streak = 0
    for d in range(n - 1, 0, -1):
        if not done(d):
            break
        streak += 1
    exam_left = max((exam - today).days, 0)
    e = html.escape
    link = f"{SITE}#/day/{n}"
    settings = f"{SITE}#/settings"

    if slot == "evening":
        subject = f"Gün {n} hâlâ seni bekliyor"
        lead = "Bugünün çalışması henüz işaretlenmedi. Kısa bir tur bile seriyi korur."
        cta = "Günü tamamla"
    else:
        subject = f"Gün {n}: {info['topic']}"
        lead = "Günaydın. Bugünün antrenmanı hazır."
        cta = "Çalışmaya başla"
    preheader = f"{info['topic']} · Sınava {exam_left} gün"

    # bu haftanın baloncukları
    w0 = ((n - 1) // 7) * 7 + 1
    week = []
    for d in range(w0, min(w0 + 7, len(days) + 1)):
        state = "filled" if done(d) else "today" if d == n else "missed" if d < n else "empty"
        week.append(bubble(d, state))
    week_row = '<td style="width:8px"></td>'.join(week)

    facts = [("Sınava", f"{exam_left} gün"), ("Seri", f"{streak} gün"), ("Yarım kalan", str(missed))]
    facts_html = "".join(
        f'<td style="padding:0 18px 0 0;vertical-align:top"><div style="font:600 12px/1.4 {FONT};color:{C["muted"]}">{k}</div>'
        f'<div style="font:800 17px/1.3 {FONT};color:{C["ink"]}">{v}</div></td>' for k, v in facts)

    chips = []
    if info.get("set"):
        chips.append(f"Set {info['set']}, {info.get('setLabel') or ''}")
    if info.get("reviewDays"):
        chips.append("Tekrar: Gün " + ", ".join(map(str, info["reviewDays"])))
    if info.get("questionCount"):
        chips.append(f"Hedef {info['questionCount']} soru")
    chips_html = "".join(
        f'<span style="display:inline-block;margin:0 6px 6px 0;padding:5px 12px;border:1px solid {C["line"]};border-radius:999px;'
        f'font:600 13px/1.3 {FONT};color:{C["muted"]}">{e(c)}</span>' for c in chips)

    words_html = ""
    if info.get("set") and slot == "morning":
        words = SETS.get(str(info["set"]), {}).get("words", [])[:5]
        if words:
            rows = "".join(
                f'<tr><td style="padding:10px 0;border-bottom:1px solid {C["line"]};font:800 15px/1.3 {FONT};color:{C["ink"]}">{e(w["w"])}'
                f'<div style="font:500 12px/1.4 {FONT};color:{C["muted"]}">{e(w["k"])}</div></td>'
                f'<td style="padding:10px 0 10px 12px;border-bottom:1px solid {C["line"]};font:600 14px/1.4 {FONT};color:{C["form"]};text-align:right">{e(w["m"])}</td></tr>'
                for w in words)
            more = len(SETS[str(info["set"])]["words"]) - len(words)
            words_html = f"""<tr><td style="padding:24px 28px 0">
  <div style="font:800 14px/1.4 {FONT};color:{C["ink"]};margin-bottom:4px">Bugünün ilk kelimeleri</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">{rows}</table>
  <div style="font:600 13px/1.4 {FONT};color:{C["muted"]};padding-top:10px">ve {more} kelime daha uygulamada.</div>
</td></tr>"""

    note_html = (f'<div style="display:inline-block;margin:0 0 14px;padding:7px 12px;border-radius:10px;background:{C["soft"]};'
                 f'font:700 14px/1.4 {FONT};color:{C["form"]}">{e(info["note"])}</div>') if info.get("note") else ""

    body = f"""<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><title>{e(subject)}</title></head>
<body style="margin:0;padding:0;background:{C["paper"]};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">{e(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:{C["paper"]}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px">

  <tr><td style="padding:0 6px 16px">
    <table role="presentation" cellspacing="0" cellpadding="0"><tr>
      <td style="width:18px;height:18px;border-radius:50%;border:2px solid {C["form"]};background:{C["surface"]};text-align:center;vertical-align:middle">
        <div style="width:8px;height:8px;border-radius:50%;background:{C["pencil"]};margin:0 auto"></div></td>
      <td style="padding-left:10px;font:800 16px/1 {FONT};color:{C["ink"]}">YDS Coach</td>
    </tr></table>
  </td></tr>

  <tr><td style="background:{C["surface"]};border:1px solid {C["line"]};border-radius:22px;padding:0">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr><td style="padding:28px 28px 0">
        <div style="font:600 15px/1.5 {FONT};color:{C["muted"]};margin-bottom:10px">{e(lead)}</div>
        <table role="presentation" cellspacing="0" cellpadding="0"><tr>
          <td style="font:700 15px/1 {FONT};color:{C["muted"]};vertical-align:bottom;padding:0 8px 10px 0">Gün</td>
          <td style="font:800 76px/0.9 {FONT};color:{C["ink"]};letter-spacing:-3px">{n}</td>
          <td style="font:700 18px/1 {FONT};color:{C["muted"]};vertical-align:bottom;padding:0 0 10px 8px">/ {len(days)}</td>
        </tr></table>
        <div style="font:600 13px/1.4 {FONT};color:{C["form"]};margin:14px 0 6px">{GUN[today.weekday()]}, {today.strftime('%d.%m.%Y')}</div>
        <div style="font:800 26px/1.2 {FONT};color:{C["ink"]};letter-spacing:-0.5px;margin:0 0 14px">{e(info["topic"])}</div>
        {note_html}
        <div>{chips_html}</div>
      </td></tr>

      <tr><td style="padding:18px 28px 0">
        <table role="presentation" cellspacing="0" cellpadding="0"><tr>{facts_html}</tr></table>
      </td></tr>

      <tr><td style="padding:22px 28px 0">
        <div style="font:800 14px/1.4 {FONT};color:{C["ink"]};margin-bottom:10px">Bu hafta</div>
        <table role="presentation" cellspacing="0" cellpadding="0"><tr>{week_row}</tr></table>
      </td></tr>

      {words_html}

      <tr><td style="padding:28px 28px 30px">
        <table role="presentation" cellspacing="0" cellpadding="0"><tr><td style="border-radius:999px;background:{C["ink"]}">
          <a href="{e(link)}" style="display:inline-block;padding:15px 28px;font:700 15px/1 {FONT};color:#ffffff;text-decoration:none;border-radius:999px">{cta}</a>
        </td></tr></table>
      </td></tr>
    </table>
  </td></tr>

  <tr><td style="padding:18px 10px 0;font:500 12px/1.6 {FONT};color:#8a90a0;text-align:center">
    Bu maili YDS Coach hatırlatmalarını açtığın için aldın.<br>
    <a href="{e(settings)}" style="color:#8a90a0">Saatleri değiştir ya da hatırlatmaları kapat</a>
  </td></tr>

</table></td></tr></table>
</body></html>"""
    text = f"{lead}\n\nGün {n}/{len(days)}: {info['topic']}\nSınava {exam_left} gün · Seri {streak} gün\n\n{cta}: {link}\n\nHatırlatma ayarları: {settings}\n"
    return subject, text, body


def send_brevo(to, subject, text, body):
    payload = {
        "sender": {"name": os.environ.get("MAIL_FROM_NAME", "YDS Coach"), "email": os.environ["MAIL_FROM"]},
        "to": [{"email": to}],
        "subject": subject, "textContent": text, "htmlContent": body,
    }
    req = urllib.request.Request(
        "https://api.brevo.com/v3/smtp/email", data=json.dumps(payload).encode(), method="POST",
        headers={"api-key": os.environ["BREVO_API_KEY"], "Content-Type": "application/json",
                 "Accept": "application/json", "User-Agent": "yds-coach/1.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status


# ---------- zamanlama ----------
def due_slots(rem, now_utc):
    """Saati geçmiş ve bugün henüz gönderilmemiş slotları döner: (bugün, gönderilecekler, atlanacaklar).

    Zamanlayıcı gecikse bile mail kaybolmasın diye saat geçtikten sonra gün bitene kadar gönderilir.
    Akşam saati de geçmişse sabah maili atlanır, sadece akşam maili gider (iki mail art arda gelmesin).
    """
    tz = ZoneInfo(rem.get("tz") or "Europe/Istanbul")
    now = now_utc.astimezone(tz)
    today = now.date()
    if rem.get("weekdays") and now.isoweekday() not in rem["weekdays"]:
        return today, [], []
    passed = {}
    for slot in ("morning", "evening"):
        t = rem.get(slot)
        if not t or rem.get(f"last_{slot}") == today.isoformat():
            continue
        hh, mm = map(int, t[:5].split(":"))
        if now >= dt.datetime.combine(today, dt.time(hh, mm), tzinfo=tz):
            passed[slot] = True
    if passed.get("morning") and passed.get("evening"):
        return today, ["evening"], ["morning"]
    return today, list(passed), []


def run(dry):
    rems = sb("GET", "/rest/v1/reminders?select=*&enabled=is.true")
    now = dt.datetime.now(dt.timezone.utc)
    plan = []
    for r in rems:
        today, slots, skips = due_slots(r, now)
        for s in slots:
            plan.append((r, today, s))
        for s in skips:
            print(f"{r['email']}: {s} maili geç kaldı, akşam maili yerine gidecek.")
            if not dry:
                mark_sent(r["user_id"], s, today)
    if not plan:
        print(f"{len(rems)} aktif hatırlatma var, şu an zamanı gelen yok.")
        return
    prog = progress_of(sorted({r["user_id"] for r, _, _ in plan}))
    for r, today, slot in plan:
        msg = build(slot, today, prog.get(r["user_id"]))
        if not msg:
            print(f"{r['email']}: {slot} atlandı (gün tamamlanmış ya da program dışı).")
            if not dry:
                mark_sent(r["user_id"], slot, today)
            continue
        if dry:
            print(f"[deneme] {r['email']} <- {slot}: {msg[0]}")
            continue
        try:
            send_brevo(r["email"], *msg)
            mark_sent(r["user_id"], slot, today)
            print(f"Gönderildi: {r['email']} ({slot})")
        except urllib.error.HTTPError as e:
            print(f"Gönderilemedi {r['email']}: {e.code} {e.read().decode()[:300]}")


def test(to):
    today = dt.datetime.now(ZoneInfo("Europe/Istanbul")).date()
    msg = build("morning", today, None)
    if not msg:
        sys.exit("Bugün program dışında, deneme maili oluşturulamadı.")
    subject, text, body = msg
    send_brevo(to, "[Deneme] " + subject, text, body)
    print(f"Deneme maili gönderildi: {to}")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry-run" in sys.argv
    if not args or args[0] == "run":
        if not (SB_URL and SB_KEY):
            sys.exit("SUPABASE_URL ve SUPABASE_SECRET_KEY secret'ları gerekli.")
        if not dry and not (os.environ.get("BREVO_API_KEY") and os.environ.get("MAIL_FROM")):
            sys.exit("BREVO_API_KEY ve MAIL_FROM secret'ları gerekli.")
        run(dry)
    elif args[0] == "test" and len(args) > 1:
        test(args[1])
    else:
        sys.exit(__doc__)
