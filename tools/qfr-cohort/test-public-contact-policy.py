import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('policy', Path(__file__).with_name('check-public-contact-policy.py'))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)

class PublicContactTests(unittest.TestCase):
    def test_public_feedback_route_is_allowed(self):
        self.assertEqual(policy.findings({'index.html': b'<a href="/#feedback">Feedback</a>'}), [])
    def test_private_contact_variants_are_not_allowed(self):
        values = ['unit@example.invalid']
        for content in ('<a href="mailto:contact@example.invalid">email</a>',
                        '<a href="mail&#x74;o%3aexample@example.invalid">email</a>',
                        '<p>unit&#64;example.invalid</p>',
                        'unit@example.invalid'):
            with self.subTest(content=content):
                self.assertEqual(len(policy.findings({'index.html': content.encode()}, values)), 1)
        self.assertEqual(len(policy.findings({'app.bin':values[0].encode('utf-16le')}, values)), 1)
    def test_report_categories_do_not_contain_contacts(self):
        result = policy.findings({'index.html':b'private@example.invalid'}, ['private@example.invalid'])
        self.assertEqual(result, [(1, 'private-contact')])

if __name__ == '__main__':
    unittest.main()
