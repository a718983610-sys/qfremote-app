"""One SMTP submission or read-only INBOX lookup. No credentials on argv or stdout."""
import email.message
import imaplib
import json
import os
import re
import smtplib
import ssl
import stat
import sys
from email.parser import BytesHeaderParser


def credentials(file):
    if not os.path.isabs(file):
        raise ValueError()
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
        st = os.fstat(f.fileno())
        if (not stat.S_ISREG(st.st_mode) or st.st_mode & 0o077 or
                st.st_uid not in (0, os.getuid()) or st.st_size > 4096):
            raise ValueError()
        cfg = json.loads(f.read(4097))
    if set(cfg) != {'mailbox', 'appPassword'} or not re.fullmatch(
            r'[A-Za-z0-9._+-]+@gmail\.com', cfg['mailbox']) or not re.fullmatch(
                r'[a-zA-Z0-9]{16}', cfg['appPassword']):
        raise ValueError()
    return cfg['mailbox'], cfg['appPassword']


def check_inbox(client, reference, marker):
    if client.select('INBOX', readonly=True)[0] != 'OK':
        return False
    status, rows = client.uid('search', None, 'HEADER', 'X-QFR-Receipt', marker)
    if status != 'OK' or len(rows) != 1 or not re.fullmatch(rb'[1-9][0-9]*', rows[0]):
        return False
    status, parts = client.uid('fetch', rows[0],
                               '(BODY.PEEK[HEADER.FIELDS (X-QFR-Receipt X-QFR-Reference)])')
    if status != 'OK':
        return False
    headers = [BytesHeaderParser().parsebytes(p[1]) for p in parts if isinstance(p, tuple)]
    return (len(headers) == 1 and headers[0].get_all('X-QFR-Receipt') == [marker]
            and headers[0].get_all('X-QFR-Reference') == [reference])


def run(file, req):
    user, password = credentials(file)
    if req['op'] == 'check':
        return {'ok': True}
    ref, marker = req['id'], req['marker']
    if not re.fullmatch('[a-f0-9-]{36}', ref) or not re.fullmatch('[a-f0-9]{48}', marker):
        raise ValueError()
    ctx = ssl.create_default_context()
    if req['op'] == 'submit':
        item = req['item']
        if item['id'] != ref or item['attachment'] is not None:
            raise ValueError()
        msg = email.message.EmailMessage()
        msg['From'] = msg['To'] = user
        msg['Subject'] = 'QFRemote 反馈 ' + ref
        msg['X-QFR-Reference'] = ref
        msg['X-QFR-Receipt'] = marker
        msg.set_content('\n'.join(item[k] for k in ('type','title','description','contact')))
        with smtplib.SMTP_SSL('smtp.gmail.com', 465, context=ctx, timeout=5) as client:
            client.login(user, password)
            accepted = not client.send_message(msg)
        return {'ok': accepted, 'id': ref}
    if req['op'] != 'inbox':
        raise ValueError()
    with imaplib.IMAP4_SSL('imap.gmail.com', 993, ssl_context=ctx, timeout=3) as client:
        client.login(user, password)
        found = check_inbox(client, ref, marker)
    return {'ok': found, 'inbox': found, 'id': ref, 'reference': ref}


if __name__ == '__main__':
    try:
        print(json.dumps(run(sys.argv[1], json.load(sys.stdin))))
    except Exception:
        print('{"ok":false}')
        sys.exit(1)
