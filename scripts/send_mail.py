"""Günlük YDS hatırlatma maili.

Kullanım: python scripts/send_mail.py morning|evening [--dry-run]
Ortam değişkenleri: MAIL_USER, MAIL_PASS, MAIL_TO, SMTP_HOST (varsayılan smtp.yandex.com),
SMTP_PORT (varsayılan 465), SITE_URL.
"""
import datetime as dt
import html
import json
import os
import smtplib
import ssl
import sys
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
TZ = ZoneInfo("Europe/Istanbul")


def load(path, default):
    try:
        return json.loads((ROOT / path).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "morning"
    dry = "--dry-run" in sys.argv
    plan = load("data/plan.json", None)
    sets = load("data/sets.json", {})
    progress = load("progress/progress.json", {"days": {}})
    days = plan["days"]
    today = dt.datetime.now(TZ).date()
    start = dt.date.fromisoformat(plan["start"])
    exam = dt.date.fromisoformat(plan["exam"])
    n = (today - start).days + 1
    if n < 1 or n > len(days):
        print(f"Program dışında bir gün (n={n}), mail gönderilmedi.")
        return
    info = days[n - 1]
    done = lambda d: bool(progress.get("days", {}).get(str(d), {}).get("done"))
    if mode == "evening" and done(n):
        print("Bugün tamamlanmış, akşam hatırlatması gerekmiyor.")
        return

    missed = [d for d in range(1, n) if not done(d)]
    streak = 0
    for d in range(n - 1, 0, -1):
        if done(d):
            streak += 1
        else:
            break
    site = os.environ.get("SITE_URL", "https://aliabbastatli.github.io/yds-coach/").rstrip("/") + "/"
    link = f"{site}#/day/{n}"
    words = sets.get(str(info["set"]), {}).get("words", [])[:5] if info.get("set") else []
    e = html.escape

    if mode == "evening":
        subject = f"⏰ YDS Gün {n} henüz bitmedi"
        intro = "Bugünün çalışması henüz işaretlenmedi. Kısa da olsa yapıp serini koru."
    else:
        subject = f"📘 YDS Gün {n}: {info['topic']}"
        intro = "Günaydın! Bugünün YDS antrenmanı hazır."

    rows = [
        f"<p style='font-size:20px;font-weight:700;margin:8px 0'>{e(info['topic'])}</p>",
        f"<p style='color:#475569'>Gün {n} · {today.strftime('%d.%m.%Y')} · Faz {e(info['phase'])} · Sınava {(exam - today).days} gün</p>",
    ]
    if info.get("set"):
        rows.append(f"<p><b>Kelime:</b> Set {info['set']} ({e(info.get('setLabel') or '')})</p>")
        if words:
            rows.append("<p style='color:#334155'>Bugünden ilk 5: " + ", ".join(e(w["w"]) for w in words) + " …</p>")
    if info.get("reviewDays"):
        rows.append(f"<p><b>Tekrar:</b> Gün {', '.join(map(str, info['reviewDays']))}</p>")
    if info.get("note"):
        rows.append(f"<p style='color:#b91c1c'><b>★ {e(info['note'])}</b></p>")
    rows.append(f"<p><b>Seri:</b> {streak} gün · <b>Tamamlanmamış geçmiş gün:</b> {len(missed)}</p>")

    body = f"""<div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;max-width:560px;margin:auto;color:#0f172a">
<p>{e(intro)}</p>
{''.join(rows)}
<p style="margin:24px 0"><a href="{e(link)}" style="background:#1d4ed8;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:700">Çalışmaya başla →</a></p>
<p style="color:#64748b;font-size:12px">YDS Coach · {e(site)}</p></div>"""
    text = f"{intro}\n\nGün {n}: {info['topic']}\n{link}\n"

    user = os.environ.get("MAIL_USER", "").strip()
    sender = user if "@" in user else f"{user}@yandex.com"
    to = (os.environ.get("MAIL_TO") or "").strip() or sender
    if not dry and (not user or not os.environ.get("MAIL_PASS")):
        sys.exit("MAIL_USER ve MAIL_PASS secret'ları tanımlı olmalı.")
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = f"YDS Coach <{sender}>"
    msg["To"] = to
    msg.attach(MIMEText(text, "plain", "utf-8"))
    msg.attach(MIMEText(body, "html", "utf-8"))

    if dry:
        print(subject)
        print(text)
        return
    host = os.environ.get("SMTP_HOST", "smtp.yandex.com")
    port = int(os.environ.get("SMTP_PORT", "465"))
    with smtplib.SMTP_SSL(host, port, context=ssl.create_default_context(), timeout=30) as s:
        password = "".join(os.environ["MAIL_PASS"].split())  # kopyalarken gelen boşlukları temizle
        s.login(user, password)
        s.sendmail(sender, [to], msg.as_string())
    print(f"Gönderildi: {subject}")


if __name__ == "__main__":
    main()
