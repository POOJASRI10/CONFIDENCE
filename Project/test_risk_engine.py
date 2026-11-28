"""Focused checks for the stateless velocity endpoint and legacy scoring."""
import http.client
from http.server import HTTPServer
import json
from pathlib import Path
import sys
from threading import Thread
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from risk_engine import Handler, VELOCITY_WINDOW_MS, score, velocity


class VelocityTests(unittest.TestCase):
    NOW = 1_800_000_000_000

    def application(self, number, *, device='D1', ip='192.0.2.1', age=0):
        return {
            'id': f'A{number}', 'deviceId': device, 'ip': ip,
            'submittedAt': self.NOW - age,
        }

    def test_thresholds_window_and_pii_isolation(self):
        applications = [self.application(i) for i in range(1, 5)]
        applications.append(self.application(5, age=VELOCITY_WINDOW_MS + 1))
        applications[0].update({
            'name': 'Synthetic Person', 'idDob': '2000-01-01',
            'docTamper': True, 'faceMatch': 0, 'mediaRisk': 1,
        })
        result = velocity({'applicationId': 'A1', 'applications': applications}, now=self.NOW)
        self.assertEqual(result['applicationId'], 'A1')
        self.assertEqual(result['window']['durationMs'], VELOCITY_WINDOW_MS)
        self.assertEqual(result['counts']['sameDevice'], {'available': True, 'value': 4})
        self.assertEqual(result['counts']['sameIp'], {'available': True, 'value': 4})
        self.assertEqual(result['signals']['device_velocity'], {'available': True, 'value': .8})
        self.assertEqual(result['signals']['network_velocity']['value'], 4 / 6)
        self.assertEqual(result['riskPoints'], {'device': 20, 'network': 15, 'total': 35})
        self.assertEqual(len(result['reasons']), 2)
        self.assertNotIn('Synthetic Person', json.dumps(result))
        self.assertNotIn('docTamper', json.dumps(result))

    def test_missing_ip_skips_network_even_with_other_missing_ips(self):
        applications = [self.application(i, ip=None) for i in range(1, 5)]
        result = velocity({'applicationId': 'A1', 'applications': applications}, now=self.NOW)
        self.assertEqual(result['counts']['sameDevice']['value'], 4)
        self.assertEqual(result['counts']['sameIp'], {'available': False, 'value': None})
        self.assertEqual(result['signals']['network_velocity'], {'available': False, 'value': None})
        self.assertEqual(result['riskPoints'], {'device': 20, 'network': 0, 'total': 20})
        self.assertEqual(len(result['reasons']), 1)

    def test_device_and_submitted_at_are_required(self):
        for change in ({'deviceId': ''}, {'deviceId': None}, {'submittedAt': None}):
            with self.subTest(change=change):
                app = self.application(1)
                app.update(change)
                with self.assertRaises(ValueError):
                    velocity({'applicationId': 'A1', 'applications': [app]}, now=self.NOW)

    def test_score_retains_legacy_missing_ip_and_other_signals(self):
        now = int(time.time() * 1000)
        applications = [
            {**self.application(i, ip=None), 'submittedAt': now,
             'status': 'pending', 'docTamper': i == 1,
             'name': 'Demo', 'idName': 'Demo', 'idDob': '2000-01-01',
             'enteredDob': '2000-01-01'}
            for i in range(1, 5)
        ]
        result = score(applications)['applications'][0]
        self.assertEqual(result['riskScore'], 60)  # 20 device + 15 legacy IP + 25 document
        self.assertEqual(result['signals']['network_velocity'], 4 / 6)
        self.assertEqual(len(result['reasons']), 3)

    def test_http_velocity_route_and_validation(self):
        server = HTTPServer(('127.0.0.1', 0), Handler)
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            connection = http.client.HTTPConnection('127.0.0.1', server.server_port)
            payload = {'applicationId': 'A1', 'applications': [
                {'id': 'A1', 'deviceId': 'D1', 'submittedAt': int(time.time() * 1000)}]}
            connection.request('POST', '/velocity', json.dumps(payload),
                               {'Content-Type': 'application/json'})
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertFalse(json.load(response)['counts']['sameIp']['available'])
            payload['applications'][0].pop('deviceId')
            connection.request('POST', '/velocity', json.dumps(payload),
                               {'Content-Type': 'application/json'})
            response = connection.getresponse()
            self.assertEqual(response.status, 400)
            self.assertIn('deviceId', json.load(response)['error'])
            connection.close()
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == '__main__':
    unittest.main()
