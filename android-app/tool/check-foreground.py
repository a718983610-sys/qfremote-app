"""Check actual resumed package from adb dumpsys activity. No device commands here."""
import re,sys
def resumed(text):
    lines=text.splitlines()
    for key in ('topResumedActivity','mResumedActivity','ResumedActivity'):
        for line in lines:
            if not re.search(r'(?:^|\s)'+key+r'\s*[:=]',line): continue
            m=re.search(r'\bu\d+\s+([\w.]+)/[^\s}]+',line)
            if m: return m.group(1)
    return ''
if __name__=='__main__':
    actual=resumed(sys.stdin.read())
    print('resumed package:',actual or 'unknown')
    sys.exit(0 if actual and actual==sys.argv[1] else 1)
