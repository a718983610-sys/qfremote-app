"""Timing aggregation keeps distinct clocks, outcomes, and evidence scopes."""
import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path
import unittest

SCRIPT=Path(__file__).with_name('summarize-session-timings.py')
if SCRIPT.is_file():
    spec=importlib.util.spec_from_file_location('qfr_timings',SCRIPT)
    timing=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(timing)
else:
    timing=None

def row(i,scope='authorized-device',platform='windows',scenario='wifi',metrics=None):
    return {'commit':'a'*40,'scope':scope,'platform':platform,'scenario':scenario,'attempt':f'run-{i}',
            'metrics':metrics or {'first_frame':{'state':'observed','ms':100+i},
                                  'first_input':{'state':'blocked','ms':None},
                                  'reconnect':{'state':'timeout','ms':9000}}}

class SessionTimings(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(timing,'no timing summarizer')
    def test_metrics_measure_their_own_clock_excluding_timeout_and_blocked(self):
        report=timing.summarize([row(i) for i in range(20)])
        self.assertFalse(report['release_verified'])
        self.assertEqual(report['classes'],['authorized-device'])
        p=report['groups'][0]['metrics']
        self.assertEqual(p['first_frame'],{'observed':20,'timeout':0,'blocked':0,'not_run':0,'attempted':20,'timeout_rate_percent':0.0,'timeout_min_ms':None,'timeout_max_ms':None,'p50_ms':109.5,'p95_ms':118})
        self.assertEqual(p['first_input'],{'observed':0,'timeout':0,'blocked':20,'not_run':0,'attempted':0,'timeout_rate_percent':None,'timeout_min_ms':None,'timeout_max_ms':None,'p50_ms':None,'p95_ms':None})
        self.assertEqual(p['reconnect'],{'observed':0,'timeout':20,'blocked':0,'not_run':0,'attempted':20,'timeout_rate_percent':100.0,'timeout_min_ms':9000,'timeout_max_ms':9000,'p50_ms':None,'p95_ms':None})
    def test_mixed_results_keep_the_attempt_denominator_and_deadline_range(self):
        rows=[row(i) for i in range(22)]
        for sample, outcome in zip(rows[18:], (
            {'state':'timeout','ms':2000}, {'state':'timeout','ms':9000},
            {'state':'blocked','ms':None}, {'state':'not_run','ms':None},
        )):
            sample['metrics']['first_frame']=outcome
        metrics=timing.summarize(rows)['groups'][0]['metrics']
        frame=metrics['first_frame']
        self.assertEqual(frame['attempted'],20)
        self.assertEqual(frame['timeout_min_ms'],2000)
        self.assertEqual(frame['timeout_max_ms'],9000)
        self.assertEqual(frame['p50_ms'],108.5)
        self.assertIsNone(frame['p95_ms'])
        self.assertEqual(metrics['first_input']['attempted'],0)
        self.assertIsNone(metrics['first_input']['timeout_min_ms'])
        self.assertIsNone(metrics['first_input']['timeout_max_ms'])

    def test_report_identifies_percentiles_as_observed_only_and_exposes_timeout_rate(self):
        samples=[row(i) for i in range(30)]
        for sample in samples[20:]:
            sample['metrics']['first_frame']={'state':'timeout','ms':1500}
        samples.append(row(30))
        samples[-1]['metrics']['first_frame']={'state':'blocked','ms':None}
        report=timing.summarize(samples)
        self.assertEqual(report['percentile_population'],'observed-only')
        frame=report['groups'][0]['metrics']['first_frame']
        self.assertEqual(frame['attempted'],30)
        self.assertEqual(frame['observed'],20)
        self.assertEqual(frame['timeout_rate_percent'],33.33)
        self.assertEqual(frame['p95_ms'],118, 'p95 covers observed successes, not all attempts')
        self.assertFalse(report['release_verified'])

    def test_groups_do_not_pool_lab_build_network_or_ipad(self):
        another=row(1)
        another['commit']='b'*40
        report=timing.summarize([row(1),row(1,'fixture'),row(1,platform='ipados'),row(1,scenario='wan'),another])
        self.assertEqual(len(report['groups']),5)
        self.assertTrue(all(g['metrics']['first_frame']['p95_ms'] is None for g in report['groups']))
    def test_reject_extra_missing_duplicates_and_fake_times(self):
        for invalid in [-1,True,None,0.5]:
            sample=row(1);sample['metrics']['first_frame']['ms']=invalid
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):timing.summarize([sample])
        sample=row(1);del sample['metrics']['first_input']
        with self.assertRaises(ValueError):timing.summarize([sample])
        sample=row(1);sample['metrics']['first_input']['ms']=0
        with self.assertRaises(ValueError):timing.summarize([sample])
        with self.assertRaises(ValueError):timing.summarize([row(1),row(1)])

    def test_malformed_json_reports_a_clean_refusal_instead_of_a_traceback(self):
        def assert_refused(raw, reason):
            with tempfile.TemporaryDirectory() as folder:
                evidence=Path(folder)/'timings.json'
                evidence.write_text(raw, encoding='utf-8')
                result=subprocess.run([sys.executable, str(SCRIPT), str(evidence)],
                                      capture_output=True, text=True, timeout=8)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, '')
            self.assertTrue(result.stderr.startswith('timing report refused:'), result.stderr)
            self.assertNotIn('Traceback', result.stderr)
            self.assertIn(reason, result.stderr)

        for state in ([], {}, True, None):
            sample=row(1)
            sample['metrics']['first_frame']['state']=state
            with self.subTest(state=state):
                assert_refused(json.dumps([sample]), 'invalid timing outcome')
        assert_refused('[' * 10000 + '0' + ']' * 10000, 'nested too deeply')

    def test_cli_prints_scope_separated_results_without_claiming_evidence_verified(self):
        with tempfile.TemporaryDirectory() as folder:
            evidence=Path(folder)/'timings.json'
            evidence.write_text(json.dumps([row(1), row(1,'fixture')]), encoding='utf-8')
            result=subprocess.run([sys.executable, str(SCRIPT), str(evidence)],
                                  capture_output=True, text=True, timeout=8)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        report=json.loads(result.stdout)
        self.assertFalse(report['release_verified'])
        self.assertEqual(report['classes'], ['authorized-device', 'fixture'])
        self.assertEqual(len(report['groups']), 2)

if __name__ == '__main__':
    unittest.main(verbosity=2)
