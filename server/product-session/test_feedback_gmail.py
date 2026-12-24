import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock

lookup = runpy.run_path(str(Path(__file__).with_name('feedback-gmail.py')))['check_inbox']


class InboxTest(unittest.TestCase):
    def test_exact_headers_and_read_only(self):
        for ref, marker, result in [('same', 'match', True), ('fake', 'match', False),
                                    ('same', 'matchsuffix', False)]:
            mailbox = Mock()
            mailbox.select.return_value = ('OK', [])
            raw = f'X-QFR-Reference: {ref}\r\nX-QFR-Receipt: {marker}\r\n\r\n'.encode()
            mailbox.uid.side_effect = [('OK', [b'12']), ('OK', [(b'headers', raw)])]
            self.assertIs(lookup(mailbox, 'same', 'match'), result)
            mailbox.select.assert_called_once_with('INBOX', readonly=True)

    def test_no_hit_or_ambiguous_search(self):
        for hit in (b'', b'1 2', b'0'):
            mailbox = Mock()
            mailbox.select.return_value = ('OK', [])
            mailbox.uid.return_value = ('OK', [hit])
            self.assertIs(lookup(mailbox, 'same', 'match'), False)


if __name__ == '__main__':
    unittest.main()
