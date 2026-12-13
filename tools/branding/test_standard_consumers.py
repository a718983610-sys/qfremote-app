import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import check_standard_consumers as guard


class StandardConsumerTests(unittest.TestCase):
    def test_exact_checkout(self):
        self.assertEqual(guard.verify(guard.ROOT), 35)

    def test_same_size_wrong_master_is_rejected(self):
        orig = guard.load

        def mutated(root, name):
            raw = orig(root, name)
            return raw[:-1] + bytes([raw[-1] ^ 1]) if name == guard.MASTER[2] else raw

        with patch.object(guard, 'load', mutated):
            with self.assertRaisesRegex(ValueError, 'work-copy bytes changed'):
                guard.verify(guard.ROOT)
        self.assertEqual(hashlib.sha256(orig(guard.ROOT, guard.MASTER[2])).hexdigest(), guard.EXPECTED_SHA)

    def test_wrong_launcher_pixels_rejected(self):
        orig = guard.load
        target = f'{guard.ANDROID}/mipmap-mdpi/ic_launcher_round.png'
        other = f'{guard.ANDROID}/mipmap-mdpi/ic_launcher_pro.png'
        with patch.object(guard,'load',lambda root,name: orig(root, other if name == target else name)):
            with self.assertRaisesRegex(ValueError, 'differing standard pixels'):
                guard.verify(guard.ROOT)

    def test_no_symlink_follow(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root/'windows').symlink_to(guard.ROOT/'windows', target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'symlink'):
                guard.verify(root)
