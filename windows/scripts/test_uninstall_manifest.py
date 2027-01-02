import tempfile
import unittest
from pathlib import Path
from uninstall_manifest import archive_files, generate

class ManifestTests(unittest.TestCase):
    def test_exact_files_preserve_unrelated_data(self):
        manifest = generate(['QFRemote.exe', 'resources/app.asar', 'resources/$test.txt'])
        self.assertNotIn('RMDir /r', manifest)
        self.assertNotIn('*', manifest)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ['QFRemote.exe', 'resources/app.asar', 'resources/$test.txt', 'notes.txt', 'resources/user.txt']:
                p = root / name
                p.parent.mkdir(exist_ok=True)
                p.write_text(name)
            # Execute the generated exact deletion list against synthetic paths.
            for line in manifest.splitlines():
                if line.startswith('Delete '):
                    relative = line.split('$INSTDIR\\', 1)[1][:-1].replace('$$', '$').replace('\\', '/')
                    (root / relative).unlink(missing_ok=True)
            self.assertEqual((root/'notes.txt').read_text(), 'notes.txt')
            self.assertEqual((root/'resources/user.txt').read_text(), 'resources/user.txt')
            self.assertFalse((root/'QFRemote.exe').exists())
    def test_rejects_unsafe_entries(self):
        for value in ['../x', 'C:/x', '/x', 'x/*', 'x/../y', 'x/evil"', 'x/hi\nDelete *', 'x./z']:
            with self.subTest(value=value), self.assertRaises(ValueError):
                generate([value])
    def test_archive_listing(self):
        listing='Path = app.7z\n----------\nPath = resources\nSize = 0\nAttributes = D\n\nPath = resources/app.asar\nSize = 4\nAttributes = A\n'
        self.assertEqual(archive_files(listing), ['resources/app.asar'])
        with self.assertRaises(ValueError): archive_files('bad')

if __name__ == '__main__': unittest.main()
