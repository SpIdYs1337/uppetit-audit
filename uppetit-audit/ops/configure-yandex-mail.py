#!/usr/bin/env python3
"""Configure and verify the UPPETIT SMTP sender on the production server."""

import getpass
import json
import os
import re
import smtplib
import ssl
import tempfile
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path


APP_DIR = Path('/var/www/uppetit-audit')
ENV_FILE = APP_DIR / '.env.production.local'
BACKUP_DIR = Path('/root/uppetit-backups')
ADDRESS = re.compile(r'^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$')


def main():
    if os.geteuid() != 0 or not (APP_DIR / 'package.json').is_file():
        raise SystemExit('Запустите на сервере приложения под root.')
    if ENV_FILE.is_symlink() or (ENV_FILE.exists() and not ENV_FILE.is_file()):
        raise SystemExit('Путь .env.production.local требует ручной проверки.')

    sender = input('Адрес ящика Яндекс SMTP [sos@uppetit.ru]: ').strip() or 'sos@uppetit.ru'
    if not ADDRESS.fullmatch(sender):
        raise SystemExit('Введите полный адрес почты.')
    password = getpass.getpass('Пароль приложения Яндекс Почты (ввод скрыт): ')
    if not password or '\n' in password or '\r' in password or '$' in password:
        raise SystemExit('Проверьте пароль приложения. Пустое значение и специальные разделители .env недопустимы.')
    recipient = input(f'Куда отправить проверочное письмо [{sender}]: ').strip() or sender
    if not ADDRESS.fullmatch(recipient):
        raise SystemExit('Введите корректный адрес получателя.')

    message = EmailMessage()
    message['From'] = f'UPPETIT <{sender}>'
    message['To'] = recipient
    message['Reply-To'] = 'sos@uppetit.ru'
    message['Subject'] = 'UPPETIT: проверка подключения почты'
    message.set_content('SMTP Яндекс Почты подключён. Это проверочное письмо приложения UPPETIT Audit.')
    try:
        with smtplib.SMTP_SSL('smtp.yandex.ru', 465, timeout=20, context=ssl.create_default_context()) as smtp:
            smtp.login(sender, password)
            refused = smtp.send_message(message)
            if refused:
                raise SystemExit('SMTP отклонил получателя. Настройки не изменены.')
    except smtplib.SMTPAuthenticationError as error:
        raise SystemExit(f'Яндекс отклонил авторизацию (SMTP {error.smtp_code}). Настройки не изменены.') from None
    except (smtplib.SMTPException, OSError) as error:
        raise SystemExit(f'Не удалось отправить письмо ({type(error).__name__}). Настройки не изменены.') from None

    print('SMTP принял проверочное письмо. Проверьте ящик получателя, включая спам.')
    if input('Сохранить параметры в .env.production.local? [y/N]: ').strip().lower() not in ('y', 'yes', 'да', 'д'):
        print('Настройки не изменены.')
        return

    settings = {
        'SMTP_HOST': 'smtp.yandex.ru',
        'SMTP_PORT': '465',
        'SMTP_USER': sender,
        'SMTP_PASSWORD': password,
        'SMTP_FROM': f'UPPETIT <{sender}>',
        'MAIL_TRANSPORT': 'smtp',
    }
    previous = ENV_FILE.read_text(encoding='utf-8') if ENV_FILE.exists() else ''
    # Replace these keys only, preserving the existing application secrets.
    pattern = re.compile(r'^\s*(?:export\s+)?(' + '|'.join(settings) + r')\s*=')
    lines = [line for line in previous.splitlines() if not pattern.match(line)]
    lines.extend(f'{key}={json.dumps(value, ensure_ascii=False)}' for key, value in settings.items())
    BACKUP_DIR.mkdir(mode=0o700, exist_ok=True)
    if ENV_FILE.exists():
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=BACKUP_DIR, prefix=f'{stamp}-smtp-before-', delete=False) as backup:
            backup.write(previous)
            print(f'Резервная копия окружения: {backup.name}')
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=APP_DIR, prefix='.smtp-env-', delete=False) as temporary:
        temporary.write('\n'.join(lines) + '\n')
        temporary_path = Path(temporary.name)
    temporary_path.chmod(0o600)
    temporary_path.replace(ENV_FILE)
    print('OK: параметры SMTP сохранены. Для использования новой версией требуется запуск приложения.')


if __name__ == '__main__':
    main()
